/** Wire shapes for `/api/music`. The worker returns camelCase; D1 rows never leave the worker. */
import type {
  MusicAccount,
  MusicDownload,
  MusicHistoryEntry,
  MusicLyric,
  MusicPlaylist,
  MusicProviderId,
  MusicRecentEntry,
  MusicSearchType,
  MusicSettings,
  MusicSubscription,
  MusicTrack,
  MusicUpload,
} from './model'


export interface MusicAlistEntry {
  name: string
  path: string
  isDirectory: boolean
  sizeBytes: number
  modifiedAt: number | null
  isMedia: boolean
}

export interface MusicAlistListing {
  path: string
  entries: MusicAlistEntry[]
  truncated: boolean
}

export interface MusicAlistMountInput {
  name: string
  baseUrl: string
  rootPath?: string
  token: string
}

export interface MusicAlistMountPatch {
  name?: string
  baseUrl?: string
  rootPath?: string
  /** Absent keeps the saved token; an empty string clears it. */
  token?: string
}

export interface MusicPage<T> {
  items: T[]
  total: number
  hasMore: boolean
}

export interface MusicPlaylistSummary {
  id: string
  provider: 'local' | MusicProviderId
  providerId: string
  name: string
  description: string
  coverUrl: string
  trackCount: number
  creator?: string
}

export interface MusicAlbumSummary {
  id: string
  name: string
  coverUrl: string
  artists: string[]
  publishTime: number
  trackCount: number
  /** Content source that answered the search; absent on single-source catalogue reads. */
  provider?: MusicProviderId
}

export interface MusicArtistSummary {
  id: string
  name: string
  coverUrl: string
  albumCount: number
  followCount: number
  /** Content source that answered the search; absent on single-source catalogue reads. */
  provider?: MusicProviderId
}

/** A listener the search can open as a profile. */
export interface MusicUserSummary {
  id: string
  nickname: string
  avatarUrl: string
  signature: string
}

export interface MusicMvSummary {
  id: string
  name: string
  coverUrl: string
  artist: string
  durationMs: number
  playCount: number
}

export interface MusicRadioSummary {
  id: string
  name: string
  coverUrl: string
  description: string
  programCount: number
  subscriberCount: number
}

export interface MusicRadioCategory {
  id: string
  name: string
}

export interface MusicHistoryDay {
  /** Local calendar day in `YYYY-MM-DD`, already shifted by the caller's timezone offset. */
  date: string
  count: number
}

export interface MusicSubsonicTokenSummary {
  id: string
  name: string
  createdAt: number
  lastUsedAt: number
}

export interface MusicSubsonicTokenCreated extends MusicSubsonicTokenSummary {
  token: string
}

export interface MusicSubsonicTokenList {
  username: string
  endpoint: string
  items: MusicSubsonicTokenSummary[]
}

export interface MusicPodcastProgressItem {
  programId: string
  positionMs: number
  durationMs: number
  listened: boolean
  updatedAt: number
  track: MusicTrack
}

export interface MusicPodcastLaterItem {
  programId: string
  addedAt: number
  track: MusicTrack
}

export interface MusicPodcastStats {
  tracked: number
  finished: number
  inProgress: number
  totalListenedMs: number
  completionRate: number
  laterCount: number
  recent: MusicPodcastProgressItem[]
}

export interface MusicHistorySummary {
  /** Every day that holds a play, oldest first; the grid decides which of them it shows. */
  days: MusicHistoryDay[]
  totalPlays: number
  activeDays: number
  topTracks: Array<{ track: MusicTrack; count: number }>
  mostActiveDay: MusicHistoryDay | null
  latest: { playedAt: number; track: MusicTrack } | null
}

export interface MusicHome {
  dailyTracks: MusicTrack[]
  fmEnabled: boolean
  recommendedPlaylists: MusicPlaylistSummary[]
  hotArtists: MusicArtistSummary[]
  newAlbums: MusicAlbumSummary[]
  newTracks: MusicTrack[]
}

