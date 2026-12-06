/**
 * Security and diagnostic reads: URL Scanner v2, Request Tracer, Registrar, Security Center and
 * Adaptive Analytics.
 *
 * Every converter keeps the fields the screens draw and drops unknown payloads. Nothing here buys,
 * transfers, registers or deletes a domain: Registrar writes are limited to auto-renew and lock.
 */
import type { CloudflareAuth } from './cf-api'
import { cfFetch, cfGraphQL } from './cf-api'
import { ApiError } from '../lib/errors'

function textOf(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

export interface UrlScanSummary {
  uuid: string
  url: string
  time: string
  visibility: string
  malicious: boolean
  requests: number
  countries: number
  ips: number
  resultUrl: string
}

export function toUrlScanSummary(value: unknown): UrlScanSummary | null {
  const row = asRecord(value)
  const task = asRecord(row.task)
  const page = asRecord(row.page)
  const stats = asRecord(row.stats)
  const verdicts = asRecord(row.verdicts)
  const uuid = textOf(task.uuid)
  if (!uuid) return null
  return {
    uuid,
    url: textOf(task.url) || textOf(page.url),
    time: textOf(task.time),
    visibility: textOf(task.visibility),
    malicious: verdicts.malicious === true,
    requests: typeof stats.requests === 'number' ? stats.requests : 0,
    countries: typeof stats.uniqCountries === 'number' ? stats.uniqCountries : 0,
    ips: typeof stats.uniqIPs === 'number' ? stats.uniqIPs : 0,
    resultUrl: textOf(row.result),
  }
}

export async function listUrlScans(
  auth: CloudflareAuth,
  accountId: string,
  query: string,
): Promise<UrlScanSummary[]> {
  const params = new URLSearchParams({ size: '20' })
  if (query.trim()) params.set('q', query.trim().slice(0, 512))
  const body = await cfFetch<{ result?: { results?: unknown[] } }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/urlscanner/v2/search?${params.toString()}`,
  )
  return asArray(asRecord(body.result).results)
    .map(toUrlScanSummary)
    .filter((row): row is UrlScanSummary => row !== null)
}

export interface CreatedUrlScan {
  uuid: string
  url: string
  resultUrl: string
  message: string
}

export async function createUrlScan(
  auth: CloudflareAuth,
  accountId: string,
  url: string,
): Promise<CreatedUrlScan> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/urlscanner/v2/scan`,
    { method: 'POST', body: { url, visibility: 'Unlisted' } },
  )
  const row = asRecord(body.result)
  const uuid = textOf(row.uuid)
  if (!uuid) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare started a scan without answering with its id')
  return {
    uuid,
    url: textOf(row.url) || url,
    resultUrl: textOf(row.result),
    message: textOf(row.message),
  }
}

export interface UrlScanResult {
  uuid: string
  url: string
  status: string
  malicious: boolean
  requests: number
  countries: number
  ips: number
  dataLength: number
  consoleLines: string[]
  resourceUrls: string[]
}

export async function getUrlScan(
  auth: CloudflareAuth,
  accountId: string,
  scanId: string,
): Promise<UrlScanResult> {
  if (!/^[A-Za-z0-9-]{1,64}$/.test(scanId)) throw ApiError.badRequest('Invalid scan id')
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/urlscanner/v2/result/${encodeURIComponent(scanId)}`,
  )
  const row = asRecord(body.result)
  const task = asRecord(row.task)
  const stats = asRecord(row.stats)
  const verdicts = asRecord(row.verdicts)
  const data = asRecord(row.data)
  return {
    uuid: textOf(task.uuid) || scanId,
    url: textOf(task.url),
    status: textOf(task.status),
    malicious: verdicts.malicious === true,
    requests: typeof stats.requests === 'number' ? stats.requests : 0,
    countries: typeof stats.uniqCountries === 'number' ? stats.uniqCountries : 0,
    ips: typeof stats.uniqIPs === 'number' ? stats.uniqIPs : 0,
    dataLength: typeof stats.dataLength === 'number' ? stats.dataLength : 0,
    consoleLines: asArray(data.console).map((entry) => {
      const line = asRecord(entry)
      return [textOf(line.type), textOf(line.text)].filter(Boolean).join(': ')
    }).filter(Boolean),
    resourceUrls: asArray(data.requests).map((entry) => textOf(asRecord(entry).url)).filter(Boolean).slice(0, 100),
  }
}

export interface TraceStep {
  name: string
  type: string
  action: string
  description: string
  expression: string
  matched: boolean
  depth: number
}

/** Flattens the nested trace tree so the screen can draw it as an ordered list. */
export function flattenTrace(value: unknown, depth = 0): TraceStep[] {
  const steps: TraceStep[] = []
  for (const entry of asArray(value)) {
    const row = asRecord(entry)
    steps.push({
      name: textOf(row.step_name) || textOf(row.name) || textOf(row.kind),
      type: textOf(row.type),
      action: textOf(row.action),
      description: textOf(row.description),
      expression: textOf(row.expression),
      matched: row.matched !== false,
      depth: Math.min(depth, 6),
    })
    if (row.trace) steps.push(...flattenTrace(row.trace, depth + 1))
  }
  return steps
}

export interface RequestTrace {
  statusCode: number | null
  steps: TraceStep[]
}

export async function createRequestTrace(
  auth: CloudflareAuth,
  accountId: string,
  input: { url: string; method: string },
): Promise<RequestTrace> {
  const url = input.url.trim()
  if (!/^https?:\/\//i.test(url) || url.length > 2048) throw ApiError.badRequest('A trace URL must start with http:// or https://')
  const method = input.method.trim().toUpperCase()
  if (!/^[A-Z]{3,10}$/.test(method)) throw ApiError.badRequest('Invalid trace method')
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/request-tracer/trace`,
    { method: 'POST', body: { url, method } },
  )
  const row = asRecord(body.result)
  return {
    statusCode: typeof row.status_code === 'number' ? row.status_code : null,
    steps: flattenTrace(row.trace),
  }
}

