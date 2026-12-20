/**
 * Field validators and stored-column readers for music backups.
 *
 * Every value in an uploaded document passes through one of these bounded readers, and the stored
 * JSON columns use the matching read helpers so an export and a restore agree on shape.
 */
import { type MusicArtist, type MusicSettings } from '@shared/music/model'
import { utf8ByteLength } from '@shared/text-utils'
import { ApiError } from '../../lib/errors'
import { URL_MAX, OBJECT_KEY_MAX, SOURCE_CONFIG_MAX_BYTES, TIMESTAMP_MAX } from './types'

export function rowsOf(value: unknown, limit: number, label: string): unknown[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw ApiError.badRequest(`The music backup's ${label} must be a list`)
  if (value.length > limit) {
    throw ApiError.badRequest(`The music backup carries ${value.length} ${label}, over the ${limit} limit`)
  }
  return value
}

export function asRecord(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw ApiError.badRequest(`${label} must be a JSON object`)
  }
  return value as Record<string, unknown>
}

export function parsePlainObject(value: unknown, label: string): Record<string, unknown> {
  if (value === undefined || value === null) return {}
  const row = asRecord(value, label)
  if (utf8ByteLength(JSON.stringify(row)) > SOURCE_CONFIG_MAX_BYTES) {
    throw ApiError.badRequest(`${label} exceeds the ${SOURCE_CONFIG_MAX_BYTES / 1024} KB limit`)
  }
  return row
}

export function requiredText(value: unknown, max: number, label: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw ApiError.badRequest(`${label} must be a non-empty string`)
  }
  if (value.length > max) throw ApiError.badRequest(`${label} is longer than ${max} characters`)
  return value
}

export function optionalText(value: unknown, max: number, label: string): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw ApiError.badRequest(`${label} must be a string`)
  if (value.length > max) throw ApiError.badRequest(`${label} is longer than ${max} characters`)
  return value
}

export function optionalUrl(value: unknown, label: string): string {
  const text = optionalText(value, URL_MAX, label)
  if (text && !/^https?:\/\//i.test(text)) throw ApiError.badRequest(`${label} must use HTTP or HTTPS`)
  return text
}

/**
 * A mount address. Credentials never live in the URL, and a plain-HTTP drive would send whatever
 * token it is given in the clear, so only HTTPS without user info is accepted.
 */
export function httpsUrl(value: unknown, label: string): string {
  const text = requiredText(value, URL_MAX, label)
  let url: URL
  try {
    url = new URL(text)
  } catch {
    throw ApiError.badRequest(`${label} must be an HTTPS address`)
  }
  if (url.protocol !== 'https:' || url.username || url.password) {
    throw ApiError.badRequest(`${label} must be an HTTPS address without credentials`)
  }
  return text
}

/** An absolute drive path with no traversal segment; `/` is the default. */
export function mountRootPath(value: unknown, label: string): string {
  const text = optionalText(value, OBJECT_KEY_MAX, label) || '/'
  if (!text.startsWith('/') || text.includes('\\') || /[\u0000-\u001f]/.test(text)) {
    throw ApiError.badRequest(`${label} must start with a forward slash`)
  }
  if (text.split('/').some((segment) => segment === '.' || segment === '..')) {
    throw ApiError.badRequest(`${label} must not walk outside the mount`)
  }
  return text
}

export function optionalInteger(
  value: unknown,
  min: number,
  max: number,
  label: string,
  fallback: number,
): number {
  if (value === undefined || value === null) return fallback
  return requiredInteger(value, min, max, label)
}

export function requiredInteger(value: unknown, min: number, max: number, label: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
    throw ApiError.badRequest(`${label} must be an integer`)
  }
  if (value < min || value > max) throw ApiError.badRequest(`${label} must be between ${min} and ${max}`)
  return value
}

export function optionalNullableInteger(
  value: unknown,
  min: number,
  max: number,
  label: string,
): number | null {
  if (value === undefined || value === null) return null
  return requiredInteger(value, min, max, label)
}

export function optionalBoolean(value: unknown, label: string, fallback: boolean): boolean {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'boolean') throw ApiError.badRequest(`${label} must be true or false`)
  return value
}

