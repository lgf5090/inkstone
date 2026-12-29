/**
 * Pre-write verification and compensating rollback for music backup restores.
 *
 * Backups carry R2 keys and ledger sizes, but the target bucket may be a different one. Callers with
 * an R2 bucket verify every referenced key with `head`, clear dangling track/cover pointers and keep
 * only real objects in the ledger at their actual R2 byte size. Quota and per-playlist ceilings are
 * checked before the first write, and multi-batch D1 writes run under a snapshot-based compensation
 * guard because separate `db.batch` calls are not one transaction.
 */
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { MusicSettings, MusicTrack } from '@shared/music/model'
import { MAX_BATCH_STATEMENTS } from '../db/writes'
import { ApiError } from '../lib/errors'
import { logger } from '../lib/logger'
import type { MusicBackupDocument, MusicBackupObject, MusicBackupPlaylist, MusicBackupSummary } from './backup-codec'
import type { MusicStore } from './store'
import { normalizeMusicSettings } from './settings'

export const HEAD_CONCURRENCY = 16

const SNAPSHOT_INSERT_CHUNK = 100

export interface VerifiedMusicRows {
  tracks: MusicTrack[]
  playlists: MusicBackupPlaylist[]
  ledger: MusicBackupObject[]
  missingObjects: number
}

/** Refuse a document with any playlist above the runtime per-playlist ceiling before writing. */
export function assertPlaylistItemLimits(document: MusicBackupDocument): void {
  const counts = new Map<string, number>()
  for (const item of document.playlistItems) {
    const next = (counts.get(item.playlistId) ?? 0) + 1
    if (next > MUSIC_LIMITS.playlistItems) {
      throw ApiError.badRequest(
        `Playlist ${item.playlistId} carries more than ${MUSIC_LIMITS.playlistItems} items`,
      )
    }
    counts.set(item.playlistId, next)
  }
}

/** Head each distinct key at most once in fixed-size concurrent batches, returning key to byte size. */
export async function headMusicObjects(
  bucket: Pick<R2Bucket, 'head'>,
  keys: Iterable<string>,
): Promise<Map<string, number>> {
  const unique = [...new Set([...keys].filter((key) => Boolean(key)))]
  const sizes = new Map<string, number>()
  for (let offset = 0; offset < unique.length; offset += HEAD_CONCURRENCY) {
    const window = unique.slice(offset, offset + HEAD_CONCURRENCY)
    const heads = await Promise.all(window.map(async (key) => {
      const object = await bucket.head(key)
      return [key, object ? object.size : null] as const
    }))
    for (const [key, size] of heads) {
      if (size !== null) sizes.set(key, size)
    }
  }
  return sizes
}

/** Clear references to absent R2 keys and reduce the ledger to objects that really exist in the bucket. */
export async function verifyMusicBackupRows(
  bucket: Pick<R2Bucket, 'head'>,
  document: MusicBackupDocument,
  trackInserts: readonly MusicTrack[],
  resolvedObjects: readonly MusicBackupObject[],
): Promise<VerifiedMusicRows> {
  const keys = new Set<string>()
  for (const track of document.tracks) {
    if (track.r2Key) keys.add(track.r2Key)
    if (track.coverKey) keys.add(track.coverKey)
  }
  for (const playlist of document.playlists) {
    if (playlist.coverKey) keys.add(playlist.coverKey)
  }
  for (const object of resolvedObjects) keys.add(object.r2Key)

  const present = await headMusicObjects(bucket, keys)
  const tracks = trackInserts.map((track) => ({
    ...track,
    r2Key: track.r2Key && present.has(track.r2Key) ? track.r2Key : null,
    coverKey: track.coverKey && present.has(track.coverKey) ? track.coverKey : '',
  }))
  const playlists = document.playlists.map((playlist) => ({
    ...playlist,
    coverKey: playlist.coverKey && present.has(playlist.coverKey) ? playlist.coverKey : '',
  }))
  const ledger: MusicBackupObject[] = []
  for (const object of resolvedObjects) {
    const size = present.get(object.r2Key)
    if (size !== undefined) ledger.push({ ...object, size })
  }
  return { tracks, playlists, ledger, missingObjects: keys.size - present.size }
}

