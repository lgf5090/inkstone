/**
 * Dedicated music-scope credentials for the OpenSubsonic-compatible API.
 *
 * Tokens are generated here, sealed in the credential vault and never stored or logged in clear.
 * They are separate from the account password and session cookies and can be revoked individually.
 */
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { fromBase64, timingSafeEqual, toBase64Url } from '../lib/encoding'
import { newId } from '../lib/id'
import { decryptMusicSubsonicToken, encryptMusicSubsonicToken } from '../lib/crypto'
import { consumeD1MinuteBudget } from '../lib/rate-limit'
import { md5Hex } from './providers/md5'

export const SUBSONIC_TOKEN_PREFIX = 'inksub_'
const SUBSONIC_TOKEN_PATTERN = /^inksub_([0-9a-hjkmnp-tv-z]{26})_([A-Za-z0-9_-]{20,128})$/
const SUBSONIC_AUTH_IP_LIMIT = 30
const SUBSONIC_AUTH_USER_LIMIT = 15
const SUBSONIC_AUTH_LIMIT_MESSAGE = 'Too many Subsonic authentication failures. Try again in a minute.'

export interface SubsonicTokenSummary {
  id: string
  name: string
  createdAt: number
  lastUsedAt: number
}

export interface SubsonicTokenCreated extends SubsonicTokenSummary {
  token: string
}

interface TokenRow {
  user_id: string
  id: string
  name: string
  secret_ciphertext: string
  created_at: number
  last_used_at: number
}

export interface SubsonicAccountUser {
  id: string
  username: string
}

export type SubsonicAuthResult =
  | { ok: true; user: SubsonicAccountUser; tokenId: string | null }
  | { ok: false; code: 10 | 40; message: string }

function normalizeTokenName(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('A token name is required')
  const name = value.trim()
  if (!name || name.length > 80) throw ApiError.badRequest('Token names must be between 1 and 80 characters')
  return name
}

function generateSecret(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(24))
  return toBase64Url(bytes)
}

export async function getSubsonicAccountUser(env: Env, userId: string): Promise<SubsonicAccountUser | null> {
  const row = await env.DB.prepare('SELECT id, username FROM users WHERE id = ?1').bind(userId).first<{ id: string; username: string }>()
  return row ? { id: row.id, username: row.username } : null
}

export async function listSubsonicTokens(env: Env, userId: string): Promise<SubsonicTokenSummary[]> {
  const { results } = await env.DB.prepare(
    `SELECT id, name, created_at, last_used_at FROM music_subsonic_token
      WHERE user_id = ?1 ORDER BY created_at DESC, id DESC`,
  ).bind(userId).all<{ id: string; name: string; created_at: number; last_used_at: number }>()
  return results.map((row) => ({
    id: row.id,
    name: row.name,
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
  }))
}

export async function createSubsonicToken(env: Env, userId: string, rawName: unknown): Promise<SubsonicTokenCreated> {
  const name = normalizeTokenName(rawName)
  const id = newId()
  const token = `${SUBSONIC_TOKEN_PREFIX}${id}_${generateSecret()}`
  const ciphertext = await encryptMusicSubsonicToken(env, id, token)
  const createdAt = Date.now()
  await env.DB.prepare(
    `INSERT INTO music_subsonic_token (user_id, id, name, secret_ciphertext, created_at, last_used_at)
     VALUES (?1, ?2, ?3, ?4, ?5, 0)`,
  ).bind(userId, id, name, ciphertext, createdAt).run()
  return { id, name, token, createdAt, lastUsedAt: 0 }
}

export async function revokeSubsonicToken(env: Env, userId: string, id: string): Promise<boolean> {
  const result = await env.DB.prepare(
    `DELETE FROM music_subsonic_token WHERE user_id = ?1 AND id = ?2`,
  ).bind(userId, id).run()
  return (result.meta.changes ?? 0) > 0
}

export function clientIpOf(request: Request, env?: Env): string {
  const direct = request.headers.get('cf-connecting-ip')?.trim()
  if (direct) return direct.slice(0, 120)
  const forwarded = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
  if (forwarded) return forwarded.slice(0, 120)
  void env
  return 'unknown'
}

async function recordFailure(env: Env, request: Request, username: string): Promise<void> {
  const ip = clientIpOf(request, env)
  const user = username.trim().toLocaleLowerCase() || '-'
  await consumeD1MinuteBudget(
    env.DB,
    'subsonic-auth-ip',
    ip,
    SUBSONIC_AUTH_IP_LIMIT,
    SUBSONIC_AUTH_LIMIT_MESSAGE,
  )
  await consumeD1MinuteBudget(
    env.DB,
    'subsonic-auth-user',
    user,
    SUBSONIC_AUTH_USER_LIMIT,
    SUBSONIC_AUTH_LIMIT_MESSAGE,
  )
}

async function touchToken(env: Env, tokenId: string): Promise<void> {
  await env.DB.prepare(
    `UPDATE music_subsonic_token SET last_used_at = ?2 WHERE id = ?1`,
  ).bind(tokenId, Date.now()).run()
}

function parseTokenParts(token: string): { id: string; secret: string } | null {
  const match = SUBSONIC_TOKEN_PATTERN.exec(token.trim())
  return match ? { id: match[1]!, secret: `inksub_${match[1]}_${match[2]}` } : null
}

