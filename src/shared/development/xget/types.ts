export type XgetCategory = 'code' | 'package' | 'linux' | 'misc' | 'ai' | 'registry'

export const XGET_CATEGORIES: readonly XgetCategory[] = [
  'code',
  'package',
  'linux',
  'misc',
  'ai',
  'registry',
]

export interface XgetSecurityOverrides {
  ALLOWED_METHODS?: string[]
  ALLOWED_ORIGINS?: string[]
  MAX_PATH_LENGTH?: number
}

export type XgetProxyAccessMode = 'members' | 'strict'

export interface XgetConfigOverrides {
  TIMEOUT_SECONDS?: number
  TOTAL_TIMEOUT_SECONDS?: number
  MAX_RETRIES?: number
  RETRY_DELAY_MS?: number
  CACHE_DURATION?: number
  ALLOW_ANONYMOUS?: boolean
  RATE_LIMIT_PER_MINUTE?: number
  PROXY_ACCESS_MODE?: XgetProxyAccessMode
  PROTOCOL_OVERRIDE_METHODS?: boolean
  ROOT_INDEX_ENABLED?: boolean
  CACHE_GENERATION?: number
  SECURITY?: XgetSecurityOverrides
}

export interface XgetSettingsConfig {
  timeout_seconds: number
  total_timeout_seconds: number
  max_retries: number
  retry_delay_ms: number
  cache_duration: number
  allow_anonymous: boolean
  rate_limit_per_minute: number
  proxy_access_mode: XgetProxyAccessMode
  protocol_override_methods: boolean
  root_index_enabled: boolean
  cache_generation: number
  allowed_methods: string[]
  allowed_origins: string[]
  max_path_length: number
}

export interface XgetSettings {
  proxy_base_url: string
  platform_count: number
  has_proxy_token: boolean
  can_manage: boolean
  /** Present only in the display-only demo backend. */
  read_only?: boolean
  config_version?: number
  config: XgetSettingsConfig
}

export interface XgetSettingsImport {
  version: 1
  config: Partial<XgetSettingsConfig>
  expected_updated_at?: number
}

export interface XgetSettingsExport {
  version: 1
  exported_at: string
  config: XgetSettingsConfig
}

export interface XgetResolveResult {
  platform: string
  target_url: string
}

export interface XgetStatsPlatform {
  platform: string
  count: number
  ok: number
  pct: number
}

export interface XgetStatsTrendPoint {
  day: string
  count: number
  ok: number
}

export type XgetStatsCategoryTrend = Record<XgetCategory, number> & { day: string }

export type XgetCacheStatus = 'HIT' | 'MISS' | 'BYPASS'

export interface XgetStatsCache {
  hits: number
  misses: number
  bypasses: number
  hitRate: number
}

export interface XgetStatsSummary {
  total: number
  ok: number
  okRate: number
  today: number
  platformCount: number
  platforms: XgetStatsPlatform[]
  trend: XgetStatsTrendPoint[]
  trendByCategory: XgetStatsCategoryTrend[]
  cache: XgetStatsCache
}

export type XgetStatsRange = 7 | 30 | 'all'

export interface XgetAuditEntry {
  id: number
  at: number
  actor: string
  action: string
  detail: string
}

export interface XgetAuditPage {
  entries: XgetAuditEntry[]
  total: number
}

export interface XgetTokenTestResult {
  token_configured: boolean
  token_matched: boolean
  gate_accepted: boolean
  probe: { ok: boolean; status: number; latency_ms: number } | null
}

export interface XgetProbeResult {
  platform: string
  target_url: string
  ok: boolean
  status: number
  latency_ms: number
  cache: string | null
}
