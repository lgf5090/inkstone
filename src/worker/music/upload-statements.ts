/**
 * Pure D1 statement factories for the music upload state machine.
 *
 * Every write is guarded by the task's current `status` so a completion, an abort and an in-flight
 * part write can be linearized by SQLite's row changes count. Upload completion also composes these
 * factories into one atomic `db.batch` together with the track and object-ledger statements.
 */
import type { MusicFormat } from '@shared/music/constants'
import type { MusicArtist } from '@shared/music/model'
import { truncateText } from '@shared/text-utils'
import { TRACK_COLUMNS, type TrackRow } from './store-shared'
import type { MusicUploadMetadata } from './metadata'
import { buildTrackSearchIndex } from './pinyin-index'

const MAX_STORED_ERROR_CHARS = 300

export interface CompletionStateInput {
  trackId: string
  format: MusicFormat
  size: number
}

export interface UploadTrackRowInput {
  id: string
  title: string
  artists: MusicArtist[]
  album: string
  albumArtist?: string | null
  durationMs: number
  format: MusicFormat
  bitrate: number | null
  size: number
  r2Key: string
  coverKey: string | null
  gainDb: number
  peak: number
  loudnessSource: 'replaygain' | 'r128' | null
  genre?: string
  year?: number | null
  discNo?: number | null
  trackNo?: number | null
  composer?: string
  rating?: number | null
  sha256?: string
  now?: number
}

export interface ObjectLedgerRowInput {
  r2Key: string
  trackId: string
  format: MusicFormat
  size: number
  now?: number
}

/** Atomically take the single completion lease from `uploading` and clear the R2 multipart id. */
export function claimCompletionUploadStatement(
  db: D1Database,
  userId: string,
  id: string,
  now = Date.now(),
): D1PreparedStatement {
  return db.prepare(
    `UPDATE music_upload SET status = 'completing', upload_id = '', updated_at = ?3
      WHERE user_id = ?1 AND id = ?2 AND status = 'uploading' AND upload_id <> ''`,
  ).bind(userId, id, now)
}

/** Move a claimed completion to `completed`, handing cover_key ownership to the new track row. */
export function markCompletedUploadStatement(
  db: D1Database,
  userId: string,
  id: string,
  input: CompletionStateInput,
  now = Date.now(),
): D1PreparedStatement {
  return db.prepare(
    `UPDATE music_upload SET status = 'completed', track_id = ?3, format = ?4, size = ?5,
       cover_key = NULL, error = '', updated_at = ?6
      WHERE user_id = ?1 AND id = ?2 AND status = 'completing'`,
  ).bind(userId, id, input.trackId, input.format, input.size, now)
}

/** Fail an active or claimed upload without ever overwriting a terminal completed/aborted row. */
export function markFailedUploadStatement(
  db: D1Database,
  userId: string,
  id: string,
  error: string,
  now = Date.now(),
): D1PreparedStatement {
  return db.prepare(
    `UPDATE music_upload SET status = 'failed', error = ?3, updated_at = ?4
      WHERE user_id = ?1 AND id = ?2 AND status IN ('uploading', 'completing')`,
  ).bind(userId, id, truncateText(error, MAX_STORED_ERROR_CHARS), now)
}

/** Claim the abort transition from `uploading` before any multipart or cover cleanup runs. */
export function markAbortedUploadStatement(
  db: D1Database,
  userId: string,
  id: string,
  now = Date.now(),
): D1PreparedStatement {
  return db.prepare(
    `UPDATE music_upload SET status = 'aborted', cover_key = NULL, error = '', updated_at = ?3
      WHERE user_id = ?1 AND id = ?2 AND status = 'uploading'`,
  ).bind(userId, id, now)
}

export function partsCleanupStatement(db: D1Database, userId: string, id: string): D1PreparedStatement {
  return db.prepare(
    `DELETE FROM music_upload_part
      WHERE user_id = ?1 AND upload_id = ?2
        AND EXISTS (
          SELECT 1 FROM music_upload
           WHERE user_id = ?1 AND id = ?2 AND status IN ('completed', 'failed', 'aborted')
        )`,
  ).bind(userId, id)
}

/** All statements of the completion commit plus the projected track row and change-check index. */
export function uploadCompletionBatch(
  db: D1Database,
  userId: string,
  uploadId: string,
  metadata: MusicUploadMetadata,
  input: {
    format: MusicFormat
    size: number
    r2Key: string
    coverKey: string | null
    sha256?: string
    now?: number
  },
): { row: TrackRow; statements: D1PreparedStatement[]; markCompletedIndex: number } {
  const now = input.now ?? Date.now()
  const trackWrite = uploadTrackStatement(db, userId, {
    id: uploadId,
    title: metadata.title,
    artists: metadata.artists.map((name) => ({ id: '', name })),
    album: metadata.album,
    albumArtist: metadata.albumArtist,
    durationMs: metadata.durationMs,
    format: input.format,
    bitrate: metadata.bitrate,
    size: input.size,
    r2Key: input.r2Key,
    coverKey: input.coverKey,
    gainDb: metadata.gainDb,
    peak: metadata.peak,
    loudnessSource: metadata.loudnessSource,
    genre: metadata.genre,
    year: metadata.year,
    discNo: metadata.discNo,
    trackNo: metadata.trackNo,
    composer: metadata.composer,
    rating: metadata.rating,
    sha256: input.sha256 ?? '',
    now,
  })
  const markCompletedIndex = 2
  return {
    row: trackWrite.row,
    markCompletedIndex,
    statements: [
      trackWrite.statement,
      objectLedgerStatement(db, userId, {
        r2Key: input.r2Key, trackId: trackWrite.row.id, format: input.format, size: input.size, now,
      }),
      markCompletedUploadStatement(db, userId, uploadId, {
        trackId: trackWrite.row.id, format: input.format, size: input.size,
      }, now),
      partsCleanupStatement(db, userId, uploadId),
    ],
  }
}

