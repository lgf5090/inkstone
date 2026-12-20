/**
 * The pure backup boundary: database rows in, a validated JSON document out, and validated document
 * rows ready for the SQL layer. This module performs no I/O and owns no D1 statements.
 *
 * Section parsers, row projections and restore planners live in `backup-codec/`; this entry keeps
 * the public export surface and the document-level orchestration.
 */
import { MUSIC_LIMITS } from '@shared/music/constants'
import { type MusicSettings } from '@shared/music/model'
import { ApiError } from '../lib/errors'
import type { MusicBackupDocument, MusicBackupReadRows } from './backup-codec/types'
import { MUSIC_BACKUP_VERSION, MUSIC_BACKUP_LEGACY_VERSIONS, MAX_TRACKS, MAX_FOLDERS, MAX_PLAYLISTS, MAX_PLAYLIST_ITEMS, MAX_FAVORITES, MAX_HISTORY, MAX_RECENT, MAX_OBJECTS, MAX_SOURCE_OVERRIDES, MAX_SUBSCRIPTIONS, MAX_MOUNTS } from './backup-codec/types'
import { rowsOf, asRecord, optionalText, assertUnique, sanitizeResolverSettings, readStoredObject } from './backup-codec/helpers'
import { toBackupTrack, toBackupPlaylistFolder, toBackupPlaylist, toBackupPlaylistItem, toBackupHistory, toBackupRecent, toBackupObject, toBackupSourceOverride, toBackupSubscription, toBackupMount } from './backup-codec/rows'
import { parseTrack, parsePlaylistFolder, parsePlaylist, parsePlaylistItem, parseFavorite, parseHistory, parseRecent, parseObject, parseSourceOverride, parseSubscription, parseMount, parseSettings } from './backup-codec/parsers'
export * from './backup-codec/types'
export * from './backup-codec/helpers'
export * from './backup-codec/rows'
export * from './backup-codec/parsers'
export * from './backup-codec/plan'

export function serializeMusicBackup(document: MusicBackupDocument): string {
  return JSON.stringify(document)
}

/** Build the export without letting stored resolver or source credentials leave the server. */
export function musicBackupDocumentFromRows(
  rows: MusicBackupReadRows,
  exportedAt: string,
): MusicBackupDocument {
  return {
    version: MUSIC_BACKUP_VERSION,
    exportedAt,
    settings: rows.settings === null
      ? null
      : sanitizeResolverSettings(readStoredObject(rows.settings, 'music settings') as unknown as MusicSettings),
    tracks: rows.tracks.map(toBackupTrack),
    folders: rows.folders.map(toBackupPlaylistFolder),
    playlists: rows.playlists.map(toBackupPlaylist),
    playlistItems: rows.playlistItems.map(toBackupPlaylistItem),
    favorites: rows.favorites.map((row) => ({
      trackId: row.track_id,
      createdAt: row.created_at,
      pinnedAt: row.pinned_at,
    })),
    history: rows.history.map(toBackupHistory),
    recent: rows.recent.map(toBackupRecent),
    objects: rows.objects.map(toBackupObject),
    sourceOverrides: rows.sourceOverrides.map(toBackupSourceOverride),
    subscriptions: rows.subscriptions.map(toBackupSubscription),
    mounts: rows.mounts.map(toBackupMount),
  }
}

// Parsing ---------------------------------------------------------------------------------------

