/**
 * The music app's vocabulary, shared by the worker that stores it and the browser that draws it.
 *
 * Times cross the wire as epoch milliseconds. Provider ids stay strings because Netease mixes numeric
 * song ids with string program ids, and a numeric column would have to widen later.
 */

/**
 * `webdav`, `alist` and `subsonic` are reference rows rather than uploads: the audio stays on the
 * reader's server and `r2Key` is null, so they cost no R2 quota. Online sources keep a provider id.
 */
export const MUSIC_PROVIDERS = ['netease', 'upload', 'custom', 'webdav', 'alist', 'qq', 'kugou', 'kuwo', 'migu', 'bilibili', 'subsonic'] as const
export type MusicProviderId = (typeof MUSIC_PROVIDERS)[number]

export const MUSIC_ONLINE_SOURCE_IDS = ['netease', 'qq', 'kugou', 'kuwo', 'migu', 'bilibili', 'subsonic'] as const
export type OnlineMusicProviderId = (typeof MUSIC_ONLINE_SOURCE_IDS)[number]

export function isOnlineMusicProvider(value: string): value is OnlineMusicProviderId {
  return (MUSIC_ONLINE_SOURCE_IDS as readonly string[]).includes(value)
}

export const MUSIC_ACCOUNT_PROVIDERS = ['netease', 'qq', 'kugou', 'bilibili'] as const
export type MusicAccountProvider = (typeof MUSIC_ACCOUNT_PROVIDERS)[number]

/**
 * The longest provider id the library routes accept in a client-sent track snapshot.
 *
 * A WebDAV reference encodes its backup target and its path in this one field, and the favourite and
 * playlist routes re-read that snapshot with this ceiling, so an import that exceeded it would save
 * a row the reader could never favourite or add to a playlist.
 */
export const MUSIC_PROVIDER_ID_MAX = 128

export const MUSIC_TRACK_KINDS = ['song', 'podcast', 'mv'] as const
export type MusicTrackKind = (typeof MUSIC_TRACK_KINDS)[number]

/** The quality ladder Netease accepts through `/song/url/v1`; `original` is ours for uploads. */
export const MUSIC_QUALITIES = [
  'original',
  'standard',
  'higher',
  'exhigh',
  'lossless',
  'hires',
  'jyeffect',
  'sky',
  'jymaster',
] as const
export type MusicQuality = (typeof MUSIC_QUALITIES)[number]

export const MUSIC_SEARCH_TYPES = ['song', 'lyric', 'artist', 'album', 'playlist', 'mv', 'radio', 'user'] as const
export type MusicSearchType = (typeof MUSIC_SEARCH_TYPES)[number]

export const MUSIC_FM_MODES = ['DEFAULT', 'FAMILIAR', 'EXPLORE'] as const
export type MusicFmMode = (typeof MUSIC_FM_MODES)[number]

export const MUSIC_STAGE_STYLES = ['classic', 'partita', 'tilt'] as const
export type MusicStageStyle = (typeof MUSIC_STAGE_STYLES)[number]

export const MUSIC_PLAY_MODES = ['order', 'repeat', 'repeatOne', 'shuffle', 'intelligence'] as const
export type MusicPlayMode = (typeof MUSIC_PLAY_MODES)[number]

export const MUSIC_DOWNLOAD_STATUSES = ['queued', 'running', 'paused', 'done', 'failed', 'canceled'] as const
export type MusicDownloadStatus = (typeof MUSIC_DOWNLOAD_STATUSES)[number]

export const MUSIC_UPLOAD_STATUSES = ['uploading', 'completing', 'completed', 'failed', 'aborted'] as const
export type MusicUploadStatus = (typeof MUSIC_UPLOAD_STATUSES)[number]

export const MUSIC_SUBSCRIPTION_KINDS = ['radio', 'artist', 'album'] as const
export type MusicSubscriptionKind = (typeof MUSIC_SUBSCRIPTION_KINDS)[number]

/** Only translated lyrics exist for now; the kind column keeps the cache room to grow without a migration. */
export const MUSIC_AI_LYRIC_KINDS = ['translation'] as const
export type MusicAiLyricKind = (typeof MUSIC_AI_LYRIC_KINDS)[number]

/** The cloud drives a mount can stand for. Only Alist is modelled; WebDAV reuses a backup target. */
export const MUSIC_MOUNT_KINDS = ['alist', 'subsonic'] as const
export type MusicMountKind = (typeof MUSIC_MOUNT_KINDS)[number]

/**
 * `active` is a mount whose last use answered; `error` is one the last test could not reach. The
 * credential is deliberately not part of this axis: a saved token that fails to authenticate is an
 * `error`, not a third state the reader has to interpret.
 */
