/** User-scoped generalized note bookmarks with groups, ordering and dangling-ref tolerance. */
import type { D1Database } from '@cloudflare/workers-types'
import type { NoteBookmark } from '@shared/types'
import {
  BOOKMARK_KINDS,
  BOOKMARK_LIMITS,
  bookmarkSourceNoteId,
  canonicalBookmarkRef,
  normalizeBookmarkGroup,
  normalizeBookmarkTitle,
  parseBookmarkRef,
  type BookmarkKind,
  type ParsedBookmarkRef,
} from '@shared/bookmarks'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'

interface BookmarkRow {
  id: string
  kind: BookmarkKind
  ref: string
  title: string
  group_name: string
  order_key: string
  created_at: number
}

function toBookmark(row: BookmarkRow, available: boolean): NoteBookmark {
  return {
    id: row.id,
    kind: row.kind,
    ref: row.ref,
    title: row.title,
    groupName: row.group_name,
    orderKey: row.order_key,
    createdAt: row.created_at,
    available,
  }
}

function parsedOf(row: BookmarkRow): ParsedBookmarkRef | null {
  return parseBookmarkRef(row.ref)
}

async function liveNoteIds(db: D1Database, userId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const { results } = await db
    .prepare(
      `SELECT id FROM notes
        WHERE user_id = ? AND deleted_at IS NULL AND is_archived = 0
          AND id IN (SELECT value FROM json_each(?))`,
    )
    .bind(userId, JSON.stringify([...ids]))
    .all<{ id: string }>()
  return new Set(results.map((entry) => entry.id))
}

async function liveFolderIds(db: D1Database, userId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set()
  const { results } = await db
    .prepare(`SELECT id FROM folders WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`)
    .bind(userId, JSON.stringify([...ids]))
    .all<{ id: string }>()
  return new Set(results.map((entry) => entry.id))
}

async function availabilityFor(
  db: D1Database,
  userId: string,
  rows: BookmarkRow[],
): Promise<Map<string, boolean>> {
  const noteIds = new Set<string>()
  const folderIds = new Set<string>()
  const parsedById = new Map<string, ParsedBookmarkRef | null>()
  for (const row of rows) {
    const parsed = parsedOf(row)
    parsedById.set(row.id, parsed)
    if (!parsed) continue
    const sourceNote = bookmarkSourceNoteId(parsed)
    if (sourceNote) noteIds.add(sourceNote)
    if (parsed.folderId) folderIds.add(parsed.folderId)
  }
  const [notes, folders] = await Promise.all([
    liveNoteIds(db, userId, [...noteIds]),
    liveFolderIds(db, userId, [...folderIds]),
  ])
  const out = new Map<string, boolean>()
  for (const row of rows) {
    const parsed = parsedById.get(row.id) ?? null
    if (!parsed) {
      out.set(row.id, false)
      continue
    }
    if (parsed.kind === 'search') out.set(row.id, true)
    else if (parsed.kind === 'folder') out.set(row.id, Boolean(parsed.folderId && folders.has(parsed.folderId)))
    else if (parsed.kind === 'graph') out.set(row.id, parsed.centerId ? notes.has(parsed.centerId) : true)
    else out.set(row.id, Boolean(parsed.noteId && notes.has(parsed.noteId)))
  }
  return out
}

async function readOne(db: D1Database, userId: string, id: string): Promise<NoteBookmark | null> {
  const row = await db
    .prepare(
      `SELECT id, kind, ref, title, group_name, order_key, created_at
         FROM note_bookmarks WHERE user_id = ? AND id = ?`,
    )
    .bind(userId, id)
    .first<BookmarkRow>()
  if (!row) return null
  const availability = await availabilityFor(db, userId, [row])
  return toBookmark(row, availability.get(row.id) ?? false)
}