export function optionalTimestamp(value: unknown, label: string): number {
  return optionalInteger(value, 0, TIMESTAMP_MAX, label, Date.now())
}

export function optionalHash(value: unknown, label: string): string {
  const text = optionalText(value, 64, label)
  if (text && !/^[0-9a-f]{64}$/.test(text)) throw ApiError.badRequest(`${label} must be a SHA-256 hex digest`)
  return text
}

export function oneOf<T extends string>(value: unknown, allowed: readonly T[], label: string): T {
  if (typeof value !== 'string' || !(allowed as readonly string[]).includes(value)) {
    throw ApiError.badRequest(`${label} is not supported`)
  }
  return value as T
}

/**
 * An R2 key this account is allowed to name.
 *
 * The key must live under `music/`, and the owner segment must be the one the key layout puts there:
 * `music/{format}/{user}/{file}` for audio and `music/covers/{user}/{file}` for a cover. Checking for
 * the account id anywhere in the key would accept `music/mp3/other/user/file`, which is another
 * account's object with this account's id tucked into a subfolder. A track or ledger row is read and
 * deleted by key alone, so that distinction is the difference between a restore and a cross-account
 * read or delete.
 */
export function ownedMusicKey(value: unknown, label: string, userId: string): string {
  if (typeof value !== 'string' || !value || value.length > OBJECT_KEY_MAX) {
    throw ApiError.badRequest(`${label} must be a music object key`)
  }
  if (value.includes('\\')) throw ApiError.badRequest(`${label} must use forward slashes`)
  const parts = value.split('/')
  if (parts[0] !== 'music') throw ApiError.badRequest(`${label} must live under the music/ prefix`)
  if (parts.some((part) => !part || part === '.' || part === '..' || /[\u0000-\u001f]/.test(part))) {
    throw ApiError.badRequest(`${label} is not a safe object key`)
  }
  if (parts.length < 4 || parts[2] !== userId) {
    throw ApiError.badRequest(`${label} is outside this account's music namespace`)
  }
  return value
}

export function assertUnique(values: readonly string[], label: string): void {
  const seen = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) throw ApiError.badRequest(`The music backup repeats a ${label}: ${value}`)
    seen.add(value)
  }
}

export function trackIdentity(provider: string, providerId: string): string {
  return `${provider}:${providerId}`
}

// Read helpers ----------------------------------------------------------------------------------

/**
 * The preferences a backup may carry.
 *
 * The custom resolver coordinates are deliberately blanked: the URL and its parameters are arbitrary
 * text a reader typed in, and the settings page itself warns that they must not hold credentials. A
 * backup is copied to buckets and mailed around, so a resolver that did hold a key must not travel
 * with it; the restoring account re-enters the URL, which is the same "not configured" state the app
 * already renders.
 */
export function sanitizeResolverSettings(settings: MusicSettings): MusicSettings {
  const copy = { ...settings }
  // Only blank coordinates the document actually carries, so a minimal settings object restores
  // exactly as written instead of growing two fields the caller never mentioned.
  if ('customResolverUrl' in copy) copy.customResolverUrl = ''
  if ('customResolverParams' in copy) copy.customResolverParams = {}
  return copy
}

export function readStoredArtists(raw: string): MusicArtist[] {
  let value: unknown
  try {
    value = JSON.parse(raw) as unknown
  } catch (error) {
    throw new Error('Stored music artists are not valid JSON', { cause: error })
  }
  if (!Array.isArray(value)) throw new Error('Stored music artists are not a list')
  return value.map((entry) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('Stored music artists contain an invalid entry')
    }
    const row = entry as Record<string, unknown>
    if (typeof row.name !== 'string') throw new Error('Stored music artists contain an entry without a name')
    return {
      id: typeof row.id === 'string' ? row.id : row.id === undefined ? '' : String(row.id),
      name: row.name,
    }
  })
}

export function readStoredObject(raw: string, label: string): Record<string, unknown> {
  let value: unknown
  try {
    value = JSON.parse(raw) as unknown
  } catch (error) {
    throw new Error(`Stored ${label} are not valid JSON`, { cause: error })
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Stored ${label} must be a JSON object`)
  }
  return value as Record<string, unknown>
}
