/**
 * The music library's data layer facade.
 *
 * Every read and write is scoped to the store's `user_id`: an id that belongs to another account
 * answers `null` or an empty page, never a 403, so a guessed id is indistinguishable from one that no
 * longer exists. Row shapes and projection helpers live in `store-shared`, each table family lives in
 * `repos/*`, and this class keeps the public method surface plus the shared internal queries.
 *
 * The R2 object ledger is part of the same boundary. Deleting a track removes its rows in one batch and
 * queues the object keys that no track or download still names, so a failed delete is retried by the
 * maintenance sweep instead of leaking an unreachable object.
 */
import type { MusicAccount, MusicAiLyric, MusicAiLyricKind, MusicArtist, MusicFavorite, MusicFavoriteTrack, MusicHistoryEntry, MusicLyric, MusicMount, MusicPlaylist, MusicPlaylistFolder, MusicPlaylistItem, MusicProviderId, MusicRecentEntry, MusicSettings, MusicSourceOverride, MusicSubscription, MusicTrack } from '@shared/music/model'
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { MusicDriveR2QuotaBreakdown, MusicHistorySummary, MusicPage } from '@shared/music/api'
import { MAX_BATCH_STATEMENTS } from '../db/writes'
import { newId } from '../lib/id'
import { MUSIC_HISTORY_LIMIT, MUSIC_RECENT_LIMIT, TRACK_COLUMNS, parseStoredObject } from './store-shared'
import type { MusicListOptions, MusicTrackInput, MusicPlaylistInput, MusicPlaylistPatch, MusicHistoryInput, MusicRecentInput, MusicAccountInput, MusicLyricInput, MusicAiLyricInput, MusicMountInput, MusicMountPatch, MusicSourceOverrideInput, MusicSubscriptionInput, MusicSubscriptionPatch, MusicObjectInput, MusicCleanupEntry, MusicQuota, MusicObjectSummary, MusicTrackDeleteResult, MusicPlaylistItemEntry, MusicHistoryEntryWithTrack, TrackRow, PlaylistRow, PlaylistItemRow, AccountRow, MountRow, SourceOverrideRow } from './store-shared'
import type { MusicStoreContract } from './store-contract'
import * as tracksRepo from './repos/tracks-repo'
import * as playlistsRepo from './repos/playlists-repo'
import * as favoritesRepo from './repos/favorites-repo'
import * as historyRepo from './repos/history-repo'
import * as recentRepo from './repos/recent-repo'
import * as settingsRepo from './repos/settings-repo'
import * as lyricsRepo from './repos/lyrics-repo'
import * as sourcesRepo from './repos/sources-repo'
import * as mountsRepo from './repos/mounts-repo'
import * as objectsRepo from './repos/objects-repo'

export * from './store-shared'

export class MusicStore implements MusicStoreContract {
  constructor(
    readonly db: D1Database,
    readonly userId: string,
  ) {}

  // Tracks -------------------------------------------------------------------------------------

    async getTrack(id: string, includeDeleted = false): Promise<MusicTrack | null> {
    return tracksRepo.getTrack(this, id, includeDeleted)
  }

  /** Edit the display snapshot only; provider identity and storage columns stay untouched. */
    async updateTrackMetadata(id: string, patch: {
      title?: string
      artists?: MusicArtist[]
      album?: string
      coverUrl?: string
      albumArtist?: string
      discNo?: number | null
      trackNo?: number | null
      genre?: string
      year?: number | null
      composer?: string
      rating?: number | null
    }): Promise<MusicTrack | null> {
    return tracksRepo.updateTrackMetadata(this, id, patch)
  }

    async setTrackCover(id: string, coverKey: string, coverUrl: string): Promise<MusicTrack | null> {
    return tracksRepo.setTrackCover(this, id, coverKey, coverUrl)
  }