export const MUSIC_MOUNT_STATUSES = ['active', 'error'] as const
export type MusicMountStatus = (typeof MUSIC_MOUNT_STATUSES)[number]

export interface MusicArtist {
  id: string
  name: string
}

export interface MusicAlbumRef {
  id: string
  name: string
}

export interface MusicProviderMeta {
  mediaMid?: string
  albumMid?: string
  albumAudioId?: string
  hqHash?: string
  sqHash?: string
  superHash?: string
  pay?: number
  vip?: boolean
  bvid?: string
  cid?: string
  mountId?: string
  itemId?: string
  suffix?: string
  quality?: string
}

export type MusicTrackVariantKind = 'instrumental' | 'transcode'

export interface MusicTrackVariant {
  trackId: string
  kind: MusicTrackVariantKind
  quality: string
  targetTrackId: string
  status: 'ready' | 'pending' | 'processing' | 'failed'
  format: string
  r2Key: string
  size: number | null
  error: string
  createdAt: number
  updatedAt: number
}

export interface MusicTrack {
  id: string
  provider: MusicProviderId
  providerId: string
  kind: MusicTrackKind
  title: string
  artists: MusicArtist[]
  album: string
  albumId: string
  /** Optional album-level artist tag (classical / compilation albums); distinct from track artists. */
  albumArtist?: string
  /** Disc number inside a multi-disc album, 1-based; absent or null when unspecified. */
  discNo?: number | null
  /** Track number inside its disc, 1-based; absent or null when unspecified. */
  trackNo?: number | null
  /** Genre tag; absent when unknown. */
  genre?: string
  /** Release year; absent or null when unknown. */
  year?: number | null
  /** Composer tag; absent when unknown. */
  composer?: string
  /** Personal rating from 0 to 5 stars; absent or null when unrated. */
  rating?: number | null
  coverUrl: string
  coverKey: string
  durationMs: number
  format: string
  bitrate: number | null
  size: number | null
  sha256: string
  r2Key: string | null
  source: string
  sourceQuality: string
  /** Netease's fee code: 0 free, 1 VIP, 4 paid album, 8 free standard quality. Absent on local tracks. */
  fee?: number
  providerMeta?: MusicProviderMeta
  gainDb?: number
  peak?: number
  loudnessSource?: 'replaygain' | 'r128'
  /** The Netease programme id of a podcast episode; absent for every other kind. */
  programId?: string
  /** The provider's description of a podcast episode; absent for every other kind. */
  description?: string
  /** Epoch ms when an import's tag scan last finished (success or failure); null/undefined = not scanned. */
  metadataScannedAt?: number | null
  /** Short error code from the last tag scan; empty or undefined when it succeeded. */
  metadataScanError?: string
  /** Session-only cross-source marker: id of the original queue track this snapshot substitutes for. */
  fallbackOfId?: string
  createdAt: number
  updatedAt: number
}

export type MusicPlaylistRole = 'owner' | 'editor'

export interface MusicPlaylistMember {
  userId: string
  username: string
  name: string
  role: 'editor'
  status: 'pending' | 'accepted' | 'declined'
  createdAt: number
}

export interface MusicPlaylistInvite {
  playlistId: string
  playlistName: string
  ownerId: string
  ownerName: string
  createdAt: number
}

export interface MusicPlaylistFolder {
  id: string
  name: string
  sortOrder: number
  createdAt: number
  updatedAt: number
}

export interface MusicPlaylist {
  id: string
  ownerId: string
  role: MusicPlaylistRole
  name: string
  description: string
  coverUrl: string
  provider: 'local' | 'netease'
  providerId: string
  kind: 'manual' | 'imported' | 'favorites'
  folderId: string | null
  sortOrder: number
  /** When the reader pinned the playlist, or null. Pinned rows sort ahead of the shelf order. */
  pinnedAt: number | null
  /** The public address segment while the playlist is shared, or null. */
  shareSlug: string | null
  /** Optional UTC ms expiry of the public link; null or omitted means it never expires. */
  shareExpiresAt?: number | null
  /** Incremented on slug rotation and revocation; omitted rows predate share versioning. */
  shareVersion?: number
  /** Public share mode: catalog lists metadata only; stream explicitly opts into public audio. */
  shareMode?: 'catalog' | 'stream'
  /** Whether a public share password is set; the hash itself never leaves the Worker. */
  sharePasswordProtected?: boolean
  /** Optional classification tags; omitted when the playlist has no tags. */
  tags?: string[]
  trackCount: number
  createdAt: number
  updatedAt: number
}

