/**
 * Shared validation, field limits and playlist access helpers for the music library routes.
 *
 * Keeping these beside the route modules means favourites, playlists and history parse request
 * bodies with the same bounds and produce the same 404 for rows owned by another account.
 */
import { type Context } from 'hono'
import type { MusicArtist, MusicProviderId, MusicTrack, MusicTrackKind } from '@shared/music/model'
import { MUSIC_PROVIDERS, MUSIC_SUBSCRIPTION_KINDS, MUSIC_TRACK_KINDS } from '@shared/music/model'
import { MUSIC_LIMITS, MUSIC_MAX_HISTORY_PLAYED_AT } from '@shared/music/constants'
import { sanitizeMusicProviderMeta } from '@shared/music/provider-meta'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { MusicStore, type MusicTrackInput } from '../music/store'

export const TITLE_MAX = 500
export const NAME_MAX = 200
export const DESCRIPTION_MAX = 2_000
export const URL_MAX = 2_048
export const PROVIDER_ID_MAX = 128
export const ARTISTS_MAX = 20
export const ARTIST_NAME_MAX = 200
export const FORMAT_MAX = 16
export const ALBUM_ARTIST_MAX = 300
export const GENRE_MAX = 120
export const COMPOSER_MAX = 300
export const DISPLAY_INDEX_MAX = 999
export const YEAR_MAX = 9999
export const RATING_MAX = 5
export const TRACK_BATCH_MAX = MUSIC_LIMITS.trackBatchMax
export const TRACK_BODY_LIMIT = 512 * 1024
export const SMALL_BODY_LIMIT = 16 * 1024
export const FAVORITE_BODY_LIMIT = 64 * 1024
export const DURATION_MAX_MS = 24 * 60 * 60 * 1000
export const BITRATE_MAX = 10_000_000
export const RECENT_KINDS = ['playlist', 'album', 'radio', 'artist'] as const

export function record(value: unknown, label: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw ApiError.badRequest(`${label} must be a JSON object`)
  }
  return value as Record<string, unknown>
}

export function text(value: unknown, max: number, field: string, required = false): string {
  if (value === undefined) {
    if (required) throw ApiError.badRequest(`${field} is required`)
    return ''
  }
  if (typeof value !== 'string') throw ApiError.badRequest(`${field} must be text`)
  const trimmed = value.trim()
  if (trimmed.length > max) throw ApiError.badRequest(`${field} is longer than ${max} characters`)
  if (required && !trimmed) throw ApiError.badRequest(`${field} is required`)
  return trimmed
}

export function integer(value: unknown, min: number, max: number, fallback: number, field: string): number {
  if (value === undefined) return fallback
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) throw ApiError.badRequest(`${field} must be a number`)
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

/** Optional positive metadata number; null, empty and zero clear the stored value. */
export function optionalPositiveInteger(value: unknown, max: number, field: string): number | null {
  if (value === null || value === undefined || value === '') return null
  if (typeof value !== 'number' && typeof value !== 'string') {
    throw ApiError.badRequest(`${field} must be a number`)
  }
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) throw ApiError.badRequest(`${field} must be a number`)
  const next = Math.trunc(parsed)
  if (next < 0 || next > max) throw ApiError.badRequest(`${field} is out of range`)
  return next === 0 ? null : next
}

export function historyPlayedAt(value: unknown): number | undefined {
  if (value === undefined) return undefined
  const parsed = typeof value === 'number' ? value : Number(value)
  const latest = Math.min(MUSIC_MAX_HISTORY_PLAYED_AT, Date.now() + 60_000)
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > latest) {
    throw ApiError.badRequest('Played time is outside the supported range')
  }
  return Math.trunc(parsed)
}

export function isProviderId(value: unknown): value is MusicProviderId {
  return typeof value === 'string' && (MUSIC_PROVIDERS as readonly string[]).includes(value)
}

export function isTrackKind(value: unknown): value is MusicTrackKind {
  return typeof value === 'string' && (MUSIC_TRACK_KINDS as readonly string[]).includes(value)
}

export function isRecentKind(value: unknown): value is (typeof RECENT_KINDS)[number] {
  return typeof value === 'string' && (RECENT_KINDS as readonly string[]).includes(value)
}

export function isSubscriptionKind(value: unknown): value is (typeof MUSIC_SUBSCRIPTION_KINDS)[number] {
  return typeof value === 'string' && (MUSIC_SUBSCRIPTION_KINDS as readonly string[]).includes(value)
}

export function coverUrl(value: unknown): string {
  const url = text(value, URL_MAX, 'Cover URL')
  // A playlist cover this deployment stores is addressed as a same-origin media route; a provider
  // cover stays an HTTP(S) address. Anything else (javascript:, data:, //host) is refused.
  if (url && !/^https?:\/\//i.test(url) && !/^\/api\/music\//.test(url)) {
    throw ApiError.badRequest('The cover URL must use HTTP, HTTPS or the music media route')
  }
  return url
}

