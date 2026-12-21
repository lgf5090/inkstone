/** MCP attachment listing, reading, uploading and deleting helpers. */
import { LIMITS } from '@shared/constants'
import type { NoteAttachmentEncryption } from '@shared/types'
import { readAttachmentObject, readAttachmentObjectRange } from '../attachments/backend'
import { drainAttachmentCleanup } from '../attachments/cleanup'
import { attachmentCleanupTarget, attachmentObjectKey, type AttachmentObjectStorage } from '../attachments/keys'
import { persistAttachmentWithinQuota } from '../attachments/storage'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { fromBase64, sha256Hex, toBase64 } from '../lib/encoding'
import { isValidId, newId } from '../lib/id'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { runIdempotent } from './operations'
import { loadAttachmentMeta, requireOwnedNote } from './mcp-library-support'
import type { LibraryContext } from './mcp-library-types'
export type AttachmentListCursor =
  | { kind: 'offset'; offset: number }
  | { kind: 'key'; createdAt: number; id: string }

export const ATTACHMENT_CURSOR_SORT = 'created-desc'

/** Numeric offsets remain accepted for callers of the original MCP tool; new pages use a sort key. */
export function parseAttachmentListCursor(value: number | string | undefined, noteId?: string): AttachmentListCursor {
  if (value === undefined) return { kind: 'offset', offset: 0 }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value < 0) throw ApiError.badRequest('Invalid cursor')
    return { kind: 'offset', offset: value }
  }
  if (/^(?:0|[1-9][0-9]*)$/.test(value)) {
    const offset = Number(value)
    if (!Number.isSafeInteger(offset)) throw ApiError.badRequest('Invalid cursor')
    return { kind: 'offset', offset }
  }
  const parts = value.split('.')
  if (parts.length !== 5 || parts[0] !== 'a1' || parts[1] !== ATTACHMENT_CURSOR_SORT || parts[4] !== (noteId ?? '')) {
    throw ApiError.badRequest('Invalid cursor')
  }
  const createdAt = /^[0-9a-z]+$/.test(parts[2]!) ? Number.parseInt(parts[2]!, 36) : Number.NaN
  const id = parts[3]!
  if (!Number.isSafeInteger(createdAt) || createdAt < 0 || !isValidId(id)) {
    throw ApiError.badRequest('Invalid cursor')
  }
  return { kind: 'key', createdAt, id }
}

export function encodeAttachmentListCursor(createdAt: number, id: string, noteId?: string): string {
  return `a1.${ATTACHMENT_CURSOR_SORT}.${createdAt.toString(36)}.${id}.${noteId ?? ''}`
}

export async function listMcpAttachments(
  db: D1Database,
  userId: string,
  input: { noteId?: string; limit?: number; cursor?: number | string },
) {
  if (input.noteId) await requireOwnedNote(db, userId, input.noteId)
  const limit = Math.max(1, Math.min(50, input.limit ?? 20))
  const cursor = parseAttachmentListCursor(input.cursor, input.noteId)
  const scope = input.noteId ? 'a.user_id = ?1 AND a.note_id = ?2' : 'a.user_id = ?1'
  const visible = `AND a.encryption <> 'note-lock-v1' AND (a.note_id IS NULL OR n.is_encrypted = 0)`
  const valueParam = input.noteId ? 3 : 2
  const continuation = cursor.kind === 'key'
    ? ` AND (a.created_at < ?${valueParam} OR (a.created_at = ?${valueParam} AND a.id < ?${valueParam + 1}))`
    : ''
  const page = cursor.kind === 'key'
    ? `LIMIT ?${valueParam + 2}`
    : input.noteId ? 'LIMIT ?3 OFFSET ?4' : 'LIMIT ?2 OFFSET ?3'
  const binds = cursor.kind === 'key'
    ? input.noteId
      ? [userId, input.noteId, cursor.createdAt, cursor.id, limit + 1]
      : [userId, cursor.createdAt, cursor.id, limit + 1]
    : input.noteId
      ? [userId, input.noteId, limit + 1, cursor.offset]
      : [userId, limit + 1, cursor.offset]
  const { results } = await db.prepare(
    `SELECT a.id, a.note_id, a.filename, a.mime, a.size, a.width, a.height, a.encryption, a.plaintext_size, a.created_at
       FROM attachments a
       LEFT JOIN notes n ON n.id = a.note_id AND n.user_id = a.user_id
      WHERE ${scope}${visible}${continuation}
      ORDER BY a.created_at DESC, a.id DESC ${page}`,
  ).bind(...binds).all<{
    id: string
    note_id: string | null
    filename: string
    mime: string
    size: number
    width: number | null
    height: number | null
    encryption: NoteAttachmentEncryption
    plaintext_size: number | null
    created_at: number
  }>()
  const hasMore = results.length > limit
  const last = results[limit - 1]
  return {
    attachments: results.slice(0, limit).map((row) => ({
      id: row.id,
      note_id: row.note_id,
      filename: row.filename,
      mime: row.mime,
      size: row.size,
      width: row.width,
      height: row.height,
      encryption: row.encryption,
      plaintext_size: row.plaintext_size,
      created_at: new Date(row.created_at).toISOString(),
    })),
    next_cursor: hasMore && last ? encodeAttachmentListCursor(last.created_at, last.id, input.noteId) : null,
  }
}