export interface MusicSearchResult {
  type: MusicSearchType
  tracks: MusicTrack[]
  artists: MusicArtistSummary[]
  albums: MusicAlbumSummary[]
  playlists: MusicPlaylistSummary[]
  users: MusicUserSummary[]
  mvs: MusicMvSummary[]
  radios: MusicRadioSummary[]
  total: number
  hasMore: boolean
  /** Per-source failure codes when an aggregate search partially succeeds. */
  sourceErrors?: Record<string, string>
}

/** Provider capability row returned by the source management endpoint. */
export interface MusicProviderInfo {
  id: string
  enabled: boolean
  connected: boolean
  capabilities: Record<string, unknown>
}

export type MusicSuggestionKind = 'song' | 'artist' | 'album' | 'playlist'

/** One entity a typed query may be after; the client opens it directly. */
export interface MusicSearchSuggestion {
  kind: MusicSuggestionKind
  id: string
  name: string
  detail: string
}

export interface MusicPlaylistDetail {
  playlist: MusicPlaylistSummary
  tracks: MusicTrack[]
  total: number
  hasMore: boolean
}

export type MusicListeningStatus = 'playing' | 'paused'

export interface MusicListeningRoom {
  playlistId: string
  currentTrackId: string | null
  status: MusicListeningStatus
  positionMs: number
  revision: number
  updatedAt: number
  hostSeenAt: number
  expiresAt: number
}

export interface MusicListeningRoomUpdate {
  expectedRevision: number
  currentTrackId: string | null
  status: MusicListeningStatus
  positionMs: number
  heartbeat?: boolean
}

export interface MusicAlbumDetail {
  album: MusicAlbumSummary
  description: string
  tracks: MusicTrack[]
  total: number
  hasMore: boolean
}

export interface MusicArtistDetail {
  artist: MusicArtistSummary
  description: string
  followed: boolean
  /** The artist's own account id, whose feed holds their events; empty when it has none. */
  accountId: string
  hotTracks: MusicTrack[]
  albums: MusicAlbumSummary[]
  albumTotal: number
  albumHasMore: boolean
}

export interface MusicArtistEvent {
  id: string
  createdAt: number
  authorName: string
  authorAvatarUrl: string
  content: string
  pictures: string[]
  likedCount: number
  commentCount: number
  forwarded: string
  song: MusicTrack | null
  album: MusicAlbumSummary | null
  playlist: MusicPlaylistSummary | null
}

export interface MusicArtistEventPage {
  items: MusicArtistEvent[]
  /** The cursor for the next page; null when the feed ended. */
  before: number | null
}

export interface MusicToplistSummary {
  id: string
  name: string
  coverUrl: string
  description: string
  trackCount: number
}

export interface MusicMvDetail {
  mv: MusicMvSummary
  description: string
  publishTime: number
}

export interface MusicRadioDetail {
  radio: MusicRadioSummary
  programs: MusicTrack[]
  total: number
  hasMore: boolean
}

export interface MusicUserProfile {
  id: string
  nickname: string
  avatarUrl: string
  signature: string
  follows: number
  followers: number
  playlists: MusicPlaylistSummary[]
}

export interface MusicLyricPayload {
  lyric: MusicLyric | null
  hasTranslation: boolean
  hasWordByWord: boolean
}

export interface MusicAccountStatus {
  account: MusicAccount | null
  qr?: { key: string; url: string; expiresAt: number }
}

export interface MusicHealth {
  provider: 'native' | 'external'
  storage: 'r2' | 'none'
}

export interface MusicUploadInit {
  uploadId: string
  partSize: number
  uploadedParts: number[]
}

/** The durable task snapshot used to resume a multipart upload after a lost response or retry. */
export interface MusicUploadSnapshot {
  upload: MusicUpload
  uploadedParts: number[]
}

export interface MusicUploadPartResult {
  partNumber: number
  etag: string
}

export interface MusicDownloadRequest {
  quality: MusicSettings['downloadQuality']
  format: MusicSettings['downloadFormat']
}

