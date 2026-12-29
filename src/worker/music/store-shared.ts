/**
 * Music library row shapes, column lists and projection helpers shared by the store repositories.
 *
 * Every repository works on rows already scoped by the store's `user_id`; keeping the shapes and
 * converters here lets the facade and each repository module agree without duplicating column maps.
 */
import type { MusicAccount, MusicAiLyric, MusicAiLyricKind, MusicArtist, MusicFavorite, MusicHistoryEntry, MusicLyric, MusicMount, MusicMountKind, MusicMountStatus, MusicPlaylist, MusicPlaylistFolder, MusicPlaylistItem, MusicProviderId, MusicProviderMeta, MusicRecentEntry, MusicSubscription, MusicTrack, MusicTrackKind } from '@shared/music/model'
import { MUSIC_LIMITS } from '@shared/music/constants'
import { parseStoredMusicProviderMeta } from '@shared/music/provider-meta'
import type { MusicPage } from '@shared/music/api'
import { logger } from '../lib/logger'

export const MUSIC_HISTORY_LIMIT = MUSIC_LIMITS.historyEntries
export const MUSIC_RECENT_LIMIT = MUSIC_LIMITS.recentEntries
/** A cached lyric is served for thirty days, then treated as a miss and pruned. */
export const MUSIC_LYRIC_TTL_MS = 30 * 24 * 60 * 60 * 1000
/** Route-level paging bounds, shared with the handlers that parse query strings. */
export const MUSIC_PAGE_MAX = 10_000
export const MUSIC_PAGE_LIMIT_MAX = 100

export const TRACK_COLUMNS = `user_id, id, provider, provider_id, kind, title, artists, album, album_id,
  cover_url, cover_key, duration_ms, format, bitrate, size, sha256, r2_key, source, source_quality,
  fee, provider_meta, gain_db, peak, loudness_source, program_id, description, created_at, updated_at, album_artist,
  metadata_scanned_at, metadata_scan_error, genre, year, disc_no, track_no, composer, rating`

export const TRACK_COLUMNS_T = `t.user_id, t.id, t.provider, t.provider_id, t.kind, t.title, t.artists,
  t.album, t.album_id, t.cover_url, t.cover_key, t.duration_ms, t.format, t.bitrate, t.size,
  t.sha256, t.r2_key, t.source, t.source_quality, t.fee, t.provider_meta, t.gain_db, t.peak,
  t.loudness_source, t.program_id, t.description, t.created_at, t.updated_at, t.album_artist,
  t.metadata_scanned_at, t.metadata_scan_error, t.genre, t.year, t.disc_no, t.track_no, t.composer, t.rating`

export function toInteger(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return Math.trunc(value)
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    if (Number.isFinite(parsed)) return Math.trunc(parsed)
  }
  return null
}

/** A page number from a query string, kept inside the range the SQLite offset can carry. */
export function normalizeMusicPage(value: unknown, fallback = 1): number {
  const parsed = toInteger(value)
  if (parsed === null) return fallback
  return Math.min(MUSIC_PAGE_MAX, Math.max(1, parsed))
}

/** A page size from a query string. `fallback` is clamped too, so a bad default cannot exceed the cap. */
export function normalizeMusicLimit(
  value: unknown,
  fallback: number = MUSIC_LIMITS.libraryPageSize,
  max: number = MUSIC_PAGE_LIMIT_MAX,
): number {
  const ceiling = Math.max(1, Math.trunc(max))
  const parsed = toInteger(value)
  if (parsed === null) return Math.min(ceiling, Math.max(1, fallback))
  return Math.min(ceiling, Math.max(1, parsed))
}

export function musicPageOffset(page: number, limit: number): number {
  return (Math.max(1, Math.trunc(page)) - 1) * Math.max(1, Math.trunc(limit))
}

export interface MusicListOptions {
  page?: number
  limit?: number
  /** History only: match title, artists or album. Treated as text, never as a SQL fragment. */
  q?: string
}

