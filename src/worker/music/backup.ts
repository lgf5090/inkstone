/**
 * The music library as a backup can carry it.
 *
 * A backup is a file that leaves the server, so the document holds only the library a listener would
 * miss: saved track snapshots, playlists and their order, favourites, play history, recent containers,
 * the R2 object ledger, per-track source choices and podcast/artist/album subscriptions. Audio bytes
 * are not copied — the deployment backs up the `music/` prefix separately — and when the restoring
 * caller supplies `env`, referenced R2 keys are checked against the bucket: missing audio/cover keys
 * are cleared so online tracks fall back to provider streams, and absent ledger entries are skipped.
 *
 * The excluded tables are deliberate:
 *
 *  - `music_account`, because its columns include the encrypted Netease cookie. A backup that carried
 *    the ciphertext would put every connected account one stolen archive away from a stranger.
 *  - the `secret` column of `music_mount`: a mount travels as coordinates, and a restore leaves the
 *    credential empty so the reader re-enters it.
 *  - `music_lyric`, because cached lyrics are third-party content and can be fetched again.
 *  - `music_upload`, `music_download` and `music_cleanup`, because they are transient job state rather
 *    than a library, and restoring a half-finished download would invent a queue entry that never ran.
 *
 * The restore is additive and idempotent: an account that already owns a row keeps it, and importing
 * the same document twice leaves the same rows. That is why every insert is `INSERT OR IGNORE` rather
 * than a delete and rewrite. Anything that cannot be understood, exceeds a per-playlist limit or would
 * exceed the target's storage quota is refused before the first write. Multi-batch D1 writes are not a
 * single transaction, so a pre-import snapshot compensates already-committed batches on failure.
 */
import { MUSIC_LIMITS } from '@shared/music/constants'
import type {
  MusicFavorite,
  MusicHistoryEntry,
  MusicRecentEntry,
  MusicPlaylistFolder,
  MusicSourceOverride,
  MusicSubscription,
  MusicTrack,
} from '@shared/music/model'
import { MAX_BATCH_STATEMENTS } from '../db/writes'
import {
  musicBackupHistoryJson,
  musicBackupOverrideJson,
  musicBackupTrackJson,
  parseMusicBackup,
  planMusicBackupTracks,
  resolveMusicBackupTrackReferences,
  type ExistingTrackIdentity,
  type MusicBackupMount,
  type MusicBackupObject,
  type MusicBackupPlaylist,
  type MusicBackupSummary,
  type PlaylistItemInsert,
} from './backup-codec'
import { streamBackupMusic } from './backup-stream'
import { MusicStore } from './store'
import { mergeSettingsForRole, normalizeMusicSettings } from './settings'
import { requireMusicBucket } from './storage'
import type { Env } from '../env'
import {
  assertMusicBackupQuota,
  assertPlaylistItemLimits,
  runWithRestoreRollback,
  verifyMusicBackupRows,
} from './backup-restore-verify'

export {
  MUSIC_BACKUP_LEGACY_VERSIONS,
  MUSIC_BACKUP_VERSION,
  type MusicBackupDocument,
  type MusicBackupMount,
  type MusicBackupObject,
  type MusicBackupPlaylist,
  type MusicBackupSummary,
} from './backup-codec'

/**
 * Rows per `json_each` statement.
 *
 * A document may carry fifty thousand history entries. One prepared statement per row would spend
 * hundreds of D1 subrequests before the restore finished, so each statement inserts a window of rows
 * through a single bound JSON array. The window stays small enough that the JSON text is comfortably
 * below D1's statement payload limit even for the widest table here.
 */
const TRACK_CHUNK = 50
const FOLDER_CHUNK = 100
const PLAYLIST_CHUNK = 100
const PLAYLIST_ITEM_CHUNK = 500
const FAVORITE_CHUNK = 500
const HISTORY_CHUNK = 200
const RECENT_CHUNK = 100
const OBJECT_CHUNK = 200
const SOURCE_OVERRIDE_CHUNK = 100
const SUBSCRIPTION_CHUNK = 100
const MOUNT_CHUNK = 100

/**
 * The account's music library as JSON, or null when the account has none of the data a backup carries.
 *
 * Thin in-memory consumer of the cursor-batched stream in `backup-stream.ts` for callers that already
 * materialize a string (tests and small internal snapshots); the HTTP archive export streams bytes.
 */
export async function readBackupMusic(db: D1Database, userId: string): Promise<string | null> {
  const stream = await streamBackupMusic(db, userId)
  if (!stream) return null
  const reader = stream.getReader()
  const decoder = new TextDecoder('utf-8')
  let text = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
  } finally {
    reader.releaseLock()
  }
  return text
}

