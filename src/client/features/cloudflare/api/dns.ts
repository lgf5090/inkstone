/**
 * The DNS screen's door to `/api/cloudflare/dns`.
 *
 * The screen never builds a URL beyond a domain or a rule id, and both are encoded here so a name a
 * reader typed cannot change which endpoint a call reaches.
 */
import { cfRequest } from './client'

export type DnsRecordType =
  | 'A' | 'AAAA' | 'CNAME' | 'MX' | 'TXT' | 'NS' | 'SRV' | 'CAA' | 'PTR'
  | 'OPENPGPKEY' | 'CERT' | 'DNSKEY' | 'DS' | 'HTTPS' | 'LOC' | 'NAPTR'
  | 'SMIMEA' | 'SSHFP' | 'SVCB' | 'TLSA' | 'URI'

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
  isDemo: boolean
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

export interface ZoneSettings {
  ssl?: string
  always_use_https?: string
  automatic_https_rewrites?: string
  security_level?: string
  cache_level?: string
  browser_cache_ttl?: number
  development_mode?: string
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

export interface DnssecState {
  status: string
  ds: string
  algorithm: number
  keyTag: number
  digestType: number
  digest: string
  modifiedOn: string
}

export interface DnsSettings {
  flattenAllCnames: boolean
  multiProvider: boolean
  nsTtl: number
  zoneMode: string
  secondaryOverrides: boolean
  nameserversType: string
  soa: {
    expire: number
    minTtl: number
    mname: string
    refresh: number
    retry: number
    rname: string
    ttl: number
  }
}

export interface DnsSettingsPatch {
  flatten_all_cnames?: boolean
  multi_provider?: boolean
  secondary_overrides?: boolean
  ns_ttl?: number
  zone_mode?: 'standard' | 'cdn_only' | 'dns_only'
}

export interface RecordBatchInput {
  deletes?: string[]
  posts?: RecordInput[]
  patches?: Array<RecordInput & { id: string }>
}

export interface RecordBatchResult {
  deleted: number
  created: DnsRecord[]
  updated: DnsRecord[]
}

export interface WafManagedRuleset {
  id: string
  name: string
  description: string
  kind: string
  version: string
  lastUpdated: string
}

export interface WafRuleOverride {
  id: string
  action?: string
  enabled?: boolean
  score_threshold?: number
}

export interface WafCategoryOverride {
  category: string
  action?: string
  enabled?: boolean
}

export interface WafManagedOverrides {
  action?: string
  enabled?: boolean
  categories?: WafCategoryOverride[]
  rules?: WafRuleOverride[]
}

export interface WafManagedDeployment {
  id: string
  rulesetId: string
  description: string
  enabled: boolean
  action: string
  overrides: WafManagedOverrides
}

export interface WafManagedResponse {
  available: WafManagedRuleset[]
  deployed: WafManagedDeployment[]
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
  batchRecords: (domain: string, input: RecordBatchInput, hint?: ZoneHint) =>
    cfRequest<RecordBatchResult>(`${domainPath(domain)}/records/batch${zoneQuery(hint)}`, {
      method: 'POST',
      body: input,
      timeoutMs: 90_000,
    }),
  exportRecords: (domain: string, hint?: ZoneHint) =>
    cfRequest<{ content: string }>(`${domainPath(domain)}/records/export${zoneQuery(hint)}`, { timeoutMs: 90_000 }),
  importRecords: (domain: string, content: string, proxied: boolean, hint?: ZoneHint) =>
    cfRequest<{ added: number; parsed: number }>(`${domainPath(domain)}/records/import${zoneQuery(hint)}`, {
      method: 'POST',
      body: { content, proxied },
      timeoutMs: 150_000,
    }),

  getDnssec: (domain: string, hint?: ZoneHint) =>
    cfRequest<{ dnssec: DnssecState }>(`${domainPath(domain)}/dnssec${zoneQuery(hint)}`),
  updateDnssec: (domain: string, status: 'active' | 'disabled', hint?: ZoneHint) =>
    cfRequest<{ dnssec: DnssecState }>(`${domainPath(domain)}/dnssec${zoneQuery(hint)}`, {
      method: 'PATCH',
      body: { status },
    }),
  getDnsSettings: (domain: string, hint?: ZoneHint) =>
    cfRequest<{ settings: DnsSettings }>(`${domainPath(domain)}/dns-settings${zoneQuery(hint)}`),
  updateDnsSettings: (domain: string, patch: DnsSettingsPatch, hint?: ZoneHint) =>
    cfRequest<{ settings: DnsSettings }>(`${domainPath(domain)}/dns-settings${zoneQuery(hint)}`, {
      method: 'PATCH',
      body: patch,
    }),
  getWafManaged: (domain: string, hint?: ZoneHint) =>
    cfRequest<WafManagedResponse>(`${domainPath(domain)}/waf-managed${zoneQuery(hint)}`),
  deployWafManaged: (
    domain: string,
    input: { rulesetId: string; enabled: boolean; description?: string; overrides?: WafManagedOverrides },
    hint?: ZoneHint,
  ) => cfRequest<{ deployed: WafManagedDeployment[] }>(`${domainPath(domain)}/waf-managed${zoneQuery(hint)}`, {
    method: 'PUT',
    body: input,
  }),
  removeWafManaged: (domain: string, rulesetId: string, hint?: ZoneHint) =>
    cfRequest<{ deployed: WafManagedDeployment[] }>(
      `${domainPath(domain)}/waf-managed/${encodeURIComponent(rulesetId)}${zoneQuery(hint)}`,
      { method: 'DELETE' },
    ),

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
  dryRunRule: (domain: string, phase: RulePhase, input: RuleInput, ruleId?: string) =>
    cfRequest<{ valid: true; rules: DnsRule[] }>(`${domainPath(domain)}/rules/${phase}/dry-run`, {
      method: 'POST',
      body: { ...input, ...(ruleId ? { ruleId } : {}) },
    }),
  deleteRule: (domain: string, phase: RulePhase, ruleId: string) =>
    cfRequest<{ deleted: string }>(
      `${domainPath(domain)}/rules/${phase}/${encodeURIComponent(ruleId)}`,
      { method: 'DELETE' },
    ),
}
