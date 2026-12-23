/**
 * Backup document shapes, row projections and restore ceilings shared by the codec modules.
 *
 * The document covers one account's whole music library; these limits reject a file that could not
 * have come from a real personal library before any row is parsed.
 */
import { type MusicFavorite, type MusicHistoryEntry, type MusicMountKind, type MusicMountStatus, type MusicPlaylist, type MusicPlaylistFolder, type MusicPlaylistItem, type MusicRecentEntry, type MusicSettings, type MusicSourceOverride, type MusicSubscription, type MusicTrack } from '@shared/music/model'

export const MUSIC_BACKUP_VERSION = 4 as const
/** Versions 1 and 2 predate playlist cover keys; version 3 predates playlist folders. */
export const MUSIC_BACKUP_LEGACY_VERSIONS = [1, 2, 3] as const

/** Ceilings on a restore. Above these the file is not a personal music library. */
export const MAX_TRACKS = 20_000
export const MAX_FOLDERS = 5_000
export const MAX_PLAYLISTS = 5_000
export const MAX_PLAYLIST_ITEMS = 50_000
export const MAX_FAVORITES = 50_000
export const MAX_HISTORY = 50_000
export const MAX_RECENT = 5_000
export const MAX_OBJECTS = 50_000
export const MAX_SOURCE_OVERRIDES = 50_000
export const MAX_SUBSCRIPTIONS = 50_000
export const MAX_MOUNTS = 100

/** The field ceilings the library routes already use for their own writes. */
export const TITLE_MAX = 500
export const NAME_MAX = 200
export const DESCRIPTION_MAX = 2_000
export const URL_MAX = 2_048
export const PROVIDER_ID_MAX = 128
export const ID_MAX = 128
export const ARTISTS_MAX = 20
export const ARTIST_NAME_MAX = 200
export const FORMAT_MAX = 16
export const SOURCE_MAX = 32
export const TRACK_KEY_MAX = 200
export const OBJECT_KEY_MAX = 1_024
export const DURATION_MAX_MS = 7 * 24 * 60 * 60 * 1_000
export const BITRATE_MAX = 10_000_000
export const SOURCE_CONFIG_MAX_BYTES = 16 * 1024
export const TIMESTAMP_MAX = 8_640_000_000_000_000

export type MusicBackupPlaylist = Omit<MusicPlaylist, 'trackCount' | 'shareSlug' | 'ownerId' | 'role'> & {
  /** Version 3 carries the R2 cover key; versions 1 and 2 leave it empty. */
  coverKey: string
}

/**
 * A cloud mount without its credential.
 *
 * A backup is copied around, so the encrypted token never travels with it. A restore recreates the
 * mount with an empty secret; `hasSecret` then reads false and the reader re-enters the token.
 */
export interface MusicBackupMount {
  id: string
  kind: MusicMountKind
  name: string
  baseUrl: string
  rootPath: string
  status: MusicMountStatus
  createdAt: number
  updatedAt: number
}

export interface MusicBackupObject {
  r2Key: string
  trackId: string | null
  format: string
  quality: string
  size: number
  sha256: string
  createdAt: number
}

export interface MusicBackupDocument {
  version: typeof MUSIC_BACKUP_VERSION
  exportedAt: string
  settings: MusicSettings | null
  tracks: MusicTrack[]
  folders: MusicPlaylistFolder[]
  playlists: MusicBackupPlaylist[]
  playlistItems: MusicPlaylistItem[]
  favorites: MusicFavorite[]
  history: MusicHistoryEntry[]
  recent: MusicRecentEntry[]
  objects: MusicBackupObject[]
  sourceOverrides: MusicSourceOverride[]
  subscriptions: MusicSubscription[]
  mounts: MusicBackupMount[]
}

export interface MusicBackupSummary {
  tracks: number
  folders: number
  playlists: number
  items: number
  favorites: number
  history: number
  recent: number
  objects: number
  overrides: number
  subscriptions: number
  mounts: number
}

export interface TrackBackupRow {
  id: string
  provider: string
  provider_id: string
  kind: string
  title: string
  artists: string
  album: string
  album_id: string
  cover_url: string
  cover_key: string
  duration_ms: number
  format: string
  bitrate: number | null
  size: number | null
  sha256: string
  r2_key: string | null
  source: string
  source_quality: string
  fee: number | null
  provider_meta: string
  gain_db: number
  peak: number
  loudness_source: string
  program_id: string
  description: string
  created_at: number
  updated_at: number
}

export interface PlaylistFolderBackupRow {
  id: string
  name: string
  sort_order: number
  created_at: number
  updated_at: number
}

export interface PlaylistBackupRow {
  id: string
  name: string
  description: string
  cover_url: string
  cover_key: string
  provider: string
  provider_id: string
  kind: string
  folder_id: string | null
  sort_order: number
  pinned_at: number | null
  created_at: number
  updated_at: number
}

export interface PlaylistItemBackupRow {
  playlist_id: string
  track_id: string
  position: number
  added_at: number
}

export interface FavoriteBackupRow {
  track_id: string
  created_at: number
  pinned_at: number | null
}

export interface HistoryBackupRow {
  id: string
  track_id: string
  played_at: number
  duration_played: number
  completed: number
  context_type: string
  context_id: string
}

export interface RecentBackupRow {
  id: string
  kind: string
  provider_id: string
  name: string
  cover_url: string
  last_played_at: number
  play_count: number
}

export interface ObjectBackupRow {
  r2_key: string
  track_id: string | null
  format: string
  quality: string
  size: number
  sha256: string
  created_at: number
}

export interface SourceOverrideBackupRow {
  track_key: string
  source: string
  config: string
  updated_at: number
}

export interface SubscriptionBackupRow {
  id: string
  kind: string
  provider_id: string
  name: string
  cover_url: string
  created_at: number
}

export interface MountBackupRow {
  id: string
  kind: string
  name: string
  base_url: string
  root_path: string
  status: string
  created_at: number
  updated_at: number
}

/** The already-queried rows; their SQL order and column selection belong to the D1 layer. */
export interface MusicBackupReadRows {
  tracks: TrackBackupRow[]
  folders: PlaylistFolderBackupRow[]
  playlists: PlaylistBackupRow[]
  playlistItems: PlaylistItemBackupRow[]
  favorites: FavoriteBackupRow[]
  history: HistoryBackupRow[]
  recent: RecentBackupRow[]
  objects: ObjectBackupRow[]
  sourceOverrides: SourceOverrideBackupRow[]
  subscriptions: SubscriptionBackupRow[]
  mounts: MountBackupRow[]
  settings: string | null
}

export interface ExistingTrackIdentity {
  id: string
  provider: string
  provider_id: string
}