  /**
   * Write tags read from the imported file itself: title, artists, album, duration, bitrate and the
   * cover object. Provider identity stays what the import recorded; only the display/storage columns
   * the importer could not know move here.
   */
    async attachEmbeddedMetadata(id: string, patch: {
      title: string
      artists: MusicArtist[]
      album: string
      durationMs: number
      bitrate: number | null
      coverKey: string
      gainDb?: number
      peak?: number
      loudnessSource?: 'replaygain' | 'r128'
      albumArtist?: string
      genre?: string
      year?: number | null
      discNo?: number | null
      trackNo?: number | null
      composer?: string
      rating?: number | null
      onlyMissing?: boolean
      scanError?: string
    }): Promise<MusicTrack | null> {
    return tracksRepo.attachEmbeddedMetadata(this, id, patch)
  }

  /** Every snapshot one provider owns, newest first; used by the local/cloud library shelves. */
    async listTracksByProvider(provider: MusicProviderId, limit: number = MUSIC_LIMITS.trackListMax, offset = 0): Promise<MusicTrack[]> {
    return tracksRepo.listTracksByProvider(this, provider, limit, offset)
  }

    async countTracksByProvider(provider: MusicProviderId): Promise<number> {
    return tracksRepo.countTracksByProvider(this, provider)
  }

  /** Online snapshots whose bytes were copied into R2; they behave like local files now. */
    async listDownloadedTracks(limit: number = MUSIC_LIMITS.trackListMax, offset = 0): Promise<MusicTrack[]> {
    return tracksRepo.listDownloadedTracks(this, limit, offset)
  }

    async countDownloadedTracks(): Promise<number> {
    return tracksRepo.countDownloadedTracks(this)
  }

  /** Resolve a set of ids in the caller's order, dropping ids this account does not own. */
    async getTracks(ids: readonly string[]): Promise<MusicTrack[]> {
    return tracksRepo.getTracks(this, ids)
  }

    async getPlaybackTrack(id: string, accountUserId = this.userId): Promise<{ track: MusicTrack; cookieCiphertext: string | null; settings: MusicSettings | null; sourceOverride: string | null } | null> {
    return tracksRepo.getPlaybackTrack(this, id, accountUserId)
  }

    async findTrack(provider: MusicProviderId, providerId: string): Promise<MusicTrack | null> {
    return tracksRepo.findTrack(this, provider, providerId)
  }

  async findTrackByProviderId(providerId: string): Promise<MusicTrack | null> {
    return tracksRepo.findTrackByProviderId(this, providerId)
  }

  async backfillTrackSearchIndex(limit = 200): Promise<number> {
    return tracksRepo.backfillTrackSearchIndex(this, limit)
  }

  /**
   * Save the snapshot a provider returned, or refresh the one already saved.
   *
   * The row is found by `(provider, provider_id)` before anything is written, because the unique key
   * is what makes a metadata refresh idempotent and keeps the library id stable for playlists and
   * favourites. Storage columns are merged from the existing row when the caller omits them: a
   * provider refresh must not forget which R2 object the account already downloaded.
   */
    async upsertTrack(input: MusicTrackInput): Promise<MusicTrack> {
    return tracksRepo.upsertTrack(this, input)
  }

    async upsertTracks(inputs: readonly MusicTrackInput[]): Promise<MusicTrack[]> {
    return tracksRepo.upsertTracks(this, inputs)
  }

  /**
   * Delete one track and every row that names it.
   *
   * Playlist membership, favourites, history and the keyed caches (provider lyrics, AI lyrics and
   * source overrides) go with it. R2 objects are only released when no other track or download still
   * names the same key; the keys that qualify are put on the cleanup queue in the same transaction, so
   * a failed object delete is retried rather than forgotten. Recent containers are listed by
   * playlist/album/radio identity, not by track, so a track deletion leaves them alone.
   */
    async deleteTrack(id: string): Promise<MusicTrackDeleteResult> {
    return tracksRepo.deleteTrack(this, id)
  }

  /**
   * Delete many owned snapshots with one reference pass and one batch.
   *
   * A hundred separate `deleteTrack` calls turn into hundreds of D1 round trips. The rows, their
   * ledger keys and every cross-reference count are read once, then the deletes and cleanup rows
   * land in a small number of statements; missing ids stay skips rather than errors.
   */
    async deleteTracks(ids: readonly string[]): Promise<{
    removed: string[]
    skipped: Array<{ id: string; reason: 'missing' }>
    queuedObjects: string[]
  }> {
    return tracksRepo.deleteTracks(this, ids)
  }