export async function listNoteBookmarks(db: D1Database, userId: string): Promise<NoteBookmark[]> {
  const { results } = await db
    .prepare(
      `SELECT id, kind, ref, title, group_name, order_key, created_at
         FROM note_bookmarks
        WHERE user_id = ?
        ORDER BY group_name COLLATE NOCASE ASC, order_key ASC, created_at ASC`,
    )
    .bind(userId)
    .all<BookmarkRow>()
  const availability = await availabilityFor(db, userId, results)
  return results.map((row) => toBookmark(row, availability.get(row.id) ?? false))
}

function validKind(value: unknown): value is BookmarkKind {
  return typeof value === 'string' && (BOOKMARK_KINDS as readonly string[]).includes(value)
}

function validOrderKey(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('orderKey must be a string')
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > BOOKMARK_LIMITS.orderKey || /[\u0000-\u001f]/.test(trimmed)) {
    throw ApiError.badRequest('orderKey is not valid')
  }
  return trimmed
}

async function validateTargetRef(
  db: D1Database,
  userId: string,
  kind: BookmarkKind,
  parsed: ParsedBookmarkRef,
  title: string,
): Promise<{ title: string }> {
  const requireLiveNote = async (noteId: string | null, allowArchived = false) => {
    const row = noteId
      ? await db
          .prepare(
            `SELECT title, is_encrypted FROM notes
              WHERE id = ? AND user_id = ? AND deleted_at IS NULL${allowArchived ? '' : ' AND is_archived = 0'}`,
          )
          .bind(noteId, userId)
          .first<{ title: string; is_encrypted: number }>()
      : null
    if (!row) throw ApiError.notFound('Bookmarked note not found')
    return row
  }
  if (kind === 'note') {
    const row = await requireLiveNote(parsed.noteId)
    if (!title) return { title: normalizeBookmarkTitle(row.title) || parsed.noteId! }
    return { title }
  }
  if (kind === 'folder') {
    const row = parsed.folderId
      ? await db
          .prepare(`SELECT name FROM folders WHERE id = ? AND user_id = ?`)
          .bind(parsed.folderId, userId)
          .first<{ name: string }>()
      : null
    if (!row) throw ApiError.notFound('Bookmarked folder not found')
    if (!title) return { title: normalizeBookmarkTitle(row.name) || parsed.folderId! }
    return { title }
  }
  if (kind === 'heading' || kind === 'block') {
    const note = await requireLiveNote(parsed.noteId)
    if (note.is_encrypted === 1) throw ApiError.conflict('This note is locked; unlock it before bookmarking')
    if (!title) throw ApiError.badRequest('title is required')
    return { title }
  }
  if (kind === 'search') {
    if (!title) return { title: normalizeBookmarkTitle(parsed.query!) }
    return { title }
  }
  if (parsed.centerId) {
    const row = await requireLiveNote(parsed.centerId)
    if (!title) return { title: normalizeBookmarkTitle(row.title) || parsed.centerId }
    return { title }
  }
  if (!title) throw ApiError.badRequest('title is required')
  return { title }
}

