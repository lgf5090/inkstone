/**
 * Document-entry parsers for every section of a music backup.
 *
 * Each parser reads one list entry through the bounded field helpers and preserves the legacy
 * defaults that older backup versions relied on.
 */
import { MUSIC_LIMITS, MUSIC_MAX_HISTORY_PLAYED_AT } from '@shared/music/constants'
import { MUSIC_MOUNT_KINDS, MUSIC_MOUNT_STATUSES, MUSIC_PROVIDERS, MUSIC_SUBSCRIPTION_KINDS, MUSIC_TRACK_KINDS, type MusicArtist, type MusicFavorite, type MusicHistoryEntry, type MusicPlaylistFolder, type MusicPlaylistItem, type MusicProviderId, type MusicRecentEntry, type MusicSettings, type MusicSourceOverride, type MusicSubscription, type MusicTrack, type MusicTrackKind } from '@shared/music/model'
import { utf8ByteLength } from '@shared/text-utils'
import { sanitizeMusicProviderMeta } from '@shared/music/provider-meta'
import { isBlockedTarget } from '@shared/ai-proxy-guard'
import { ApiError } from '../../lib/errors'
import { normalizeMusicSettings } from '../settings'
import type { MusicBackupPlaylist, MusicBackupMount, MusicBackupObject } from './types'
import { TITLE_MAX, NAME_MAX, DESCRIPTION_MAX, PROVIDER_ID_MAX, ID_MAX, ARTISTS_MAX, ARTIST_NAME_MAX, FORMAT_MAX, SOURCE_MAX, TRACK_KEY_MAX, OBJECT_KEY_MAX, DURATION_MAX_MS, BITRATE_MAX, TIMESTAMP_MAX } from './types'
import { asRecord, parsePlainObject, requiredText, optionalText, optionalUrl, httpsUrl, mountRootPath, optionalInteger, requiredInteger, optionalNullableInteger, optionalBoolean, optionalTimestamp, optionalHash, oneOf, ownedMusicKey, sanitizeResolverSettings } from './helpers'

export function parseTrack(value: unknown, index: number, userId: string): MusicTrack {
  const row = asRecord(value, `Track ${index + 1}`)
  const r2Key = row.r2Key === undefined || row.r2Key === null || row.r2Key === ''
    ? null
    : ownedMusicKey(row.r2Key, `Track ${index + 1} r2Key`, userId)
  const coverKey = optionalText(row.coverKey, OBJECT_KEY_MAX, `Track ${index + 1} coverKey`)
  if (coverKey) ownedMusicKey(coverKey, `Track ${index + 1} coverKey`, userId)
  return {
    id: requiredText(row.id, ID_MAX, `Track ${index + 1} id`),
    provider: oneOf(row.provider, MUSIC_PROVIDERS, `Track ${index + 1} provider`) as MusicProviderId,
    providerId: requiredText(row.providerId, PROVIDER_ID_MAX, `Track ${index + 1} providerId`),
    kind: oneOf(row.kind ?? 'song', MUSIC_TRACK_KINDS, `Track ${index + 1} kind`) as MusicTrackKind,
    title: requiredText(row.title, TITLE_MAX, `Track ${index + 1} title`),
    artists: parseArtists(row.artists, `Track ${index + 1} artists`),
    album: optionalText(row.album, TITLE_MAX, `Track ${index + 1} album`),
    albumId: optionalText(row.albumId, PROVIDER_ID_MAX, `Track ${index + 1} albumId`),
    coverUrl: optionalUrl(row.coverUrl, `Track ${index + 1} coverUrl`),
    coverKey,
    durationMs: optionalInteger(row.durationMs, 0, DURATION_MAX_MS, `Track ${index + 1} durationMs`, 0),
    format: optionalText(row.format, FORMAT_MAX, `Track ${index + 1} format`),
    bitrate: optionalNullableInteger(row.bitrate, 0, BITRATE_MAX, `Track ${index + 1} bitrate`),
    size: optionalNullableInteger(row.size, 0, MUSIC_LIMITS.uploadMaxBytes, `Track ${index + 1} size`),
    sha256: optionalHash(row.sha256, `Track ${index + 1} sha256`),
    r2Key,
    source: optionalText(row.source, SOURCE_MAX, `Track ${index + 1} source`),
    sourceQuality: optionalText(row.sourceQuality, SOURCE_MAX, `Track ${index + 1} sourceQuality`),
    ...(typeof row.fee === 'number' && Number.isInteger(row.fee) && row.fee >= 0 && row.fee <= 100
      ? { fee: row.fee }
      : {}),
    ...(row.providerMeta !== undefined
      ? (() => {
          const providerMeta = sanitizeMusicProviderMeta(row.providerMeta)
          return providerMeta ? { providerMeta } : {}
        })()
      : {}),
    gainDb: typeof row.gainDb === 'number' && Number.isFinite(row.gainDb) ? Math.max(-60, Math.min(60, row.gainDb)) : 0,
    peak: typeof row.peak === 'number' && Number.isFinite(row.peak) ? Math.max(0, Math.min(4, row.peak)) : 0,
    loudnessSource: row.loudnessSource === 'replaygain' || row.loudnessSource === 'r128' ? row.loudnessSource : undefined,
    programId: optionalText(row.programId, PROVIDER_ID_MAX, `Track ${index + 1} programId`),
    description: optionalText(row.description, DESCRIPTION_MAX, `Track ${index + 1} description`),
    createdAt: optionalTimestamp(row.createdAt, `Track ${index + 1} createdAt`),
    updatedAt: optionalTimestamp(row.updatedAt, `Track ${index + 1} updatedAt`),
  }
}

