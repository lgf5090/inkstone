import type { MusicAccount, MusicAiLyric, MusicAiLyricKind, MusicMount, MusicPlaylist, MusicPlaylistFolder, MusicPlaylistItem, MusicProviderId, MusicSourceOverride, MusicTrack } from '@shared/music/model'
import type { AccountRow, MountRow, PlaylistRow, SourceOverrideRow, TrackRow } from './store-shared'

export interface MusicStoreContract {
  readonly db: D1Database
  readonly userId: string
  getTrack(id: string, includeDeleted?: boolean): Promise<MusicTrack | null>
  getTracks(ids: readonly string[]): Promise<MusicTrack[]>
  deleteTracks(ids: readonly string[]): Promise<{ removed: string[]; skipped: Array<{ id: string; reason: 'missing' }>; queuedObjects: string[] }>
  isFavorite(trackId: string): Promise<boolean>
  isObjectReferenced(r2Key: string): Promise<boolean>
  objectReferenceCount(r2Key: string): Promise<number>
  getAccount(provider?: MusicAccount['provider']): Promise<MusicAccount | null>
  getAiLyric(trackKey: string, kind: MusicAiLyricKind, lang: string): Promise<MusicAiLyric | null>
  getMount(id: string): Promise<MusicMount | null>
  getPlaylist(id: string): Promise<MusicPlaylist | null>
  getPlaylistFolder(id: string): Promise<MusicPlaylistFolder | null>
  mountRow(id: string): Promise<MountRow | null>
  accountRow(provider: MusicAccount['provider']): Promise<AccountRow | null>
  playlistExists(id: string): Promise<boolean>
  playlistItemRow(playlistId: string, trackId: string): Promise<MusicPlaylistItem | null>
  playlistRow(id: string): Promise<PlaylistRow | null>
  trackRow(id: string, includeDeleted?: boolean): Promise<TrackRow | null>
  trackRowByProvider(provider: MusicProviderId, providerId: string, includeDeleted?: boolean): Promise<TrackRow | null>
  runStatements(statements: readonly D1PreparedStatement[]): Promise<number>
  toSourceOverride(row: SourceOverrideRow): MusicSourceOverride
  trimHistoryStatement(): D1PreparedStatement
  trimRecentStatement(): D1PreparedStatement
}