export interface MusicLibrary {
  playlists: MusicPlaylist[]
  favorites: MusicTrack[]
  history: MusicHistoryEntry[]
  recent: MusicRecentEntry[]
  downloads: MusicDownload[]
  uploads: MusicUpload[]
  subscriptions: MusicSubscription[]
}

export interface MusicDownloadListPayload {
  items: Array<MusicDownload & { track: MusicTrack | null }>
  truncated?: boolean
}

export interface MusicLyricResponse {
  lrc: string
  tlyric: string
  roma?: string
  yrc: string
  source: string
  fetchedAt: number
}

export interface MusicLyricCandidate {
  provider: MusicTrack['provider']
  providerId: string
  title: string
  artists: string[]
  album: string
  durationMs: number
  score: number
}

/** The largest file one WebDAV upload request may carry, envelope included. */
export const MUSIC_DRIVE_UPLOAD_MAX_BYTES = 64 * 1024 * 1024
/** The most paths one import call may name; the response reports each one's fate. */
export const MUSIC_DRIVE_IMPORT_MAX_PATHS = 50

/**
 * Why one path in an import was left alone. `missing` covers a file deleted between listing and
 * import; `path_too_long` is a reference whose encoded id would not fit the library's provider field.
 */
export type MusicDriveSkipReason = 'missing' | 'directory' | 'unsupported' | 'path_too_long'

export interface MusicDriveSkip {
  path: string
  reason: MusicDriveSkipReason
}

export interface MusicDriveImportResult {
  tracks: MusicTrack[]
  skipped: MusicDriveSkip[]
}

/** The batch removal answer; a foreign or already-gone id is a skip, never an error. */
export interface MusicTrackDeleteResult {
  removed: string[]
  skipped: Array<{ id: string; reason: 'missing' | 'failed' }>
}

export interface MusicDriveUploadResult {
  path: string
  size: number
}

export interface MusicDriveDeleteResult {
  ok: true
  removed: boolean
}

export interface MusicDriveR2Entry {
  key: string
  trackId: string | null
  title: string
  /** User assigned display name; empty when the row falls back to the track title or file name. */
  displayName: string
  /** Logical directory path inside the cloud drive; empty for the root directory. */
  folderPath: string
  artists: string[]
  format: string
  size: number
  createdAt: number
}

/** Where the R2 bytes sit: active audio, covers and trashed objects together add up to the total. */
export interface MusicDriveR2QuotaBreakdown {
  activeAudioBytes: number
  coverBytes: number
  trashBytes: number
  objectCount: number
  trashObjectCount: number
  quotaBytes: number
}

/** Read-only summary shown in delete confirmation dialogs before trashing or purging R2 keys. */
export interface MusicDriveR2Impact {
  tracksAffected: number
  playlistsAffected: number
  favoritesAffected: number
  sharedObjectsSkipped: number
}

export interface MusicDriveR2Listing {
  entries: MusicDriveR2Entry[]
  /** Logical directory currently listed. */
  dir?: string
  /** Every logical folder path owned by the account, including empty folders. */
  folders?: string[]
  truncated: boolean
  page: number
}

export interface MusicDriveR2MoveResult {
  moved: string[]
  skipped: string[]
}

export interface MusicDriveMoveBatchResult {
  moved: string[]
  skipped: Array<{ path: string; reason: 'missing' | 'failed' | 'conflict' }>
}

export interface MusicDriveBatchResult {
  removed: string[]
  skipped: Array<{ path: string; reason: 'missing' | 'referenced' | 'failed' }>
}

/** The public projection: display metadata only, never provider ids, storage keys or audio. */
export interface MusicPublicPlaylistTrack {
  position: number
  title: string
  artists: string
  album: string
  durationMs: number
  format: string
  /** Present only when the owner explicitly opted into stream mode and the track is an owner R2 file. */
  streamUrl?: string
}

export interface MusicPublicPlaylistPayload {
  playlist: {
    name: string
    description: string
    coverUrl: string
    trackCount: number
    updatedAt: number
    shareMode?: 'catalog' | 'stream'
    passwordProtected?: boolean
  }
  tracks: MusicPublicPlaylistTrack[]
  truncated: boolean
}
