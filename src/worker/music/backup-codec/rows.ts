/**
 * Row-to-document projections for music backup exports.
 *
 * Stored credentials and resolver coordinates are deliberately dropped or blanked here: a backup
 * leaves the server, so only the fields needed to recreate the library travel with it.
 */
import { type MusicHistoryEntry, type MusicMountKind, type MusicMountStatus, type MusicPlaylist, type MusicPlaylistFolder, type MusicPlaylistItem, type MusicProviderId, type MusicRecentEntry, type MusicSourceOverride, type MusicSubscription, type MusicTrack, type MusicTrackKind } from '@shared/music/model'
import type { MusicBackupPlaylist, MusicBackupMount, MusicBackupObject, TrackBackupRow, PlaylistFolderBackupRow, PlaylistBackupRow, PlaylistItemBackupRow, HistoryBackupRow, RecentBackupRow, ObjectBackupRow, SourceOverrideBackupRow, SubscriptionBackupRow, MountBackupRow } from './types'
import { readStoredArtists } from './helpers'
import { parseStoredMusicProviderMeta } from '@shared/music/provider-meta'

export function toBackupTrack(row: TrackBackupRow): MusicTrack {
  return {
    id: row.id,
    provider: row.provider as MusicProviderId,
    providerId: row.provider_id,
    kind: row.kind as MusicTrackKind,
    title: row.title,
    artists: readStoredArtists(row.artists),
    album: row.album,
    albumId: row.album_id,
    coverUrl: row.cover_url,
    coverKey: row.cover_key,
    durationMs: row.duration_ms,
    format: row.format,
    bitrate: row.bitrate,
    size: row.size,
    sha256: row.sha256,
    r2Key: row.r2_key || null,
    source: row.source,
    sourceQuality: row.source_quality,
    ...(row.fee === null || row.fee === undefined ? {} : { fee: row.fee }),
    ...(parseStoredMusicProviderMeta(row.provider_meta)
      ? { providerMeta: parseStoredMusicProviderMeta(row.provider_meta) }
      : {}),
    gainDb: row.gain_db,
    peak: row.peak,
    loudnessSource: row.loudness_source === 'replaygain' || row.loudness_source === 'r128'
      ? row.loudness_source
      : undefined,
    ...(row.program_id ? { programId: row.program_id } : {}),
    ...(row.description ? { description: row.description } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toBackupPlaylistFolder(row: PlaylistFolderBackupRow): MusicPlaylistFolder {
  return {
    id: row.id,
    name: row.name,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toBackupPlaylist(row: PlaylistBackupRow): MusicBackupPlaylist {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    coverUrl: row.cover_url,
    coverKey: row.cover_key,
    provider: row.provider as MusicPlaylist['provider'],
    providerId: row.provider_id,
    kind: row.kind as MusicPlaylist['kind'],
    folderId: row.folder_id,
    sortOrder: row.sort_order,
    pinnedAt: row.pinned_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toBackupPlaylistItem(row: PlaylistItemBackupRow): MusicPlaylistItem {
  return {
    playlistId: row.playlist_id,
    trackId: row.track_id,
    position: row.position,
    addedAt: row.added_at,
  }
}

export function toBackupHistory(row: HistoryBackupRow): MusicHistoryEntry {
  return {
    id: row.id,
    trackId: row.track_id,
    playedAt: row.played_at,
    durationPlayed: row.duration_played,
    completed: row.completed === 1,
    contextType: row.context_type,
    contextId: row.context_id,
  }
}

export function toBackupRecent(row: RecentBackupRow): MusicRecentEntry {
  return {
    id: row.id,
    kind: row.kind as MusicRecentEntry['kind'],
    providerId: row.provider_id,
    name: row.name,
    coverUrl: row.cover_url,
    lastPlayedAt: row.last_played_at,
    playCount: row.play_count,
  }
}

export function toBackupObject(row: ObjectBackupRow): MusicBackupObject {
  return {
    r2Key: row.r2_key,
    trackId: row.track_id,
    format: row.format,
    quality: row.quality,
    size: row.size,
    sha256: row.sha256,
    createdAt: row.created_at,
  }
}

export function toBackupSourceOverride(row: SourceOverrideBackupRow): MusicSourceOverride {
  return {
    trackKey: row.track_key,
    source: row.source,
    // The config column is where a future resolver would keep a key or token. A backup leaves the
    // machine, so the coordinates are blanked even though this table has no writer today.
    config: {},
    updatedAt: row.updated_at,
  }
}

export function toBackupSubscription(row: SubscriptionBackupRow): MusicSubscription {
  return {
    id: row.id,
    kind: row.kind as MusicSubscription['kind'],
    providerId: row.provider_id,
    name: row.name,
    coverUrl: row.cover_url,
    createdAt: row.created_at,
  }
}

export function toBackupMount(row: MountBackupRow): MusicBackupMount {
  return {
    id: row.id,
    kind: row.kind as MusicMountKind,
    name: row.name,
    baseUrl: row.base_url,
    rootPath: row.root_path,
    status: row.status as MusicMountStatus,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

