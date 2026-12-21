import { EMAIL_FOLDER_SEED_NAMES, EMAIL_SYSTEM_FOLDERS } from './model'

export const ID_RE = /^[0-9a-hjkmnp-tv-z]{26}$/
export const STAMP_RE = /^\d{8}-\d{6}-\d{3}$/
export const HASH_RE = /^[0-9a-f]{64}$/
export const MIME_RE = /^[A-Za-z0-9!#$&^_.+-]+\/[A-Za-z0-9!#$&^_.+-]+$/
export const SIGNATURE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/
export const SYSTEM_FOLDER_IDS = new Set<string>(EMAIL_SYSTEM_FOLDERS)
export const RESERVED_FOLDER_NAMES = new Set(Object.values(EMAIL_FOLDER_SEED_NAMES).map((name) => name.toLowerCase()))
export const RAW_HEADERS_MAX_CHARS = 1_000_000
export const FILENAME_MAX_CHARS = 255
export const SORT_ORDER_MAX = 1_000_000
export const FOLDER_DEPTH_MAX = 5


export function safeFilename(value: string): string {
  const cleaned = value
    .replace(/[\\/:*?"<>|]/g, '-')
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/^[.\s]+|[.\s]+$/g, '')
  const truncated = [...cleaned].slice(0, 120).join('').trim()
  return truncated || 'file'
}


export function isFolderId(value: string): boolean {
  return SYSTEM_FOLDER_IDS.has(value) || ID_RE.test(value)
}

export function isEmailObjectKey(value: string): boolean {
  if (!value || value.length > 2048 || value.includes('\\')) return false
  const parts = value.split('/')
  return parts.length >= 3 &&
    parts[0] === 'mail' &&
    parts.every((part) => part !== '' && part !== '.' && part !== '..' && !/[\u0000-\u001f]/.test(part))
}

export function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

export function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function isTimestamp(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