export interface RegistrarDomain {
  name: string
  currentRegistrar: string
  expiresAt: string
  locked: boolean
  available: boolean
  canRegister: boolean
  supportedTld: boolean
  registryStatuses: string
}

export function toRegistrarDomain(value: unknown): RegistrarDomain | null {
  const row = asRecord(value)
  const name = textOf(row.id) || textOf(row.name)
  if (!name) return null
  return {
    name,
    currentRegistrar: textOf(row.current_registrar),
    expiresAt: textOf(row.expires_at),
    locked: row.locked === true,
    available: row.available === true,
    canRegister: row.can_register === true,
    supportedTld: row.supported_tld === true,
    registryStatuses: textOf(row.registry_statuses),
  }
}

export async function listRegistrarDomains(
  auth: CloudflareAuth,
  accountId: string,
): Promise<RegistrarDomain[]> {
  const body = await cfFetch<{ result?: unknown[] }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/registrar/domains?per_page=50`,
  )
  return asArray(body.result).map(toRegistrarDomain).filter((row): row is RegistrarDomain => row !== null)
}

export async function updateRegistrarDomain(
  auth: CloudflareAuth,
  accountId: string,
  domain: string,
  input: { autoRenew?: boolean; locked?: boolean },
): Promise<void> {
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(domain)) throw ApiError.badRequest('Invalid domain name')
  const body: Record<string, boolean> = {}
  if (input.autoRenew !== undefined) body.auto_renew = input.autoRenew
  if (input.locked !== undefined) body.locked = input.locked
  if (Object.keys(body).length === 0) throw ApiError.badRequest('No registrar fields were supplied')
  await cfFetch(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/registrar/domains/${encodeURIComponent(domain)}`,
    { method: 'PUT', body },
  )
}

export interface SecurityInsight {
  id: string
  subject: string
  severity: string
  status: string
  issueClass: string
  since: string
  timestamp: string
  resolveLink: string
  dismissed: boolean
}

export function toSecurityInsight(value: unknown): SecurityInsight | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return {
    id,
    subject: textOf(row.subject),
    severity: textOf(row.severity),
    status: textOf(row.status),
    issueClass: textOf(row.issue_class),
    since: textOf(row.since),
    timestamp: textOf(row.timestamp),
    resolveLink: textOf(row.resolve_link),
    dismissed: row.dismissed === true,
  }
}

export async function listSecurityInsights(
  auth: CloudflareAuth,
  accountId: string,
): Promise<SecurityInsight[]> {
  const body = await cfFetch<{ result?: unknown[] | { issues?: unknown[] } }>(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/security-center/insights?per_page=50&dismissed=false`,
  )
  const result = body.result
  const issues = Array.isArray(result) ? result : asArray(asRecord(result).issues)
  return issues.map(toSecurityInsight).filter((row): row is SecurityInsight => row !== null)
}

export async function dismissSecurityInsight(
  auth: CloudflareAuth,
  accountId: string,
  issueId: string,
): Promise<void> {
  if (!/^[A-Za-z0-9_-]{1,128}$/.test(issueId)) throw ApiError.badRequest('Invalid insight id')
  await cfFetch(
    auth,
    `/accounts/${encodeURIComponent(accountId)}/security-center/insights/${encodeURIComponent(issueId)}/dismiss`,
    { method: 'PUT', body: { dismiss: true } },
  )
}

export interface ManagedHeader {
  id: string
  enabled: boolean
  hasConflict: boolean
  conflictsWith: string[]
}

export interface ManagedHeaders {
  request: ManagedHeader[]
  response: ManagedHeader[]
}

function toManagedHeader(value: unknown): ManagedHeader | null {
  const row = asRecord(value)
  const id = textOf(row.id)
  if (!id) return null
  return {
    id,
    enabled: row.enabled === true,
    hasConflict: row.has_conflict === true,
    conflictsWith: asArray(row.conflicts_with).filter((item): item is string => typeof item === 'string'),
  }
}

export function toManagedHeaders(value: unknown): ManagedHeaders {
  const row = asRecord(value)
  return {
    request: asArray(row.managed_request_headers).map(toManagedHeader).filter((item): item is ManagedHeader => item !== null),
    response: asArray(row.managed_response_headers).map(toManagedHeader).filter((item): item is ManagedHeader => item !== null),
  }
}

export async function readManagedHeaders(auth: CloudflareAuth, zoneId: string): Promise<ManagedHeaders> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/zones/${encodeURIComponent(zoneId)}/managed_headers`,
  )
  return toManagedHeaders(body.result)
}

