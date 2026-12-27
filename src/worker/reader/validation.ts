/** Reader library identifier and position validation shared by routes and backup code. */
import { LIMITS } from '@shared/constants'
import { ApiError } from '../lib/errors'

/**
 * Ids the reader app mints itself: `book-…` from the package, and `file:<name>:<size>` when the only
 * handle it has is the file the reader dropped in.
 *
 * The name in the middle is whatever the reader called the file, in their own language, with their own
 * punctuation, so this is a list of what may NOT appear rather than an ASCII allowlist. An allowlist
 * rejected most of the world's books: a file named in Chinese got a 400 on sync, and every one of my
 * tests passed because every fixture I had written was named in ASCII.
 *
 * What still may not appear, and why: a path separator or a dot-dot, because the id is a component of
 * the R2 key; a double quote or a control character, because the id also goes into a download header;
 * a leading tilde, because that is how a home-relative path starts; leading or trailing whitespace,
 * because a device claims a book it already holds by comparing ids byte for byte. An id is never
 * trimmed into validity, so these are refused rather than fixed.
 */
export const ID_UNSAFE = /[\\/\u0000-\u001f\u007f-\u009f"]/

export function isSaneId(value: string): boolean {
  if (!value || value.length > LIMITS.readerIdMaxChars) return false
  if (value.trim() !== value) return false
  if (value.includes('..') || value.startsWith('~')) return false
  return !ID_UNSAFE.test(value)
}

export function requireId(value: string | undefined, what: string): string {
  if (typeof value !== 'string' || !isSaneId(value)) {
    throw ApiError.badRequest(`${what} is not a valid identifier`)
  }
  return value
}

export function isPosition(value: unknown): boolean {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const row = value as Record<string, unknown>
  if (row.kind === 'epub') {
    return Number.isSafeInteger(row.chapter) && (row.chapter as number) >= 0
      && Number.isSafeInteger(row.offset) && (row.offset as number) >= 0
  }
  if (row.kind === 'fixed') return Number.isSafeInteger(row.page) && (row.page as number) >= 1
  return false
}