export function parsePlaylistFolder(value: unknown, index: number): MusicPlaylistFolder {
  const row = asRecord(value, `Playlist folder ${index + 1}`)
  return {
    id: requiredText(row.id, ID_MAX, `Playlist folder ${index + 1} id`),
    name: requiredText(row.name, NAME_MAX, `Playlist folder ${index + 1} name`),
    sortOrder: optionalInteger(row.sortOrder, 0, Number.MAX_SAFE_INTEGER, `Playlist folder ${index + 1} sortOrder`, 0),
    createdAt: optionalTimestamp(row.createdAt, `Playlist folder ${index + 1} createdAt`),
    updatedAt: optionalTimestamp(row.updatedAt, `Playlist folder ${index + 1} updatedAt`),
  }
}

export function parsePlaylist(value: unknown, index: number, userId: string): MusicBackupPlaylist {
  const row = asRecord(value, `Playlist ${index + 1}`)
  const coverKey = optionalText(row.coverKey, OBJECT_KEY_MAX, `Playlist ${index + 1} coverKey`)
  if (coverKey) ownedMusicKey(coverKey, `Playlist ${index + 1} coverKey`, userId)
  return {
    id: requiredText(row.id, ID_MAX, `Playlist ${index + 1} id`),
    name: requiredText(row.name, NAME_MAX, `Playlist ${index + 1} name`),
    description: optionalText(row.description, DESCRIPTION_MAX, `Playlist ${index + 1} description`),
    coverUrl: optionalUrl(row.coverUrl, `Playlist ${index + 1} coverUrl`),
    coverKey,
    provider: oneOf(row.provider ?? 'local', ['local', 'netease'] as const, `Playlist ${index + 1} provider`),
    providerId: optionalText(row.providerId, PROVIDER_ID_MAX, `Playlist ${index + 1} providerId`),
    kind: oneOf(row.kind ?? 'manual', ['manual', 'imported', 'favorites'] as const, `Playlist ${index + 1} kind`),
    folderId: row.folderId === undefined || row.folderId === null
      ? null
      : requiredText(row.folderId, ID_MAX, `Playlist ${index + 1} folderId`),
    sortOrder: optionalInteger(row.sortOrder, 0, Number.MAX_SAFE_INTEGER, `Playlist ${index + 1} sortOrder`, 0),
    pinnedAt: optionalNullableInteger(row.pinnedAt, 0, TIMESTAMP_MAX, `Playlist ${index + 1} pinnedAt`),
    createdAt: optionalTimestamp(row.createdAt, `Playlist ${index + 1} createdAt`),
    updatedAt: optionalTimestamp(row.updatedAt, `Playlist ${index + 1} updatedAt`),
  }
}