  // Playlists ----------------------------------------------------------------------------------

    async mergeTracks(keeperId: string, duplicateIds: readonly string[]): Promise<{ removed: string[]; queuedObjects: string[] }> {
    return tracksRepo.mergeTracks(this, keeperId, duplicateIds)
  }

    async listPlaylistFolders(): Promise<MusicPlaylistFolder[]> {
    return playlistsRepo.listPlaylistFolders(this)
  }

    async getPlaylistFolder(id: string): Promise<MusicPlaylistFolder | null> {
    return playlistsRepo.getPlaylistFolder(this, id)
  }

    async createPlaylistFolder(name: string): Promise<MusicPlaylistFolder> {
    return playlistsRepo.createPlaylistFolder(this, name)
  }

    async updatePlaylistFolder(id: string, name: string): Promise<MusicPlaylistFolder | null> {
    return playlistsRepo.updatePlaylistFolder(this, id, name)
  }

    async deletePlaylistFolder(id: string): Promise<boolean> {
    return playlistsRepo.deletePlaylistFolder(this, id)
  }

    async listPlaylists(): Promise<MusicPlaylist[]> {
    return playlistsRepo.listPlaylists(this)
  }

    async resolvePlaylistAccess(id: string): Promise<{ ownerId: string; role: 'owner' | 'editor' } | null> {
    return playlistsRepo.resolvePlaylistAccess(this, id)
  }

    async resolveTrackAccess(id: string): Promise<{ ownerId: string } | null> {
    return playlistsRepo.resolveTrackAccess(this, id)
  }

    async getPlaylist(id: string): Promise<MusicPlaylist | null> {
    return playlistsRepo.getPlaylist(this, id)
  }

    async createPlaylist(input: MusicPlaylistInput): Promise<MusicPlaylist> {
    return playlistsRepo.createPlaylist(this, input)
  }

    async updatePlaylist(id: string, patch: MusicPlaylistPatch, expectedUpdatedAt?: number): Promise<MusicPlaylist | null> {
    return playlistsRepo.updatePlaylist(this, id, patch, expectedUpdatedAt)
  }

    async setPlaylistFolder(id: string, folderId: string | null): Promise<MusicPlaylist | null> {
    return playlistsRepo.setPlaylistFolder(this, id, folderId)
  }

  /**
   * Pin or unpin one playlist. As with favourites, pinning keeps the first pin's timestamp so a repeat
   * call is idempotent; null means the playlist does not belong to this account.
   */
    async setPlaylistPinned(id: string, pinned: boolean): Promise<MusicPlaylist | null> {
    return playlistsRepo.setPlaylistPinned(this, id, pinned)
  }

  /** Set or clear the public slug. The caller generates it; this row is the only copy. */
    async setPlaylistShare(id: string, slug: string | null, expiresAt?: number | null): Promise<MusicPlaylist | null> {
    return playlistsRepo.setPlaylistShare(this, id, slug, expiresAt)
  }

  /** Replace the public slug and bump share_version in one UPDATE; old links stop answering immediately. */
    async rotatePlaylistShare(id: string, slug: string, expiresAt?: number | null): Promise<MusicPlaylist | null> {
    return playlistsRepo.rotatePlaylistShare(this, id, slug, expiresAt)
  }

  async setPlaylistShareOptions(
    id: string,
    options: { mode?: 'catalog' | 'stream'; passwordHash?: string },
  ): Promise<MusicPlaylist | null> {
    return playlistsRepo.setPlaylistShareOptions(this, id, options)
  }

  async playlistSharePasswordHash(id: string): Promise<string> {
    return playlistsRepo.getPlaylistSharePasswordHash(this, id)
  }

  /** Resolve a public address to its owner and playlist. No session is involved. */
    async findPlaylistByShareSlug(slug: string): Promise<{ userId: string; playlist: MusicPlaylist } | null> {
    return playlistsRepo.findPlaylistByShareSlug(this, slug)
  }

