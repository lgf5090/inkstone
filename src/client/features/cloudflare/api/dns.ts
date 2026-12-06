/**
 * The DNS screen's door to `/api/cloudflare/dns`.
 *
 * The screen never builds a URL beyond a domain or a rule id, and both are encoded here so a name a
 * reader typed cannot change which endpoint a call reaches.
 */
import { cfRequest } from './client'

export type DnsRecordType = 'A' | 'AAAA' | 'CNAME' | 'MX' | 'TXT' | 'NS' | 'SRV' | 'CAA' | 'PTR'

export interface DnsZone {
  id: string
  name: string
  status: string
  paused: boolean
  name_servers: string[]
  original_name_servers: string[]
  created_on: string
  modified_on: string
  cfAccountId: string
  accountName: string
}

export interface DnsAccountOption {
  id: string
  name: string
  canCreateZone: boolean
}

export interface DnsDomainsResponse {
  domains: DnsZone[]
  accounts: DnsAccountOption[]
}

export interface DnsRecord {
  id: string
  type: string
  name: string
  content: string
  ttl: number
  proxied: boolean
  priority?: number
  weight?: number
  port?: number
}

export interface RecordInput {
  type: DnsRecordType
  name: string
  content: string
  ttl: number
  proxied: boolean
  priority?: number
  weight?: number
  port?: number
}

export interface ZoneMinify {
  js?: boolean
  css?: boolean
  html?: boolean
}

export interface ZoneSettings {
  ssl?: string
  always_use_https?: string
  automatic_https_rewrites?: string
  security_level?: string
  cache_level?: string
  browser_cache_ttl?: number
  development_mode?: string
  minify?: ZoneMinify
  brotli?: string
  zero_rtt?: string
  tls_1_3?: string
  min_tls_version?: string
  http2?: string
  http3?: string
  websockets?: string
  ipv6?: string
  always_online?: string
  early_hints?: string
  opportunistic_encryption?: string
}

export interface UpdateSettingsResult {
  updated: string[]
  failed: string[]
}

export interface DomainResult {
  name: string
  success: boolean
  zone_id?: string
  name_servers?: string[]
  error?: string
}

export interface DomainBatchResult {
  total: number
  succeeded: number
  failed: number
  results: DomainResult[]
}

export interface CreateDomainsInput {
  names: string[]
  account_id: string
  type: 'full' | 'partial'
}

export interface PurgeCacheInput {
  purge_everything?: boolean
  files?: string[]
  prefixes?: string[]
  hosts?: string[]
  tags?: string[]
}

export type RulePhase =
  | 'origin'
  | 'redirect'
  | 'single_redirect'
  | 'transform'
  | 'request_headers'
  | 'response_headers'
  | 'cache_settings'
  | 'config'
  | 'compression'
  | 'custom_errors'
  | 'firewall'
  | 'rate_limit'

export interface DnsRule {
  id?: string
  description?: string
  expression: string
  action: string
  action_parameters?: Record<string, unknown>
  ratelimit?: Record<string, unknown>
  enabled?: boolean
  [key: string]: unknown
}

export interface RuleInput {
  description?: string
  expression: string
  action: string
  action_parameters?: Record<string, unknown>
  ratelimit?: Record<string, unknown>
  enabled: boolean
}

export interface RulesResponse {
  rules: DnsRule[]
}

function domainPath(domain: string): string {
  return `/dns/domains/${encodeURIComponent(domain)}`
}

/** What the screen already knows about the zone it has open, so the server need not list every zone. */
export interface ZoneHint {
  accountId?: string | null
  zoneId?: string | null
}

function zoneQuery(hint?: ZoneHint): string {
  const params = new URLSearchParams()
  if (hint?.accountId) params.set('accountId', hint.accountId)
  if (hint?.zoneId) params.set('zoneId', hint.zoneId)
  const text = params.toString()
  return text ? `?${text}` : ''
}

export const dnsApi = {
  listDomains: () => cfRequest<DnsDomainsResponse>('/dns/domains'),
  createDomains: (input: CreateDomainsInput) =>
    cfRequest<DomainBatchResult>('/dns/domains', { method: 'POST', body: input }),
  deleteDomains: (domains: string[]) =>
    cfRequest<DomainBatchResult>('/dns/domains', { method: 'DELETE', body: { domains } }),

  listRecords: (domain: string, hint?: ZoneHint) =>
    cfRequest<{ records: DnsRecord[]; truncated: boolean }>(`${domainPath(domain)}/records${zoneQuery(hint)}`),
  createRecord: (domain: string, input: RecordInput, hint?: ZoneHint) =>
    cfRequest<DnsRecord>(`${domainPath(domain)}/records${zoneQuery(hint)}`, { method: 'POST', body: input }),
  updateRecord: (domain: string, recordId: string, input: RecordInput, hint?: ZoneHint) =>
    cfRequest<DnsRecord>(`${domainPath(domain)}/records/${encodeURIComponent(recordId)}${zoneQuery(hint)}`, {
      method: 'PUT',
      body: input,
    }),
  deleteRecord: (domain: string, recordId: string, hint?: ZoneHint) =>
    cfRequest<{ id: string }>(`${domainPath(domain)}/records/${encodeURIComponent(recordId)}${zoneQuery(hint)}`, {
      method: 'DELETE',
    }),
  updateProxy: (domain: string, recordId: string, proxied: boolean, hint?: ZoneHint) =>
    cfRequest<{ success: true }>(`${domainPath(domain)}/proxy${zoneQuery(hint)}`, {
      method: 'PATCH',
      body: { record_id: recordId, proxied },
    }),

  getSettings: (domain: string) => cfRequest<ZoneSettings>(`${domainPath(domain)}/settings`),
  updateSettings: (domain: string, settings: ZoneSettings) =>
    cfRequest<UpdateSettingsResult>(`${domainPath(domain)}/settings`, {
      method: 'PATCH',
      body: settings,
    }),
  purgeCache: (domain: string, input: PurgeCacheInput) =>
    cfRequest<{ id: string }>(`${domainPath(domain)}/purge-cache`, { method: 'POST', body: input }),
  updateStatus: (domain: string, paused: boolean) =>
    cfRequest<{ success: true }>(`${domainPath(domain)}/status`, {
      method: 'PATCH',
      body: { paused },
    }),

  listRules: (domain: string, phase: RulePhase) =>
    cfRequest<RulesResponse>(`${domainPath(domain)}/rules/${phase}`),
  createRule: (domain: string, phase: RulePhase, input: RuleInput) =>
    cfRequest<RulesResponse>(`${domainPath(domain)}/rules/${phase}`, { method: 'POST', body: input }),
  updateRule: (domain: string, phase: RulePhase, ruleId: string, input: RuleInput) =>
    cfRequest<RulesResponse>(`${domainPath(domain)}/rules/${phase}/${encodeURIComponent(ruleId)}`, {
      method: 'PUT',
      body: input,
    }),
  deleteRule: (domain: string, phase: RulePhase, ruleId: string) =>
    cfRequest<{ deleted: string }>(
      `${domainPath(domain)}/rules/${phase}/${encodeURIComponent(ruleId)}`,
      { method: 'DELETE' },
    ),
}