/**
 * Put a carried music document back into the account.
 *
 * The whole document is validated before the first write, including every R2 key: a track row is
 * served and deleted by its key alone, so a key that names another account's object would turn a
 * backup into a way to read or destroy someone else's bytes. Only keys under `music/` with the
 * restoring account's own id as a path segment are accepted.
 *
 * Tracks are merged by id first and by provider identity second. A track this account already owns
 * under the same `(provider, provider_id)` keeps its existing library id, and playlist items,
 * favourites and history that named the document's id are remapped to it — otherwise a second import
 * would leave the references pointing at an id that was ignored.
 */
export interface ApplyMusicBackupContext {
  role?: string
  /** Production callers pass `c.env` so R2 `head` verification cannot be skipped. */
  env?: Env
  /** Callers may keep their current settings while restoring playlists and tracks. */
  restoreSettings?: boolean
  /** Optional batch runner hook for fault-injection tests; compensation always uses real `db.batch`. */
  batchExecutor?: (statements: D1PreparedStatement[]) => Promise<unknown>
}

export type MusicBackupApplyResult = MusicBackupSummary & { missingObjects?: number }

export interface MusicBackupPreview {
  tracksNew: number
  tracksExisting: number
  playlists: number
  playlistItems: number
  favorites: number
  history: number
  objects: number
  missingObjects: number
  settingsWillChange: boolean
  warnings: string[]
}

/** Dry-run a music backup against the target account without writing any row or object. */
export async function previewMusicBackup(
  db: D1Database,
  userId: string,
  text: string,
  context: Pick<ApplyMusicBackupContext, 'role' | 'env' | 'restoreSettings'> = {},
): Promise<MusicBackupPreview> {
  const document = parseMusicBackup(text, userId)
  assertPlaylistItemLimits(document)
  const existingTracks = await db.prepare(
    'SELECT id, provider, provider_id FROM music_track WHERE user_id = ?1',
  ).bind(userId).all<ExistingTrackIdentity>()
  const { trackInserts, trackIdMap } = planMusicBackupTracks(document.tracks, existingTracks.results)
  const { playlistItems, objects } = resolveMusicBackupTrackReferences(document, trackIdMap)
  let missingObjects = 0
  if (context.env) {
    const verified = await verifyMusicBackupRows(requireMusicBucket(context.env), document, trackInserts, objects)
    missingObjects = verified.missingObjects
  }
  const warnings: string[] = []
  if (missingObjects > 0) {
    warnings.push(`${missingObjects} music objects are not present in the R2 bucket; missing track and cover keys will be cleared`)
  }
  if (document.mounts.length > 0) {
    warnings.push(`${document.mounts.length} music mounts will be restored without credentials`)
  }
  let settingsWillChange = false
  if (document.settings && context.restoreSettings !== false) {
    const store = new MusicStore(db, userId)
    const current = normalizeMusicSettings(await store.getSettings())
    const merged = normalizeMusicSettings(mergeSettingsForRole(current, document.settings, context.role))
    settingsWillChange = JSON.stringify(merged) !== JSON.stringify(current)
  }
  return {
    tracksNew: trackInserts.length,
    tracksExisting: document.tracks.length - trackInserts.length,
    playlists: document.playlists.length,
    playlistItems: playlistItems.length,
    favorites: document.favorites.length,
    history: document.history.length,
    objects: document.objects.length,
    missingObjects,
    settingsWillChange,
    warnings,
  }
}

