import { newSlug } from '../lib/id'
import { newShareToken, shareIsValid, shareTokenHash, type ShareAccessRecord } from './share-access'

export interface ImgbedShare {
  id: string
  fileId: string
  hasPassword: boolean
  expiresAt: number | null
  revokedAt: number | null
  createdAt: number
}

interface ShareRow {
  id: string
  token_hash: string
  file_id: string
  password_hash: string
  expires_at: number | null
  revoked_at: number | null
  created_at: number
}

export interface ResolvedImgbedShare extends ShareAccessRecord {
  fileId: string
  createdAt: number
}

function toShare(row: ShareRow): ImgbedShare {
  return {
    id: row.id,
    fileId: row.file_id,
    hasPassword: Boolean(row.password_hash),
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  }
}

function toResolved(row: ShareRow): ResolvedImgbedShare {
  return {
    id: row.id,
    tokenHash: row.token_hash,
    fileId: row.file_id,
    passwordHash: row.password_hash,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  }
}

export async function createFileShare(
  db: D1Database,
  input: { fileId: string; passwordHash: string; expiresAt: number | null },
): Promise<{ share: ImgbedShare; token: string }> {
  const token = newShareToken()
  const tokenHash = await shareTokenHash(token)
  const now = Date.now()
  const id = newSlug()
  await db.prepare(
    `INSERT INTO imgbed_share_tokens
       (id, token_hash, file_id, password_hash, expires_at, revoked_at, created_at)
     VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6)`,
  ).bind(id, tokenHash, input.fileId, input.passwordHash, input.expiresAt, now).run()
  return {
    token,
    share: {
      id, fileId: input.fileId, hasPassword: Boolean(input.passwordHash),
      expiresAt: input.expiresAt, revokedAt: null, createdAt: now,
    },
  }
}

export async function rotateFileShare(db: D1Database, id: string): Promise<{ share: ImgbedShare; token: string } | null> {
  const row = await db.prepare('SELECT * FROM imgbed_share_tokens WHERE id = ?1 AND revoked_at IS NULL').bind(id).first<ShareRow>()
  if (!row) return null
  const token = newShareToken()
  const tokenHash = await shareTokenHash(token)
  const now = Date.now()
  const nextId = newSlug()
  const result = await db.batch([
    db.prepare('UPDATE imgbed_share_tokens SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL').bind(id, now),
    db.prepare(`INSERT INTO imgbed_share_tokens
      (id, token_hash, file_id, password_hash, expires_at, revoked_at, created_at)
      VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6)`).bind(nextId, tokenHash, row.file_id, row.password_hash, row.expires_at, now),
  ])
  if ((result[0]?.meta.changes ?? 0) === 0) return null
  return {
    token,
    share: { id: nextId, fileId: row.file_id, hasPassword: Boolean(row.password_hash), expiresAt: row.expires_at, revokedAt: null, createdAt: now },
  }
}

export async function listFileShares(db: D1Database, fileId: string): Promise<ImgbedShare[]> {
  const { results } = await db.prepare(
    `SELECT id, token_hash, file_id, password_hash, expires_at, revoked_at, created_at
       FROM imgbed_share_tokens WHERE file_id = ?1 AND revoked_at IS NULL
      ORDER BY created_at DESC`,
  ).bind(fileId).all<ShareRow>()
  return (results ?? []).map(toShare)
}

export async function revokeFileShare(db: D1Database, id: string): Promise<boolean> {
  const result = await db.prepare(
    'UPDATE imgbed_share_tokens SET revoked_at = ?2 WHERE id = ?1 AND revoked_at IS NULL',
  ).bind(id, Date.now()).run()
  return (result.meta.changes ?? 0) > 0
}

export async function resolveFileShare(db: D1Database, token: string): Promise<ResolvedImgbedShare | null> {
  const tokenHash = await shareTokenHash(token)
  const row = await db.prepare(
    `SELECT id, token_hash, file_id, password_hash, expires_at, revoked_at, created_at
       FROM imgbed_share_tokens WHERE token_hash = ?1`,
  ).bind(tokenHash).first<ShareRow>()
  if (!row) return null
  const share = toResolved(row)
  return shareIsValid(share) ? share : null
}