export async function readMcpAttachment(
  env: Env,
  userId: string,
  input: { attachmentId: string; cursor?: number; maxBytes?: number },
) {
  const row = await env.DB.prepare(
    `SELECT a.id, a.user_id, a.note_id, a.filename, a.mime, a.size, a.sha256, a.object_key,
            a.storage, a.encryption, a.created_at, n.is_encrypted
       FROM attachments a
       LEFT JOIN notes n ON n.id = a.note_id AND n.user_id = a.user_id
      WHERE a.id = ?1 AND a.user_id = ?2`,
  ).bind(input.attachmentId, userId).first<{
    id: string
    user_id: string
    note_id: string | null
    filename: string
    mime: string
    size: number
    sha256: string
    object_key: string | null
    storage: AttachmentObjectStorage
    encryption: NoteAttachmentEncryption
    is_encrypted: number | null
    created_at: number
  }>()
  if (!row) throw ApiError.notFound('Attachment not found')
  if (row.encryption === 'note-lock-v1' || row.is_encrypted === 1) {
    throw ApiError.forbidden('Encrypted note attachments can only be read in an unlocked browser session')
  }
  const window = attachmentReadWindow(row.size, input.cursor, input.maxBytes)
  const bytes = await readAttachmentObjectRange(env, row.storage, attachmentObjectKey(row), window.start, window.length)
    ?? await readAttachmentWindowFallback(env, row.storage, attachmentObjectKey(row), window)
  if (!bytes) throw ApiError.notFound('Attachment data is missing')
  return {
    id: row.id,
    note_id: row.note_id,
    filename: row.filename,
    mime: row.mime,
    size: row.size,
    sha256: row.sha256,
    encoding: 'base64',
    data: toBase64(bytes),
    start_offset: window.start,
    end_offset: window.end,
    has_more: window.end < row.size,
    next_cursor: window.end < row.size ? window.end : null,
  }
}

export const ATTACHMENT_READ_MIN_BYTES = 1024

export const ATTACHMENT_READ_MAX_BYTES = 1024 * 1024

export const ATTACHMENT_READ_DEFAULT_BYTES = 256 * 1024

/** Chunk bounds for read_attachment, kept pure so the arithmetic is testable. */
export function attachmentReadWindow(size: number, cursor?: number, maxBytes?: number): {
  start: number
  end: number
  length: number
} {
  const start = Math.max(0, Math.min(size, Math.trunc(cursor ?? 0)))
  const wanted = Math.max(
    ATTACHMENT_READ_MIN_BYTES,
    Math.min(ATTACHMENT_READ_MAX_BYTES, Math.trunc(maxBytes ?? ATTACHMENT_READ_DEFAULT_BYTES)),
  )
  const end = Math.min(size, start + wanted)
  return { start, end, length: end - start }
}

/** KV has no ranged get, so only that backend still pays for a full object read. */
export async function readAttachmentWindowFallback(
  env: Env,
  storage: AttachmentObjectStorage,
  key: string,
  window: { start: number; end: number },
): Promise<Uint8Array | null> {
  const bytes = await readAttachmentObject(env, storage, key)
  return bytes ? bytes.slice(window.start, window.end) : null
}