export interface MusicTrackInput {
  id?: string
  provider: MusicProviderId
  providerId: string
  kind?: MusicTrackKind
  title: string
  artists?: MusicArtist[]
  album?: string
  albumId?: string
  albumArtist?: string
  discNo?: number | null
  trackNo?: number | null
  genre?: string
  year?: number | null
  composer?: string
  rating?: number | null
  coverUrl?: string
  coverKey?: string
  durationMs?: number
  format?: string
  bitrate?: number | null
  size?: number | null
  sha256?: string
  r2Key?: string | null
  source?: string
  sourceQuality?: string
  fee?: number | null
  providerMeta?: MusicProviderMeta
  gainDb?: number
  peak?: number
  loudnessSource?: 'replaygain' | 'r128'
  programId?: string
  description?: string
  /** Zero means a provider snapshot; a saved row carries its own update time. */
  updatedAt?: number
}

export interface MusicPlaylistInput {
  name: string
  description?: string
  coverUrl?: string
  provider?: MusicPlaylist['provider']
  providerId?: string
  kind?: MusicPlaylist['kind']
  folderId?: string | null
  sortOrder?: number
  tags?: string[]
}

export interface MusicPlaylistPatch {
  name?: string
  description?: string
  coverUrl?: string
  coverKey?: string
  sortOrder?: number
  tags?: string[]
}

export interface MusicHistoryInput {
  trackId: string
  playedAt?: number
  durationPlayed?: number
  completed?: boolean
  contextType?: string
  contextId?: string
  timezoneOffset?: number
}

export interface MusicRecentInput {
  kind: MusicRecentEntry['kind']
  providerId: string
  name: string
  coverUrl?: string
  lastPlayedAt?: number
}

export interface MusicAccountInput {
  provider?: MusicAccount['provider']
  accountId: string
  nickname: string
  avatarUrl: string
  /** Absent leaves the stored ciphertext untouched; the store never decrypts it. */
  cookieCiphertext?: string
  status?: MusicAccount['status']
}

export interface MusicLyricInput {
  trackKey: string
  source?: string
  lrc?: string
  tlyric?: string
  yrc?: string
  roma?: string
  fetchedAt?: number
}

export interface MusicAiLyricInput {
  trackKey: string
  kind?: MusicAiLyricKind
  lang: string
  sourceHash: string
  payload: string
  model?: string
}

export interface MusicMountInput {
  kind?: MusicMountKind
  name: string
  baseUrl: string
  rootPath?: string
  /** Ciphertext supplied by the caller; the store never encrypts or decrypts it. */
  secret?: string
  status?: MusicMountStatus
}

export interface MusicMountPatch {
  name?: string
  baseUrl?: string
  rootPath?: string
  /** Absent keeps the stored ciphertext; an empty string clears it. */
  secret?: string
  status?: MusicMountStatus
}

export interface MusicSourceOverrideInput {
  trackKey: string
  source: string
  config?: Record<string, unknown>
}

export interface MusicSubscriptionInput {
  kind: MusicSubscription['kind']
  providerId: string
  name: string
  coverUrl?: string
}

export interface MusicSubscriptionPatch {
  name?: string
  coverUrl?: string
}

export interface MusicObjectInput {
  r2Key: string
  trackId?: string | null
  format: string
  quality: string
  size: number
  sha256?: string
  createdAt?: number
}

export interface MusicCleanupEntry {
  objectKey: string
  userId: string
  createdAt: number
}

export interface MusicQuota {
  bytes: number
  count: number
}

export interface MusicObjectSummary {
  r2Key: string
  trackId: string | null
  size: number
  format: string
  createdAt: number
  title: string | null
  artists: MusicArtist[]
  durationMs: number | null
  displayName: string | null
  folderPath: string
}

export interface MusicTrackDeleteResult {
  deleted: boolean
  /** Object keys queued for R2 deletion; empty when another track or download still names them. */
  queuedObjects: string[]
}

export interface MusicPlaylistItemEntry extends MusicPlaylistItem {
  track: MusicTrack
}

export interface MusicHistoryEntryWithTrack extends MusicHistoryEntry {
  track: MusicTrack
}

export interface TrackRow {
  user_id: string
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
  album_artist?: string
  metadata_scanned_at?: number | null
  metadata_scan_error?: string
  genre?: string
  year?: number | null
  disc_no?: number | null
  track_no?: number | null
  composer?: string
  rating?: number | null
}

