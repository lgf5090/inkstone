import { MEMO_TRASH_TTL_SECONDS, MEMO_VERSION_TTL_SECONDS } from '@shared/memos/constants'
import type { MemoTrashEntry, MemoTrashPage } from '@shared/memos/types'
import { fromBase64, fromUtf8, toBase64, utf8 } from '../lib/encoding'
import { ApiError } from '../lib/errors'
import { deleteMemoObjects } from './cleanup'
import { purgeMemo } from './store/deletion'
import type { Env } from '../env'

interface TrashRow {
  id: string
  content: string
  snippet: string
  encrypted: number
  deleted_at: number
  created_at: number
  updated_at: number
}

interface TrashCursor {
  deletedAt: number
  id: string
}

function encodeCursor(row: TrashRow): string {
  return toBase64(utf8(JSON.stringify({ deletedAt: row.deleted_at, id: row.id })))
}

function decodeCursor(value: string | null | undefined): TrashCursor | null {
  if (!value) return null
  try {
    const parsed = JSON.parse(fromUtf8(fromBase64(value))) as Partial<TrashCursor>
    if (!Number.isSafeInteger(parsed.deletedAt) || (parsed.deletedAt as number) < 0
      || typeof parsed.id !== 'string' || !parsed.id) {
      throw new Error('Invalid cursor')
    }
    return { deletedAt: parsed.deletedAt as number, id: parsed.id }
  } catch {
    throw ApiError.badRequest('Invalid cursor')
  }
}

export async function listMemoTrash(
  db: D1Database,
  userId: string,
  cursor: string | null | undefined,
  limit: number,
): Promise<MemoTrashPage> {
  const after = decodeCursor(cursor)
  const params: unknown[] = [userId, limit + 1]
  const where = ['user_id = ?1', 'parent_id IS NULL', 'deleted_at IS NOT NULL']
  if (after) {
    params.push(after.deletedAt, after.deletedAt, after.id)
    where.push('(deleted_at < ?3 OR (deleted_at = ?4 AND id < ?5))')
  }
  const { results } = await db
    .prepare(
      `SELECT id, content, snippet, encrypted, deleted_at, created_at, updated_at
         FROM memos_items
        WHERE ${where.join(' AND ')}
        ORDER BY deleted_at DESC, id DESC
        LIMIT ?2`,
    )
    .bind(...params)
    .all<TrashRow>()
  const rows = results.slice(0, limit)
  const items: MemoTrashEntry[] = rows.map((row) => ({
    id: row.id,
    content: row.encrypted ? '' : row.content,
    snippet: row.encrypted ? '' : row.snippet,
    encrypted: Boolean(row.encrypted),
    deletedAt: row.deleted_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }))
  return {
    items,
    nextCursor: results.length > limit && rows.length > 0 ? encodeCursor(rows[rows.length - 1]!) : null,
  }
}

export async function pruneExpiredMemoTrash(env: Env, now: number, limit = 20): Promise<number> {
  await env.DB.prepare('DELETE FROM memos_versions WHERE created_at < ?1')
    .bind(now - MEMO_VERSION_TTL_SECONDS)
    .run()
  const { results } = await env.DB.prepare(
    `SELECT id, user_id FROM memos_items
      WHERE parent_id IS NULL AND deleted_at IS NOT NULL AND deleted_at < ?1
      ORDER BY deleted_at ASC, id ASC LIMIT ?2`,
  )
    .bind(now - MEMO_TRASH_TTL_SECONDS, Math.max(1, Math.min(100, limit)))
    .all<{ id: string; user_id: string }>()
  let purged = 0
  for (const row of results) {
    const result = await purgeMemo(env.DB, row.user_id, row.id)
    if (!result) continue
    purged += 1
    if (result.attachmentObjects.length) await deleteMemoObjects(env, result.attachmentObjects, row.user_id)
  }
  return purged
}
