/**
 * Cursor-batched streaming serializer for the music backup document.
 *
 * Each section is read in keyset-cursor pages of `BACKUP_STREAM_BATCH_SIZE` rows and serialized with
 * the exact `backup-codec` row projections, then concatenated in the same key order and compact form
 * as `serializeMusicBackup(musicBackupDocumentFromRows(...))`. Only one page of one table is resident
 * in memory at a time, and `ReadableStream` pulls pages only as fast as the consumer reads them.
 */
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex } from '@noble/hashes/utils.js'
import type { MusicSettings } from '@shared/music/model'
import {
  MUSIC_BACKUP_VERSION,
  readStoredObject,
  sanitizeResolverSettings,
  toBackupHistory,
  toBackupMount,
  toBackupObject,
  toBackupPlaylist,
  toBackupPlaylistFolder,
  toBackupPlaylistItem,
  toBackupRecent,
  toBackupSourceOverride,
  toBackupSubscription,
  toBackupTrack,
  type FavoriteBackupRow,
  type HistoryBackupRow,
  type MountBackupRow,
  type ObjectBackupRow,
  type PlaylistBackupRow,
  type PlaylistFolderBackupRow,
  type PlaylistItemBackupRow,
  type RecentBackupRow,
  type SourceOverrideBackupRow,
  type SubscriptionBackupRow,
  type TrackBackupRow,
} from './backup-codec'

export const BACKUP_STREAM_BATCH_SIZE = 500

export interface BackupStreamOptions {
  exportedAt?: string
}

export interface BackupStreamFile {
  path: string
  byteLength: number
  sha256: string
  contentType: string
  kind: 'music'
  open: () => Promise<ReadableStream<Uint8Array>>
}

interface BackupSection {
  key: string
  streamItems: (db: D1Database, userId: string) => AsyncGenerator<string>
}

function defineSection<Row>(config: {
  key: string
  table: string
  columns: string
  extraWhere?: string
  orderBy: string
  cursorColumns: readonly (keyof Row & string)[]
  map: (row: Row) => unknown
}): BackupSection {
  const streamItems = async function* (db: D1Database, userId: string): AsyncGenerator<string> {
    let cursor: Array<string | number> | null = null
    let firstItem = true
    while (true) {
      const extraWhere = config.extraWhere ? ` AND ${config.extraWhere}` : ''
      let whereSql = ''
      if (cursor) {
        const placeholders = config.cursorColumns.map((_, index) => `?${index + 2}`).join(', ')
        whereSql = ` AND (${config.cursorColumns.join(', ')}) > (${placeholders})`
      }
      const limitIndex: number = cursor ? config.cursorColumns.length + 2 : 2
      const limitParam: string = `?${limitIndex}`
      const sql: string = `SELECT ${config.columns} FROM ${config.table}
         WHERE user_id = ?1${extraWhere}${whereSql}
         ORDER BY ${config.orderBy} LIMIT ${limitParam}`
      const params: Array<string | number> = [userId, ...(cursor ?? []), BACKUP_STREAM_BATCH_SIZE]
      const result = await db.prepare(sql).bind(...params).all<Row>()
      const results: Row[] = result.results
      if (results.length > 0) {
        const serialized = results.map((row: Row) => JSON.stringify(config.map(row))).join(',')
        yield `${firstItem ? '' : ','}${serialized}`
        firstItem = false
        const last: Row = results[results.length - 1]!
        cursor = config.cursorColumns.map((column) => last[column] as string | number)
      }
      if (results.length < BACKUP_STREAM_BATCH_SIZE) return
    }
  }
  return { key: config.key, streamItems }
}

