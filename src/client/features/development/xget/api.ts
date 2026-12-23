import type {
  XgetAuditPage,
  XgetProbeResult,
  XgetResolveResult,
  XgetSettings,
  XgetSettingsConfig,
  XgetSettingsExport,
  XgetStatsRange,
  XgetStatsSummary,
  XgetTokenTestResult,
} from '@shared/development/xget/types'
import { XGET_TOKEN_MAX_LENGTH, XGET_TOKEN_MIN_LENGTH } from '@shared/development/xget/constants'
import type { MessageKey } from '@shared/locales/en-US'
import { ApiError, request, type RequestOptions } from '../../../lib/api'
import { t } from '../../../lib/i18n'

const BASE = '/api/development/xget'

async function requestData<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const payload = await request<{ ok?: boolean; data?: T } | T>(`${BASE}${path}`, options)
  if (payload !== null && typeof payload === 'object' && !Array.isArray(payload) && 'ok' in payload) {
    const envelope = payload as { ok?: boolean; data?: T }
    if (envelope.ok === false) {
      throw new ApiError(502, 'invalid_response', 'The server rejected the request without an error.')
    }
    return envelope.data as T
  }
  return payload as T
}

const XGET_ERROR_KEYS: Partial<Record<string, MessageKey>> = {
  xget_token_length: 'development.xget.error.token_length',
  xget_token_charset: 'development.xget.error.token_charset',
  xget_path_prefix: 'development.xget.error.path_prefix',
  xget_invalid_origin: 'development.xget.error.invalid_origin',
  xget_unsupported_method: 'development.xget.error.unsupported_method',
  xget_methods_required: 'development.xget.error.methods_required',
  xget_owner_only: 'development.xget.error.owner_only',
  xget_invalid_settings: 'development.xget.error.invalid_settings',
  xget_invalid_days: 'development.xget.error.invalid_days',
  xget_settings_conflict: 'development.xget.error.settings_conflict',
  xget_demo_readonly: 'development.xget.error.demo_readonly',
  xget_rate_limited: 'development.xget.error.rate_limited',
  UNAUTHORIZED: 'development.xget.error.unauthorized',
}

interface XgetErrorDetails {
  min?: number
  max?: number
  origin?: string
  method?: string
}

export function describeXgetError(error: unknown): string {
  if (error instanceof ApiError) {
    const key = XGET_ERROR_KEYS[error.code]
    if (key) {
      const details = (error.details ?? {}) as XgetErrorDetails
      return t(key, {
        min: details.min ?? XGET_TOKEN_MIN_LENGTH,
        max: details.max ?? XGET_TOKEN_MAX_LENGTH,
        origin: details.origin ?? '',
        method: details.method ?? '',
      })
    }
    return error.message
  }
  return error instanceof Error ? error.message : String(error)
}

export const xgetApi = {
  getSettings: () => requestData<XgetSettings>('/settings'),
  saveSettings: (config: Partial<XgetSettingsConfig>, expectedUpdatedAt?: number) =>
    requestData<{ config: XgetSettingsConfig; config_version: number }>('/settings', {
      method: 'PUT',
      body:
        expectedUpdatedAt === undefined
          ? config
          : { ...config, expected_updated_at: expectedUpdatedAt },
    }),
  setToken: (token: string) =>
    requestData<{ has_proxy_token: boolean }>('/settings/token', {
      method: 'PUT',
      body: { token },
    }),
  exportSettings: () => requestData<XgetSettingsExport>('/settings/export'),
  importSettings: (config: Partial<XgetSettingsConfig>, expectedUpdatedAt?: number) =>
    requestData<{ config: XgetSettingsConfig; config_version: number }>('/settings/import', {
      method: 'POST',
      body:
        expectedUpdatedAt === undefined
          ? { version: 1, config }
          : { version: 1, config, expected_updated_at: expectedUpdatedAt },
    }),
  purgeCache: () =>
    requestData<{ cache_generation: number }>('/settings/cache/purge', { method: 'POST' }),
  testTarget: (path: string) =>
    requestData<XgetResolveResult>('/settings/test', {
      method: 'POST',
      body: { path },
    }),
  probeTarget: (path: string) =>
    requestData<XgetProbeResult>('/settings/probe', {
      method: 'POST',
      body: { path },
    }),
  testToken: (token: string) =>
    requestData<XgetTokenTestResult>('/settings/token/test', {
      method: 'POST',
      body: { token },
    }),
  getStats: (days: XgetStatsRange, category: string = 'all') =>
    requestData<XgetStatsSummary>(
      `/stats/summary?days=${encodeURIComponent(String(days))}&category=${encodeURIComponent(category)}`,
    ),
  clearStats: () =>
    requestData<{ cleared: boolean }>('/stats', { method: 'DELETE' }),
  getAudit: (options: { limit?: number; offset?: number; action?: string } = {}) => {
    const params = new URLSearchParams()
    params.set('limit', String(options.limit ?? 20))
    params.set('offset', String(options.offset ?? 0))
    if (options.action) params.set('action', options.action)
    return requestData<XgetAuditPage>(`/settings/audit?${params.toString()}`)
  },
}
