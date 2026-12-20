/**
 * The dashboard's Cloudflare queries.
 *
 * Resource counts are REST listings; usage and traffic are GraphQL. The queries live here so the
 * routes stay about HTTP and so the tests can assert exactly what Cloudflare is asked for.
 *
 * Every usage query is its own request. The reference module combined Workers, KV and D1 into one
 * query, which meant a single unsupported field blanked all three numbers. One product failing must
 * cost only its own number.
 */
import { ApiError } from '../lib/errors'
import {
  cfFetchAllDetailed,
  cfFetchRaw,
  cfGraphQL,
  CloudflareApiError,
  upstreamApiError,
  type CfListOptions,
  type CloudflareAuth,
} from './cf-api'
import { getWorkersUsageToday, utcDay } from './usage'

export interface DashboardZone {
  id: string
  name: string
}

interface ZoneListRow {
  id?: string
  name?: string
  account?: { id?: string }
}

export interface AccountZonesResult {
  zones: DashboardZone[]
  /** True when the page cap or the subrequest budget stopped the walk before the last page. */
  truncated: boolean
}

/** Zones the token can see, narrowed to the one Cloudflare account this notebook account names. */
export async function listAccountZonesDetailed(
  auth: CloudflareAuth,
  cfAccountId: string,
  options: CfListOptions = {},
): Promise<AccountZonesResult> {
  const { items, truncated } = await cfFetchAllDetailed<ZoneListRow>(auth, '/zones', 50, options)
  return {
    zones: items
      .filter((row) => row.id && row.account?.id === cfAccountId)
      .map((row) => ({ id: row.id as string, name: row.name ?? (row.id as string) })),
    truncated,
  }
}

export async function listAccountZones(
  auth: CloudflareAuth,
  cfAccountId: string,
): Promise<DashboardZone[]> {
  return (await listAccountZonesDetailed(auth, cfAccountId)).zones
}

/**
 * One zone, only if it belongs to the account being asked about.
 *
 * A zone that exists under another account answers 404 rather than 403: the reader asked about this
 * account, and confirming that an id exists elsewhere is a detail they have no use for.
 */
export async function loadZoneForAccount(
  auth: CloudflareAuth,
  cfAccountId: string,
  zoneId: string,
): Promise<DashboardZone> {
  const response = await cfFetchRaw(auth, `/zones/${encodeURIComponent(zoneId)}`)
  const body = await response.text()
  if (response.status === 403 || response.status === 404) {
    throw ApiError.notFound('That domain does not belong to this account')
  }
  if (!response.ok) {
    throw upstreamApiError(new CloudflareApiError({ status: response.status, body }))
  }
  let payload: { result?: { id?: string; name?: string; account?: { id?: string } } }
  try {
    payload = JSON.parse(body) as { result?: { id?: string; name?: string; account?: { id?: string } } }
  } catch {
    throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare answered with something that is not JSON')
  }
  const row = payload.result
  if (!row?.id || row.account?.id !== cfAccountId) {
    throw ApiError.notFound('That domain does not belong to this account')
  }
  return { id: row.id, name: row.name ?? row.id }
}

export interface UsageQuery {
  query: string
  variables: Record<string, string>
}

interface KvReadsData {
  viewer?: {
    accounts?: Array<{
      kvOperationsAdaptiveGroups?: Array<{
        sum?: { requests?: number }
        dimensions?: { actionType?: string }
      }>
    }>
  }
}

interface D1WritesData {
  viewer?: {
    accounts?: Array<{
      d1AnalyticsAdaptiveGroups?: Array<{ sum?: { writeQueries?: number } }>
    }>
  }
}

interface R2StorageData {
  viewer?: {
    accounts?: Array<{
      r2StorageAdaptiveGroups?: Array<{
        dimensions?: { bucketName?: string; datetime?: string }
        max?: { payloadSize?: number }
      }>
    }>
  }
}

export function kvReadsQuery(cfAccountId: string, now = new Date()): UsageQuery {
  return {
    query: `query CfKvReadsToday($accountTag: String!, $dateStart: Date!, $dateEnd: Date!) {
      viewer { accounts(filter: {accountTag: $accountTag}) {
        kvOperationsAdaptiveGroups(filter: { date_geq: $dateStart, date_leq: $dateEnd }, limit: 10000) {
          sum { requests }
          dimensions { actionType }
        }
      } }
    }`,
    variables: { accountTag: cfAccountId, dateStart: utcDay(now), dateEnd: utcDay(now) },
  }
}