export function parsePlaylistItem(value: unknown, index: number): MusicPlaylistItem {
  const row = asRecord(value, `Playlist item ${index + 1}`)
  return {
    playlistId: requiredText(row.playlistId, ID_MAX, `Playlist item ${index + 1} playlistId`),
    trackId: requiredText(row.trackId, ID_MAX, `Playlist item ${index + 1} trackId`),
    position: optionalInteger(row.position, 0, Number.MAX_SAFE_INTEGER, `Playlist item ${index + 1} position`, 0),
    addedAt: optionalTimestamp(row.addedAt, `Playlist item ${index + 1} addedAt`),
  }
}

export function parseFavorite(value: unknown, index: number): MusicFavorite {
  const row = asRecord(value, `Favourite ${index + 1}`)
  return {
    trackId: requiredText(row.trackId, ID_MAX, `Favourite ${index + 1} trackId`),
    createdAt: optionalTimestamp(row.createdAt, `Favourite ${index + 1} createdAt`),
    // A version 1 file written before pinning simply has no field, and unpinned is what it meant.
    pinnedAt: optionalNullableInteger(row.pinnedAt, 0, TIMESTAMP_MAX, `Favourite ${index + 1} pinnedAt`),
  }
}

export function parseHistory(value: unknown, index: number): MusicHistoryEntry {
  const row = asRecord(value, `History entry ${index + 1}`)
  return {
    id: requiredText(row.id, ID_MAX, `History entry ${index + 1} id`),
    trackId: requiredText(row.trackId, ID_MAX, `History entry ${index + 1} trackId`),
    playedAt: optionalInteger(
      row.playedAt,
      0,
      MUSIC_MAX_HISTORY_PLAYED_AT,
      `History entry ${index + 1} playedAt`,
      Date.now(),
    ),
    durationPlayed: optionalInteger(
      row.durationPlayed,
      0,
      DURATION_MAX_MS,
      `History entry ${index + 1} durationPlayed`,
      0,
    ),
    completed: optionalBoolean(row.completed, `History entry ${index + 1} completed`, false),
    contextType: optionalText(row.contextType, SOURCE_MAX, `History entry ${index + 1} contextType`),
    contextId: optionalText(row.contextId, PROVIDER_ID_MAX, `History entry ${index + 1} contextId`),
  }
}

export function parseRecent(value: unknown, index: number): MusicRecentEntry {
  const row = asRecord(value, `Recent container ${index + 1}`)
  return {
    id: requiredText(row.id, ID_MAX, `Recent container ${index + 1} id`),
    kind: oneOf(
      row.kind,
      ['playlist', 'album', 'radio', 'artist'] as const,
      `Recent container ${index + 1} kind`,
    ),
    providerId: requiredText(row.providerId, PROVIDER_ID_MAX, `Recent container ${index + 1} providerId`),
    name: requiredText(row.name, NAME_MAX, `Recent container ${index + 1} name`),
    coverUrl: optionalUrl(row.coverUrl, `Recent container ${index + 1} coverUrl`),
    lastPlayedAt: optionalTimestamp(row.lastPlayedAt, `Recent container ${index + 1} lastPlayedAt`),
    playCount: optionalInteger(
      row.playCount,
      0,
      Number.MAX_SAFE_INTEGER,
      `Recent container ${index + 1} playCount`,
      1,
    ),
  }
}

export function parseObject(value: unknown, index: number, userId: string): MusicBackupObject {
  const row = asRecord(value, `Object ${index + 1}`)
  const trackId = row.trackId === undefined || row.trackId === null
    ? null
    : requiredText(row.trackId, ID_MAX, `Object ${index + 1} trackId`)
  return {
    r2Key: ownedMusicKey(row.r2Key, `Object ${index + 1} r2Key`, userId),
    trackId,
    format: requiredText(row.format, FORMAT_MAX, `Object ${index + 1} format`),
    quality: requiredText(row.quality, FORMAT_MAX, `Object ${index + 1} quality`),
    size: requiredInteger(row.size, 0, MUSIC_LIMITS.uploadMaxBytes, `Object ${index + 1} size`),
    sha256: optionalHash(row.sha256, `Object ${index + 1} sha256`),
    createdAt: optionalTimestamp(row.createdAt, `Object ${index + 1} createdAt`),
  }
}

