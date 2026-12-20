/**
 * `/api/cloudflare/dashboard` — the account's resources, today's usage and a zone's traffic.
 *
 * A count that Cloudflare would not answer is `null`, not zero: "no number" is a fact the screen can
 * show honestly, while a zero is a claim that the account has none. The same rule applies to each
 * usage figure, which is why their queries are issued separately.
 */
import { Hono, type Context } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { loadAccount } from '../../cloudflare/accounts'
import { createSubrequestBudget } from '../../cloudflare/budget'
import {
  cfFetch,
  cfFetchAllDetailed,
  cfGraphQL,
  type CfListOptions,
  type CloudflareAuth,
} from '../../cloudflare/cf-api'
import {
  buildCountriesQuery,
  buildTrafficQuery,
  fetchD1WritesToday,
  fetchKvReadsToday,
  fetchR2Storage,
  fetchWorkersRequestsToday,
  listAccountZones,
  listAccountZonesDetailed,
  loadZoneForAccount,
  mapCountryGroups,
  mapTrafficGroups,
  type CountryGroup,
  type DashboardZone,
  type TrafficDataset,
  type TrafficGroup,
} from '../../cloudflare/dashboard'

export const dashboardRouter = new Hono<AppBindings>()

export type ResourceCountKey = 'domains' | 'workers' | 'pages' | 'dns' | 'r2' | 'kv' | 'd1'
export type UsageKey = 'workers_requests' | 'kv_reads' | 'd1_writes' | 'r2_storage'

export interface ResourceCount {
  key: ResourceCountKey
  count: number | null
}

export interface ResourceUsage {
  key: UsageKey
  value: number | null
  limit: number
  isBytes: boolean
}

export interface ResourceTruncation {
  /** True when the DNS count covers only part of the account's zones (or the zone list was cut short). */
  dns: boolean
  /** Count keys whose listing stopped at the page cap or the subrequest budget. */
  counts: ResourceCountKey[]
}

/**
 * The upstream calls one `/resources` request may spend. Cloudflare Workers on the free plan allow 50
 * subrequests per invocation; stopping at 40 leaves headroom for the OAuth refresh and any listing
 * page the budget still allows, instead of failing the whole read at the 51st call.
 */
const RESOURCE_BUDGET = 40

/** Cloudflare's DNS record count needs one call per zone; past this the count covers the first zones only. */
const MAX_DNS_ZONES = 15

/**
 * The resource panel is the most expensive read in the app (six lists plus five GraphQL queries and
 * one DNS-count call per zone). A short in-isolate LRU cache keeps a reader switching tabs from
 * paying for it twice; the window is deliberately short, because the counts are a glance and not a
 * ledger. The entry cap keeps the module-level Map from growing for the isolate's whole lifetime.
 */
const RESOURCE_CACHE_MS = 30_000
const RESOURCE_CACHE_MAX = 200
const resourceCache = new Map<string, { at: number; body: unknown }>()

function readResourceCache(key: string, now: number): unknown | null {
  const entry = resourceCache.get(key)
  if (!entry) return null
  if (now - entry.at >= RESOURCE_CACHE_MS) {
    resourceCache.delete(key)
    return null
  }
  // Re-insert so the most recently read entry sits at the end of the Map's insertion order.
  resourceCache.delete(key)
  resourceCache.set(key, entry)
  return entry.body
}

function writeResourceCache(key: string, body: unknown, now: number): void {
  resourceCache.delete(key)
  for (const [cachedKey, entry] of resourceCache) {
    if (resourceCache.size < RESOURCE_CACHE_MAX && now - entry.at < RESOURCE_CACHE_MS) break
    resourceCache.delete(cachedKey)
  }
  resourceCache.set(key, { at: now, body })
}

const USAGE_LIMITS: Record<UsageKey, { limit: number; isBytes: boolean }> = {
  workers_requests: { limit: 100_000, isBytes: false },
  kv_reads: { limit: 100_000, isBytes: false },
  d1_writes: { limit: 100_000, isBytes: false },
  r2_storage: { limit: 10 * 1024 * 1024 * 1024, isBytes: true },
}

async function attempt<T>(
  label: string,
  accountName: string,
  task: () => Promise<T>,
): Promise<T | null> {
  try {
    return await task()
  } catch (error) {
    console.warn(
      `[inkstone] Cloudflare ${label} failed for ${accountName}:`,
      error instanceof Error ? error.message : String(error),
    )
    return null
  }
}

