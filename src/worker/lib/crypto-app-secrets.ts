import type { Env } from '../env'
import { isValidId } from './id'
import { decryptCredential, encryptCredential } from './crypto-vault'

export async function encryptSecret(env: Env, info: string, value: unknown): Promise<string> {
  if (!isValidId(info)) throw new Error('invalid_credential_scope')
  return encryptCredential(env, `backup:${info}`, value)
}

export async function decryptSecret<T>(env: Env, info: string, stored: string): Promise<T | null> {
  if (!isValidId(info) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `backup:${info}`, stored)
  return isBackupCredentialRecord(value) ? (value as T) : null
}

export async function encryptCloudDriveCredentials(
  env: Env,
  storageId: string,
  value: Record<string, string | number>,
): Promise<string> {
  if (!isValidId(storageId)) throw new Error('invalid_credential_scope')
  return encryptCredential(env, `clouddrive:${storageId}`, value)
}

export async function decryptCloudDriveCredentials(
  env: Env,
  storageId: string,
  stored: string,
): Promise<Record<string, string | number> | null> {
  if (!isValidId(storageId) || !stored || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `clouddrive:${storageId}`, stored)
  return isCloudDriveCredentialRecord(value) ? value : null
}

export interface WebsshSecretRecord {
  password?: string
  privateKey?: string
  passphrase?: string
}

const WEBSSH_SECRET_FIELDS = new Set(['password', 'privateKey', 'passphrase'])
const WEBSSH_SECRET_FIELD_LIMIT = 16 * 1024

function isWebsshSecretRecord(value: unknown): value is WebsshSecretRecord {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entries = Object.entries(value)
  if (!entries.length || entries.length > WEBSSH_SECRET_FIELDS.size) return false
  return entries.every(([key, field]) => WEBSSH_SECRET_FIELDS.has(key)
    && typeof field === 'string'
    && field.length > 0
    && field.length <= WEBSSH_SECRET_FIELD_LIMIT)
}

export async function encryptWebsshSecret(
  env: Env,
  credentialId: string,
  value: WebsshSecretRecord,
): Promise<string> {
  if (!isValidId(credentialId) || !isWebsshSecretRecord(value)) throw new Error('invalid_webssh_credential')
  return encryptCredential(env, `webssh:${credentialId}`, value)
}

export async function decryptWebsshSecret(
  env: Env,
  credentialId: string,
  stored: string,
): Promise<WebsshSecretRecord | null> {
  if (!isValidId(credentialId) || !stored || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `webssh:${credentialId}`, stored)
  return isWebsshSecretRecord(value) ? value : null
}

export const YOUTUBE_SETTINGS_SECRET_SCOPE = '00000000000000000000000002'

/** The instance's YouTube API key: sealed, never returned, and separate from the Worker secret. */
export async function encryptYoutubeApiKey(env: Env, apiKey: string): Promise<string> {
  const trimmed = apiKey.trim()
  if (!trimmed || trimmed.length > 512 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('invalid_youtube_api_key')
  }
  return encryptCredential(env, `youtube:${YOUTUBE_SETTINGS_SECRET_SCOPE}`, { apiKey: trimmed })
}

export async function decryptYoutubeApiKey(env: Env, stored: string): Promise<string | null> {
  if (stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `youtube:${YOUTUBE_SETTINGS_SECRET_SCOPE}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const apiKey = (value as Record<string, unknown>).apiKey
  return typeof apiKey === 'string' && apiKey.length > 0 && apiKey.length <= 512 ? apiKey : null
}

export async function encryptTotpSecret(env: Env, userId: string, secret: string): Promise<string> {
  if (!isValidId(userId) || !/^[A-Z2-7]{32}$/.test(secret)) {
    throw new Error('invalid_totp_credential')
  }
  return encryptCredential(env, `totp:${userId}`, { secret })
}

export async function decryptTotpSecret(
  env: Env,
  userId: string,
  stored: string,
): Promise<string | null> {
  if (!isValidId(userId) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `totp:${userId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const secret = (value as Record<string, unknown>).secret
  return typeof secret === 'string' && /^[A-Z2-7]{32}$/.test(secret) ? secret : null
}

/**
 * The chat assistant's provider key.
 *
 * A key is stored only as vault ciphertext. Normal assistant calls decrypt it inside the worker; the
 * explicit reveal route returns plaintext only after current-password step-up, a single-use ticket and an
 * audit line, and a backup never carries it. When the vault binding is missing the write fails loudly
 * rather than falling back to storing the key in the clear.
 */
export async function encryptAssistantKey(env: Env, userId: string, apiKey: string): Promise<string> {
  if (!isValidId(userId)) throw new Error('invalid_ai_credential')
  const trimmed = apiKey.trim()
  if (!trimmed || trimmed.length > 4096) throw new Error('invalid_ai_credential')
  return encryptCredential(env, `ai:${userId}`, { apiKey: trimmed })
}

export async function decryptAssistantKey(env: Env, userId: string, stored: string): Promise<string | null> {
  if (!isValidId(userId) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `ai:${userId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const apiKey = (value as Record<string, unknown>).apiKey
  return typeof apiKey === 'string' && apiKey.length > 0 && apiKey.length <= 4096 ? apiKey : null
}

/** The navigation app's WebDAV password, scoped to one account. */
export async function encryptNavSecret(env: Env, userId: string, password: string): Promise<string> {
  if (!isValidId(userId)) throw new Error('invalid_nav_credential')
  const trimmed = password.trim()
  if (!trimmed || trimmed.length > 4096) throw new Error('invalid_nav_credential')
  return encryptCredential(env, `nav:${userId}`, { password: trimmed })
}

export async function decryptNavSecret(env: Env, userId: string, stored: string): Promise<string | null> {
  if (!isValidId(userId) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `nav:${userId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const password = (value as Record<string, unknown>).password
  return typeof password === 'string' && password.length > 0 && password.length <= 4096 ? password : null
}

function isCloudDriveCredentialRecord(value: unknown): value is Record<string, string | number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entries = Object.entries(value)
  if (entries.length === 0 || entries.length > 16) return false
  return entries.every(([key, field]) =>
    /^[A-Za-z][A-Za-z0-9]{0,31}$/.test(key)
    && ((typeof field === 'string' && field.length <= 8192) || (typeof field === 'number' && Number.isFinite(field))),
  )
}

function isBackupCredentialRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const allowed = new Set(['password', 'accessKeyId', 'secretAccessKey'])
  const entries = Object.entries(value)
  return entries.length > 0 &&
    entries.length <= allowed.size &&
    entries.every(
      ([key, field]) =>
        allowed.has(key) && typeof field === 'string' && field.length > 0 && field.length <= 4096,
    )
}