export function parseSourceOverride(value: unknown, index: number): MusicSourceOverride {
  const row = asRecord(value, `Source override ${index + 1}`)
  return {
    trackKey: requiredText(row.trackKey, TRACK_KEY_MAX, `Source override ${index + 1} trackKey`),
    source: requiredText(row.source, SOURCE_MAX, `Source override ${index + 1} source`),
    config: parsePlainObject(row.config, `Source override ${index + 1} config`),
    updatedAt: optionalTimestamp(row.updatedAt, `Source override ${index + 1} updatedAt`),
  }
}

export function parseSubscription(value: unknown, index: number): MusicSubscription {
  const row = asRecord(value, `Subscription ${index + 1}`)
  return {
    id: requiredText(row.id, ID_MAX, `Subscription ${index + 1} id`),
    kind: oneOf(row.kind, MUSIC_SUBSCRIPTION_KINDS, `Subscription ${index + 1} kind`),
    providerId: requiredText(row.providerId, PROVIDER_ID_MAX, `Subscription ${index + 1} providerId`),
    name: requiredText(row.name, NAME_MAX, `Subscription ${index + 1} name`),
    coverUrl: optionalUrl(row.coverUrl, `Subscription ${index + 1} coverUrl`),
    createdAt: optionalTimestamp(row.createdAt, `Subscription ${index + 1} createdAt`),
  }
}

export function parseMount(value: unknown, index: number): MusicBackupMount {
  const row = asRecord(value, `Mount ${index + 1}`)
  const baseUrl = httpsUrl(row.baseUrl, `Mount ${index + 1} baseUrl`)
  const host = new URL(baseUrl).hostname.toLowerCase().replace(/\.+$/, '')
  if (isBlockedTarget(host)) {
    throw ApiError.badRequest(`Mount ${index + 1} baseUrl must be a public host`)
  }
  return {
    id: requiredText(row.id, ID_MAX, `Mount ${index + 1} id`),
    kind: oneOf(row.kind ?? 'alist', MUSIC_MOUNT_KINDS, `Mount ${index + 1} kind`),
    name: requiredText(row.name, NAME_MAX, `Mount ${index + 1} name`),
    baseUrl,
    rootPath: mountRootPath(row.rootPath, `Mount ${index + 1} rootPath`),
    status: oneOf(row.status ?? 'active', MUSIC_MOUNT_STATUSES, `Mount ${index + 1} status`),
    createdAt: optionalTimestamp(row.createdAt, `Mount ${index + 1} createdAt`),
    updatedAt: optionalTimestamp(row.updatedAt, `Mount ${index + 1} updatedAt`),
  }
}

export function parseSettings(value: unknown): MusicSettings | null {
  if (value === undefined || value === null) return null
  const row = asRecord(value, 'Music backup settings')
  const json = JSON.stringify(row)
  if (utf8ByteLength(json) > MUSIC_LIMITS.settingsMaxBytes) {
    throw ApiError.badRequest(
      `Music backup settings exceed the ${MUSIC_LIMITS.settingsMaxBytes / 1024} KB limit`,
    )
  }
  // The resolver coordinates never travel through a backup, so a hand-edited file cannot point this
  // account's worker at an address the reader did not configure on this deployment. Normalizing here
  // also means a wrong type is refused at import instead of making the drive routes throw later.
  return normalizeMusicSettings(sanitizeResolverSettings(row as unknown as MusicSettings))
}

export function parseArtists(value: unknown, label: string): MusicArtist[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw ApiError.badRequest(`${label} must be a list`)
  if (value.length > ARTISTS_MAX) throw ApiError.badRequest(`${label} carries more than ${ARTISTS_MAX} artists`)
  return value.map((entry, index) => {
    const row = asRecord(entry, `${label} entry ${index + 1}`)
    return {
      id: optionalText(row.id, PROVIDER_ID_MAX, `${label} entry ${index + 1} id`),
      name: requiredText(row.name, ARTIST_NAME_MAX, `${label} entry ${index + 1} name`),
    }
  })
}
