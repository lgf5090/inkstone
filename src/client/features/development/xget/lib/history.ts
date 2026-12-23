import { XGET_PLATFORM_BY_KEY } from '@shared/development/xget/catalog'
import { XGET_HISTORY_LIMIT } from '@shared/development/xget/constants'

export interface XgetHistoryItem {
  url: string
  result: string
  key: string
  time: number
  /** True when a credential-bearing query parameter or URL userinfo was removed before storage. */
  redacted?: boolean
  /** Pinned history entries are kept at the top and never trimmed first. */
  pinned?: boolean
}

const KEY_PREFIX = 'inkstone.development.xget.history'

/**
 * Signed download URLs routinely carry their credential in the query string. The history is a
 * convenience, not a vault, so the value that reaches localStorage must not contain one.
 */
const SENSITIVE_QUERY_KEYS = new Set([
  'access_token',
  'accesstoken',
  'api_key',
  'apikey',
  'auth',
  'authorization',
  'client_secret',
  'code',
  'credential',
  'key',
  'key-pair-id',
  'password',
  'policy',
  'secret',
  'sig',
  'signature',
  'token',
  'x-amz-credential',
  'x-amz-security-token',
  'x-amz-signature',
  'x-goog-credential',
  'x-goog-signature',
])

const SENSITIVE_KEY_PATTERN =
  /(?:^|[-_.])(?:token|secret|signature|sig|credential|password|passwd|auth|authorization|key|session|jwt|bearer)(?:$|[-_.])/

function isSensitiveQueryKey(key: string): boolean {
  const normalized = key.toLowerCase()
  return SENSITIVE_QUERY_KEYS.has(normalized) || SENSITIVE_KEY_PATTERN.test(normalized)
}

function redactSensitive(value: string): { value: string; redacted: boolean } {
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    return { value, redacted: false }
  }

  let redacted = false
  if (parsed.username || parsed.password) {
    parsed.username = ''
    parsed.password = ''
    redacted = true
  }
  for (const key of [...parsed.searchParams.keys()]) {
    if (!isSensitiveQueryKey(key)) continue
    parsed.searchParams.delete(key)
    redacted = true
  }
  return { value: parsed.toString(), redacted }
}

function redactItem(item: XgetHistoryItem): XgetHistoryItem {
  const url = redactSensitive(item.url)
  const result = redactSensitive(item.result)
  if (!url.redacted && !result.redacted) return item
  return {
    ...item,
    url: url.value,
    result: result.value,
    redacted: true,
  }
}

function storageKey(userId: string): string {
  return `${KEY_PREFIX}.${userId}`
}

function validItem(value: unknown): value is XgetHistoryItem {
  if (!value || typeof value !== 'object') return false
  const item = value as Record<string, unknown>
  return (
    typeof item.url === 'string' &&
    item.url.length > 0 &&
    item.url.length <= 4096 &&
    typeof item.result === 'string' &&
    item.result.length > 0 &&
    item.result.length <= 4096 &&
    typeof item.key === 'string' &&
    item.key in XGET_PLATFORM_BY_KEY &&
    typeof item.time === 'number' &&
    Number.isFinite(item.time) &&
    item.time > 0 &&
    (item.redacted === undefined || typeof item.redacted === 'boolean') &&
    (item.pinned === undefined || typeof item.pinned === 'boolean')
  )
}

export function loadXgetHistory(userId: string | null | undefined): XgetHistoryItem[] {
  if (!userId || typeof localStorage === 'undefined') return []
  try {
    const raw = localStorage.getItem(storageKey(userId))
    if (!raw) return []
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(validItem).map(redactItem).slice(0, XGET_HISTORY_LIMIT)
  } catch (error) {
    console.warn('[inkstone] Xget history could not be read:', error)
    return []
  }
}

export function saveXgetHistory(
  userId: string | null | undefined,
  items: XgetHistoryItem[],
  onError?: () => void,
): XgetHistoryItem[] {
  const next = items.filter(validItem).map(redactItem).slice(0, XGET_HISTORY_LIMIT)
  if (!userId || typeof localStorage === 'undefined') return next
  try {
    localStorage.setItem(storageKey(userId), JSON.stringify(next))
  } catch (error) {
    console.warn('[inkstone] Xget history could not be saved:', error)
    onError?.()
  }
  return next
}

export function prependXgetHistory(
  userId: string | null | undefined,
  items: XgetHistoryItem[],
  item: XgetHistoryItem,
  onError?: () => void,
): XgetHistoryItem[] {
  const entry = redactItem(item)
  const next = [entry, ...items.map(redactItem).filter((existing) => existing.url !== entry.url)].slice(
    0,
    XGET_HISTORY_LIMIT,
  )
  return saveXgetHistory(userId, next, onError)
}

export function toggleXgetHistoryPin(
  userId: string | null | undefined,
  items: XgetHistoryItem[],
  key: string,
  onError?: () => void,
): XgetHistoryItem[] {
  const next = items.map((item) =>
    item.result === key ? { ...item, pinned: !item.pinned } : item,
  )
  next.sort((a, b) => Number(Boolean(b.pinned)) - Number(Boolean(a.pinned)))
  return saveXgetHistory(userId, next, onError)
}

export function removeXgetHistoryItem(
  userId: string | null | undefined,
  items: XgetHistoryItem[],
  key: string,
  onError?: () => void,
): XgetHistoryItem[] {
  return saveXgetHistory(
    userId,
    items.filter((item) => item.result !== key),
    onError,
  )
}

export function clearXgetHistory(
  userId: string | null | undefined,
  onError?: () => void,
): boolean {
  if (!userId || typeof localStorage === 'undefined') return true
  try {
    localStorage.removeItem(storageKey(userId))
    return true
  } catch (error) {
    console.warn('[inkstone] Xget history could not be cleared:', error)
    onError?.()
    return false
  }
}
