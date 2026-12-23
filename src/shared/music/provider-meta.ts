/**
 * Whitelisted source-owned identifiers kept beside a track snapshot.
 *
 * Only stable ids and entitlement flags belong here. Signed URLs and credentials stay out of the
 * database and out of backups.
 */
import type { MusicProviderMeta } from './model'

export const MUSIC_PROVIDER_META_MAX_BYTES = 2048

const STRING_FIELDS = [
  'mediaMid',
  'albumMid',
  'albumAudioId',
  'hqHash',
  'sqHash',
  'superHash',
  'bvid',
  'cid',
  'mountId',
  'itemId',
  'suffix',
  'quality',
] as const

const FIELD_MAX = 256

export function sanitizeMusicProviderMeta(value: unknown): MusicProviderMeta | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined
  const source = value as Record<string, unknown>
  const meta: MusicProviderMeta = {}
  for (const field of STRING_FIELDS) {
    const raw = source[field]
    if (typeof raw !== 'string') continue
    const text = raw.trim()
    if (!text) continue
    meta[field] = text.slice(0, FIELD_MAX)
  }
  if (typeof source.pay === 'number' && Number.isFinite(source.pay)) {
    meta.pay = Math.trunc(source.pay)
  }
  if (typeof source.vip === 'boolean') meta.vip = source.vip
  if (Object.keys(meta).length === 0) return undefined
  if (new TextEncoder().encode(JSON.stringify(meta)).byteLength > MUSIC_PROVIDER_META_MAX_BYTES) {
    return undefined
  }
  return meta
}

export function parseStoredMusicProviderMeta(raw: string | null | undefined): MusicProviderMeta | undefined {
  if (!raw) return undefined
  try {
    return sanitizeMusicProviderMeta(JSON.parse(raw) as unknown)
  } catch {
    return undefined
  }
}

export function stringifyMusicProviderMeta(meta: unknown): string {
  const sanitized = sanitizeMusicProviderMeta(meta)
  return sanitized ? JSON.stringify(sanitized) : '{}'
}