export function artistsOf(value: unknown): MusicArtist[] {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw ApiError.badRequest('Artists must be a list')
  if (value.length > ARTISTS_MAX) throw ApiError.badRequest(`At most ${ARTISTS_MAX} artists are accepted`)
  return value.map((entry) => {
    const raw = record(entry, 'Each artist')
    const name = text(raw.name, ARTIST_NAME_MAX, 'Artist name', true)
    const id = raw.id === undefined || raw.id === null ? '' : String(raw.id)
    if (id.length > PROVIDER_ID_MAX) throw ApiError.badRequest('An artist id is too long')
    return { id, name }
  })
}

/** Read the display snapshot a client may save. Upstream identity and metadata only. */
export function trackInputOf(value: unknown): MusicTrackInput {
  const raw = record(value, 'Each track')
  if (!isProviderId(raw.provider)) throw ApiError.badRequest('That track provider is not supported')
  const providerIdRaw = raw.providerId
  const providerId = typeof providerIdRaw === 'string' || typeof providerIdRaw === 'number'
    ? String(providerIdRaw).trim()
    : ''
  if (!providerId) throw ApiError.badRequest('A track provider id is required')
  if (providerId.length > PROVIDER_ID_MAX) throw ApiError.badRequest('That track provider id is too long')
  const kind = raw.kind === undefined ? 'song' : raw.kind
  if (!isTrackKind(kind)) throw ApiError.badRequest('That track kind is not supported')
  const bitrateRaw = raw.bitrate
  const bitrate = bitrateRaw === undefined || bitrateRaw === null
    ? null
    : integer(bitrateRaw, 0, BITRATE_MAX, 0, 'Bitrate')
  const sizeRaw = raw.size
  const size = sizeRaw === undefined || sizeRaw === null
    ? undefined
    : integer(sizeRaw, 0, Number.MAX_SAFE_INTEGER, 0, 'Size')

  const albumArtist = raw.albumArtist === undefined ? undefined : text(raw.albumArtist, ALBUM_ARTIST_MAX, 'Album artist')
  const genre = raw.genre === undefined ? undefined : text(raw.genre, GENRE_MAX, 'Genre')
  const composer = raw.composer === undefined ? undefined : text(raw.composer, COMPOSER_MAX, 'Composer')
  const year = raw.year === undefined ? undefined : optionalPositiveInteger(raw.year, YEAR_MAX, 'Year')
  const discNo = raw.discNo === undefined ? undefined : optionalPositiveInteger(raw.discNo, DISPLAY_INDEX_MAX, 'Disc number')
  const trackNo = raw.trackNo === undefined ? undefined : optionalPositiveInteger(raw.trackNo, DISPLAY_INDEX_MAX, 'Track number')
  const rating = raw.rating === undefined ? undefined : optionalPositiveInteger(raw.rating, RATING_MAX, 'Rating')

  return {
    ...(typeof raw.id === 'string' && raw.id === raw.provider + ':' + providerId ? { id: raw.id } : {}),
    provider: raw.provider,
    providerId,
    kind,
    title: text(raw.title, TITLE_MAX, 'Track title', true),
    artists: artistsOf(raw.artists),
    album: text(raw.album, TITLE_MAX, 'Album'),
    albumId: text(raw.albumId, PROVIDER_ID_MAX, 'Album id'),
    ...(albumArtist === undefined ? {} : { albumArtist }),
    ...(discNo === undefined ? {} : { discNo }),
    ...(trackNo === undefined ? {} : { trackNo }),
    ...(genre === undefined ? {} : { genre }),
    ...(year === undefined ? {} : { year }),
    ...(composer === undefined ? {} : { composer }),
    ...(rating === undefined ? {} : { rating }),
    coverUrl: coverUrl(raw.coverUrl),
    durationMs: integer(raw.durationMs, 0, DURATION_MAX_MS, 0, 'Duration'),
    format: text(raw.format, FORMAT_MAX, 'Format'),
    bitrate,
    ...(size === undefined ? {} : { size }),
    fee: feeOf(raw.fee),
    providerMeta: sanitizeMusicProviderMeta(raw.providerMeta),
    programId: text(raw.programId, PROVIDER_ID_MAX, 'Programme id'),
    description: text(raw.description, DESCRIPTION_MAX, 'Description'),
    updatedAt: raw.updatedAt === undefined ? 0 : integer(raw.updatedAt, 0, Number.MAX_SAFE_INTEGER, 0, 'Track version'),
  }
}

function feeOf(value: unknown): number | null {
  if (value === undefined || value === null) return null
  return integer(value, 0, 100, 0, 'Track fee')
}

export async function saveTracks(store: MusicStore, inputs: readonly MusicTrackInput[]): Promise<MusicTrack[]> {
  return await store.upsertTracks(inputs)
}

export async function accessiblePlaylist(c: Context<AppBindings>, id: string): Promise<{
  caller: MusicStore
  owner: MusicStore
  role: 'owner' | 'editor'
}> {
  const caller = new MusicStore(c.env.DB, c.get('userId'))
  const access = await caller.resolvePlaylistAccess(id)
  if (!access) throw ApiError.notFound('That playlist does not exist')
  return {
    caller,
    owner: access.ownerId === c.get('userId') ? caller : new MusicStore(c.env.DB, access.ownerId),
    role: access.role,
  }
}