export async function updateManagedHeaders(
  auth: CloudflareAuth,
  zoneId: string,
  input: { request?: Array<{ id: string; enabled: boolean }>; response?: Array<{ id: string; enabled: boolean }> },
): Promise<ManagedHeaders> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/zones/${encodeURIComponent(zoneId)}/managed_headers`,
    {
      method: 'PATCH',
      body: {
        ...(input.request ? { managed_request_headers: input.request } : {}),
        ...(input.response ? { managed_response_headers: input.response } : {}),
      },
    },
  )
  return toManagedHeaders(body.result)
}

export interface BotManagementSettings {
  fightMode: boolean
  enableJs: boolean
  crawlerProtection: string
  contentBotsProtection: string
  optimizeWordpress: boolean
  usingLatestModel: boolean
}

export function toBotManagement(value: unknown): BotManagementSettings {
  const row = asRecord(value)
  return {
    fightMode: row.fight_mode === true,
    enableJs: row.enable_js === true,
    crawlerProtection: textOf(row.crawler_protection),
    contentBotsProtection: textOf(row.content_bots_protection),
    optimizeWordpress: row.optimize_wordpress === true,
    usingLatestModel: row.using_latest_model === true,
  }
}

export async function readBotManagement(auth: CloudflareAuth, zoneId: string): Promise<BotManagementSettings> {
  const body = await cfFetch<{ result?: unknown }>(
    auth,
    `/zones/${encodeURIComponent(zoneId)}/bot_management`,
  )
  return toBotManagement(body.result)
}

export async function updateBotManagement(
  auth: CloudflareAuth,
  zoneId: string,
  input: { fightMode?: boolean; enableJs?: boolean; crawlerProtection?: 'enabled' | 'disabled' },
): Promise<BotManagementSettings> {
  const body: Record<string, unknown> = {}
  if (input.fightMode !== undefined) body.fight_mode = input.fightMode
  if (input.enableJs !== undefined) body.enable_js = input.enableJs
  if (input.crawlerProtection !== undefined) body.crawler_protection = input.crawlerProtection
  if (Object.keys(body).length === 0) throw ApiError.badRequest('No bot-management fields were supplied')
  const answer = await cfFetch<{ result?: unknown }>(
    auth,
    `/zones/${encodeURIComponent(zoneId)}/bot_management`,
    { method: 'PUT', body },
  )
  return toBotManagement(answer.result)
}

export interface AnalyticsRow {
  label: string
  requests: number
}

const ANALYTICS_DIMENSIONS: Readonly<Record<string, string>> = {
  host: 'clientRequestHost',
  path: 'clientRequestPath',
  status: 'edgeResponseStatus',
  country: 'clientCountryName',
}

/**
 * One adaptive-analytics drill-down: a chosen dimension, ordered by request count.
 * The dimension is a closed key, never interpolated raw into the GraphQL document.
 */
export async function queryAdaptiveAnalytics(
  auth: CloudflareAuth,
  zoneId: string,
  dimension: string,
  hours: number,
): Promise<AnalyticsRow[]> {
  const field = ANALYTICS_DIMENSIONS[dimension]
  if (!field) throw ApiError.badRequest(`dimension must be one of ${Object.keys(ANALYTICS_DIMENSIONS).join(', ')}`)
  const since = new Date(Date.now() - Math.min(Math.max(hours, 1), 24 * 7) * 60 * 60 * 1000).toISOString()
  const query = `query Drilldown($zoneTag: String!, $since: Time!, $limit: Int!) {
    viewer {
      zones(filter: { zoneTag: $zoneTag }) {
        httpRequestsAdaptiveGroups(limit: $limit, filter: { datetime_geq: $since }, orderBy: [count_DESC]) {
          count
          dimensions { ${field} }
        }
      }
    }
  }`
  const data = await cfGraphQL<{
    viewer?: { zones?: Array<{ httpRequestsAdaptiveGroups?: Array<{ count?: number; dimensions?: Record<string, unknown> }> }> }
  }>(auth, query, { zoneTag: zoneId, since, limit: 20 })
  return asArray(data.viewer?.zones?.[0]?.httpRequestsAdaptiveGroups)
    .map((row) => {
      const entry = asRecord(row)
      const dimensions = asRecord(entry.dimensions)
      return {
        label: String(dimensions[field] ?? ''),
        requests: typeof entry.count === 'number' ? entry.count : 0,
      }
    })
    .filter((row) => row.label.length > 0)
    .sort((left, right) => right.requests - left.requests)
}