export async function applyBackupMusic(
  db: D1Database,
  userId: string,
  text: string,
  context: ApplyMusicBackupContext = {},
): Promise<MusicBackupApplyResult> {
  const document = parseMusicBackup(text, userId)
  assertPlaylistItemLimits(document)
  const store = new MusicStore(db, userId)

  const existingTracks = await db.prepare(
    'SELECT id, provider, provider_id FROM music_track WHERE user_id = ?1',
  ).bind(userId).all<ExistingTrackIdentity>()
  const { trackInserts, trackIdMap } = planMusicBackupTracks(document.tracks, existingTracks.results)
  const { playlistItems, favorites, history, objects } = resolveMusicBackupTrackReferences(document, trackIdMap)

  let trackRows = trackInserts
  let playlistRows = document.playlists
  let ledgerRows = objects
  let missingObjects: number | undefined
  if (context.env) {
    const verified = await verifyMusicBackupRows(requireMusicBucket(context.env), document, trackInserts, objects)
    trackRows = verified.tracks
    playlistRows = verified.playlists
    ledgerRows = verified.ledger
    missingObjects = verified.missingObjects
  }
  await assertMusicBackupQuota(db, store, ledgerRows)

  const statements: D1PreparedStatement[] = [
    ...trackStatements(db, userId, trackRows),
    ...folderStatements(db, userId, document.folders),
    ...playlistStatements(db, userId, playlistRows),
    ...playlistItemStatements(db, userId, playlistItems),
    ...favoriteStatements(db, userId, favorites),
    ...historyStatements(db, userId, history),
    ...recentStatements(db, userId, document.recent),
    ...objectStatements(db, userId, ledgerRows),
    ...sourceOverrideStatements(db, userId, document.sourceOverrides),
    ...subscriptionStatements(db, userId, document.subscriptions),
    ...mountStatements(db, userId, document.mounts),
  ]
  if (document.history.length) statements.push(trimHistoryStatement(db, userId))
  if (document.recent.length) statements.push(trimRecentStatement(db, userId))

  const runBatch = context.batchExecutor ?? ((batch: D1PreparedStatement[]) => db.batch(batch))
  const restoreSettings = context.restoreSettings !== false && Boolean(document.settings)
  await runWithRestoreRollback(db, store, { userId, restoreSettings }, async () => {
    for (let offset = 0; offset < statements.length; offset += MAX_BATCH_STATEMENTS) {
      await runBatch(statements.slice(offset, offset + MAX_BATCH_STATEMENTS))
    }
    if (restoreSettings && document.settings) {
      // Settings restore shares the role guard with PUT /settings so an import cannot grant a
      // non-owner resolver coordinates, and always re-normalizes before size-checked persistence.
      const current = normalizeMusicSettings(await store.getSettings())
      const merged = mergeSettingsForRole(current, document.settings, context.role)
      await store.saveSettings(normalizeMusicSettings(merged))
    }
  })

  return {
    tracks: document.tracks.length,
    folders: document.folders.length,
    playlists: document.playlists.length,
    items: playlistItems.length,
    favorites: favorites.length,
    history: document.history.length,
    recent: document.recent.length,
    objects: document.objects.length,
    overrides: document.sourceOverrides.length,
    subscriptions: document.subscriptions.length,
    mounts: document.mounts.length,
    ...(missingObjects !== undefined ? { missingObjects } : {}),
  }
}

// Statements ------------------------------------------------------------------------------------

function trackStatements(
  db: D1Database,
  userId: string,
  rows: readonly MusicTrack[],
): D1PreparedStatement[] {
  return chunk(rows, TRACK_CHUNK).map((window) => db.prepare(
    `INSERT OR IGNORE INTO music_track (
       user_id, id, provider, provider_id, kind, title, artists, album, album_id, cover_url,
       cover_key, duration_ms, format, bitrate, size, sha256, r2_key, source, source_quality,
       fee, provider_meta, gain_db, peak, loudness_source, program_id, description, created_at, updated_at
     )
     SELECT ?1,
       json_extract(j.value, '$.id'),
       json_extract(j.value, '$.provider'),
       json_extract(j.value, '$.providerId'),
       json_extract(j.value, '$.kind'),
       json_extract(j.value, '$.title'),
       json_extract(j.value, '$.artists'),
       json_extract(j.value, '$.album'),
       json_extract(j.value, '$.albumId'),
       json_extract(j.value, '$.coverUrl'),
       json_extract(j.value, '$.coverKey'),
       json_extract(j.value, '$.durationMs'),
       json_extract(j.value, '$.format'),
       json_extract(j.value, '$.bitrate'),
       json_extract(j.value, '$.size'),
       json_extract(j.value, '$.sha256'),
       json_extract(j.value, '$.r2Key'),
       json_extract(j.value, '$.source'),
       json_extract(j.value, '$.sourceQuality'),
       json_extract(j.value, '$.fee'),
       COALESCE(json_extract(j.value, '$.providerMeta'), '{}'),
       COALESCE(json_extract(j.value, '$.gainDb'), 0),
       COALESCE(json_extract(j.value, '$.peak'), 0),
       COALESCE(json_extract(j.value, '$.loudnessSource'), ''),
       json_extract(j.value, '$.programId'),
       json_extract(j.value, '$.description'),
       json_extract(j.value, '$.createdAt'),
       json_extract(j.value, '$.updatedAt')
       FROM json_each(?2) AS j`,
  ).bind(userId, JSON.stringify(window.map(musicBackupTrackJson))))
}