  /** The display fields a public shell needs; no owner id and no playlist contents leave this query. */
    async getSharedPlaylistMeta(slug: string): Promise<{
    name: string
    description: string
    coverUrl: string
    coverKey: string
  } | null> {
    return playlistsRepo.getSharedPlaylistMeta(this, slug)
  }

  /** The uploaded cover key, kept off the public model because it is storage, not display. */
    async getPlaylistCoverKey(id: string): Promise<string | null> {
    return playlistsRepo.getPlaylistCoverKey(this, id)
  }

    async deletePlaylist(id: string): Promise<boolean> {
    return playlistsRepo.deletePlaylist(this, id)
  }

  /** Write the shelf order the reader dragged: the ids become positions zero through n. */
    async reorderPlaylists(ids: readonly string[]): Promise<number> {
    return playlistsRepo.reorderPlaylists(this, ids)
  }

    async listPlaylistItems(playlistId: string, options: MusicListOptions = {}): Promise<MusicPage<MusicPlaylistItemEntry> | null> {
    return playlistsRepo.listPlaylistItems(this, playlistId, options)
  }

    async addPlaylistItem(playlistId: string, trackId: string): Promise<MusicPlaylistItem | null> {
    return playlistsRepo.addPlaylistItem(this, playlistId, trackId)
  }

  /**
   * Append a batch, dropping ids the account does not own and tracks already in the list.
   *
   * A full playlist is refused rather than silently taking the first few: the caller asked for all of
   * them, and a partial import reported as success is the kind of answer that hides data loss.
   */
    async addPlaylistItems(playlistId: string, trackIds: readonly string[]): Promise<number | null> {
    return playlistsRepo.addPlaylistItems(this, playlistId, trackIds)
  }

    async removePlaylistItem(playlistId: string, trackId: string): Promise<boolean> {
    return playlistsRepo.removePlaylistItem(this, playlistId, trackId)
  }

  /** Rewrite positions to match the full order the reader dropped into place. Unknown ids are ignored. */
    async reorderPlaylistItems(playlistId: string, trackIds: readonly string[]): Promise<number | null> {
    return playlistsRepo.reorderPlaylistItems(this, playlistId, trackIds)
  }

  // Favourites ---------------------------------------------------------------------------------

    async isFavorite(trackId: string): Promise<boolean> {
    return favoritesRepo.isFavorite(this, trackId)
  }

  /** Idempotent: true means the track is a favourite afterwards, including when it already was. */
    async addFavorite(trackId: string): Promise<boolean> {
    return favoritesRepo.addFavorite(this, trackId)
  }

    async removeFavorite(trackId: string): Promise<boolean> {
    return favoritesRepo.removeFavorite(this, trackId)
  }

    async listFavorites(options: MusicListOptions = {}): Promise<MusicPage<MusicFavoriteTrack>> {
    return favoritesRepo.listFavorites(this, options)
  }

  /**
   * Pin or unpin one favourite. Pinning keeps the first pin's timestamp, so calling it twice does not
   * reshuffle the list; null means the track is not a favourite of this account.
   */
    async setFavoritePinned(trackId: string, pinned: boolean): Promise<MusicFavorite | null> {
    return favoritesRepo.setFavoritePinned(this, trackId, pinned)
  }

  // History ------------------------------------------------------------------------------------

  /**
   * Append one play and trim the account back to its ceiling in the same batch.
   *
   * The trim is a `NOT IN` over the newest rows rather than a timestamp cutoff: several devices can
   * write the same millisecond, and a cutoff would either keep too many or drop rows that tie with the
   * five-thousandth one.
   */
    async recordHistory(input: MusicHistoryInput): Promise<MusicHistoryEntry | null> {
    return historyRepo.recordHistory(this, input)
  }

    async listHistory(options: MusicListOptions = {}): Promise<MusicPage<MusicHistoryEntryWithTrack>> {
    return historyRepo.listHistory(this, options)
  }

