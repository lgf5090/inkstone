import type { Env } from '../env'
import { isValidId } from './id'
import { decryptCredential, encryptCredential, readStringField } from './crypto-vault'

export type CalendarCredentialPayload =
  | { kind: 'basic'; username: string; password: string }
  | {
    kind: 'oauth'
    accessToken: string
    refreshToken: string
    expiresAt: number
    scope: string
    tokenType?: string
  }

/**
 * The vault's scope pattern predates the calendar app: it has no `calendar` prefix, and its record
 * policy decides which fields a scope may hold. `mcp` is the one existing scope that accepts a single
 * opaque OAuth-sized bundle (`blob`, up to 16 KiB), which is exactly this payload's shape. The scope
 * still ends in a 26-character id from the vault's own alphabet, so one connection's ciphertext is
 * sealed under a key no other connection's id derives. A calendar scope in the vault would replace
 * this constant and nothing else.
 */
const CALENDAR_VAULT_SCOPE_PREFIX = 'mcp:'
const CALENDAR_VAULT_BLOB_MAX = 16 * 1024

/**
 * The credential of one calendar connection.
 *
 * The payload is one JSON blob inside the vault's opaque-bundle field. The scope is the connection id
 * so a ciphertext cannot be moved to another connection and read back out there. The plaintext exists
 * only inside the worker call that talks to the provider; no route returns it, and a log line never
 * receives it.
 */
export async function encryptCalendarCredential(
  env: Env,
  connectionId: string,
  payload: CalendarCredentialPayload,
): Promise<string> {
  if (!isValidId(connectionId) || !isCalendarCredentialPayload(payload)) {
    throw new Error('invalid_calendar_credential')
  }
  return encryptCalendarBlob(env, connectionId, payload)
}

export async function decryptCalendarCredential(
  env: Env,
  connectionId: string,
  stored: string,
): Promise<CalendarCredentialPayload | null> {
  if (!isValidId(connectionId) || stored.length > 24 * 1024) return null
  const value = await decryptCalendarBlob(env, connectionId, stored)
  return isCalendarCredentialPayload(value) ? value : null
}

/**
 * The PKCE verifier of one pending OAuth state.
 *
 * The state hash is already the row's public identifier and never leaves the server, so sealing under
 * its first 26 hex characters needs no extra column: those are valid vault-id characters, and the
 * callback hashes the state it received and can reopen exactly that one verifier. A raw verifier in
 * the table would let anyone who can read D1 mint the code exchange.
 */
export async function encryptCalendarOAuthVerifier(
  env: Env,
  stateHash: string,
  verifier: string,
): Promise<string> {
  if (!/^[a-f0-9]{64}$/.test(stateHash) || !/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) {
    throw new Error('invalid_calendar_oauth_verifier')
  }
  return encryptCalendarBlob(env, stateHash.slice(0, 26), { verifier })
}

/**
 * Seal a Cloudflare OAuth PKCE verifier under the hash of its own state.
 *
 * The scope is derived from the state hash, so a callback can reopen exactly the verifier it minted;
 * a raw verifier in the table would let anyone who can read D1 spend the authorization code.
 */
export async function encryptCloudflareOAuthVerifier(
  env: Env,
  stateHash: string,
  verifier: string,
): Promise<string> {
  if (!/^[a-f0-9]{64}$/.test(stateHash) || !/^[A-Za-z0-9_-]{43,128}$/.test(verifier)) {
    throw new Error('invalid_cloudflare_oauth_verifier')
  }
  return encryptCredential(env, `cloudflare-oauth-verifier:${stateHash.slice(0, 26)}`, { verifier })
}

export async function decryptCloudflareOAuthVerifier(
  env: Env,
  stateHash: string,
  stored: string,
): Promise<string | null> {
  if (!/^[a-f0-9]{64}$/.test(stateHash) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `cloudflare-oauth-verifier:${stateHash.slice(0, 26)}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const verifier = (value as Record<string, unknown>).verifier
  return typeof verifier === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(verifier) ? verifier : null
}

export async function decryptCalendarOAuthVerifier(
  env: Env,
  stateHash: string,
  stored: string,
): Promise<string | null> {
  if (!/^[a-f0-9]{64}$/.test(stateHash) || stored.length > 24 * 1024) return null
  const value = await decryptCalendarBlob(env, stateHash.slice(0, 26), stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const verifier = (value as Record<string, unknown>).verifier
  return typeof verifier === 'string' && /^[A-Za-z0-9_-]{43,128}$/.test(verifier) ? verifier : null
}

async function encryptCalendarBlob(env: Env, scopeId: string, payload: unknown): Promise<string> {
  const blob = JSON.stringify(payload)
  if (blob.length > CALENDAR_VAULT_BLOB_MAX) throw new Error('invalid_calendar_credential')
  return encryptCredential(env, `${CALENDAR_VAULT_SCOPE_PREFIX}${scopeId}`, { blob })
}

async function decryptCalendarBlob(env: Env, scopeId: string, stored: string): Promise<unknown> {
  const value = await decryptCredential(env, `${CALENDAR_VAULT_SCOPE_PREFIX}${scopeId}`, stored)
  const blob = readStringField(value, 'blob')
  if (blob === null || blob.length > CALENDAR_VAULT_BLOB_MAX) return null
  try {
    return JSON.parse(blob) as unknown
  } catch {
    return null
  }
}

function isCalendarCredentialPayload(value: unknown): value is CalendarCredentialPayload {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const record = value as Record<string, unknown>
  if (record.kind === 'basic') {
    return typeof record.username === 'string'
      && record.username.length > 0
      && record.username.length <= 256
      && typeof record.password === 'string'
      && record.password.length > 0
      && record.password.length <= 4096
  }
  if (record.kind !== 'oauth') return false
  return typeof record.accessToken === 'string'
    && record.accessToken.length > 0
    && record.accessToken.length <= 7000
    && typeof record.refreshToken === 'string'
    && record.refreshToken.length <= 7000
    && typeof record.expiresAt === 'number'
    && Number.isSafeInteger(record.expiresAt)
    && record.expiresAt >= 0
    && typeof record.scope === 'string'
    && record.scope.length <= 1024
    && (record.tokenType === undefined
      || (typeof record.tokenType === 'string' && record.tokenType.length > 0 && record.tokenType.length <= 64))
}
