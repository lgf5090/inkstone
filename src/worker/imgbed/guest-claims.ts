import type { Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { sha256Hex, timingSafeEqual, toBase64Url } from '../lib/encoding'
import { sanitizeFolderPath } from '@shared/imgbed/model'
import { newId } from '../lib/id'

export const GUEST_CLAIM_COOKIE = 'imgbed_guest_upload'
export const GUEST_CLAIM_SESSION_MS = 60 * 60 * 1000
const GUEST_CLAIM_PATTERN = /^imggc_[A-Za-z0-9_-]{43}$/
const MAX_GUEST_QUOTA_BYTES = 1024 * 1024 * 1024 * 1024

export interface GuestClaim {
  tokenHash: string
  tokenPrefix: string
  folder: string
  quotaBytes: number
  expiresAt: number
  revokedAt: number | null
  createdAt: number
  createdBy: string
}

export interface GuestClaimStatus extends Omit<GuestClaim, 'tokenHash'> {
  status: 'active' | 'expired' | 'revoked'
  usedBytes: number
  reservedBytes: number
  uploadedFiles: number
}

interface GuestClaimRow {
  token_hash: string
  token_prefix: string
  folder: string
  quota_bytes: number
  expires_at: number
  revoked_at: number | null
  created_at: number
  created_by: string
}

function toGuestClaim(row: GuestClaimRow): GuestClaim {
  return {
    tokenHash: row.token_hash,
    tokenPrefix: row.token_prefix,
    folder: row.folder,
    quotaBytes: row.quota_bytes,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    createdBy: row.created_by,
  }
}

export function guestClaimActorKey(tokenHash: string): string {
  return `guest-claim:${tokenHash}`
}

export function albumClaimPrefix(albumId: string): string {
  return `${albumId}.`
}

export function isGuestClaimToken(value: unknown): value is string {
  return typeof value === 'string' && GUEST_CLAIM_PATTERN.test(value)
}

export async function createGuestClaim(
  db: D1Database,
  albumId: string,
  input: { folder: string; quotaBytes: number; expiresAt: number; createdBy: string },
): Promise<{ token: string; claim: GuestClaim }> {
  const token = `imggc_${toBase64Url(crypto.getRandomValues(new Uint8Array(32)))}`
  const tokenHash = await sha256Hex(token)
  const claim: GuestClaim = {
    tokenHash,
    tokenPrefix: `${albumClaimPrefix(albumId)}${token.slice(5, 17)}`,
    folder: input.folder,
    quotaBytes: input.quotaBytes,
    expiresAt: input.expiresAt,
    revokedAt: null,
    createdAt: Date.now(),
    createdBy: input.createdBy,
  }
  await db.prepare(
    `INSERT INTO imgbed_guest_claims
       (token_hash, token_prefix, folder, quota_bytes, expires_at, revoked_at, created_at, created_by)
     VALUES (?1, ?2, ?3, ?4, ?5, NULL, ?6, ?7)`,
  ).bind(claim.tokenHash, claim.tokenPrefix, claim.folder, claim.quotaBytes, claim.expiresAt, claim.createdAt, claim.createdBy).run()
  return { token, claim }
}

export async function getActiveGuestClaim(db: D1Database, token: string): Promise<GuestClaim | null> {
  if (!isGuestClaimToken(token)) return null
  const row = await db.prepare(
    'SELECT * FROM imgbed_guest_claims WHERE token_hash = ?1',
  ).bind(await sha256Hex(token)).first<GuestClaimRow>()
  if (!row || row.revoked_at !== null || row.expires_at <= Date.now()) return null
  return toGuestClaim(row)
}

export async function getGuestClaimByHash(db: D1Database, tokenHash: string): Promise<GuestClaim | null> {
  if (!/^[a-f0-9]{64}$/.test(tokenHash)) return null
  const row = await db.prepare('SELECT * FROM imgbed_guest_claims WHERE token_hash = ?1').bind(tokenHash).first<GuestClaimRow>()
  if (!row || row.revoked_at !== null || row.expires_at <= Date.now()) return null
  return toGuestClaim(row)
}

export async function listGuestClaims(db: D1Database, albumId: string): Promise<GuestClaimStatus[]> {
  const { results } = await db.prepare(
    `SELECT c.*,
       COALESCE((SELECT SUM(f.file_size_bytes) FROM imgbed_files f
          WHERE f.uploader_id = 'guest-claim:' || c.token_hash AND f.directory = c.folder AND f.deleted_at IS NULL), 0) AS used_bytes,
       COALESCE((SELECT SUM(s.declared_size) FROM imgbed_upload_sessions s
          WHERE s.actor_key = 'guest-claim:' || c.token_hash AND s.status IN ('uploading', 'completing') AND s.expires_at > ?2), 0) AS reserved_bytes,
       (SELECT COUNT(*) FROM imgbed_files f
          WHERE f.uploader_id = 'guest-claim:' || c.token_hash AND f.directory = c.folder AND f.deleted_at IS NULL) AS uploaded_files
       FROM imgbed_guest_claims c WHERE c.token_prefix LIKE ?1 ORDER BY c.created_at DESC`,
  ).bind(`${albumClaimPrefix(albumId)}%`, Date.now()).all<GuestClaimRow & { used_bytes: number; reserved_bytes: number; uploaded_files: number }>()
  return (results ?? []).map((row) => ({
    tokenPrefix: row.token_prefix,
    folder: row.folder,
    quotaBytes: row.quota_bytes,
    expiresAt: row.expires_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
    createdBy: row.created_by,
    status: row.revoked_at !== null ? 'revoked' : row.expires_at <= Date.now() ? 'expired' : 'active',
    usedBytes: Number(row.used_bytes),
    reservedBytes: Number(row.reserved_bytes),
    uploadedFiles: Number(row.uploaded_files),
  }))
}

export async function revokeGuestClaim(db: D1Database, albumId: string, tokenPrefix: string): Promise<boolean> {
  const result = await db.prepare(
    'UPDATE imgbed_guest_claims SET revoked_at = ?3 WHERE token_prefix = ?1 AND token_prefix LIKE ?2 AND revoked_at IS NULL',
  ).bind(tokenPrefix, `${albumClaimPrefix(albumId)}%`, Date.now()).run()
  return (result.meta.changes ?? 0) > 0
}

export async function revokeAlbumGuestClaims(db: D1Database, albumId: string): Promise<void> {
  await db.prepare(
    'UPDATE imgbed_guest_claims SET revoked_at = ?2 WHERE token_prefix LIKE ?1 AND revoked_at IS NULL',
  ).bind(`${albumClaimPrefix(albumId)}%`, Date.now()).run()
}

export async function reserveGuestClaimQuota(db: D1Database, claim: GuestClaim, bytes: number, fileName: string): Promise<string> {
  const id = newId()
  const now = Date.now()
  const result = await db.prepare(
    `INSERT INTO imgbed_upload_sessions
       (id, actor_key, file_name, file_type, folder, name_type, channel, channel_name, channel_id,
        declared_size, total_parts, part_size, remote_upload_id, object_key, status, file_id, created_at, expires_at)
     SELECT ?1, ?2, ?3, 'application/octet-stream', ?4, 'default', '', '', '', ?5, 0, 0, '', '', 'uploading', NULL, ?6, ?7
      WHERE COALESCE((SELECT SUM(file_size_bytes) FROM imgbed_files
          WHERE uploader_id = ?2 AND directory = ?4 AND deleted_at IS NULL), 0)
          + COALESCE((SELECT SUM(declared_size) FROM imgbed_upload_sessions
          WHERE actor_key = ?2 AND status IN ('uploading', 'completing') AND expires_at > ?6), 0) + ?5 <= ?8`,
  ).bind(id, guestClaimActorKey(claim.tokenHash), fileName, claim.folder, bytes, now, now + GUEST_CLAIM_SESSION_MS, claim.quotaBytes).run()
  if ((result.meta.changes ?? 0) === 0) throw new ApiError(413, 'quota_exceeded', 'Guest upload quota exceeded')
  return id
}

export async function releaseGuestClaimReservation(db: D1Database, id: string): Promise<void> {
  await db.prepare("DELETE FROM imgbed_upload_sessions WHERE id = ?1 AND status = 'uploading' AND total_parts = 0").bind(id).run()
}

export async function assertGuestClaimQuota(db: D1Database, claim: GuestClaim, additionalBytes: number): Promise<void> {
  const row = await db.prepare(
    `SELECT
       COALESCE((SELECT SUM(file_size_bytes) FROM imgbed_files
          WHERE uploader_id = ?1 AND directory = ?2 AND deleted_at IS NULL), 0) AS used_bytes,
       COALESCE((SELECT SUM(declared_size) FROM imgbed_upload_sessions
          WHERE actor_key = ?1 AND status IN ('uploading', 'completing') AND expires_at > ?3), 0) AS reserved_bytes`,
  ).bind(guestClaimActorKey(claim.tokenHash), claim.folder, Date.now()).first<{ used_bytes: number; reserved_bytes: number }>()
  const used = Number(row?.used_bytes ?? 0)
  const reserved = Number(row?.reserved_bytes ?? 0)
  if (used + reserved + additionalBytes > claim.quotaBytes) {
    throw new ApiError(413, 'quota_exceeded', 'Guest upload quota exceeded')
  }
}

export function validateGuestClaimInput(
  value: { folder?: unknown; quotaMB?: unknown; expiresAt?: unknown },
  now = Date.now(),
): { folder: string; quotaBytes: number; expiresAt: number } | null {
  if (typeof value.folder !== 'string' || typeof value.quotaMB !== 'number' || !Number.isSafeInteger(value.quotaMB)
    || typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt)) return null
  const quotaBytes = value.quotaMB * 1024 * 1024
  if (quotaBytes <= 0 || quotaBytes > MAX_GUEST_QUOTA_BYTES) return null
  if (value.expiresAt <= now || value.expiresAt > now + 365 * 24 * 60 * 60 * 1000) return null
  const folder = sanitizeFolderPath(value.folder)
  if (!folder) return null
  return { folder: `${folder.replace(/\/+$/, '')}/`, quotaBytes, expiresAt: value.expiresAt }
}