export type SmartPlaylistRuleField =
  | 'title' | 'artist' | 'album' | 'genre' | 'format'
  | 'durationMs' | 'bitrate' | 'size' | 'year'
  | 'playCount' | 'lastPlayedAt' | 'createdAt' | 'favorite'

export type SmartPlaylistRuleOp =
  | 'eq' | 'neq' | 'contains' | 'notContains'
  | 'gt' | 'gte' | 'lt' | 'lte' | 'between'
  | 'isTrue' | 'isFalse'

export interface SmartPlaylistCondition {
  field: SmartPlaylistRuleField
  op: SmartPlaylistRuleOp
  value: string | number | boolean | [number, number]
}

export interface SmartPlaylistRulesV2 {
  version: 2
  match: 'all' | 'any'
  query: string
  source: string
  favoritesOnly: boolean
  conditions: SmartPlaylistCondition[]
  sort: 'manual' | 'recent' | 'title' | 'duration' | 'random' | 'playCount' | 'lastPlayed'
  limit: number
}

export interface MusicSmartPlaylistRules {
  query: string
  source: 'all' | 'upload' | 'download' | 'webdav' | 'alist'
  favoritesOnly: boolean
  sort: 'recent' | 'title' | 'duration'
}

export interface MusicSmartPlaylist {
  id: string
  name: string
  rules: SmartPlaylistRulesV2
  createdAt: number
  updatedAt: number
}

export interface MusicPlaylistItem {
  playlistId: string
  trackId: string
  position: number
  addedAt: number
}

export interface MusicFavorite {
  trackId: string
  createdAt: number
  /** When the reader pinned the favourite, or null. A pinned track still has to be a favourite. */
  pinnedAt: number | null
}

/** A favourite as the library lists it: the saved track snapshot plus its pin state. */
export interface MusicFavoriteTrack extends MusicTrack {
  pinnedAt: number | null
}

export interface MusicHistoryEntry {
  id: string
  trackId: string
  playedAt: number
  durationPlayed: number
  completed: boolean
  contextType: string
  contextId: string
}

export interface MusicRecentEntry {
  id: string
  kind: 'playlist' | 'album' | 'radio' | 'artist'
  providerId: string
  name: string
  coverUrl: string
  lastPlayedAt: number
  playCount: number
}

export interface MusicDownload {
  id: string
  trackId: string
  quality: MusicQuality
  format: string
  status: MusicDownloadStatus
  progress: number
  size: number | null
  r2Key: string | null
  error: string
  attempts: number
  createdAt: number
  updatedAt: number
  completedAt: number | null
}

export interface MusicUpload {
  id: string
  filename: string
  mime: string
  size: number
  format: string
  /** SHA-256 of the complete uploaded file, computed by the browser before init. */
  sha256?: string
  status: MusicUploadStatus
  r2Key: string | null
  trackId: string | null
  coverKey: string | null
  error: string
  createdAt: number
  updatedAt: number
}

export interface MusicLyric {
  trackKey: string
  source: string
  lrc: string
  tlyric: string
  /** Romanization (romaji or pinyin) lines when the provider supplies them. */
  roma?: string
  yrc: string
  fetchedAt: number
}

/**
 * One cached AI lyric layer.
 *
 * `payload` is opaque JSON text owned by the producer (the translation route), so the cache can carry
 * whatever line shape it later needs; `sourceHash` ties the entry to the lyric text it was made from,
 * and a reader that finds a different hash treats the row as a miss.
 */
export interface MusicAiLyric {
  trackKey: string
  kind: MusicAiLyricKind
  lang: string
  sourceHash: string
  payload: string
  model: string
  createdAt: number
  updatedAt: number
}

/**
 * A configured cloud drive. The credential lives in a separate column and never appears here: the
 * reader sees whether one is stored, not what it is.
 */
export interface MusicMount {
  id: string
  kind: MusicMountKind
  name: string
  baseUrl: string
  rootPath: string
  status: MusicMountStatus
  hasSecret: boolean
  createdAt: number
  updatedAt: number
}

export interface MusicAccount {
  provider: MusicAccountProvider
  accountId: string
  nickname: string
  avatarUrl: string
  status: 'connected' | 'expired'
  updatedAt: number
}

export interface MusicSourceOverride {
  trackKey: string
  source: string
  config: Record<string, unknown>
  updatedAt: number
}

export interface MusicSubscription {
  id: string
  kind: MusicSubscriptionKind
  providerId: string
  name: string
  coverUrl: string
  createdAt: number
}

export interface MusicPodcastWatch {
  subscriptionId: string
  programId: string
  name: string
  coverUrl: string
  notifyEnabled: boolean
  autoCache: boolean
  nextCheckAt: number
  lastCheckedAt: number | null
  lastError: string
}