export function d1WritesQuery(cfAccountId: string, now = new Date()): UsageQuery {
  return {
    query: `query CfD1WritesToday($accountTag: String!, $dateStart: Date!, $dateEnd: Date!) {
      viewer { accounts(filter: {accountTag: $accountTag}) {
        d1AnalyticsAdaptiveGroups(filter: { date_geq: $dateStart, date_leq: $dateEnd }, limit: 10000) {
          sum { writeQueries }
        }
      } }
    }`,
    variables: { accountTag: cfAccountId, dateStart: utcDay(now), dateEnd: utcDay(now) },
  }
}

export function r2StorageQuery(cfAccountId: string, now = new Date()): UsageQuery {
  const since = new Date(now.getTime() - 7 * 86_400_000)
  return {
    query: `query CfR2Storage($accountTag: String!, $since: Time!) {
      viewer { accounts(filter: {accountTag: $accountTag}) {
        r2StorageAdaptiveGroups(limit: 10000, filter: { datetime_geq: $since }, orderBy: [datetime_DESC]) {
          dimensions { bucketName datetime }
          max { payloadSize }
        }
      } }
    }`,
    variables: { accountTag: cfAccountId, since: since.toISOString() },
  }
}

/** Reads only count against the KV allowance; writes have their own line and are not summed here. */
export function parseKvReads(data: KvReadsData): number {
  return (data.viewer?.accounts?.[0]?.kvOperationsAdaptiveGroups ?? [])
    .reduce((sum, group) => (
      sum + (group.dimensions?.actionType === 'read' ? group.sum?.requests ?? 0 : 0)
    ), 0)
}

export function parseD1Writes(data: D1WritesData): number {
  return (data.viewer?.accounts?.[0]?.d1AnalyticsAdaptiveGroups ?? [])
    .reduce((sum, group) => sum + (group.sum?.writeQueries ?? 0), 0)
}

/** The latest snapshot per bucket, summed: an R2 bucket reports its size on every sampled day. */
export function parseR2Storage(data: R2StorageData): number {
  const groups = (data.viewer?.accounts?.[0]?.r2StorageAdaptiveGroups ?? []).toSorted((left, right) => (
      (right.dimensions?.datetime ?? '').localeCompare(left.dimensions?.datetime ?? '')
    ))
  const seen = new Set<string>()
  let total = 0
  for (const group of groups) {
    const bucket = group.dimensions?.bucketName
    if (!bucket || seen.has(bucket)) continue
    seen.add(bucket)
    total += group.max?.payloadSize ?? 0
  }
  return total
}

/**
 * The dashboard's "requests today" number uses the same definition as the quota sync
 * (`getWorkersUsageToday`: Workers plus Pages Functions), so the two cards can never disagree about
 * the same account on the same day. A failed query throws so the caller's `attempt` records "no number".
 */
export async function fetchWorkersRequestsToday(
  auth: CloudflareAuth,
  cfAccountId: string,
  now = new Date(),
): Promise<number> {
  const usage = await getWorkersUsageToday(auth, cfAccountId, now)
  if (!usage) throw new Error('Workers usage query failed')
  return usage.requests
}

export async function fetchKvReadsToday(
  auth: CloudflareAuth,
  cfAccountId: string,
  now = new Date(),
): Promise<number> {
  const query = kvReadsQuery(cfAccountId, now)
  return parseKvReads(await cfGraphQL<KvReadsData>(auth, query.query, query.variables))
}

export async function fetchD1WritesToday(
  auth: CloudflareAuth,
  cfAccountId: string,
  now = new Date(),
): Promise<number> {
  const query = d1WritesQuery(cfAccountId, now)
  return parseD1Writes(await cfGraphQL<D1WritesData>(auth, query.query, query.variables))
}

export async function fetchR2Storage(
  auth: CloudflareAuth,
  cfAccountId: string,
  now = new Date(),
): Promise<number> {
  const query = r2StorageQuery(cfAccountId, now)
  return parseR2Storage(await cfGraphQL<R2StorageData>(auth, query.query, query.variables))
}

export type TrafficGranularity = 'hour' | 'day'

export interface TrafficGroup {
  dimensions?: { datetime?: string; date?: string }
  sum?: { requests?: number; pageViews?: number; bytes?: number }
  uniq?: { uniques?: number }
}

/** The zone dataset matches the resolution: `httpRequests1hGroups` is hourly, `…1dGroups` is daily. */
export type TrafficDataset = 'httpRequests1hGroups' | 'httpRequests1dGroups'

export interface TrafficQuery extends UsageQuery {
  granularity: TrafficGranularity
  dataset: TrafficDataset
}