async function guestSessionSignature(tokenHash: string, expiresAt: number): Promise<string> {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(tokenHash), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`guest-upload:${expiresAt}`))
  return toBase64Url(signature)
}

export async function issueGuestClaimCookie(c: Context<AppBindings>, claim: GuestClaim): Promise<number> {
  const expiresAt = Math.min(claim.expiresAt, Date.now() + GUEST_CLAIM_SESSION_MS)
  const signature = await guestSessionSignature(claim.tokenHash, expiresAt)
  setCookie(c, GUEST_CLAIM_COOKIE, `${claim.tokenHash}.${expiresAt}.${signature}`, {
    path: '/',
    httpOnly: true,
    sameSite: 'Strict',
    secure: new URL(c.req.url).protocol === 'https:',
    maxAge: Math.max(1, Math.floor((expiresAt - Date.now()) / 1000)),
  })
  return expiresAt
}

export async function readGuestClaimCookie(c: Context<AppBindings>): Promise<GuestClaim | null> {
  const cookie = getCookie(c, GUEST_CLAIM_COOKIE)
  if (!cookie) return null
  const parts = cookie.split('.')
  if (parts.length !== 3) return null
  const [tokenHash, rawExpiry, signature] = parts
  const expiresAt = Number(rawExpiry)
  if (!tokenHash || !Number.isSafeInteger(expiresAt) || expiresAt <= Date.now()) return null
  const claim = await getGuestClaimByHash(c.env.DB, tokenHash)
  if (!claim || expiresAt > claim.expiresAt) return null
  const expected = await guestSessionSignature(tokenHash, expiresAt)
  return timingSafeEqual(signature, expected) ? claim : null
}