  /**
   * The heatmap and ranking in one read.
   *
   * The history table is capped at five thousand rows, so grouping in the worker is cheaper than a
   * second aggregate table and never disagrees with the list the reader can page through. The
   * offset is the reader's timezone in minutes east of UTC: a play at 23:30 in Shanghai belongs to
   * that local day, not to the UTC one.
   */
    async historySummary(timezoneOffsetMinutes = 0): Promise<MusicHistorySummary> {
    return historyRepo.historySummary(this, timezoneOffsetMinutes)
  }

    async deleteHistoryForTrack(trackId: string): Promise<number> {
    return historyRepo.deleteHistoryForTrack(this, trackId)
  }

    async deleteHistory(id: string): Promise<boolean> {
    return historyRepo.deleteHistory(this, id)
  }

    async clearHistory(): Promise<number> {
    return historyRepo.clearHistory(this)
  }

  // Recent containers --------------------------------------------------------------------------

  /** Record a visit to a playlist, album, radio or artist; the account keeps the newest 500. */
    async touchRecent(input: MusicRecentInput): Promise<MusicRecentEntry> {
    return recentRepo.touchRecent(this, input)
  }

    async listRecent(limit: number = MUSIC_RECENT_LIMIT): Promise<MusicRecentEntry[]> {
    return recentRepo.listRecent(this, limit)
  }

  // Settings -----------------------------------------------------------------------------------

    async getSettings(): Promise<MusicSettings | null> {
    return settingsRepo.getSettings(this)
  }

    async getSettingsUpdatedAt(): Promise<number | null> {
    return settingsRepo.getSettingsUpdatedAt(this)
  }

    async saveSettings(settings: MusicSettings, expectedUpdatedAt?: number): Promise<MusicSettings> {
    return settingsRepo.saveSettings(this, settings, expectedUpdatedAt)
  }

  // Netease account ----------------------------------------------------------------------------

    async getAccount(provider: MusicAccount['provider'] = 'netease'): Promise<MusicAccount | null> {
    return settingsRepo.getAccount(this, provider)
  }

  /** The ciphertext as stored. Only the provider request layer may ask for this, and it never leaves the worker. */
    async getAccountCookie(provider: MusicAccount['provider'] = 'netease'): Promise<string | null> {
    return settingsRepo.getAccountCookie(this, provider)
  }

    async saveAccount(input: MusicAccountInput): Promise<MusicAccount> {
    return settingsRepo.saveAccount(this, input)
  }

    async markAccountStatus(status: MusicAccount['status'], provider: MusicAccount['provider'] = 'netease'): Promise<boolean> {
    return settingsRepo.markAccountStatus(this, status, provider)
  }

    async deleteAccount(provider: MusicAccount['provider'] = 'netease'): Promise<boolean> {
    return settingsRepo.deleteAccount(this, provider)
  }

  // Lyrics -------------------------------------------------------------------------------------

    async saveLyric(input: MusicLyricInput): Promise<MusicLyric> {
    return lyricsRepo.saveLyric(this, input)
  }

  /** Persistent track lyrics never expire; only online cache entries follow the TTL. */
  async getLyric(trackKey: string, options: { now?: number; maxAgeMs?: number } = {}): Promise<MusicLyric | null> {
    return lyricsRepo.getLyric(this, trackKey, options)
  }

  async deleteLyric(trackKey: string): Promise<boolean> {
    return lyricsRepo.deleteLyric(this, trackKey)
  }

  async restoreEmbeddedLyric(trackKey: string): Promise<MusicLyric | null> {
    return lyricsRepo.restoreEmbeddedLyric(this, trackKey)
  }

  // AI lyric cache -----------------------------------------------------------------------------

  /**
   * One cached AI layer. The caller compares `sourceHash` with the lyric text it has: a different
   * hash is a miss, and `putAiLyric` then overwrites the row instead of keeping a stale translation.
   */
    async getAiLyric(trackKey: string, kind: MusicAiLyricKind, lang: string): Promise<MusicAiLyric | null> {
    return lyricsRepo.getAiLyric(this, trackKey, kind, lang)
  }

    async putAiLyric(input: MusicAiLyricInput): Promise<MusicAiLyric> {
    return lyricsRepo.putAiLyric(this, input)
  }

  /** Drop every language of every kind for one track. Returns the rows removed. */
    async deleteAiLyricsForTrack(trackKey: string): Promise<number> {
    return lyricsRepo.deleteAiLyricsForTrack(this, trackKey)
  }