export interface TrafficSeries {
  requests: number[]
  visitors: number[]
  pageViews: number[]
  bytes: number[]
}

export interface TrafficSeriesResponse {
  labels: string[]
  series: TrafficSeries
}

/**
 * One day is read by the hour and anything longer by the day; the source module switched the same
 * way, because an hourly series over a month is a line nobody can read.
 */
export function buildTrafficQuery(zoneId: string, days: number, now = new Date()): TrafficQuery {
  const since = new Date(now.getTime() - days * 86_400_000)
  if (days <= 1) {
    return {
      query: `query CfTraffic24h($zoneTag: String!, $since: String!, $until: String!) {
        viewer { zones(filter: {zoneTag: $zoneTag}) {
          httpRequests1hGroups(
            limit: 48
            filter: { datetime_geq: $since, datetime_lt: $until }
            orderBy: [datetime_ASC]
          ) {
            dimensions { datetime }
            sum { requests pageViews bytes }
            uniq { uniques }
          }
        } }
      }`,
      variables: { zoneTag: zoneId, since: since.toISOString(), until: now.toISOString() },
      granularity: 'hour',
      dataset: 'httpRequests1hGroups',
    }
  }
  return {
    query: `query CfTrafficDays($zoneTag: String!, $since: String!, $until: String!) {
      viewer { zones(filter: {zoneTag: $zoneTag}) {
        httpRequests1dGroups(
          limit: ${days + 2}
          filter: { date_geq: $since, date_leq: $until }
          orderBy: [date_ASC]
        ) {
          dimensions { date }
          sum { requests pageViews bytes }
          uniq { uniques }
        }
      } }
    }`,
    variables: { zoneTag: zoneId, since: since.toISOString().slice(0, 10), until: now.toISOString().slice(0, 10) },
    granularity: 'day',
    dataset: 'httpRequests1dGroups',
  }
}

/** Groups become parallel arrays because that is the shape `LineChart` reads. */
export function mapTrafficGroups(
  granularity: TrafficGranularity,
  groups: readonly TrafficGroup[],
): TrafficSeriesResponse {
  const raw = granularity === 'hour'
    ? (group: TrafficGroup) => group.dimensions?.datetime ?? ''
    : (group: TrafficGroup) => group.dimensions?.date ?? ''
  const sorted = groups.toSorted((left, right) => raw(left).localeCompare(raw(right)))

  const labels = sorted.map((group) => {
    const value = raw(group)
    if (granularity === 'hour') {
      return /T(\d{2}:\d{2})/.exec(value)?.[1] ?? value
    }
    return value.slice(5)
  })
  return {
    labels,
    series: {
      requests: sorted.map((group) => group.sum?.requests ?? 0),
      visitors: sorted.map((group) => group.uniq?.uniques ?? 0),
      pageViews: sorted.map((group) => group.sum?.pageViews ?? 0),
      bytes: sorted.map((group) => group.sum?.bytes ?? 0),
    },
  }
}

export interface CountryGroup {
  count?: number
  dimensions?: { clientCountryName?: string }
}

export interface CountrySlice {
  code: string
  requests: number
}

export interface CountriesQuery {
  query: string
  variables: Record<string, unknown>
}

/**
 * Country breakdowns only exist on the adaptive dataset: `httpRequests1dGroups` has no
 * `clientCountryName` dimension on this account. The adaptive dataset is sampled, so the answer is a
 * request count rather than an exact byte total.
 */
export function buildCountriesQuery(zoneId: string, days: number, now = new Date()): CountriesQuery {
  const since = new Date(now.getTime() - days * 86_400_000)
  return {
    query: `query CfCountries($zoneTag: String!, $since: String!, $until: String!) {
      viewer { zones(filter: {zoneTag: $zoneTag}) {
        httpRequestsAdaptiveGroups(
          limit: 100
          filter: { datetime_geq: $since, datetime_leq: $until }
          orderBy: [count_DESC]
        ) {
          count
          dimensions { clientCountryName }
        }
      } }
    }`,
    variables: { zoneTag: zoneId, since: since.toISOString(), until: now.toISOString() },
  }
}

export function mapCountryGroups(groups: readonly CountryGroup[]): CountrySlice[] {
  return [...groups]
    .map((group) => ({
      code: group.dimensions?.clientCountryName?.trim() ?? '',
      requests: typeof group.count === 'number' ? group.count : 0,
    }))
    .filter((slice) => slice.code.length > 0)
    .sort((left, right) => right.requests - left.requests)
}
