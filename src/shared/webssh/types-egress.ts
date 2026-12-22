export type WebsshEgressPhase = 'dns' | 'connect' | 'handshake' | 'auth' | 'proxy' | 'jump'

export type WebsshEgressMode = 'direct' | 'jump' | 'socks5' | 'http-connect'

export const WEBSSH_REGION_HINTS = [
  'wnam',
  'enam',
  'weur',
  'eeur',
  'apac',
  'apac-ne',
  'apac-se',
  'oc',
] as const

export const WEBSSH_REGION_HINTS_NEARBY = ['sam', 'afr', 'me'] as const

export type WebsshRegionHint =
  | typeof WEBSSH_REGION_HINTS[number]
  | typeof WEBSSH_REGION_HINTS_NEARBY[number]

export interface WebsshEgressProxyConfig {
  host: string
  port: number
  auth: 'none' | 'password'
  username: string
  /** Vault credential id; the password itself never reaches the host row. */
  credentialId: string
}

export interface WebsshEgressFallbackConfig {
  /** `null` inherits the account default; `false` disables it for this host. */
  enabled: boolean | null
  /** Empty means auto: jump when configured, otherwise the proxy mode. */
  mode: '' | WebsshEgressMode
}

export interface WebsshEgressConfig {
  /** Empty inherits the account default mode. */
  mode: '' | WebsshEgressMode
  /** Empty inherits the account default region; `auto` asks the resolver to pick. */
  region: '' | 'auto' | WebsshRegionHint
  jumpHostId: string
  proxy: WebsshEgressProxyConfig
  fallback: WebsshEgressFallbackConfig
}

export interface WebsshEgressResolvedRegion {
  region: WebsshRegionHint
  at: number
  failures: number
}

export interface WebsshEgressSettingsView {
  defaultMode: WebsshEgressMode
  defaultRegion: 'auto' | WebsshRegionHint
  regionCandidates: WebsshRegionHint[]
  fallbackEnabled: boolean
  proxyAllowlist: string[]
  /** All four outbound modes are implemented; proxy modes still require an account allowlist entry. */
  relayModesAvailable: true
}

export interface WebsshEgressFailure {
  name: string
  message: string
  phase: WebsshEgressPhase
  address: string
  port: number
  elapsedMs: number
  mode: WebsshEgressMode
  region: string
  /** A proxy or jump hop, when the failed stage belongs to one. */
  via?: string
  /** True when a fresh attempt may succeed; credentials and host-key failures are not retryable. */
  retryable?: boolean
  /** The next region hint the client may try, when automatic failover is allowed. */
  retryRegion?: string
}

export type WebsshEgressTestPhase = 'dns' | 'connect' | 'handshake' | 'auth' | 'shell' | 'forward'

export interface WebsshEgressTestStep {
  phase: WebsshEgressTestPhase
  ok: boolean
  elapsedMs: number
  detail?: string
}

export interface WebsshEgressTestResult {
  region: WebsshRegionHint
  ok: boolean
  steps: WebsshEgressTestStep[]
  failure?: WebsshEgressFailure
  hostKey?: {
    algorithm: string
    fingerprint: string
    trust: 'trusted' | 'first-seen' | 'changed'
  }
}

export interface WebsshEgressTestResponse {
  results: WebsshEgressTestResult[]
}