async function loadAccountForRequest(c: Context<AppBindings>) {
  const accountId = (c.req.query('accountId') ?? '').trim()
  if (!accountId) throw ApiError.badRequest('accountId is required')
  const loaded = await loadAccount(c.env, c.get('userId'), accountId)
  const cfAccountId = loaded.row.cf_account_id?.trim()
  if (!cfAccountId) {
    throw new ApiError(400, 'cloudflare_not_configured', 'This account has no Cloudflare account id')
  }
  return { ...loaded, cfAccountId }
}

async function listR2Buckets(auth: CloudflareAuth, cfAccountId: string): Promise<unknown[]> {
  const body = await cfFetch<{ result?: unknown[] | { buckets?: unknown[] } }>(
    auth,
    `/accounts/${cfAccountId}/r2/buckets?per_page=100`,
  )
  if (Array.isArray(body.result)) return body.result
  return body.result?.buckets ?? []
}

/** One call per given zone; any failure or budget shortfall leaves the whole count as "no number". */
async function countDnsRecords(
  auth: CloudflareAuth,
  zones: readonly DashboardZone[],
  accountName: string,
): Promise<number | null> {
  const counts = await Promise.all(zones.map(async (zone) => {
    try {
      const body = await cfFetch<{ result_info?: { total_count?: number } }>(
        auth,
        `/zones/${encodeURIComponent(zone.id)}/dns_records?per_page=1`,
      )
      return body.result_info?.total_count ?? 0
    } catch (error) {
      console.warn(
        `[inkstone] DNS record count failed for ${accountName}/${zone.name}:`,
        error instanceof Error ? error.message : String(error),
      )
      return null
    }
  }))
  if (counts.some((count) => count === null)) return null
  return counts.reduce<number>((sum, count) => sum + (count ?? 0), 0)
}

dashboardRouter.get('/resources', async (c) => {
  const cacheKey = `${c.get('userId')}:${(c.req.query('accountId') ?? '').trim()}`
  const cached = readResourceCache(cacheKey, Date.now())
  if (cached) return c.json(cached)
  const { row, auth, cfAccountId } = await loadAccountForRequest(c)
  const now = new Date()
  const budget = createSubrequestBudget(RESOURCE_BUDGET)
  const listOptions: CfListOptions = { budget }

  const [zoneResult, workers, pages, r2, kv, d1] = await Promise.all([
    attempt('zone list', row.name, () => listAccountZonesDetailed(auth, cfAccountId, listOptions)),
    attempt('Worker list', row.name, () => cfFetchAllDetailed<unknown>(auth, `/accounts/${cfAccountId}/workers/scripts`, 50, listOptions)),
    attempt('Pages list', row.name, () => cfFetchAllDetailed<unknown>(auth, `/accounts/${cfAccountId}/pages/projects`, 50, listOptions)),
    attempt('R2 list', row.name, () => {
      if (!budget.take(1)) throw new Error('subrequest budget exhausted')
      return listR2Buckets(auth, cfAccountId)
    }),
    attempt('KV list', row.name, () => cfFetchAllDetailed<unknown>(auth, `/accounts/${cfAccountId}/storage/kv/namespaces`, 50, listOptions)),
    attempt('D1 list', row.name, () => cfFetchAllDetailed<unknown>(auth, `/accounts/${cfAccountId}/d1/database`, 50, listOptions)),
  ])

  // The DNS count runs after the lists: it takes what the budget has left, up to MAX_DNS_ZONES
  // zones. Past that the count covers the first zones only, and the response says so.
  let dnsCount: number | null = null
  let dnsTruncated = false
  if (zoneResult) {
    dnsTruncated = zoneResult.truncated
    if (zoneResult.zones.length === 0) {
      dnsCount = 0
    } else {
      const dnsCap = Math.min(MAX_DNS_ZONES, budget.remaining())
      const countedZones = zoneResult.zones.slice(0, dnsCap)
      if (countedZones.length < zoneResult.zones.length) {
        dnsTruncated = true
        console.warn(
          `[inkstone] DNS record count covers ${countedZones.length} of ${zoneResult.zones.length} zones for ${row.name}`,
        )
      }
      if (countedZones.length > 0 && budget.take(countedZones.length)) {
        dnsCount = await countDnsRecords(auth, countedZones, row.name)
      }
    }
  }

  // The four usage queries reserve their calls up-front; a budget spent by paginated lists leaves
  // the usage numbers empty (null) rather than pushing the request over Cloudflare's subrequest cap.
  const [workersRequests, kvReads, d1Writes, r2Storage] = budget.take(4)
    ? await Promise.all([
      attempt('Workers usage', row.name, () => fetchWorkersRequestsToday(auth, cfAccountId, now)),
      attempt('KV usage', row.name, () => fetchKvReadsToday(auth, cfAccountId, now)),
      attempt('D1 usage', row.name, () => fetchD1WritesToday(auth, cfAccountId, now)),
      attempt('R2 usage', row.name, () => fetchR2Storage(auth, cfAccountId, now)),
    ])
    : [null, null, null, null]
  const values: Record<UsageKey, number | null> = {
    workers_requests: workersRequests,
    kv_reads: kvReads,
    d1_writes: d1Writes,
    r2_storage: r2Storage,
  }

  const counts: ResourceCount[] = [
    { key: 'domains', count: zoneResult ? zoneResult.zones.length : null },
    { key: 'workers', count: workers ? workers.items.length : null },
    { key: 'pages', count: pages ? pages.items.length : null },
    { key: 'dns', count: dnsCount },
    { key: 'r2', count: r2 ? r2.length : null },
    { key: 'kv', count: kv ? kv.items.length : null },
    { key: 'd1', count: d1 ? d1.items.length : null },
  ]
  const truncated: ResourceTruncation = {
    dns: dnsTruncated,
    counts: [
      zoneResult?.truncated ? 'domains' : null,
      workers?.truncated ? 'workers' : null,
      pages?.truncated ? 'pages' : null,
      kv?.truncated ? 'kv' : null,
      d1?.truncated ? 'd1' : null,
    ].filter((key): key is ResourceCountKey => key !== null),
  }
  const usage: ResourceUsage[] = (Object.keys(USAGE_LIMITS) as UsageKey[]).map((key) => ({
    key,
    value: values[key],
    ...USAGE_LIMITS[key],
  }))
  const body = { accountId: row.id, counts, usage, truncated }
  writeResourceCache(cacheKey, body, Date.now())
  return c.json(body)
})

