import type { Memo } from '@shared/memos/types'
import { createOpaqueToken, hashOpaqueToken } from './tokens'

const FILE_GRANT_PREFIX = 'memo_file_'
const FILE_GRANT_BYTES = 32
const FILE_GRANT_TTL_SECONDS = 5 * 60
const FILE_URL_PATTERN = /\/api\/memos\/files\/[0-9a-hjkmnp-tv-z]{26}/g

function withGrant(url: string, token: string): string {
  const hashIndex = url.indexOf('#')
  const base = hashIndex < 0 ? url : url.slice(0, hashIndex)
  const hash = hashIndex < 0 ? '' : url.slice(hashIndex)
  return `${base}${base.includes('?') ? '&' : '?'}grant=${encodeURIComponent(token)}${hash}`
}

async function createFileGrant(
  db: D1Database,
  userId: string,
  memoId: string,
  attachmentId: string,
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const token = createOpaqueToken(FILE_GRANT_PREFIX, FILE_GRANT_BYTES)
    const { meta } = await db
      .prepare(
        `INSERT OR IGNORE INTO memos_file_grants
           (token_hash, user_id, memo_id, attachment_id, expires_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?5)`,
      )
      .bind(await hashOpaqueToken(token), userId, memoId, attachmentId, now + FILE_GRANT_TTL_SECONDS)
      .run()
    if (meta.changes > 0) return token
  }
  throw new Error('Could not allocate a memo file grant')
}

export async function grantMemoFileUrl(
  db: D1Database,
  url: string,
  userId: string,
  memoId: string,
  attachmentId: string,
): Promise<string> {
  return withGrant(url, await createFileGrant(db, userId, memoId, attachmentId))
}

export async function grantSharedMemoFiles(
  db: D1Database,
  memo: Memo,
  userId: string,
  memoId: string,
): Promise<Memo> {
  const ids = [...new Set([...memo.content.matchAll(FILE_URL_PATTERN)].map((match) => match[0].split('/').at(-1)!))]
  const grants = new Map<string, string>()
  for (const id of ids) grants.set(id, await createFileGrant(db, userId, memoId, id))
  const content = memo.content.replace(FILE_URL_PATTERN, (url) => withGrant(url, grants.get(url.split('/').at(-1)!)!))
  const attachments = await Promise.all(memo.attachments.map(async (attachment) => ({
    ...attachment,
    url: await grantMemoFileUrl(db, attachment.url, userId, memoId, attachment.id),
    thumbnailUrl: attachment.thumbnailUrl
      ? await grantMemoFileUrl(db, attachment.thumbnailUrl, userId, memoId, attachment.id)
      : null,
  })))
  return { ...memo, content, attachments }
}

export async function verifyMemoFileGrant(
  db: D1Database,
  token: string,
  userId: string,
  memoId: string,
  attachmentId: string,
): Promise<boolean> {
  if (!token.startsWith(FILE_GRANT_PREFIX) || token.length > 128) return false
  const row = await db
    .prepare(
      `SELECT 1 AS ok FROM memos_file_grants
        WHERE token_hash = ?1 AND user_id = ?2 AND memo_id = ?3 AND attachment_id = ?4
          AND expires_at > ?5 LIMIT 1`,
    )
    .bind(await hashOpaqueToken(token), userId, memoId, attachmentId, Math.floor(Date.now() / 1000))
    .first<{ ok: number }>()
  return Boolean(row)
}

export async function pruneExpiredMemoFileGrants(db: D1Database, now: number): Promise<void> {
  await db.prepare('DELETE FROM memos_file_grants WHERE expires_at <= ?1').bind(now).run()
}