/**
 * Refuse a restore whose new ledger rows would push the target account's used bytes over quota.
 *
 * Only keys not already in `music_object` add bytes, matching the `INSERT OR IGNORE` ledger write.
 */
export async function assertMusicBackupQuota(
  db: D1Database,
  store: MusicStore,
  ledgerRows: readonly MusicBackupObject[],
  quotaBytes = MUSIC_LIMITS.quotaBytes,
): Promise<void> {
  const usage = await store.quotaUsage()
  const existingResult = await db.prepare('SELECT r2_key AS r2Key FROM music_object WHERE user_id = ?1')
    .bind(store.userId)
    .all<{ r2Key: string }>()
  const existingKeys = new Set(existingResult.results.map((row) => row.r2Key))
  const seen = new Set<string>()
  let newObjectBytes = 0
  for (const row of ledgerRows) {
    if (existingKeys.has(row.r2Key) || seen.has(row.r2Key)) continue
    seen.add(row.r2Key)
    newObjectBytes += row.size
  }
  if (usage.bytes + newObjectBytes > quotaBytes) {
    throw new ApiError(413, 'music_quota_exceeded', 'Restoring this music backup would exceed the account storage quota', {
      usedBytes: usage.bytes,
      newObjectBytes,
      quotaBytes,
    })
  }
}

// Compensating rollback --------------------------------------------------------------------------

interface RestoreTableSpec {
  table: string
  pkColumns: readonly string[]
}

/** Child tables precede parent tables so compensation deletes new children before new parents. */
const RESTORE_TABLES: readonly RestoreTableSpec[] = [
  { table: 'music_playlist_item', pkColumns: ['playlist_id', 'track_id'] },
  { table: 'music_favorite', pkColumns: ['track_id'] },
  { table: 'music_history', pkColumns: ['id'] },
  { table: 'music_recent', pkColumns: ['id'] },
  { table: 'music_object', pkColumns: ['r2_key'] },
  { table: 'music_source_override', pkColumns: ['track_key'] },
  { table: 'music_subscription', pkColumns: ['id'] },
  { table: 'music_track', pkColumns: ['id'] },
  { table: 'music_playlist', pkColumns: ['id'] },
  { table: 'music_playlist_folder', pkColumns: ['id'] },
  { table: 'music_mount', pkColumns: ['id'] },
]

const HISTORY_COLUMNS = [
  'user_id', 'id', 'track_id', 'played_at', 'day', 'duration_played', 'completed', 'context_type', 'context_id',
] as const
const RECENT_COLUMNS = [
  'user_id', 'id', 'kind', 'provider_id', 'name', 'cover_url', 'last_played_at', 'play_count',
] as const

interface RestoreRollbackSnapshot {
  userId: string
  keyLists: Map<string, string>
  historyRows: Record<string, unknown>[]
  recentRows: Record<string, unknown>[]
  settingsExisted: boolean
  settings: MusicSettings
}

function deleteNewRowsStatement(db: D1Database, spec: RestoreTableSpec, userId: string, keyListJson: string): D1PreparedStatement {
  if (spec.pkColumns.length === 1) {
    return db.prepare(
      `DELETE FROM ${spec.table} WHERE user_id = ?1 AND ${spec.pkColumns[0]} NOT IN (SELECT value FROM json_each(?2))`,
    ).bind(userId, keyListJson)
  }
  return db.prepare(
    `DELETE FROM ${spec.table} WHERE user_id = ?1
      AND NOT EXISTS (
        SELECT 1 FROM json_each(?2) j
         WHERE json_extract(j.value, '$[0]') = playlist_id
           AND json_extract(j.value, '$[1]') = track_id
      )`,
  ).bind(userId, keyListJson)
}

function restoreSnapshotRowsStatement(
  db: D1Database,
  table: 'music_history' | 'music_recent',
  columns: readonly string[],
  rows: readonly Record<string, unknown>[],
): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = []
  for (let offset = 0; offset < rows.length; offset += SNAPSHOT_INSERT_CHUNK) {
    const window = rows.slice(offset, offset + SNAPSHOT_INSERT_CHUNK)
    const selectList = columns.map((column) => `json_extract(j.value, '$.${column}')`).join(', ')
    statements.push(db.prepare(
      `INSERT OR IGNORE INTO ${table} (${columns.join(', ')}) SELECT ${selectList} FROM json_each(?1) AS j`,
    ).bind(JSON.stringify(window)))
  }
  return statements
}