const BACKUP_SECTIONS: readonly BackupSection[] = [
  defineSection<TrackBackupRow>({
    key: 'tracks',
    table: 'music_track',
    columns: `id, provider, provider_id, kind, title, artists, album, album_id, cover_url,
              cover_key, duration_ms, format, bitrate, size, sha256, r2_key, source,
              source_quality, fee, provider_meta, gain_db, peak, loudness_source, program_id,
              description, created_at, updated_at`,
    extraWhere: 'deleted_at IS NULL',
    orderBy: 'created_at, id',
    cursorColumns: ['created_at', 'id'],
    map: toBackupTrack,
  }),
  defineSection<PlaylistFolderBackupRow>({
    key: 'folders',
    table: 'music_playlist_folder',
    columns: 'id, name, sort_order, created_at, updated_at',
    orderBy: 'sort_order, created_at, id',
    cursorColumns: ['sort_order', 'created_at', 'id'],
    map: toBackupPlaylistFolder,
  }),
  defineSection<PlaylistBackupRow>({
    key: 'playlists',
    table: 'music_playlist',
    columns: `id, name, description, cover_url, cover_key, provider, provider_id, kind, folder_id,
              sort_order, pinned_at, created_at, updated_at`,
    orderBy: 'sort_order, created_at, id',
    cursorColumns: ['sort_order', 'created_at', 'id'],
    map: toBackupPlaylist,
  }),
  defineSection<PlaylistItemBackupRow>({
    key: 'playlistItems',
    table: 'music_playlist_item',
    columns: 'playlist_id, track_id, position, added_at',
    orderBy: 'playlist_id, position, track_id',
    cursorColumns: ['playlist_id', 'position', 'track_id'],
    map: toBackupPlaylistItem,
  }),
  defineSection<FavoriteBackupRow>({
    key: 'favorites',
    table: 'music_favorite',
    columns: 'track_id, created_at, pinned_at',
    orderBy: 'created_at, track_id',
    cursorColumns: ['created_at', 'track_id'],
    map: (row) => ({ trackId: row.track_id, createdAt: row.created_at, pinnedAt: row.pinned_at }),
  }),
  defineSection<HistoryBackupRow>({
    key: 'history',
    table: 'music_history',
    columns: 'id, track_id, played_at, duration_played, completed, context_type, context_id',
    orderBy: 'played_at, id',
    cursorColumns: ['played_at', 'id'],
    map: toBackupHistory,
  }),
  defineSection<RecentBackupRow>({
    key: 'recent',
    table: 'music_recent',
    columns: 'id, kind, provider_id, name, cover_url, last_played_at, play_count',
    orderBy: 'last_played_at, id',
    cursorColumns: ['last_played_at', 'id'],
    map: toBackupRecent,
  }),
  defineSection<ObjectBackupRow>({
    key: 'objects',
    table: 'music_object',
    columns: 'r2_key, track_id, format, quality, size, sha256, created_at',
    extraWhere: 'deleted_at IS NULL',
    orderBy: 'created_at, r2_key',
    cursorColumns: ['created_at', 'r2_key'],
    map: toBackupObject,
  }),
  defineSection<SourceOverrideBackupRow>({
    key: 'sourceOverrides',
    table: 'music_source_override',
    columns: 'track_key, source, config, updated_at',
    orderBy: 'updated_at, track_key',
    cursorColumns: ['updated_at', 'track_key'],
    map: toBackupSourceOverride,
  }),
  defineSection<SubscriptionBackupRow>({
    key: 'subscriptions',
    table: 'music_subscription',
    columns: 'id, kind, provider_id, name, cover_url, created_at',
    orderBy: 'created_at, id',
    cursorColumns: ['created_at', 'id'],
    map: toBackupSubscription,
  }),
  defineSection<MountBackupRow>({
    key: 'mounts',
    table: 'music_mount',
    columns: 'id, kind, name, base_url, root_path, status, created_at, updated_at',
    orderBy: 'created_at, id',
    cursorColumns: ['created_at', 'id'],
    map: toBackupMount,
  }),
]

