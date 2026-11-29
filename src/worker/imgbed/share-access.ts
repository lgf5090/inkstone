import type { Context } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import type { AppBindings } from '../env'
import { sha256Hex, toBase64Url } from '../lib/encoding'
import { createShareAssetSession, verifyShareAssetSession } from '../lib/share-asset-session'

const SHARE_TOKEN_PATTERN = /^imgsh_[A-Za-z0-9_-]{43}$/
const PASSWORD_SESSION_MS = 12 * 60 * 60 * 1000
const MAX_SHARE_LIFETIME_MS = 365 * 24 * 60 * 60 * 1000

export interface ShareAccessRecord {
  id: string
  tokenHash: string
  passwordHash: string
  expiresAt: number | null
  revokedAt: number | null
}

export function parseShareExpiry(value: unknown, now = Date.now()): { ok: true; value: number | null } | { ok: false } {
  if (value === undefined || value === null || value === '') return { ok: true, value: null }
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) return { ok: false }
  if (value <= now || value > now + MAX_SHARE_LIFETIME_MS) return { ok: false }
  return { ok: true, value }
}

export function newShareToken(): string {
  return `imgsh_${toBase64Url(crypto.getRandomValues(new Uint8Array(32)))}`
}

export function isShareToken(value: unknown): value is string {
  return typeof value === 'string' && SHARE_TOKEN_PATTERN.test(value)
}

export function shareTokenHash(token: string): Promise<string> {
  return sha256Hex(token)
}

export function shareCookieName(tokenHash: string): string {
  return `imgbed_share_${tokenHash.slice(0, 24)}`
}

export function shareIsValid(record: ShareAccessRecord, now = Date.now()): boolean {
  return record.revokedAt === null && (record.expiresAt === null || record.expiresAt > now)
}

export async function shareIsUnlocked(
  db: D1Database,
  cookie: string | undefined,
  record: ShareAccessRecord,
): Promise<boolean> {
  if (!record.passwordHash) return true
  return verifyShareAssetSession(db, cookie, record.id, record.passwordHash)
}

export async function issueShareCookie(
  c: Context<AppBindings>,
  record: ShareAccessRecord,
  tokenHash: string,
): Promise<void> {
  if (!record.passwordHash) return
  const now = Date.now()
  const expiresAt = Math.min(record.expiresAt ?? Number.MAX_SAFE_INTEGER, now + PASSWORD_SESSION_MS)
  const session = await createShareAssetSession(c.env.DB, record.id, record.passwordHash, expiresAt)
  setCookie(c, shareCookieName(tokenHash), session, {
    path: '/',
    httpOnly: true,
    sameSite: 'Strict',
    maxAge: Math.max(1, Math.floor((expiresAt - now) / 1000)),
    secure: new URL(c.req.url).protocol === 'https:',
  })
}

export async function readShareCookie(c: Context<AppBindings>, tokenHash: string): Promise<string | undefined> {
  return getCookie(c, shareCookieName(tokenHash))
}