  // Source overrides ---------------------------------------------------------------------------

    async saveSourceOverride(input: MusicSourceOverrideInput): Promise<MusicSourceOverride> {
    return sourcesRepo.saveSourceOverride(this, input)
  }

    async getSourceOverride(trackKey: string): Promise<MusicSourceOverride | null> {
    return sourcesRepo.getSourceOverride(this, trackKey)
  }

    async listSourceOverrides(): Promise<MusicSourceOverride[]> {
    return sourcesRepo.listSourceOverrides(this)
  }

    async deleteSourceOverride(trackKey: string): Promise<boolean> {
    return sourcesRepo.deleteSourceOverride(this, trackKey)
  }

  // Subscriptions ------------------------------------------------------------------------------

    async createSubscription(input: MusicSubscriptionInput): Promise<MusicSubscription> {
    return sourcesRepo.createSubscription(this, input)
  }

    async listSubscriptions(): Promise<MusicSubscription[]> {
    return sourcesRepo.listSubscriptions(this)
  }

    async getSubscription(id: string): Promise<MusicSubscription | null> {
    return sourcesRepo.getSubscription(this, id)
  }

    async updateSubscription(id: string, patch: MusicSubscriptionPatch): Promise<MusicSubscription | null> {
    return sourcesRepo.updateSubscription(this, id, patch)
  }

    async deleteSubscription(id: string): Promise<boolean> {
    return sourcesRepo.deleteSubscription(this, id)
  }

  // Cloud mounts -------------------------------------------------------------------------------

    async listMounts(): Promise<MusicMount[]> {
    return mountsRepo.listMounts(this)
  }

  /** The mount as a reader may see it: no secret, only whether one is stored. */
    async getMount(id: string): Promise<MusicMount | null> {
    return mountsRepo.getMount(this, id)
  }

  /**
   * The stored ciphertext for one mount, for the layer that talks to the drive. The store never
   * decrypts it; null means the mount does not exist, while an empty string means no credential.
   */
    async getMountSecret(id: string): Promise<string | null> {
    return mountsRepo.getMountSecret(this, id)
  }

    async createMount(input: MusicMountInput, id = newId()): Promise<MusicMount> {
    return mountsRepo.createMount(this, input, id)
  }

  /** `secret` absent keeps the stored ciphertext, so a rename cannot silently drop the credential. */
    async updateMount(id: string, patch: MusicMountPatch): Promise<MusicMount | null> {
    return mountsRepo.updateMount(this, id, patch)
  }

    async deleteMount(id: string): Promise<boolean> {
    return mountsRepo.deleteMount(this, id)
  }

  // R2 object ledger ---------------------------------------------------------------------------

    async registerObject(input: MusicObjectInput): Promise<void> {
    return objectsRepo.registerObject(this, input)
  }

  /** Drop one ledger row after its bytes were deleted or a cover was replaced. */
    async unregisterObject(r2Key: string): Promise<void> {
    return objectsRepo.unregisterObject(this, r2Key)
  }

  /** Usage across every format and quality; one row per object, so deduplicated content counts once. */
    async quotaUsage(): Promise<MusicQuota> {
    return objectsRepo.quotaUsage(this)
  }

  /** Usage split by active audio, active covers and trash, for the storage card breakdown. */
  async quotaBreakdown(): Promise<MusicDriveR2QuotaBreakdown> {
    return objectsRepo.quotaBreakdown(this)
  }

    async objectReferenceCount(r2Key: string): Promise<number> {
    return objectsRepo.objectReferenceCount(this, r2Key)
  }

    async isObjectReferenced(r2Key: string): Promise<boolean> {
    return objectsRepo.isObjectReferenced(this, r2Key)
  }

  /** The download task that owns a cached object, when the object is a cache rather than an original. */
    async findDownloadByObjectKey(r2Key: string): Promise<string | null> {
    return objectsRepo.findDownloadByObjectKey(this, r2Key)
  }