export interface CustomResolverProfile {
  id: string
  name: string
  enabled: boolean
  /** Music source ids this profile applies to; 'all' matches every provider. */
  platforms: string[]
  urlTemplate: string
  method: 'GET' | 'POST'
  paramsTemplate?: string
  urlPath: string
  formatPath?: string
  bitratePath?: string
  sizePath?: string
  qualityMap?: Record<string, string>
  timeoutMs?: number
}

export type MusicTranscodeQuality = 'off' | 'compact' | 'standard' | 'high'

export interface MusicSettings {
  quality: Exclude<MusicQuality, 'original'>
  /** Network playback preference: serve a ready transcoded rendition when available. */
  transcodeQuality: MusicTranscodeQuality
  downloadQuality: Exclude<MusicQuality, 'original'>
  /** Per-source playback quality override; missing entries fall back to `quality`. */
  sourceQuality: Partial<Record<MusicProviderId, Exclude<MusicQuality, 'original'>>>
  /** Per-source download quality override; missing entries fall back to `downloadQuality`. */
  downloadQualityBySource: Partial<Record<MusicProviderId, Exclude<MusicQuality, 'original'>>>
  downloadFormat: 'auto' | 'mp3' | 'flac' | 'm4a'
  downloadConcurrency: number
  downloadNameFormat: string
  autoPlay: boolean
  singleTrackMode: 'replace' | 'append'
  pureMode: boolean
  sourcePriority: Array<'official' | 'custom'>
  cacheLyrics: boolean
  customResolverEnabled: boolean
  customResolverUrl: string
  customResolverMethod: 'GET' | 'POST'
  customResolverParams: Record<string, string>
  customResolverResponsePath: string
  customResolverQualityMap: Record<string, string>
  customResolverProfiles?: CustomResolverProfile[]
  /** Per-track lyric offset in ms, synced through user settings; recency-ordered keys capped at MAX_LYRIC_OFFSETS (last N kept). */
  lyricOffsets?: Record<string, number>
  downloadIncludeLyrics?: boolean
  downloadIncludeCover?: boolean
  downloadZipBundle?: boolean
  /** A backup WebDAV target this account lets the music cloud browse; empty means not configured. */
  cloudWebdavTargetId: string
  /** The folder inside that target; relative to its root and never empty in the UI. */
  cloudWebdavDir: string
  storageQuotaBytes: number
}

export const DEFAULT_MUSIC_SETTINGS: MusicSettings = {
  quality: 'exhigh',
  transcodeQuality: 'off',
  downloadQuality: 'exhigh',
  sourceQuality: {},
  downloadQualityBySource: {},
  downloadFormat: 'auto',
  downloadConcurrency: 3,
  downloadNameFormat: '{title} - {artist}',
  autoPlay: true,
  singleTrackMode: 'replace',
  pureMode: false,
  sourcePriority: ['official', 'custom'],
  cacheLyrics: true,
  customResolverEnabled: false,
  customResolverUrl: '',
  customResolverMethod: 'GET',
  customResolverParams: {},
  customResolverResponsePath: '',
  customResolverQualityMap: {},
  customResolverProfiles: [],
  lyricOffsets: {},
  downloadIncludeLyrics: false,
  downloadIncludeCover: false,
  downloadZipBundle: false,
  cloudWebdavTargetId: '',
  cloudWebdavDir: 'music',
  storageQuotaBytes: 0,
}

export function musicTrackKey(provider: MusicProviderId, providerId: string): string {
  return `${provider}:${providerId}`
}

/**
 * A WebDAV reference's provider id: the backup target the file lives on, then its path inside the
 * music folder. Only the first colon splits the value, because a file name may contain one; the
 * target id is a generated id and never does. The path is relative to the configured music folder,
 * so moving that folder invalidates existing references — a re-import repairs them.
 */
export function musicWebdavProviderId(targetId: string, path: string): string {
  return `${targetId}:${path}`
}

export function parseMusicWebdavProviderId(providerId: string): { targetId: string, path: string } | null {
  const split = providerId.indexOf(':')
  if (split <= 0 || split === providerId.length - 1) return null
  return { targetId: providerId.slice(0, split), path: providerId.slice(split + 1) }
}

export function musicAlistProviderId(mountId: string, path: string): string {
  return `${mountId}:${path}`
}

export function parseMusicAlistProviderId(providerId: string): { mountId: string, path: string } | null {
  const split = providerId.indexOf(':')
  if (split <= 0 || split === providerId.length - 1) return null
  return { mountId: providerId.slice(0, split), path: providerId.slice(split + 1) }
}
