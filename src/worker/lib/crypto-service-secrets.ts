import type { Env } from '../env'
import { isValidId } from './id'
import { decryptCredential, encryptCredential } from './crypto-vault'

export const IMGBED_SETTINGS_SECRET_SCOPE = '00000000000000000000000000'

export type ImgbedSecretRecord = Record<string, string | boolean>

export async function encryptImgbedSecret(
  env: Env,
  scopeId: string,
  value: ImgbedSecretRecord,
): Promise<string> {
  if (!isValidId(scopeId)) throw new Error('invalid_imgbed_credential')
  const entries = Object.entries(value).filter(([, field]) => typeof field === 'string' && field.length > 0 || typeof field === 'boolean')
  if (!entries.length || entries.length > 24) throw new Error('invalid_imgbed_credential')
  return encryptCredential(env, `imgbed:${scopeId}`, Object.fromEntries(entries))
}

export async function decryptImgbedSecret(
  env: Env,
  scopeId: string,
  stored: string,
): Promise<ImgbedSecretRecord | null> {
  if (!isValidId(scopeId) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `imgbed:${scopeId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const entries = Object.entries(value as Record<string, unknown>)
  if (!entries.length || entries.length > 24) return null
  const out: ImgbedSecretRecord = {}
  for (const [key, field] of entries) {
    if (typeof field !== 'string' && typeof field !== 'boolean') return null
    out[key] = field
  }
  return out
}


export async function encryptEmailSecret(env: Env, ownerId: string, secret: string): Promise<string> {
  if (!isValidId(ownerId)) throw new Error('invalid_email_credential')
  const trimmed = secret.trim()
  if (!trimmed || trimmed.length > 4096) throw new Error('invalid_email_credential')
  return encryptCredential(env, `email:${ownerId}`, { secret: trimmed })
}

export async function decryptEmailSecret(env: Env, ownerId: string, stored: string): Promise<string | null> {
  if (!isValidId(ownerId) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `email:${ownerId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const secret = (value as Record<string, unknown>).secret
  return typeof secret === 'string' && secret.length > 0 && secret.length <= 4096 ? secret : null
}

/**
 * The access token of one Alist mount.
 *
 * Scoped to the mount's own id, not to the account: two mounts on two servers are two credentials,
 * and deleting one must not disturb the other. The value is never read back by a route; only the
 * drive resolver asks for it, inside the request that talks to that server.
 */
export async function encryptMusicMountToken(env: Env, mountId: string, token: string): Promise<string> {
  if (!isValidId(mountId)) throw new Error('invalid_music_credential')
  const trimmed = token.trim()
  if (!trimmed || trimmed.length > 4 * 1024) throw new Error('invalid_music_credential')
  return encryptCredential(env, `music-mount:${mountId}`, { token: trimmed })
}

export async function decryptMusicMountToken(env: Env, mountId: string, stored: string): Promise<string | null> {
  if (!isValidId(mountId) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `music-mount:${mountId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const token = (value as Record<string, unknown>).token
  return typeof token === 'string' && token.length > 0 && token.length <= 4 * 1024 ? token : null
}

/** A dedicated OpenSubsonic API credential, sealed to its token row so revocation discards the key. */
export async function encryptMusicSubsonicToken(env: Env, tokenId: string, secret: string): Promise<string> {
  if (!isValidId(tokenId)) throw new Error('invalid_music_credential')
  const trimmed = secret.trim()
  if (!trimmed || trimmed.length > 512) throw new Error('invalid_music_credential')
  return encryptCredential(env, `music-subsonic:${tokenId}`, { token: trimmed })
}

export async function decryptMusicSubsonicToken(env: Env, tokenId: string, stored: string): Promise<string | null> {
  if (!isValidId(tokenId) || !stored || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `music-subsonic:${tokenId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const token = (value as Record<string, unknown>).token
  return typeof token === 'string' && token.length > 0 && token.length <= 512 ? token : null
}

const MUSIC_MOUNT_SECRET_MAX_LENGTH = 8 * 1024

/**
 * An opaque multi-field mount credential (such as Subsonic's JSON username/password) sealed to the
 * owning Inkstone user id. The vault record field stays `token` so it reuses the existing music-mount
 * vault policy, but callers pass and receive the exact secret string itself, never a `{ token }` object.
 */
export async function encryptMusicMountSecret(env: Env, userId: string, secret: string): Promise<string> {
  if (!isValidId(userId) || !secret.trim() || secret.length > MUSIC_MOUNT_SECRET_MAX_LENGTH) {
    throw new Error('invalid_music_credential')
  }
  return encryptCredential(env, `music-mount:${userId}`, { token: secret })
}

export async function decryptMusicMountSecret(env: Env, userId: string, stored: string): Promise<string | null> {
  if (!isValidId(userId) || !stored || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `music-mount:${userId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const secret = (value as Record<string, unknown>).token
  return typeof secret === 'string' && secret.length > 0 && secret.length <= MUSIC_MOUNT_SECRET_MAX_LENGTH ? secret : null
}

/** A Last.fm session key or ListenBrainz token, sealed to the owning Inkstone account. */
export async function encryptMusicScrobbleToken(env: Env, userId: string, token: string): Promise<string> {
  if (!isValidId(userId)) throw new Error('invalid_music_scrobble_credential')
  const trimmed = token.trim()
  if (!trimmed || trimmed.length > 4 * 1024 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw new Error('invalid_music_scrobble_credential')
  }
  return encryptCredential(env, `music-scrobble:${userId}`, { token: trimmed })
}

export async function decryptMusicScrobbleToken(env: Env, userId: string, stored: string): Promise<string | null> {
  if (!isValidId(userId) || !stored || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `music-scrobble:${userId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const token = (value as Record<string, unknown>).token
  return typeof token === 'string' && token.length > 0 && token.length <= 4 * 1024
    && !/[\u0000-\u001f\u007f]/.test(token) ? token : null
}

/**
 * The optional Netease content account's cookie.
 *
 * It is scoped to the Inkstone account rather than to a music row, because one reader links one
 * content account. The plaintext exists only inside the worker call that signs one upstream request;
 * no route returns it, and a backup never carries it.
 */
export async function encryptMusicCookie(env: Env, userId: string, cookie: string): Promise<string> {
  if (!isValidId(userId)) throw new Error('invalid_music_credential')
  const trimmed = cookie.trim()
  if (!trimmed || trimmed.length > 8 * 1024) throw new Error('invalid_music_credential')
  return encryptCredential(env, `music:${userId}`, { cookie: trimmed })
}

export async function decryptMusicCookie(env: Env, userId: string, stored: string): Promise<string | null> {
  if (!isValidId(userId) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `music:${userId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const cookie = (value as Record<string, unknown>).cookie
  return typeof cookie === 'string' && cookie.length > 0 && cookie.length <= 8 * 1024 ? cookie : null
}

export async function encryptDatabaseSecret(env: Env, connectionId: string, token: string): Promise<string> {
  if (!isValidId(connectionId)) throw new Error('invalid_database_credential')
  const trimmed = token.trim()
  if (!trimmed || trimmed.length > 4 * 1024) throw new Error('invalid_database_credential')
  return encryptCredential(env, `database:${connectionId}`, { token: trimmed })
}

export async function decryptDatabaseSecret(env: Env, connectionId: string, stored: string): Promise<string | null> {
  if (!isValidId(connectionId) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `database:${connectionId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const token = (value as Record<string, unknown>).token
  return typeof token === 'string' && token.length > 0 && token.length <= 4 * 1024 ? token : null
}

export async function encryptGithubToken(env: Env, accountId: string, token: string): Promise<string> {
  if (!isValidId(accountId)) throw new Error('invalid_github_credential')
  const trimmed = token.trim()
  if (!trimmed || trimmed.length > 4096) throw new Error('invalid_github_credential')
  return encryptCredential(env, `github:${accountId}`, { token: trimmed })
}

export async function decryptGithubToken(env: Env, accountId: string, stored: string): Promise<string | null> {
  if (!isValidId(accountId) || stored.length > 24 * 1024) return null
  const value = await decryptCredential(env, `github:${accountId}`, stored)
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const token = (value as Record<string, unknown>).token
  return typeof token === 'string' && token.length > 0 && token.length <= 4096 ? token : null
}