export async function createNoteBookmark(
  db: D1Database,
  userId: string,
  input: { kind?: unknown; ref?: unknown; title?: unknown; groupName?: unknown; orderKey?: unknown },
): Promise<NoteBookmark> {
  const kind = input.kind
  if (!validKind(kind)) throw ApiError.badRequest('kind is not valid')
  if (typeof input.ref !== 'string') throw ApiError.badRequest('ref must be a string')
  const ref = canonicalBookmarkRef(kind, input.ref)
  if (!ref) throw ApiError.badRequest('ref is not valid for this kind')
  const parsed = parseBookmarkRef(ref)
  if (!parsed) throw ApiError.badRequest('ref is not valid')

  const rawTitle = normalizeBookmarkTitle(input.title)
  const { title } = await validateTargetRef(db, userId, kind, parsed, rawTitle)
  if (!title) throw ApiError.badRequest('title is required')
  const groupName = normalizeBookmarkGroup(input.groupName)
  const orderKey = input.orderKey === undefined ? null : validOrderKey(input.orderKey)

  const duplicate = await db
    .prepare(`SELECT id FROM note_bookmarks WHERE user_id = ? AND kind = ? AND ref = ?`)
    .bind(userId, kind, ref)
    .first<{ id: string }>()
  if (duplicate) throw ApiError.conflict('Bookmark already exists')

  const count = await db
    .prepare(`SELECT COUNT(*) AS total FROM note_bookmarks WHERE user_id = ?`)
    .bind(userId)
    .first<{ total: number }>()
  if ((count?.total ?? 0) >= BOOKMARK_LIMITS.perUser) throw ApiError.badRequest('Bookmark limit reached')

  const id = newId()
  const createdAt = Date.now()
  const row: BookmarkRow = {
    id,
    kind,
    ref,
    title,
    group_name: groupName,
    order_key: orderKey ?? `${String(createdAt).padStart(15, '0')}-${id.slice(-6)}`,
    created_at: createdAt,
  }
  await db
    .prepare(
      `INSERT INTO note_bookmarks (id, user_id, kind, ref, title, group_name, order_key, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(row.id, userId, row.kind, row.ref, row.title, row.group_name, row.order_key, row.created_at)
    .run()
  return toBookmark(row, true)
}

export async function updateNoteBookmark(
  db: D1Database,
  userId: string,
  id: string,
  input: { title?: unknown; groupName?: unknown; orderKey?: unknown },
): Promise<NoteBookmark> {
  const existing = await db
    .prepare(`SELECT id, kind, ref, title, group_name, order_key, created_at FROM note_bookmarks WHERE user_id = ? AND id = ?`)
    .bind(userId, id)
    .first<BookmarkRow>()
  if (!existing) throw ApiError.notFound('Bookmark not found')

  let { title, group_name: groupName, order_key: orderKey } = existing
  if (input.title !== undefined) {
    const next = normalizeBookmarkTitle(input.title)
    if (!next) throw ApiError.badRequest('title is required')
    title = next
  }
  if (input.groupName !== undefined) groupName = normalizeBookmarkGroup(input.groupName)
  if (input.orderKey !== undefined) orderKey = validOrderKey(input.orderKey)

  await db
    .prepare(
      `UPDATE note_bookmarks SET title = ?, group_name = ?, order_key = ?
        WHERE user_id = ? AND id = ?`,
    )
    .bind(title, groupName, orderKey, userId, id)
    .run()
  return (await readOne(db, userId, id))!
}

export async function reorderNoteBookmarks(
  db: D1Database,
  userId: string,
  ids: unknown,
): Promise<number> {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > BOOKMARK_LIMITS.perUser) {
    throw ApiError.badRequest('ids must be a non-empty array')
  }
  const unique = new Set<string>()
  for (const id of ids) {
    if (typeof id !== 'string') throw ApiError.badRequest('ids must contain strings')
    unique.add(id)
  }
  if (unique.size !== ids.length) throw ApiError.badRequest('ids must be unique')
  const { results } = await db
    .prepare(
      `SELECT id FROM note_bookmarks
        WHERE user_id = ? AND id IN (SELECT value FROM json_each(?))`,
    )
    .bind(userId, JSON.stringify([...unique]))
    .all<{ id: string }>()
  if (results.length !== ids.length) throw ApiError.notFound('Bookmark not found')

  const statements = (ids as string[]).map((id, index) =>
    db
      .prepare(`UPDATE note_bookmarks SET order_key = ? WHERE user_id = ? AND id = ?`)
      .bind(String((index + 1) * 1000).padStart(12, '0'), userId, id),
  )
  await db.batch(statements)
  return ids.length
}

export async function deleteNoteBookmark(db: D1Database, userId: string, id: string): Promise<void> {
  const outcome = await db
    .prepare(`DELETE FROM note_bookmarks WHERE user_id = ? AND id = ?`)
    .bind(userId, id)
    .run()
  if ((outcome.meta?.changes ?? 0) === 0) throw ApiError.notFound('Bookmark not found')
}