async function captureRestoreSnapshot(db: D1Database, store: MusicStore, userId: string): Promise<RestoreRollbackSnapshot> {
  const keyLists = new Map<string, string>()
  for (const spec of RESTORE_TABLES) {
    const rows = await db.prepare(
      `SELECT ${spec.pkColumns.join(', ')} FROM ${spec.table} WHERE user_id = ?1`,
    ).bind(userId).all<Record<string, unknown>>()
    const keys = spec.pkColumns.length === 1
      ? rows.results.map((row) => row[spec.pkColumns[0]!])
      : rows.results.map((row) => spec.pkColumns.map((column) => row[column]))
    keyLists.set(spec.table, JSON.stringify(keys))
  }
  const history = await db.prepare('SELECT * FROM music_history WHERE user_id = ?1').bind(userId).all<Record<string, unknown>>()
  const recent = await db.prepare('SELECT * FROM music_recent WHERE user_id = ?1').bind(userId).all<Record<string, unknown>>()
  const rawSettings = await db.prepare('SELECT settings FROM music_setting WHERE user_id = ?1').bind(userId).first()
  return {
    userId,
    keyLists,
    historyRows: history.results,
    recentRows: recent.results,
    settingsExisted: rawSettings !== null,
    settings: normalizeMusicSettings(await store.getSettings()),
  }
}

function compensationStatements(db: D1Database, snapshot: RestoreRollbackSnapshot): D1PreparedStatement[] {
  const statements: D1PreparedStatement[] = []
  for (const spec of RESTORE_TABLES) {
    statements.push(deleteNewRowsStatement(db, spec, snapshot.userId, snapshot.keyLists.get(spec.table) ?? '[]'))
  }
  // Trim statements in the import can delete pre-existing rows: re-insert snapshot rows after deletes.
  statements.push(...restoreSnapshotRowsStatement(db, 'music_history', HISTORY_COLUMNS, snapshot.historyRows))
  statements.push(...restoreSnapshotRowsStatement(db, 'music_recent', RECENT_COLUMNS, snapshot.recentRows))
  return statements
}

function describeRollbackError(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/**
 * Run all restore batches and optional settings merge; on any failure compensate already-committed
 * batches back to the pre-import snapshot before rethrowing the original error.
 */
export async function runWithRestoreRollback<T extends MusicBackupSummary>(
  db: D1Database,
  store: MusicStore,
  options: { userId: string; restoreSettings: boolean },
  runWrites: () => Promise<T>,
): Promise<T> {
  const snapshot = await captureRestoreSnapshot(db, store, options.userId)
  try {
    return await runWrites()
  } catch (error) {
    const rollbackFailures: string[] = []
    const statements = compensationStatements(db, snapshot)
    for (let offset = 0; offset < statements.length; offset += MAX_BATCH_STATEMENTS) {
      const batch = statements.slice(offset, offset + MAX_BATCH_STATEMENTS)
      try {
        await db.batch(batch)
      } catch (rollbackError) {
        // Keep compensating remaining batches rather than leaving half the rollback undone.
        logger.warn('music/backup-restore-verify', '[inkstone] Rollback batch failed:', rollbackError)
        rollbackFailures.push(describeRollbackError(rollbackError))
      }
    }
    if (options.restoreSettings) {
      try {
        if (snapshot.settingsExisted) await store.saveSettings(snapshot.settings)
        else await db.prepare('DELETE FROM music_setting WHERE user_id = ?1').bind(snapshot.userId).run()
      } catch (settingsError) {
        logger.warn('music/backup-restore-verify', '[inkstone] Rollback settings restore failed:', settingsError)
        rollbackFailures.push(`settings: ${describeRollbackError(settingsError)}`)
      }
    }
    if (rollbackFailures.length > 0) {
      throw new AggregateError(
        [error, ...rollbackFailures],
        `Music backup restore failed and rollback was incomplete: ${rollbackFailures.join('; ')}`,
      )
    }
    throw error
  }
}