/** Build the track row and its idempotent upsert statement for the completion batch. */
export function uploadTrackStatement(
  db: D1Database,
  userId: string,
  input: UploadTrackRowInput,
): { row: TrackRow; statement: D1PreparedStatement } {
  const now = input.now ?? Date.now()
  const row: TrackRow = {
    user_id: userId,
    id: input.id,
    provider: 'upload',
    provider_id: input.id,
    kind: 'song',
    title: input.title,
    artists: JSON.stringify(input.artists),
    album: input.album,
    album_id: '',
    cover_url: '',
    cover_key: input.coverKey ?? '',
    duration_ms: input.durationMs,
    format: input.format,
    bitrate: input.bitrate,
    size: input.size,
    sha256: input.sha256 ?? '',
    r2_key: input.r2Key,
    source: 'upload',
    source_quality: 'original',
    fee: null,
    provider_meta: '{}',
    gain_db: input.gainDb,
    peak: input.peak,
    loudness_source: input.loudnessSource ?? '',
    program_id: '',
    description: '',
    created_at: now,
    updated_at: now,
    album_artist: input.albumArtist ?? '',
    genre: input.genre ?? '',
    year: input.year ?? null,
    disc_no: input.discNo ?? null,
    track_no: input.trackNo ?? null,
    composer: input.composer ?? '',
    rating: input.rating ?? null,
    metadata_scanned_at: null,
    metadata_scan_error: '',
  }
  const searchIndex = buildTrackSearchIndex(input.title, input.artists, input.album)
  const statement = db.prepare(
    `INSERT INTO music_track (${TRACK_COLUMNS}, search_pinyin, search_initials)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15, ?16, ?17, ?18, ?19, ?20, ?21, ?22, ?23, ?24, ?25, ?26, ?27, ?28, ?29, NULL, '', ?30, ?31, ?32, ?33, ?34, ?35, ?36, ?37)
     ON CONFLICT(user_id, id) DO UPDATE SET
       kind = excluded.kind, title = excluded.title, artists = excluded.artists, album = excluded.album,
       album_id = excluded.album_id, cover_url = excluded.cover_url, cover_key = excluded.cover_key,
       duration_ms = excluded.duration_ms, format = excluded.format, bitrate = excluded.bitrate,
       size = excluded.size, sha256 = excluded.sha256, r2_key = excluded.r2_key, source = excluded.source,
       source_quality = excluded.source_quality, gain_db = excluded.gain_db, peak = excluded.peak,
       loudness_source = excluded.loudness_source, album_artist = excluded.album_artist,
       genre = excluded.genre, year = excluded.year, disc_no = excluded.disc_no,
       track_no = excluded.track_no, composer = excluded.composer, rating = excluded.rating,
       search_pinyin = excluded.search_pinyin, search_initials = excluded.search_initials,
       updated_at = excluded.updated_at, deleted_at = NULL`,
  ).bind(
    row.user_id,
    row.id,
    row.provider,
    row.provider_id,
    row.kind,
    row.title,
    row.artists,
    row.album,
    row.album_id,
    row.cover_url,
    row.cover_key,
    row.duration_ms,
    row.format,
    row.bitrate,
    row.size,
    row.sha256,
    row.r2_key,
    row.source,
    row.source_quality,
    row.fee,
    row.provider_meta,
    row.gain_db,
    row.peak,
    row.loudness_source,
    row.program_id,
    row.description,
    row.created_at,
    row.updated_at,
    row.album_artist ?? '',
    row.genre ?? '',
    row.year ?? null,
    row.disc_no ?? null,
    row.track_no ?? null,
    row.composer ?? '',
    row.rating ?? null,
    searchIndex.pinyin,
    searchIndex.initials,
  )
  return { row, statement }
}

/** Object-ledger upsert matching `objects-repo.registerObject`, for use inside `db.batch`. */
export function objectLedgerStatement(
  db: D1Database,
  userId: string,
  input: ObjectLedgerRowInput,
): D1PreparedStatement {
  return db.prepare(
    `INSERT INTO music_object (user_id, r2_key, track_id, format, quality, size, sha256, created_at)
     VALUES (?1, ?2, ?3, ?4, 'original', ?5, '', ?6)
     ON CONFLICT(user_id, r2_key) DO UPDATE SET
       track_id = excluded.track_id,
       format = excluded.format,
       quality = excluded.quality,
       size = excluded.size`,
  ).bind(userId, input.r2Key, input.trackId, input.format, input.size, input.now ?? Date.now())
}