dashboardRouter.get('/zones', async (c) => {
  const { auth, cfAccountId } = await loadAccountForRequest(c)
  return c.json({ zones: await listAccountZones(auth, cfAccountId) })
})

dashboardRouter.get('/traffic', async (c) => {
  const { row, auth, cfAccountId } = await loadAccountForRequest(c)
  const zoneId = (c.req.query('zoneId') ?? '').trim()
  if (!zoneId) throw ApiError.badRequest('zoneId is required')
  const daysRaw = c.req.query('days')
  const days = Number(daysRaw ?? 14)
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    throw ApiError.badRequest('days must be a whole number between 1 and 90')
  }

  const zone = await loadZoneForAccount(auth, cfAccountId, zoneId)
  const query = buildTrafficQuery(zone.id, days, new Date())
  const data = await cfGraphQL<{
    viewer?: { zones?: Array<Partial<Record<TrafficDataset, TrafficGroup[]>>> }
  }>(auth, query.query, query.variables)
  const points = mapTrafficGroups(
    query.granularity,
    data.viewer?.zones?.[0]?.[query.dataset] ?? [],
  )
  return c.json({
    zoneId: zone.id,
    zoneName: zone.name,
    accountId: row.id,
    granularity: query.granularity,
    labels: points.labels,
    series: points.series,
  })
})

dashboardRouter.get('/countries', async (c) => {
  const { row, auth, cfAccountId } = await loadAccountForRequest(c)
  const zoneId = (c.req.query('zoneId') ?? '').trim()
  if (!zoneId) throw ApiError.badRequest('zoneId is required')
  const days = Number(c.req.query('days') ?? 7)
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    throw ApiError.badRequest('days must be a whole number between 1 and 90')
  }
  const zone = await loadZoneForAccount(auth, cfAccountId, zoneId)
  const query = buildCountriesQuery(zone.id, days, new Date())
  const data = await cfGraphQL<{ viewer?: { zones?: Array<{ httpRequestsAdaptiveGroups?: CountryGroup[] }> } }>(
    auth,
    query.query,
    query.variables,
  )
  const countries = mapCountryGroups(data.viewer?.zones?.[0]?.httpRequestsAdaptiveGroups ?? [])
  return c.json({
    zoneId: zone.id,
    zoneName: zone.name,
    accountId: row.id,
    days,
    countries,
    total: countries.reduce((sum, slice) => sum + slice.requests, 0),
  })
})