    async listObjects(limit = 100, offset = 0, dir = '', options: objectsRepo.MusicObjectQueryOptions = {}): Promise<MusicObjectSummary[]> {
    return objectsRepo.listObjects(this, limit, offset, dir, options)
  }

  async renameObject(r2Key: string, displayName: string): Promise<boolean> {
    return objectsRepo.renameObject(this, r2Key, displayName)
  }

  async moveObjects(keys: readonly string[], targetDir: string): Promise<{ moved: string[]; skipped: string[] }> {
    return objectsRepo.moveObjects(this, keys, targetDir)
  }

  async createFolder(path: string): Promise<void> {
    return objectsRepo.createFolder(this, path)
  }

  async listFolders(): Promise<string[]> {
    return objectsRepo.listFolders(this)
  }

  async deleteFolder(path: string): Promise<boolean> {
    return objectsRepo.deleteFolder(this, path)
  }

    async getObject(r2Key: string, includeDeleted = false): Promise<MusicObjectSummary | null> {
    return objectsRepo.getObject(this, r2Key, includeDeleted)
  }

    async listTrashedObjects(limit = 100, offset = 0, options: objectsRepo.MusicObjectQueryOptions = {}): Promise<MusicObjectSummary[]> {
    return objectsRepo.listTrashedObjects(this, limit, offset, options)
  }

  /** Put object keys on the retry queue. Duplicate keys keep their original timestamp. */
    async queueCleanup(objectKeys: string | readonly string[], now = Date.now()): Promise<number> {
    return objectsRepo.queueCleanup(this, objectKeys, now)
  }

    async listCleanup(limit = 200): Promise<MusicCleanupEntry[]> {
    return objectsRepo.listCleanup(this, limit)
  }

    async dropCleanup(objectKey: string): Promise<boolean> {
    return objectsRepo.dropCleanup(this, objectKey)
  }

  /**
   * Release a ledger row only when no track or download names its key, then queue the object.
   * False means the key is still referenced and the caller must not delete the R2 object.
   */
    async removeObject(r2Key: string): Promise<boolean> {
    return objectsRepo.removeObject(this, r2Key)
  }

  /**
   * One aggregate revision for every personalisation input: connected accounts, settings, blocklist
   * and Subsonic mounts. Discovery cache keys include it so a single round trip replaces four reads.
   */
  async discoveryRevision(): Promise<string> {
    const row = await this.db.prepare(
      `SELECT
         (SELECT COALESCE(GROUP_CONCAT(provider || ':' || account_id || ':' || status || ':' || updated_at, '|'), '')
            FROM (SELECT provider, account_id, status, updated_at FROM music_account WHERE user_id = ?1 ORDER BY provider)) AS accounts,
         (SELECT COALESCE(updated_at, 0) FROM music_setting WHERE user_id = ?2) AS settings_at,
         (SELECT COUNT(*) || ':' || COALESCE(MAX(created_at), 0) FROM music_blocklist WHERE user_id = ?3) AS blocklist,
         (SELECT COALESCE(GROUP_CONCAT(id || ':' || status || ':' || updated_at, '|'), '')
            FROM (SELECT id, status, updated_at FROM music_mount WHERE user_id = ?4 ORDER BY id)) AS mounts`,
    ).bind(this.userId, this.userId, this.userId, this.userId).first<{
      accounts: string
      settings_at: number
      blocklist: string
      mounts: string
    }>()
    return [row?.accounts ?? '', row?.settings_at ?? 0, row?.blocklist ?? '0:0', row?.mounts ?? ''].join(';')
  }

  // Internals ----------------------------------------------------------------------------------

  async trackRow(id: string, includeDeleted = false): Promise<TrackRow | null> {
    return this.db.prepare(
      `SELECT ${TRACK_COLUMNS} FROM music_track WHERE user_id = ?1 AND id = ?2${includeDeleted ? '' : ' AND deleted_at IS NULL'}`,
    ).bind(this.userId, id).first<TrackRow>()
  }

  async trackRowByProvider(provider: MusicProviderId, providerId: string, includeDeleted = false): Promise<TrackRow | null> {
    return this.db.prepare(
      `SELECT ${TRACK_COLUMNS} FROM music_track WHERE user_id = ?1 AND provider = ?2 AND provider_id = ?3${includeDeleted ? '' : ' AND deleted_at IS NULL'}`,
    ).bind(this.userId, provider, providerId).first<TrackRow>()
  }