function folderStatements(
  db: D1Database,
  userId: string,
  rows: readonly MusicPlaylistFolder[],
): D1PreparedStatement[] {
  return chunk(rows, FOLDER_CHUNK).map((window) => db.prepare(
    `INSERT OR IGNORE INTO music_playlist_folder (user_id, id, name, sort_order, created_at, updated_at)
     SELECT ?1,
       json_extract(j.value, '$.id'),
       json_extract(j.value, '$.name'),
       json_extract(j.value, '$.sortOrder'),
       json_extract(j.value, '$.createdAt'),
       json_extract(j.value, '$.updatedAt')
     FROM json_each(?2) AS j`,
  ).bind(userId, JSON.stringify(window)))
}

function playlistStatements(
  db: D1Database,
  userId: string,
  rows: readonly MusicBackupPlaylist[],
): D1PreparedStatement[] {
  return chunk(rows, PLAYLIST_CHUNK).map((window) => db.prepare(
    `INSERT OR IGNORE INTO music_playlist (
       user_id, id, name, description, cover_url, cover_key, provider, provider_id, kind, folder_id,
       sort_order, pinned_at, created_at, updated_at
     )
     SELECT ?1,
       json_extract(j.value, '$.id'),
       json_extract(j.value, '$.name'),
       json_extract(j.value, '$.description'),
       json_extract(j.value, '$.coverUrl'),
       json_extract(j.value, '$.coverKey'),
       json_extract(j.value, '$.provider'),
       json_extract(j.value, '$.providerId'),
       json_extract(j.value, '$.kind'),
       json_extract(j.value, '$.folderId'),
       json_extract(j.value, '$.sortOrder'),
       json_extract(j.value, '$.pinnedAt'),
       json_extract(j.value, '$.createdAt'),
       json_extract(j.value, '$.updatedAt')
       FROM json_each(?2) AS j`,
  ).bind(userId, JSON.stringify(window)))
}

function playlistItemStatements(
  db: D1Database,
  userId: string,
  rows: readonly PlaylistItemInsert[],
): D1PreparedStatement[] {
  return chunk(rows, PLAYLIST_ITEM_CHUNK).map((window) => db.prepare(
    `INSERT OR IGNORE INTO music_playlist_item (user_id, playlist_id, track_id, position, added_at)
     SELECT ?1,
       json_extract(j.value, '$.playlistId'),
       json_extract(j.value, '$.trackId'),
       json_extract(j.value, '$.position'),
       json_extract(j.value, '$.addedAt')
       FROM json_each(?2) AS j`,
  ).bind(userId, JSON.stringify(window)))
}

function favoriteStatements(
  db: D1Database,
  userId: string,
  rows: readonly MusicFavorite[],
): D1PreparedStatement[] {
  return chunk(rows, FAVORITE_CHUNK).map((window) => db.prepare(
    `INSERT OR IGNORE INTO music_favorite (user_id, track_id, created_at, pinned_at)
     SELECT ?1,
       json_extract(j.value, '$.trackId'),
       json_extract(j.value, '$.createdAt'),
       json_extract(j.value, '$.pinnedAt')
       FROM json_each(?2) AS j`,
  ).bind(userId, JSON.stringify(window)))
}

function historyStatements(
  db: D1Database,
  userId: string,
  rows: readonly MusicHistoryEntry[],
): D1PreparedStatement[] {
  return chunk(rows, HISTORY_CHUNK).map((window) => db.prepare(
    `INSERT OR IGNORE INTO music_history (
       user_id, id, track_id, played_at, duration_played, completed, context_type, context_id
     )
     SELECT ?1,
       json_extract(j.value, '$.id'),
       json_extract(j.value, '$.trackId'),
       json_extract(j.value, '$.playedAt'),
       json_extract(j.value, '$.durationPlayed'),
       json_extract(j.value, '$.completed'),
       json_extract(j.value, '$.contextType'),
       json_extract(j.value, '$.contextId')
       FROM json_each(?2) AS j`,
  ).bind(userId, JSON.stringify(window.map(musicBackupHistoryJson))))
}

function recentStatements(
  db: D1Database,
  userId: string,
  rows: readonly MusicRecentEntry[],
): D1PreparedStatement[] {
  return chunk(rows, RECENT_CHUNK).map((window) => db.prepare(
    `INSERT OR IGNORE INTO music_recent (
       user_id, id, kind, provider_id, name, cover_url, last_played_at, play_count
     )
     SELECT ?1,
       json_extract(j.value, '$.id'),
       json_extract(j.value, '$.kind'),
       json_extract(j.value, '$.providerId'),
       json_extract(j.value, '$.name'),
       json_extract(j.value, '$.coverUrl'),
       json_extract(j.value, '$.lastPlayedAt'),
       json_extract(j.value, '$.playCount')
       FROM json_each(?2) AS j`,
  ).bind(userId, JSON.stringify(window)))
}

