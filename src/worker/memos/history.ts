import { MEMO_VERSION_TTL_SECONDS } from '@shared/memos/constants'
import type { Memo, MemoVersion } from '@shared/memos/types'
import { ApiError } from '../lib/errors'
import { loadMemoRow } from './store/hydrate'
import { patchMemo } from './store/mutations'

interface VersionRow {
  id: string
  rev: number
  created_at: number
  encrypted: number
  content: string
}

const VERSION_PREVIEW_LENGTH = 160

export async function listMemoVersions(
  db: D1Database,
  userId: string,
  memoId: string,
): Promise<MemoVersion[] | null> {
  if (!(await loadMemoRow(db, userId, memoId))) return null
  const { results } = await db
    .prepare(
      `SELECT id, rev, created_at, encrypted, content
         FROM memos_versions
        WHERE user_id = ?1 AND memo_id = ?2 AND created_at >= ?3
        ORDER BY created_at DESC, id DESC LIMIT 50`,
    )
    .bind(userId, memoId, Math.floor(Date.now() / 1000) - MEMO_VERSION_TTL_SECONDS)
    .all<VersionRow>()
  return results.map((row) => ({
    id: row.id,
    rev: row.rev,
    createdAt: row.created_at,
    encrypted: Boolean(row.encrypted),
    preview: row.encrypted ? '' : row.content.slice(0, VERSION_PREVIEW_LENGTH),
  }))
}

interface RestoreVersionRow {
  content: string
  content_cipher: string
  encrypted: number
  tags_json: string
}

export async function restoreMemoVersion(
  db: D1Database,
  userId: string,
  memoId: string,
  versionId: string,
): Promise<Memo | null> {
  const current = await loadMemoRow(db, userId, memoId)
  if (!current) return null
  const version = await db
    .prepare(
      `SELECT content, content_cipher, encrypted, tags_json
         FROM memos_versions
        WHERE id = ?1 AND user_id = ?2 AND memo_id = ?3 AND created_at >= ?4`,
    )
    .bind(versionId, userId, memoId, Math.floor(Date.now() / 1000) - MEMO_VERSION_TTL_SECONDS)
    .first<RestoreVersionRow>()
  if (!version) throw ApiError.notFound('Version not found')
  let tags: unknown = []
  try {
    tags = JSON.parse(version.tags_json)
  } catch {
    throw new Error(`Version ${versionId} has invalid tag data`)
  }
  const result = await patchMemo(db, userId, memoId, version.encrypted
    ? { rev: current.rev, encrypted: true, contentCipher: version.content_cipher, tags }
    : { rev: current.rev, content: version.content })
  if (result.status === 'missing') return null
  if (result.status === 'conflict') throw ApiError.conflict('Memo changed while the version was being restored')
  return result.memo
}
