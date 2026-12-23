/** Cert hub shared constants, error messages, API wrappers, and route view helpers. */
import { ApiError, request } from '../../../lib/api'
import { t, translateApiError } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import type { CerthubCa, CerthubDnsProviderView, CerthubKeyAlgorithm, CerthubOrderStatus, CerthubOrderView } from '../../../../shared/development/certhub/types'
export const BASE = '/api/development/certhub'

export const CA_OPTIONS: Array<{ value: CerthubCa; label: string; disabled?: boolean }> = [
  { value: 'lets-encrypt', label: "Let's Encrypt" },
  { value: 'google-trust', label: 'Google Trust' },
  { value: 'zerossl', label: 'ZeroSSL' },
  { value: 'sslcom', label: 'SSL.com' },
]

export function caOptions(enabledCas?: readonly CerthubCa[]): Array<{ value: CerthubCa; label: string }> {
  const enabled = enabledCas && enabledCas.length > 0 ? new Set(enabledCas) : null
  return CA_OPTIONS
    .filter((option) => !option.disabled && (!enabled || enabled.has(option.value)))
    .map(({ value, label }) => ({ value, label }))
}

export function caLabel(ca: string): string {
  return CA_OPTIONS.find((option) => option.value === ca)?.label ?? ca
}

export function keyAlgorithmLabel(algorithm: string): string {
  return ALGORITHM_OPTIONS.find((option) => option.value === algorithm)?.label ?? algorithm
}

export const ALGORITHM_OPTIONS: Array<{ value: CerthubKeyAlgorithm; label: string }> = [
  { value: 'eccp256', label: 'ECC P-256' },
  { value: 'eccp384', label: 'ECC P-384' },
  { value: 'rsa2048', label: 'RSA 2048' },
]

export const STATUS_TONES: Record<string, 'neutral' | 'accent' | 'success' | 'warning' | 'danger'> = {
  queued: 'neutral',
  creating_order: 'accent',
  awaiting_dns: 'warning',
  awaiting_http: 'warning',
  validating: 'accent',
  ready: 'accent',
  finalizing: 'accent',
  issued: 'success',
  failed: 'danger',
  revoking: 'warning',
  revoked: 'danger',
  expired: 'danger',
  canceled: 'neutral',
  pending: 'neutral',
  prepared: 'warning',
  valid: 'success',
  invalid: 'danger',
}

export const PROVIDER_BINDABLE_STATUSES = ['queued', 'creating_order', 'awaiting_dns', 'awaiting_http', 'validating']

export function providerName(providers: CerthubDnsProviderView[], id: string): string {
  if (!id) return t('development.certhub.apply.provider_none')
  return providers.find((provider) => provider.id === id)?.label ?? id
}

export function statusKey(status: string): string {
  return `development.certhub.status.${status}`
}

export function toastError(error: unknown): void {
  let title = t('development.certhub.error.generic')
  if (error instanceof ApiError) {
    const key = `development.certhub.error.${error.code}`
    const translated = t(key as never)
    title = translated !== key ? translated : translateApiError(error.code, error.message)
  } else {
    console.warn('[certhub] request failed:', error instanceof Error ? error.name : 'unknown')
  }
  useUi.getState().toast({ title, tone: 'danger' })
}

export async function toastResponseError(response: Response): Promise<void> {
  let code = 'unknown'
  let message = `HTTP ${response.status}`
  try {
    const body = await response.json() as { error?: { code?: unknown; message?: unknown } } | null
    if (typeof body?.error?.code === 'string') code = body.error.code
    if (typeof body?.error?.message === 'string') message = body.error.message
  } catch (reason) {
    console.warn('[certhub] error response was not JSON:', reason instanceof Error ? reason.name : 'unknown')
  }
  useUi.getState().toast({ title: translateApiError(code, message), tone: 'danger' })
}

/**
 * An order action answers with a code the reader can act on. A missing provider is not a generic
 * failure — it names the one step left — so it gets its own sentence instead of the route's English.
 */
export function toastActionError(error: unknown): void {
  if (error instanceof ApiError && error.code === 'dns_provider_missing') {
    useUi.getState().toast({ title: t('development.certhub.error.dns_provider_missing'), tone: 'danger' })
    return
  }
  toastError(error)
}

