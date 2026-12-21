import type { Memo } from '@shared/memos/types'
import { createOpaqueToken, hashOpaqueToken } from './tokens'

const FILE_GRANT_PREFIX = 'memo_file_'
const FILE_GRANT_BYTES = 32
const FILE_GRANT_TTL_SECONDS = 5 * 60
const FILE_GRANT_MAX_ATTEMPTS = 5
const FILE_URL_PATTERN = /\/api\/memos\/files\/[0-9a-hjkmnp-tv-z]{26}/g

function withGrant(url: string, token: string): string {
  const hashIndex = url.indexOf('#')
  const base = hashIndex < 0 ? url : url.slice(0, hashIndex)
  const hash = hashIndex < 0 ? '' : url.slice(hashIndex)
  return `${base}${base.includes('?') ? '&' : '?'}grant=${encodeURIComponent(token)}${hash}`
}

function attachmentIdFromUrl(url: string): string {
  return url.split('/').at(-1)!
}

async function insertFileGrants(
  db: D1Database,
  userId: string,
  memoId: string,
  attachmentIds: readonly string[],
): Promise<Map<string, string>> {
  const tokens = new Map<string, string>()
  if (!attachmentIds.length) return tokens
  const now = Math.floor(Date.now() / 1000)
  for (let attempt = 0; attempt < FILE_GRANT_MAX_ATTEMPTS; attempt += 1) {
    tokens.clear()
    const rows: Array<[string, string]> = []
    for (const attachmentId of attachmentIds) {
      const token = createOpaqueToken(FILE_GRANT_PREFIX, FILE_GRANT_BYTES)
      tokens.set(attachmentId, token)
      rows.push([await hashOpaqueToken(token), attachmentId])
    }
    const { meta } = await db
      .prepare(
        `INSERT OR IGNORE INTO memos_file_grants
           (token_hash, user_id, memo_id, attachment_id, expires_at, created_at)
         SELECT json_extract(value, '$[0]'), ?1, ?2, json_extract(value, '$[1]'), ?3, ?3
           FROM json_each(?4)`,
      )
      .bind(userId, memoId, now + FILE_GRANT_TTL_SECONDS, JSON.stringify(rows))
      .run()
    if (meta.changes === attachmentIds.length) return tokens
  }
  throw new Error('Could not allocate memo file grants')
}

export async function grantMemoFileUrl(
  db: D1Database,
  url: string,
  userId: string,
  memoId: string,
  attachmentId: string,
): Promise<string> {
  const tokens = await insertFileGrants(db, userId, memoId, [attachmentId])
  return withGrant(url, tokens.get(attachmentId)!)
}

export async function grantSharedMemoFiles(
  db: D1Database,
  memo: Memo,
  userId: string,
  memoId: string,
): Promise<Memo> {
  const attachmentIds = [...new Set(memo.attachments.map((attachment) => attachment.id))]
  if (!attachmentIds.length) return memo
  const tokens = await insertFileGrants(db, userId, memoId, attachmentIds)
  const content = memo.content.replace(FILE_URL_PATTERN, (url) => {
    const token = tokens.get(attachmentIdFromUrl(url))
    return token ? withGrant(url, token) : url
  })
  const attachments = memo.attachments.map((attachment) => {
    const token = tokens.get(attachment.id)!
    return {
      ...attachment,
      url: withGrant(attachment.url, token),
      thumbnailUrl: attachment.thumbnailUrl ? withGrant(attachment.thumbnailUrl, token) : null,
    }
  })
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