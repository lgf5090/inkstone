/** Small helpers shared by notes CRUD routes and list pagination. */
import type { Context } from 'hono'
import { LIMITS } from '@shared/constants'
import { truncateText } from '@shared/text-utils'
import type { Note, SortKey, SortOrder, ViewKind } from '@shared/types'
import type { AppBindings } from '../env'
import { toNote, type NoteRow } from '../db/rows'
import { NotesStore, type NotesListCursor, type ParsedNotesListCursor } from '../notes/store'
import { fromBase64Url, fromUtf8, toBase64Url, utf8 } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { clampInt } from '../lib/request'
import { syncBlogPostFromNote, unpublishPost, type BlogNoteInput } from '../blog/store'
import { findPostByNoteId } from '../blog/post-read-store'
import { blogOwnerUserId } from '../blog/settings-store'
import { recordBlogAudit } from '../blog/audit-store'
import { syncBlogPageFromNote } from '../blog/pages'

export function store(c: Context<AppBindings>): NotesStore {
  return new NotesStore(c.env.DB, c.get('userId'), c.get('database').ftsEnabled)
}

export async function syncBlogForNote(c: Context<AppBindings>, note: BlogNoteInput): Promise<void> {
  const userId = c.get('userId')
  try {
    if (await blogOwnerUserId(c.env.DB) !== userId) return
    const page = await syncBlogPageFromNote(c.env.DB, userId, note)
    if (page) {
      const post = await findPostByNoteId(c.env.DB, userId, note.id)
      if (post && post.status !== 'withdrawn') await unpublishPost(c.env.DB, userId, post.id)
    } else {
      await syncBlogPostFromNote(c.env.DB, userId, note)
    }
  } catch (error) {
    console.warn('[inkstone] blog projection failed:', error)
    await recordBlogAudit(c.env.DB, userId, 'post.sync_failed', 'note', note.id, {
      message: error instanceof Error ? error.message : String(error),
    }).catch((auditError) => console.warn('[inkstone] blog sync audit failed:', auditError))
  }
}

export async function loadNote(store: NotesStore, id: string): Promise<Note> {
  return toNote(await loadNoteRow(store, id))
}

export async function loadNoteRow(store: NotesStore, id: string): Promise<NoteRow> {
  const row = await store.noteRow(id)
  if (!row) throw ApiError.notFound('Note not found')
  return row
}

export function restoredVersionTitle(title: string): string {
  return resolveNoteTitle(title)
}

export function resolveNoteTitle(title: string | undefined, current = ''): string {
  return title === undefined ? current : truncateText(title.trim(), LIMITS.titleMaxLength)
}

export function encodeNotesListCursor(
  row: NoteRow,
  view: ViewKind,
  sort: SortKey,
  order: SortOrder,
): string {
  const value = view === 'trash'
    ? row.deleted_at
    : sort === 'created'
      ? row.created_at
      : sort === 'title'
        ? row.title
        : row.updated_at
  const payload: NotesListCursor = {
    view,
    sort,
    order,
    pinned: view === 'trash' ? 0 : row.is_pinned,
    value: value ?? 0,
    id: row.id,
  }
  return `n1.${toBase64Url(utf8(JSON.stringify(payload)))}`
}

export function parseNotesListCursor(
  raw: string | undefined,
  view: ViewKind,
  sort: SortKey,
  order: SortOrder,
): ParsedNotesListCursor {
  if (!raw) return { kind: 'first' }
  if (/^\d+$/.test(raw)) {
    return { kind: 'legacy', offset: clampInt(raw, 0, 1_000_000, 0) }
  }
  if (raw.length > 4096 || !raw.startsWith('n1.')) throw ApiError.badRequest('Invalid notes cursor')
  try {
    const value = JSON.parse(fromUtf8(fromBase64Url(raw.slice(3)))) as Partial<NotesListCursor>
    const expectedTitle = view !== 'trash' && sort === 'title'
    const validValue = expectedTitle
      ? typeof value.value === 'string' && value.value.length <= LIMITS.titleMaxLength
      : typeof value.value === 'number' && Number.isSafeInteger(value.value) && value.value >= 0
    if (
      value.view !== view ||
      value.sort !== sort ||
      value.order !== order ||
      (value.pinned !== 0 && value.pinned !== 1) ||
      !validValue ||
      typeof value.id !== 'string' ||
      value.id.length < 1 ||
      value.id.length > 128
    ) {
      throw new Error('invalid')
    }
    return { kind: 'keyset', cursor: value as NotesListCursor }
  } catch {
    throw ApiError.badRequest('Invalid notes cursor')
  }
}

export async function resolveFolderId(
  c: Context<AppBindings>,
  folderId: string | null | undefined,
): Promise<string | null> {
  if (!folderId) return null
  if (!await store(c).folderExists(folderId)) throw ApiError.badRequest('Folder not found')
  return folderId
}

