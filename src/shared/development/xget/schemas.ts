import { z } from 'zod'
import { XGET_CONFIG_LIMITS } from './constants'

function boundedInteger(range: { readonly min: number; readonly max: number }) {
  return z.number().int().min(range.min).max(range.max)
}

export const XgetSettingsPatchSchema = z.object({
  timeout_seconds: boundedInteger(XGET_CONFIG_LIMITS.timeoutSeconds).optional(),
  total_timeout_seconds: boundedInteger(XGET_CONFIG_LIMITS.totalTimeoutSeconds).optional(),
  max_retries: boundedInteger(XGET_CONFIG_LIMITS.maxRetries).optional(),
  retry_delay_ms: boundedInteger(XGET_CONFIG_LIMITS.retryDelayMs).optional(),
  cache_duration: boundedInteger(XGET_CONFIG_LIMITS.cacheDuration).optional(),
  allow_anonymous: z.boolean().optional(),
  rate_limit_per_minute: boundedInteger(XGET_CONFIG_LIMITS.rateLimitPerMinute).optional(),
  proxy_access_mode: z.enum(['members', 'strict']).optional(),
  protocol_override_methods: z.boolean().optional(),
  root_index_enabled: z.boolean().optional(),
  cache_generation: boundedInteger(XGET_CONFIG_LIMITS.cacheGeneration).optional(),
  allowed_methods: z.array(z.string()).max(16).optional(),
  allowed_origins: z.array(z.string()).max(64).optional(),
  max_path_length: boundedInteger(XGET_CONFIG_LIMITS.maxPathLength).optional(),
  expected_updated_at: z.number().int().min(0).optional(),
})

export const XgetSettingsImportSchema = z.object({
  version: z.literal(1),
  config: z
    .object({
      timeout_seconds: boundedInteger(XGET_CONFIG_LIMITS.timeoutSeconds),
      total_timeout_seconds: boundedInteger(XGET_CONFIG_LIMITS.totalTimeoutSeconds),
      max_retries: boundedInteger(XGET_CONFIG_LIMITS.maxRetries),
      retry_delay_ms: boundedInteger(XGET_CONFIG_LIMITS.retryDelayMs),
      cache_duration: boundedInteger(XGET_CONFIG_LIMITS.cacheDuration),
      allow_anonymous: z.boolean(),
      rate_limit_per_minute: boundedInteger(XGET_CONFIG_LIMITS.rateLimitPerMinute),
      proxy_access_mode: z.enum(['members', 'strict']),
      protocol_override_methods: z.boolean(),
      root_index_enabled: z.boolean(),
      cache_generation: boundedInteger(XGET_CONFIG_LIMITS.cacheGeneration),
      allowed_methods: z.array(z.string()).max(16),
      allowed_origins: z.array(z.string()).max(64),
      max_path_length: boundedInteger(XGET_CONFIG_LIMITS.maxPathLength),
    })
    .partial(),
  expected_updated_at: z.number().int().min(0).optional(),
})

export const XgetTokenSchema = z.object({
  token: z.string().max(256),
})

export const XgetTokenTestSchema = z.object({
  token: z.string().max(256).optional(),
})

export const XgetTestPathSchema = z.object({
  path: z.string().min(1).max(8192),
})
