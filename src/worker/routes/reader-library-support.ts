/** Reader library input validation, tombstone parsing and download header helpers. */
import { LIMITS } from '@shared/constants'
import { ApiError } from '../lib/errors'
import type { ShelfDeletedId, ShelfDeletedIds, ShelfDeletedInput } from '../reader/store'

export const MAX_ROWS = 5000
export const DELETED_ENTITIES = ['books', 'progress', 'highlights', 'marks', 'stats', 'notes', 'groups'] as const
export type DeletedEntity = (typeof DELETED_ENTITIES)[number]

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

export function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw ApiError.badRequest(`${what} must be an object`)
  }
  return value as Record<string, unknown>
}

/**
 * An identifier is checked before it is used, never trimmed into validity.
 *
 * `textOf` would slice an id that is a character over the ceiling down to something that passes, and the
 * reader's book would come back under a different name than it went out.
 */
export function idOf(row: Record<string, unknown>, key: string, what: string): string {
  const value = row[key]
  if (typeof value !== 'string') throw ApiError.badRequest(`${what} is not a valid identifier`)
  return requireId(value, what)
}

export function textOf(row: Record<string, unknown>, key: string, max: number, fallback = ''): string {
  const value = row[key]
  if (typeof value !== 'string') return fallback
  return value.slice(0, max)
}

export function numberOf(row: Record<string, unknown>, key: string, fallback = 0): number {
  const value = row[key]
  return typeof value === 'number' && Number.isFinite(value) ? Math.trunc(value) : fallback
}

/** Missing timestamps are accepted only as the legacy snapshot fallback; supplied ones must be exact. */
export function updatedAtOf(row: Record<string, unknown>, fallback: number): number {
  const value = row.updatedAt
  if (value === undefined) return fallback
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw ApiError.badRequest('updatedAt must be a non-negative integer')
  }
  return value
}

export function requiredUpdatedAt(row: Record<string, unknown>): number {
  if (row.updatedAt === undefined) throw ApiError.badRequest('updatedAt is required for deletions')
  return updatedAtOf(row, 0)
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

export function positionJsonOf(value: unknown, what: string, allowNull: boolean): string {
  if (value === null && allowNull) return 'null'
  if (!isPosition(value)) throw ApiError.badRequest(`${what} is not a valid position`)
  return JSON.stringify(value)
}

export function requireBookReference(id: string, known: ReadonlySet<string>, what: string): void {
  if (!known.has(id)) throw ApiError.badRequest(`${what} references an unknown book`)
}

function parseDeletedItems(entity: DeletedEntity, value: unknown): ShelfDeletedId[] {
  if (!Array.isArray(value)) throw ApiError.badRequest(`library.deleted.${entity}.items must be an array`)
  return value.slice(0, MAX_ROWS).map((entry) => {
    const row = asRecord(entry, `library.deleted.${entity} item`)
    return {
      id: requireId(typeof row.id === 'string' ? row.id : undefined, `Deleted ${entity} id`),
      updatedAt: requiredUpdatedAt(row),
    }
  })
}

function parseDeletedIds(entity: DeletedEntity, item: Record<string, unknown>): ShelfDeletedId[] {
  if (!Array.isArray(item.ids)) throw ApiError.badRequest(`library.deleted.${entity}.ids must be an array`)
  const updatedAt = requiredUpdatedAt(item)
  return item.ids.slice(0, MAX_ROWS).map((value) => ({
    id: requireId(typeof value === 'string' ? value : undefined, `Deleted ${entity} id`),
    updatedAt,
  }))
}

export function parseDeleted(
  value: unknown,
  knownBooks: ReadonlySet<string>,
  liveIds: Readonly<Record<DeletedEntity, ReadonlySet<string>>>,
): ShelfDeletedInput {
  const row = asRecord(value, 'library.deleted')
  for (const key of Object.keys(row)) {
    if (key !== 'vocabulary' && !DELETED_ENTITIES.includes(key as DeletedEntity)) {
      throw ApiError.badRequest(`Unknown deleted entity: ${key}`)
    }
  }

  const deleted = {} as Pick<ShelfDeletedInput, DeletedEntity>
  for (const entity of DELETED_ENTITIES) {
    const raw = row[entity]
    if (raw === undefined) {
      deleted[entity] = { items: [] }
      continue
    }
    const item = asRecord(raw, `library.deleted.${entity}`)
    // `items` carries one timestamp per id (the current contract). A legacy device sends `ids` and one
    // timestamp for all of them, which still means exactly that: every listed id was deleted then.
    const entries: ShelfDeletedId[] = item.items !== undefined
      ? parseDeletedItems(entity, item.items)
      : parseDeletedIds(entity, item)
    const seen = new Set<string>()
    for (const { id } of entries) {
      if (seen.has(id)) throw ApiError.badRequest(`Duplicate deleted ${entity} id: ${id}`)
      if (liveIds[entity].has(id)) throw ApiError.badRequest(`Duplicate live and deleted ${entity} id: ${id}`)
      if ((entity === 'progress' || entity === 'stats' || entity === 'notes') && !knownBooks.has(id)) {
        throw ApiError.badRequest(`Deleted ${entity} references an unknown book`)
      }
      seen.add(id)
    }
    deleted[entity] = { items: entries } satisfies ShelfDeletedIds
  }

  let vocabulary: ShelfDeletedInput['vocabulary'] = null
  if (row.vocabulary !== undefined) {
    const item = asRecord(row.vocabulary, 'library.deleted.vocabulary')
    if (typeof item.deleted !== 'boolean') throw ApiError.badRequest('library.deleted.vocabulary.deleted must be boolean')
    vocabulary = { deleted: item.deleted, updatedAt: requiredUpdatedAt(item) }
  }
  return { ...deleted, vocabulary }
}

/**
 * The name a download arrives with, spelled the way a header has to be.
 *
 * A header value is a ByteString: a name in Chinese, which is the whole point of this shelf, throws on
 * `Response` construction rather than arriving mangled. So the readable name goes out in `filename*`
 * percent-encoded as UTF-8 (RFC 5987), with an ASCII `filename` in front of it for a client that does not
 * know the extension.
 */
export const ATTR_CHAR = /[A-Za-z0-9!#$&+\-.^_|~]/

export function rfc5987(value: string): string {
  let out = ''
  for (const byte of new TextEncoder().encode(value)) {
    const char = String.fromCharCode(byte)
    out += ATTR_CHAR.test(char) ? char : `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }
  return out
}

/** The name the reader gave the file, or the id if the row predates it, with the format's extension on. */
export function downloadFilename(stored: string, id: string, extension: string): string {
  const base = stored.trim() || id.trim() || 'book'
  return /\.[A-Za-z0-9]+$/.test(base) ? base : `${base}.${extension}`
}

export function contentDisposition(full: string): string {
  const ascii = full.replace(/[^\x20-\x7e]|["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${rfc5987(full)}`
}