  async playlistRow(id: string): Promise<PlaylistRow | null> {
    return this.db.prepare(
      `SELECT p.user_id, p.id, p.name, p.description, p.cover_url, p.cover_key, p.provider,
              p.provider_id, p.kind, p.folder_id, p.sort_order, p.pinned_at, p.share_slug, p.share_expires_at, p.share_version, p.share_mode, p.share_password_hash, p.tags, p.created_at,
              p.updated_at,
              (SELECT COUNT(*) FROM music_playlist_item i
                JOIN music_track t ON t.user_id = i.user_id AND t.id = i.track_id AND t.deleted_at IS NULL
                WHERE i.user_id = p.user_id AND i.playlist_id = p.id) AS track_count
         FROM music_playlist p WHERE p.user_id = ?1 AND p.id = ?2`,
    ).bind(this.userId, id).first<PlaylistRow>()
  }

  async playlistExists(id: string): Promise<boolean> {
    const row = await this.db.prepare(
      `SELECT 1 AS hit FROM music_playlist WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, id).first<{ hit: number }>()
    return Boolean(row)
  }

  async playlistItemRow(playlistId: string, trackId: string): Promise<MusicPlaylistItem | null> {
    const row = await this.db.prepare(
      `SELECT playlist_id, track_id, position, added_at FROM music_playlist_item
        WHERE user_id = ?1 AND playlist_id = ?2 AND track_id = ?3`,
    ).bind(this.userId, playlistId, trackId).first<PlaylistItemRow>()
    return row
      ? { playlistId: row.playlist_id, trackId: row.track_id, position: row.position, addedAt: row.added_at }
      : null
  }

  async accountRow(provider: MusicAccount['provider']): Promise<AccountRow | null> {
    return this.db.prepare(
      `SELECT user_id, provider, account_id, nickname, avatar_url, cookie_ciphertext, status, updated_at
         FROM music_account WHERE user_id = ?1 AND provider = ?2`,
    ).bind(this.userId, provider).first<AccountRow>()
  }

  async mountRow(id: string): Promise<MountRow | null> {
    return this.db.prepare(
      `SELECT user_id, id, kind, name, base_url, root_path, secret, status, created_at, updated_at
         FROM music_mount WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, id).first<MountRow>()
  }

  toSourceOverride(row: SourceOverrideRow): MusicSourceOverride {
    return {
      trackKey: row.track_key,
      source: row.source,
      config: parseStoredObject<Record<string, unknown>>(row.config, 'music source config'),
      updatedAt: row.updated_at,
    }
  }

  trimHistoryStatement(): D1PreparedStatement {
    return this.db.prepare(
      `DELETE FROM music_history WHERE user_id = ?1
        AND (SELECT COUNT(*) FROM music_history WHERE user_id = ?1) > ?2
        AND id NOT IN (
          SELECT id FROM music_history WHERE user_id = ?1
           ORDER BY played_at DESC, id DESC LIMIT ?2
        )`,
    ).bind(this.userId, MUSIC_HISTORY_LIMIT)
  }

  trimRecentStatement(): D1PreparedStatement {
    return this.db.prepare(
      `DELETE FROM music_recent WHERE user_id = ?1 AND id NOT IN (
         SELECT id FROM music_recent WHERE user_id = ?1
          ORDER BY last_played_at DESC, id DESC LIMIT ?2
       )`,
    ).bind(this.userId, MUSIC_RECENT_LIMIT)
  }

  /** Run statements under the D1 batch ceiling, summing the rows each batch actually changed. */
  async runStatements(statements: readonly D1PreparedStatement[]): Promise<number> {
    let changes = 0
    for (let offset = 0; offset < statements.length; offset += MAX_BATCH_STATEMENTS) {
      const results = await this.db.batch(statements.slice(offset, offset + MAX_BATCH_STATEMENTS))
      for (const result of results) changes += result.meta.changes ?? 0
    }
    return changes
  }
}