async function hasAnyBackupRows(db: D1Database, userId: string): Promise<boolean> {
  const row = await db.prepare(
    `SELECT 1 AS present FROM (
       SELECT 1 FROM music_track WHERE user_id = ?1 AND deleted_at IS NULL
       UNION ALL SELECT 1 FROM music_playlist_folder WHERE user_id = ?1
       UNION ALL SELECT 1 FROM music_playlist WHERE user_id = ?1
       UNION ALL SELECT 1 FROM music_playlist_item WHERE user_id = ?1
       UNION ALL SELECT 1 FROM music_favorite WHERE user_id = ?1
       UNION ALL SELECT 1 FROM music_history WHERE user_id = ?1
       UNION ALL SELECT 1 FROM music_recent WHERE user_id = ?1
       UNION ALL SELECT 1 FROM music_object WHERE user_id = ?1 AND deleted_at IS NULL
       UNION ALL SELECT 1 FROM music_source_override WHERE user_id = ?1
       UNION ALL SELECT 1 FROM music_subscription WHERE user_id = ?1
       UNION ALL SELECT 1 FROM music_mount WHERE user_id = ?1
     ) LIMIT 1`,
  ).bind(userId).first<{ present: number }>()
  if (row) return true
  const setting = await db.prepare(
    'SELECT 1 AS present FROM music_setting WHERE user_id = ?1',
  ).bind(userId).first<{ present: number }>()
  return setting !== null
}

async function* iterateBackupJsonChunks(
  db: D1Database,
  userId: string,
  exportedAt: string,
): AsyncGenerator<string> {
  const settingRow = await db.prepare(
    'SELECT settings FROM music_setting WHERE user_id = ?1',
  ).bind(userId).first<{ settings: string }>()
  const settingsJson = settingRow
    ? JSON.stringify(sanitizeResolverSettings(readStoredObject(settingRow.settings, 'music settings') as unknown as MusicSettings))
    : 'null'
  yield `{"version":${MUSIC_BACKUP_VERSION},"exportedAt":${JSON.stringify(exportedAt)},"settings":${settingsJson}`

  for (const section of BACKUP_SECTIONS) {
    yield `,"${section.key}":[`
    yield* section.streamItems(db, userId)
    yield ']'
  }
  yield '}'
}

function bytesFromTextChunks(chunks: AsyncGenerator<string>): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  const iterator = chunks[Symbol.asyncIterator]()
  let closed = false
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (closed) return
      try {
        const { done, value } = await iterator.next()
        if (done) {
          closed = true
          controller.close()
          return
        }
        controller.enqueue(encoder.encode(value))
      } catch (error) {
        closed = true
        controller.error(error)
      }
    },
    async cancel() {
      if (closed) return
      closed = true
      await iterator.return(undefined)
    },
  })
}

/** Stream the whole music backup as UTF-8 JSON bytes, or null when the account has nothing to carry. */
export async function streamBackupMusic(
  db: D1Database,
  userId: string,
  options: BackupStreamOptions = {},
): Promise<ReadableStream<Uint8Array> | null> {
  if (!(await hasAnyBackupRows(db, userId))) return null
  const exportedAt = options.exportedAt ?? new Date().toISOString()
  return bytesFromTextChunks(iterateBackupJsonChunks(db, userId, exportedAt))
}

/**
 * Measure a streamed backup's exact byte length and SHA-256 in one pass without holding the document
 * in memory, then expose a lazily re-read stream for archive serialization under the same timestamp.
 */
export async function prepareBackupMusicFile(
  db: D1Database,
  userId: string,
  path: string,
): Promise<BackupStreamFile | null> {
  if (!(await hasAnyBackupRows(db, userId))) return null
  const exportedAt = new Date().toISOString()
  const hasher = sha256.create()
  const encoder = new TextEncoder()
  let byteLength = 0
  for await (const chunk of iterateBackupJsonChunks(db, userId, exportedAt)) {
    const bytes = encoder.encode(chunk)
    byteLength += bytes.byteLength
    hasher.update(bytes)
  }
  return {
    path,
    byteLength,
    sha256: bytesToHex(hasher.digest()),
    contentType: 'application/json; charset=utf-8',
    kind: 'music',
    open: async () => bytesFromTextChunks(iterateBackupJsonChunks(db, userId, exportedAt)),
  }
}