export interface ObjectRow {
  r2_key: string
  track_id: string | null
  size: number
  format: string
  created_at: number
  title: string | null
  artists: string | null
  duration_ms: number | null
  display_name: string | null
  folder_path: string
}

export interface PlaylistFolderRow {
  user_id: string
  id: string
  name: string
  sort_order: number
  created_at: number
  updated_at: number
}

export interface PlaylistRow {
  user_id: string
  owner_id?: string
  role?: string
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
  share_slug: string | null
  share_expires_at?: number | null
  share_version?: number
  share_mode?: string | null
  share_password_hash?: string | null
  tags?: string | null
  created_at: number
  updated_at: number
  track_count?: number
}

export interface PlaylistItemRow {
  playlist_id: string
  track_id: string
  position: number
  added_at: number
}

export interface PlaylistItemTrackRow extends TrackRow, PlaylistItemRow {}

export type FavoriteTrackRow = TrackRow

export interface HistoryRow {
  history_id: string
  history_track_id: string
  played_at: number
  duration_played: number
  completed: number
  context_type: string
  context_id: string
}

export interface HistoryTrackRow extends TrackRow, HistoryRow {}

export interface RecentRow {
  user_id: string
  id: string
  kind: string
  provider_id: string
  name: string
  cover_url: string
  last_played_at: number
  play_count: number
}

export interface AccountRow {
  user_id: string
  provider: string
  account_id: string
  nickname: string
  avatar_url: string
  cookie_ciphertext: string
  status: string
  updated_at: number
}

export interface LyricRow {
  user_id: string
  track_key: string
  source: string
  lrc: string
  tlyric: string
  yrc: string
  roma?: string | null
  fetched_at: number
}

export interface FavoriteRow {
  track_id: string
  created_at: number
  pinned_at: number | null
}

export interface AiLyricRow {
  user_id: string
  track_key: string
  kind: string
  lang: string
  source_hash: string
  payload: string
  model: string
  created_at: number
  updated_at: number
}

export interface MountRow {
  user_id: string
  id: string
  kind: string
  name: string
  base_url: string
  root_path: string
  secret: string
  status: string
  created_at: number
  updated_at: number
}

export interface SourceOverrideRow {
  user_id: string
  track_key: string
  source: string
  config: string
  updated_at: number
}

export function parseArtists(raw: string): MusicArtist[] {
  let value: unknown
  try {
    value = JSON.parse(raw) as unknown
  } catch (error) {
    // Display metadata written by an older build or a hand edit: a broken snapshot must not take the
    // whole library down, and the title still renders without its artist line.
    logger.warn('music/store', '[inkstone] music track artists are not valid JSON:', error)
    return []
  }
  if (!Array.isArray(value)) return []
  const artists: MusicArtist[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as { id?: unknown; name?: unknown }
    if (typeof record.name !== 'string') continue
    artists.push({
      id: typeof record.id === 'string' ? record.id : record.id === undefined ? '' : String(record.id),
      name: record.name,
    })
  }
  return artists
}