export function parseMusicBackup(text: string, userId: string): MusicBackupDocument {
  let value: unknown
  try {
    value = JSON.parse(text) as unknown
  } catch {
    throw ApiError.badRequest('The music backup is not valid JSON')
  }
  const source = asRecord(value, 'The music backup')
  if (source.version !== MUSIC_BACKUP_VERSION
    && !(MUSIC_BACKUP_LEGACY_VERSIONS as readonly number[]).includes(source.version as number)) {
    throw ApiError.badRequest(`Unsupported music backup version: ${String(source.version)}`)
  }

  const tracks = rowsOf(source.tracks, MAX_TRACKS, 'tracks').map((row, index) => parseTrack(row, index, userId))
  const folders = rowsOf(source.folders, MAX_FOLDERS, 'folders')
    .map((row, index) => parsePlaylistFolder(row, index))
  const playlists = rowsOf(source.playlists, MAX_PLAYLISTS, 'playlists')
    .map((row, index) => parsePlaylist(row, index, userId))
  const playlistItems = rowsOf(source.playlistItems, MAX_PLAYLIST_ITEMS, 'playlist items')
    .map((row, index) => parsePlaylistItem(row, index))
  const favorites = rowsOf(source.favorites, MAX_FAVORITES, 'favourites')
    .map((row, index) => parseFavorite(row, index))
  const history = rowsOf(source.history, MAX_HISTORY, 'history')
    .map((row, index) => parseHistory(row, index))
  const recent = rowsOf(source.recent, MAX_RECENT, 'recent containers')
    .map((row, index) => parseRecent(row, index))
  const objects = rowsOf(source.objects, MAX_OBJECTS, 'objects')
    .map((row, index) => parseObject(row, index, userId))
  const sourceOverrides = rowsOf(source.sourceOverrides, MAX_SOURCE_OVERRIDES, 'source overrides')
    .map((row, index) => parseSourceOverride(row, index))
  const subscriptions = rowsOf(source.subscriptions, MAX_SUBSCRIPTIONS, 'subscriptions')
    .map((row, index) => parseSubscription(row, index))
  const mounts = rowsOf(source.mounts, MAX_MOUNTS, 'mounts')
    .map((row, index) => parseMount(row, index))

  assertUnique(tracks.map((row) => row.id), 'track id')
  assertUnique(tracks.map((row) => `${row.provider}\u0000${row.providerId}`), 'track provider identity')
  assertUnique(folders.map((row) => row.id), 'folder id')
  assertUnique(playlists.map((row) => row.id), 'playlist id')
  assertUnique(playlistItems.map((row) => `${row.playlistId}\u0000${row.trackId}`), 'playlist item')
  assertUnique(favorites.map((row) => row.trackId), 'favourite track')
  assertUnique(history.map((row) => row.id), 'history id')
  assertUnique(recent.map((row) => row.id), 'recent id')
  assertUnique(recent.map((row) => `${row.kind}\u0000${row.providerId}`), 'recent container')
  assertUnique(objects.map((row) => row.r2Key), 'object key')
  assertUnique(sourceOverrides.map((row) => row.trackKey), 'source override key')
  assertUnique(subscriptions.map((row) => row.id), 'subscription id')
  assertUnique(subscriptions.map((row) => `${row.kind}\u0000${row.providerId}`), 'subscription identity')
  assertUnique(mounts.map((row) => row.id), 'mount id')

  const objectBytes = objects.reduce((sum, row) => sum + row.size, 0)
  if (objectBytes > MUSIC_LIMITS.quotaBytes) {
    throw ApiError.badRequest('The music backup ledger exceeds the account storage quota')
  }

  const trackIds = new Set(tracks.map((row) => row.id))
  const folderIds = new Set(folders.map((row) => row.id))
  const playlistIds = new Set(playlists.map((row) => row.id))
  for (const playlist of playlists) {
    if (playlist.folderId !== null && !folderIds.has(playlist.folderId)) {
      throw ApiError.badRequest(`A playlist names an unknown folder: ${playlist.folderId}`)
    }
  }
  for (const item of playlistItems) {
    if (!playlistIds.has(item.playlistId)) {
      throw ApiError.badRequest(`A playlist item names an unknown playlist: ${item.playlistId}`)
    }
    if (!trackIds.has(item.trackId)) {
      throw ApiError.badRequest(`A playlist item names an unknown track: ${item.trackId}`)
    }
  }
  for (const favorite of favorites) {
    if (!trackIds.has(favorite.trackId)) {
      throw ApiError.badRequest(`A favourite names an unknown track: ${favorite.trackId}`)
    }
  }
  for (const entry of history) {
    if (!trackIds.has(entry.trackId)) {
      throw ApiError.badRequest(`A history entry names an unknown track: ${entry.trackId}`)
    }
  }
  for (const object of objects) {
    if (object.trackId !== null && !trackIds.has(object.trackId)) {
      throw ApiError.badRequest(`An object names an unknown track: ${object.trackId}`)
    }
  }

  return {
    version: MUSIC_BACKUP_VERSION,
    exportedAt: optionalText(source.exportedAt, 64, 'exportedAt'),
    settings: parseSettings(source.settings),
    tracks,
    folders,
    playlists,
    playlistItems,
    favorites,
    history,
    recent,
    objects,
    sourceOverrides,
    subscriptions,
    mounts,
  }
}
