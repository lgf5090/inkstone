import type { XgetSettingsConfig } from './types'

export const XGET_PROXY_PREFIX = '/api/development/xget'

export const XGET_CONFIG_DEFAULTS: XgetSettingsConfig = {
  timeout_seconds: 30,
  total_timeout_seconds: 60,
  max_retries: 3,
  retry_delay_ms: 1000,
  cache_duration: 300,
  allow_anonymous: false,
  rate_limit_per_minute: 600,
  proxy_access_mode: 'members',
  protocol_override_methods: true,
  root_index_enabled: true,
  cache_generation: 0,
  allowed_methods: ['GET', 'HEAD'],
  allowed_origins: ['*'],
  max_path_length: 2048,
}

export const XGET_CONFIG_LIMITS = {
  timeoutSeconds: { min: 1, max: 120 },
  totalTimeoutSeconds: { min: 1, max: 120 },
  maxRetries: { min: 1, max: 10 },
  retryDelayMs: { min: 0, max: 30_000 },
  cacheDuration: { min: 1, max: 86_400 },
  rateLimitPerMinute: { min: 0, max: 3600 },
  maxPathLength: { min: 1, max: 8192 },
  cacheGeneration: { min: 0, max: 1_000_000 },
} as const

export const XGET_KNOWN_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const

// A token is a shared secret checked against a fast hash on every proxy request. Twenty-four
// base64url characters carry 144 bits, so the stored SHA-256 cannot be brute-forced offline.
export const XGET_TOKEN_MIN_LENGTH = 24
export const XGET_TOKEN_MAX_LENGTH = 128
export const XGET_TOKEN_PATTERN = /^[A-Za-z0-9._-]+$/

export const XGET_UPSTREAM_USER_AGENT = 'Wget/1.21.3'
export const XGET_CRATES_USER_AGENT = 'Xget/1.0'

export const XGET_MAX_REQUEST_BODY_BYTES = 64 * 1024 * 1024
export const XGET_MAX_BUFFERED_BODY_BYTES = 8 * 1024 * 1024
export const XGET_MAX_REWRITE_BYTES = 8 * 1024 * 1024

export const XGET_STATS_MAX_DAYS = 3650
export const XGET_HISTORY_LIMIT = 10