export async function uploadMcpAttachment(
  context: LibraryContext,
  input: {
    operationId: string
    attachmentId?: string
    noteId?: string | null
    filename: string
    mime: string
    base64: string
  },
) {
  const id = input.attachmentId ?? newId()
  if (!isValidId(id)) throw ApiError.badRequest('attachment_id must be a valid Inkstone id')
  if (input.noteId) {
    await requireOwnedNote(context.env.DB, context.userId, input.noteId)
    const note = await context.env.DB.prepare(
      'SELECT is_encrypted FROM notes WHERE id = ?1 AND user_id = ?2 AND deleted_at IS NULL',
    ).bind(input.noteId, context.userId).first<{ is_encrypted: number }>()
    if (note?.is_encrypted === 1) {
      throw ApiError.badRequest('MCP cannot upload plaintext attachments to a locked note; use the unlocked app')
    }
  }
  let bytes: Uint8Array
  try {
    bytes = fromBase64(input.base64)
  } catch {
    throw ApiError.badRequest('data must be valid base64')
  }
  const digest = await sha256Hex(bytes)
  return runIdempotent({
    db: context.env.DB,
    userId: context.userId,
    operationId: input.operationId,
    tool: 'upload_attachment',
    request: { ...input, attachmentId: id },
    recovery: { attachmentId: id },
    recover: async () => {
      const row = await loadAttachmentMeta(context.env.DB, context.userId, id)
      if (!row || row.note_id !== (input.noteId ?? null) || row.filename !== input.filename
        || row.size !== bytes.byteLength || row.sha256 !== digest) return null
      return {
        id: row.id,
        note_id: row.note_id,
        filename: row.filename,
        mime: row.mime,
        size: row.size,
        width: row.width,
        height: row.height,
        markdown: `![${row.filename}](/api/files/${row.id})`,
      }
    },
    execute: async () => {
      await assertAttemptBudget(() => consumeAttemptBudget(context.env.DB, [{
        key: `attachment-upload:${context.userId}`,
        maxAttempts: LIMITS.attachmentUploadsPerHour,
        windowMs: 60 * 60 * 1000,
        lockMs: 60 * 60 * 1000,
      }]), 'Too many uploads')
      const collision = await context.env.DB.prepare(`SELECT 1 FROM attachments WHERE id = ?1`).bind(id).first()
      if (collision) throw ApiError.conflict('This attachment id is already in use')
      const stored = await persistAttachmentWithinQuota(context.env, {
        id,
        userId: context.userId,
        scope: 'notes',
        noteId: input.noteId ?? null,
        filename: input.filename,
        reportedMime: input.mime,
        bytes,
        createdAt: Date.now(),
      })
      return {
        id: stored.id,
        note_id: stored.noteId,
        filename: stored.filename,
        mime: stored.mime,
        size: stored.size,
        width: stored.width,
        height: stored.height,
        markdown: `![${stored.filename}](/api/files/${stored.id})`,
      }
    },
  })
}

export async function deleteMcpAttachment(
  context: LibraryContext,
  input: { operationId: string; attachmentId: string },
) {
  return runIdempotent({
    db: context.env.DB,
    userId: context.userId,
    operationId: input.operationId,
    tool: 'delete_attachment',
    request: input,
    recover: async () => {
      const row = await loadAttachmentMeta(context.env.DB, context.userId, input.attachmentId)
      return row ? null : { ok: true, attachment_id: input.attachmentId, cleanup_pending: false }
    },
    execute: async () => {
      const row = await context.env.DB.prepare(
        `SELECT id, user_id, filename, mime, object_key, storage FROM attachments WHERE id = ?1 AND user_id = ?2`,
      ).bind(input.attachmentId, context.userId).first<{
        id: string
        user_id: string
        filename: string
        mime: string
        object_key: string | null
        storage: AttachmentObjectStorage
      }>()
      if (!row) throw ApiError.notFound('Attachment not found')
      const results = await context.env.DB.batch([
        context.env.DB.prepare(
          `INSERT OR IGNORE INTO attachment_cleanup (object_key, user_id, created_at) VALUES (?1, ?2, ?3)`,
        ).bind(attachmentCleanupTarget(row.storage, attachmentObjectKey(row)), context.userId, Date.now()),
        context.env.DB.prepare(
          `DELETE FROM import_mappings WHERE user_id = ?1 AND entity = 'attachment' AND target_id = ?2`,
        ).bind(context.userId, row.id),
        context.env.DB.prepare(`DELETE FROM attachments WHERE id = ?1 AND user_id = ?2`)
          .bind(row.id, context.userId),
      ])
      if (!results[2]?.meta.changes) throw ApiError.notFound('Attachment not found')
      const cleanup = await drainAttachmentCleanup(context.env, context.userId).catch(() => ({
        processed: 0,
        pending: true,
      }))
      return { ok: true, attachment_id: row.id, cleanup_pending: cleanup.pending }
    },
  })
}