async function verifyTokenId(env: Env, tokenId: string, candidate: string, expectedUsername: string): Promise<SubsonicAuthResult | null> {
  const row = await env.DB.prepare(
    `SELECT t.user_id, t.id, t.name, t.secret_ciphertext, t.created_at, t.last_used_at, u.username
       FROM music_subsonic_token t JOIN users u ON u.id = t.user_id
      WHERE t.id = ?1`,
  ).bind(tokenId).first<TokenRow & { username: string }>()
  if (!row) return null
  if (expectedUsername && row.username !== expectedUsername) return null
  const stored = await decryptMusicSubsonicToken(env, row.id, row.secret_ciphertext)
  if (!stored || !timingSafeEqual(stored, candidate)) return null
  await touchToken(env, row.id)
  return { ok: true, user: { id: row.user_id, username: row.username }, tokenId: row.id }
}

function basicAuthCredential(request: Request): { username: string; password: string } | null {
  const header = request.headers.get('authorization') ?? ''
  if (!/^Basic\s+/i.test(header)) return null
  try {
    const decoded = new TextDecoder().decode(fromBase64(header.replace(/^Basic\s+/i, '').trim()))
    const colon = decoded.indexOf(':')
    if (colon < 0) return null
    return { username: decoded.slice(0, colon), password: decoded.slice(colon + 1) }
  } catch {
    // Malformed Basic auth is treated like a wrong credential rather than an internal error.
    return null
  }
}

function decodeLegacyPassword(value: string): string | null {
  if (!value.startsWith('enc:')) return value
  const hex = value.slice(4)
  if (!/^[0-9a-f]+$/i.test(hex) || hex.length % 2 !== 0 || hex.length > 2048) return null
  const bytes = new Uint8Array(hex.length / 2)
  for (let index = 0; index < bytes.length; index += 1) bytes[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16)
  return new TextDecoder().decode(bytes)
}

async function verifyUserPassword(
  env: Env,
  username: string,
  password: string,
): Promise<SubsonicAuthResult | null> {
  if (!username || !password) return null
  const user = await env.DB.prepare(
    'SELECT id, username FROM users WHERE username = ?1',
  ).bind(username).first<{ id: string; username: string }>()
  if (!user) return null
  const { results } = await env.DB.prepare(
    `SELECT user_id, id, name, secret_ciphertext, created_at, last_used_at
       FROM music_subsonic_token WHERE user_id = ?1`,
  ).bind(user.id).all<TokenRow>()
  for (const row of results) {
    const stored = await decryptMusicSubsonicToken(env, row.id, row.secret_ciphertext)
    if (!stored) continue
    if (timingSafeEqual(stored, password)) {
      await touchToken(env, row.id)
      return { ok: true, user, tokenId: row.id }
    }
  }
  return null
}

async function verifyUserTokenDigest(
  env: Env,
  username: string,
  digest: string,
  salt: string,
): Promise<SubsonicAuthResult | null> {
  if (!username || !digest || !salt) return null
  const user = await env.DB.prepare(
    'SELECT id, username FROM users WHERE username = ?1',
  ).bind(username).first<{ id: string; username: string }>()
  if (!user) return null
  const { results } = await env.DB.prepare(
    `SELECT user_id, id, name, secret_ciphertext, created_at, last_used_at
       FROM music_subsonic_token WHERE user_id = ?1`,
  ).bind(user.id).all<TokenRow>()
  for (const row of results) {
    const stored = await decryptMusicSubsonicToken(env, row.id, row.secret_ciphertext)
    if (!stored) continue
    const expected = md5Hex(`${stored}${salt}`)
    if (timingSafeEqual(expected.toLowerCase(), digest.toLowerCase())) {
      await touchToken(env, row.id)
      return { ok: true, user, tokenId: row.id }
    }
  }
  return null
}

export async function authenticateSubsonicRequest(
  env: Env,
  request: Request,
  params: URLSearchParams,
): Promise<SubsonicAuthResult> {
  const explicitUsername = (params.get('u') ?? '').trim()
  const failed = async (username: string): Promise<SubsonicAuthResult> => {
    await recordFailure(env, request, username)
    return { ok: false, code: 40, message: 'Wrong username or password' }
  }

  const headerToken = request.headers.get('x-subsonic-api-key')?.trim()
    || (request.headers.get('authorization') ?? '').replace(/^Bearer\s+/i, '').trim()
  const queryToken = params.get('apiKey')?.trim() ?? ''
  const directToken = headerToken || queryToken
  if (directToken) {
    const parts = parseTokenParts(directToken)
    if (parts) {
      const verified = await verifyTokenId(env, parts.id, parts.secret, explicitUsername)
      if (verified) return verified
    }
    return await failed(explicitUsername)
  }

  const basic = basicAuthCredential(request)
  if (basic) {
    const verified = await verifyUserPassword(env, basic.username, basic.password)
    if (verified) return verified
    return await failed(basic.username)
  }

  const tokenParam = params.get('t') ?? ''
  const salt = params.get('s') ?? ''
  if (explicitUsername && tokenParam && salt) {
    const verified = await verifyUserTokenDigest(env, explicitUsername, tokenParam, salt)
    if (verified) return verified
    return await failed(explicitUsername)
  }
  const legacyPassword = params.get('p')
  if (explicitUsername && legacyPassword) {
    const decoded = decodeLegacyPassword(legacyPassword)
    if (decoded) {
      const verified = await verifyUserPassword(env, explicitUsername, decoded)
      if (verified) return verified
    }
    return await failed(explicitUsername)
  }
  if (tokenParam && !salt) {
    const parts = parseTokenParts(tokenParam)
    if (parts) {
      const verified = await verifyTokenId(env, parts.id, parts.secret, explicitUsername)
      if (verified) return verified
    }
  }
  return await failed(explicitUsername)
}