/**
 * Turns a DNS provider refusal into the category the reader can act on, plus the upstream HTTP
 * status and Cloudflare error code. A bare "502" told nobody which of token, zone or network failed.
 */
export function toastDnsFailure(error: unknown): void {
  // A credential refusal answers 422 now; a 401 on this page can only mean the platform session,
  // which needs its own sentence rather than "the Cloudflare token is invalid".
  if (error instanceof ApiError && error.status === 401) {
    useUi.getState().toast({ title: t('development.certhub.error.session_expired'), tone: 'danger' })
    return
  }
  if (error instanceof ApiError && error.code.startsWith('dns_')) {
    const details = error.details as { upstreamStatus?: number; upstreamCodes?: number[] } | undefined
    const suffix = details?.upstreamStatus
      ? ` · HTTP ${details.upstreamStatus}${details.upstreamCodes?.length ? ` / ${details.upstreamCodes.join(',')}` : ''}`
      : ''
    useUi.getState().toast({ title: `${t(`development.certhub.error.${error.code}` as never)}${suffix}`, tone: 'danger' })
    return
  }
  toastError(error)
}

/**
 * Reports an action's real outcome, not merely that the request answered 200.
 *
 * `advance` persists a permanent DNS refusal as `status: failed` and still answers 200 (the action
 * itself ran); a success toast on that row would say the opposite of what the order now holds.
 */
export type CerthubActionResult =
  | { order: CerthubOrderView; retryAfterMs?: number }
  | { deleted: true; orderId: string }

export function notifyActionResult(result: CerthubActionResult): void {
  if ('deleted' in result) {
    useUi.getState().toast({ title: t('development.certhub.cert.action_done'), tone: 'success' })
    return
  }
  if (result.order.status === 'failed') {
    useUi.getState().toast({
      title: result.order.failureMessage || t('development.certhub.failure.title'),
      tone: 'danger',
    })
    return
  }
  if (result.retryAfterMs && result.retryAfterMs > 0) {
    useUi.getState().toast({ title: t('development.certhub.detail.pending_refresh'), tone: 'warning' })
    return
  }
  useUi.getState().toast({ title: t('development.certhub.cert.action_done'), tone: 'success' })
}

export async function api<T>(path: string, options: Parameters<typeof request>[1] = {}): Promise<T> {
  const response = await request<{ ok: true; data: T }>(`${BASE}${path}`, options)
  return response.data
}

export type ModuleView = 'overview' | 'certificates' | 'detail' | 'apply' | 'accounts' | 'dns' | 'settings' | 'api' | 'admin' | 'notFound'

export function viewForPath(pathname: string): { view: ModuleView; id: string } {
  const rest = pathname.replace(/^\/development\/certhub/, '')
  if (!rest || rest === '/') return { view: 'overview', id: '' }
  if (rest.startsWith('/certificates/')) {
    let id = ''
    try {
      id = decodeURIComponent(rest.slice('/certificates/'.length)).trim()
    } catch (reason) {
      console.warn('[certhub] malformed certificate path:', reason instanceof Error ? reason.name : 'unknown')
    }
    if (!id || id.length > 128 || id.includes('/')) return { view: 'certificates', id: '' }
    return { view: 'detail', id }
  }
  if (rest === '/certificates') return { view: 'certificates', id: '' }
  if (rest === '/new' || rest === '/apply') return { view: 'apply', id: '' }
  if (rest === '/accounts') return { view: 'accounts', id: '' }
  if (rest === '/dns') return { view: 'dns', id: '' }
  if (rest === '/settings') return { view: 'settings', id: '' }
  if (rest === '/api') return { view: 'api', id: '' }
  if (rest === '/admin') return { view: 'admin', id: '' }
  return { view: 'notFound', id: '' }
}

export const ORDER_ACTIVE_STATUSES = ['queued', 'creating_order', 'awaiting_dns', 'awaiting_http', 'validating', 'ready', 'finalizing']

export const ORDER_FINISHED_STATUSES = ['failed', 'canceled', 'revoked', 'expired']

export const ORDER_DNS_BINDABLE_STATUSES = ['queued', 'creating_order', 'awaiting_dns', 'awaiting_http', 'validating']

export const ORDER_TERMINAL_STATUSES: ReadonlySet<CerthubOrderStatus> = new Set(['revoking', 'issued', 'revoked', 'expired', 'canceled', 'deleting'])