function objectStatements(
  db: D1Database,
  userId: string,
  rows: readonly MusicBackupObject[],
): D1PreparedStatement[] {
  return chunk(rows, OBJECT_CHUNK).map((window) => db.prepare(
    `INSERT OR IGNORE INTO music_object (
       user_id, r2_key, track_id, format, quality, size, sha256, created_at
     )
     SELECT ?1,
       json_extract(j.value, '$.r2Key'),
       json_extract(j.value, '$.trackId'),
       json_extract(j.value, '$.format'),
       json_extract(j.value, '$.quality'),
       json_extract(j.value, '$.size'),
       json_extract(j.value, '$.sha256'),
       json_extract(j.value, '$.createdAt')
       FROM json_each(?2) AS j`,
  ).bind(userId, JSON.stringify(window)))
}

function sourceOverrideStatements(
  db: D1Database,
  userId: string,
  rows: readonly MusicSourceOverride[],
): D1PreparedStatement[] {
  return chunk(rows, SOURCE_OVERRIDE_CHUNK).map((window) => db.prepare(
    `INSERT OR IGNORE INTO music_source_override (user_id, track_key, source, config, updated_at)
     SELECT ?1,
       json_extract(j.value, '$.trackKey'),
       json_extract(j.value, '$.source'),
       json_extract(j.value, '$.config'),
       json_extract(j.value, '$.updatedAt')
       FROM json_each(?2) AS j`,
  ).bind(userId, JSON.stringify(window.map(musicBackupOverrideJson))))
}

function subscriptionStatements(
  db: D1Database,
  userId: string,
  rows: readonly MusicSubscription[],
): D1PreparedStatement[] {
  return chunk(rows, SUBSCRIPTION_CHUNK).map((window) => db.prepare(
    `INSERT OR IGNORE INTO music_subscription (
       user_id, id, kind, provider_id, name, cover_url, created_at
     )
     SELECT ?1,
       json_extract(j.value, '$.id'),
       json_extract(j.value, '$.kind'),
       json_extract(j.value, '$.providerId'),
       json_extract(j.value, '$.name'),
       json_extract(j.value, '$.coverUrl'),
       json_extract(j.value, '$.createdAt')
       FROM json_each(?2) AS j`,
  ).bind(userId, JSON.stringify(window)))
}

/**
 * Recreate mounts without their credential. `INSERT OR IGNORE` keeps an existing mount, including
 * one whose token is already stored, so restoring onto a configured account does not wipe it.
 */
function mountStatements(
  db: D1Database,
  userId: string,
  rows: readonly MusicBackupMount[],
): D1PreparedStatement[] {
  return chunk(rows, MOUNT_CHUNK).map((window) => db.prepare(
    `INSERT OR IGNORE INTO music_mount (
       user_id, id, kind, name, base_url, root_path, secret, status, created_at, updated_at
     )
     SELECT ?1,
       json_extract(j.value, '$.id'),
       json_extract(j.value, '$.kind'),
       json_extract(j.value, '$.name'),
       json_extract(j.value, '$.baseUrl'),
       json_extract(j.value, '$.rootPath'),
       '',
       json_extract(j.value, '$.status'),
       json_extract(j.value, '$.createdAt'),
       json_extract(j.value, '$.updatedAt')
       FROM json_each(?2) AS j`,
  ).bind(userId, JSON.stringify(window)))
}

/** Trim to the same ceiling `MusicStore.recordHistory` enforces, keeping the newest plays. */
function trimHistoryStatement(db: D1Database, userId: string): D1PreparedStatement {
  return db.prepare(
    `DELETE FROM music_history WHERE user_id = ?1 AND id NOT IN (
       SELECT id FROM music_history WHERE user_id = ?1
        ORDER BY played_at DESC, id DESC LIMIT ?2
     )`,
  ).bind(userId, MUSIC_LIMITS.historyEntries)
}

function trimRecentStatement(db: D1Database, userId: string): D1PreparedStatement {
  return db.prepare(
    `DELETE FROM music_recent WHERE user_id = ?1 AND id NOT IN (
       SELECT id FROM music_recent WHERE user_id = ?1
        ORDER BY last_played_at DESC, id DESC LIMIT ?2
     )`,
  ).bind(userId, MUSIC_LIMITS.recentEntries)
}

function chunk<T>(rows: readonly T[], size: number): T[][] {
  const windows: T[][] = []
  for (let offset = 0; offset < rows.length; offset += size) {
    windows.push(rows.slice(offset, offset + size))
  }
  return windows
}