export function parseStoredObject<T extends object>(raw: string, label: string): T {
  let value: unknown
  try {
    value = JSON.parse(raw) as unknown
  } catch (error) {
    throw new Error(`${label} is not valid JSON`, { cause: error })
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`)
  }
  return value as T
}

export function pageOf<T>(items: T[], total: number, offset: number): MusicPage<T> {
  return { items, total, hasMore: offset + items.length < total }
}

export function toTrack(row: TrackRow): MusicTrack {
  return {
    id: row.id,
    provider: row.provider as MusicProviderId,
    providerId: row.provider_id,
    kind: row.kind as MusicTrackKind,
    title: row.title,
    artists: parseArtists(row.artists),
    album: row.album,
    albumId: row.album_id,
    coverUrl: row.cover_url,
    coverKey: row.cover_key,
    durationMs: row.duration_ms,
    format: row.format,
    bitrate: row.bitrate,
    size: row.size,
    sha256: row.sha256,
    r2Key: row.r2_key,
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
    ...(row.album_artist ? { albumArtist: row.album_artist } : {}),
    ...(row.genre ? { genre: row.genre } : {}),
    ...(row.year !== null && row.year !== undefined ? { year: row.year } : {}),
    ...(row.disc_no !== null && row.disc_no !== undefined ? { discNo: row.disc_no } : {}),
    ...(row.track_no !== null && row.track_no !== undefined ? { trackNo: row.track_no } : {}),
    ...(row.composer ? { composer: row.composer } : {}),
    ...(row.rating !== null && row.rating !== undefined ? { rating: row.rating } : {}),
    metadataScannedAt: row.metadata_scanned_at ?? null,
    metadataScanError: row.metadata_scan_error ?? '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function parsePlaylistTags(raw: string | null | undefined): string[] {
  if (!raw) return []
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((value): value is string => typeof value === 'string' && value.trim() !== '')
      .map((value) => value.trim().slice(0, 40))
      .filter((value, index, list) => list.indexOf(value) === index)
      .slice(0, 20)
  } catch (error) {
    throw new Error('Stored playlist tags are not valid JSON', { cause: error })
  }
}

export function playlistTagsJson(tags: readonly string[] | undefined): string | null {
  if (tags === undefined) return null
  const normalized = tags
    .map((value) => value.trim().slice(0, 40))
    .filter((value) => value !== '')
    .filter((value, index, list) => list.indexOf(value) === index)
    .slice(0, 20)
  return JSON.stringify(normalized)
}

export function toPlaylist(row: PlaylistRow): MusicPlaylist {
  const tags = parsePlaylistTags(row.tags)
  return {
    id: row.id,
    ownerId: row.owner_id ?? row.user_id,
    role: row.role === 'editor' ? 'editor' : 'owner',
    name: row.name,
    description: row.description,
    coverUrl: row.cover_url,
    provider: row.provider as MusicPlaylist['provider'],
    providerId: row.provider_id,
    kind: row.kind as MusicPlaylist['kind'],
    folderId: row.folder_id,
    sortOrder: row.sort_order,
    pinnedAt: row.pinned_at,
    shareSlug: row.share_slug,
    shareExpiresAt: row.share_expires_at ?? null,
    shareVersion: row.share_version ?? 1,
    ...(row.share_mode === 'stream' ? { shareMode: 'stream' as const } : {}),
    ...(row.share_password_hash ? { sharePasswordProtected: true } : {}),
    ...(tags.length > 0 ? { tags } : {}),
    trackCount: row.track_count ?? 0,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toPlaylistFolder(row: PlaylistFolderRow): MusicPlaylistFolder {
  return {
    id: row.id,
    name: row.name,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toObjectSummary(row: ObjectRow): MusicObjectSummary {
  return {
    r2Key: row.r2_key,
    trackId: row.track_id,
    size: row.size,
    format: row.format,
    createdAt: row.created_at,
    title: row.title,
    artists: row.artists ? parseArtists(row.artists) : [],
    durationMs: row.duration_ms,
    displayName: row.display_name ?? null,
    folderPath: row.folder_path ?? '',
  }
}

export function toFavorite(row: FavoriteRow): MusicFavorite {
  return { trackId: row.track_id, createdAt: row.created_at, pinnedAt: row.pinned_at }
}

export function toAiLyric(row: AiLyricRow): MusicAiLyric {
  return {
    trackKey: row.track_key,
    kind: row.kind as MusicAiLyricKind,
    lang: row.lang,
    sourceHash: row.source_hash,
    payload: row.payload,
    model: row.model,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toMount(row: MountRow): MusicMount {
  return {
    id: row.id,
    kind: row.kind as MusicMountKind,
    name: row.name,
    baseUrl: row.base_url,
    rootPath: row.root_path,
    status: row.status as MusicMountStatus,
    hasSecret: row.secret !== '',
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function toRecent(row: RecentRow): MusicRecentEntry {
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

export function toAccount(row: AccountRow): MusicAccount {
  return {
    provider: row.provider as MusicAccount['provider'],
    accountId: row.account_id,
    nickname: row.nickname,
    avatarUrl: row.avatar_url,
    status: row.status as MusicAccount['status'],
    updatedAt: row.updated_at,
  }
}

export function toLyric(row: LyricRow): MusicLyric {
  return {
    trackKey: row.track_key,
    source: row.source,
    lrc: row.lrc,
    tlyric: row.tlyric,
    yrc: row.yrc,
    ...(row.roma ? { roma: row.roma } : {}),
    fetchedAt: row.fetched_at,
  }
}

