/**
 * Chunked uploads into the music library.
 *
 * A 300 MB file cannot cross a Worker request in one body, so the browser sends 8 MiB parts into an
 * R2 multipart upload. This module owns the task row that survives between those requests: the R2
 * upload id, the parts already accepted, and the metadata the browser reported. It is also the only
 * place that finishes a task, which is where the object becomes a `music_track` plus its ledger row.
 * Accepted parts live one row each in `music_upload_part`, so two part writes merge in SQLite instead
 * of rewriting a shared JSON list; rows written before that table existed are backfilled on first read.
 *
 * Completion is the trust boundary. The declared extension chose the multipart key at init, but the
 * bytes decide the recorded format: the first four kilobytes are sniffed from R2, and a container
 * that does not match its declared family aborts the whole upload. Completion claims a `completing`
 * lease before merging and commits the track, ledger row and `completed` status in one batch; only a
 * failure still holding that lease discards the merged object.
 */
import {
  MUSIC_LIMITS,
  MUSIC_MIME_BY_FORMAT,
  isMusicFormat,
  type MusicFormat,
} from '@shared/music/constants'
import type { MusicUploadPartResult, MusicUploadInit } from '@shared/music/api'
import type { MusicTrack, MusicUpload, MusicUploadStatus } from '@shared/music/model'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { sha256Hex } from '../lib/encoding'
import { newId } from '../lib/id'
import {
  declaredUploadFormat,
  formatCompatibleWithContainer,
  inspectMusicCover,
  MUSIC_MAGIC_HEADER_BYTES,
  parseStoredUploadMetadata,
  sanitizeMusicFilename,
  sanitizeUploadMetadata,
  sniffMusicFormat,
  titleFromFilename,
  type MusicUploadMetadata,
} from './metadata'
import {
  MUSIC_AUDIO_CACHE_CONTROL,
  MUSIC_COVER_CACHE_CONTROL,
  discardMusicObjects,
  headMusicObject,
  musicCoverContentKeyFor,
  musicCoverThumbKey,
  musicObjectKeyFor,
  putMusicObject,
  readMusicObjectRange,
  requireMusicBucket,
  withMusicQuotaLease,
  type MusicObjectStream,
} from './storage'
import { MusicStore } from './store'
import { toTrack } from './store-shared'
import {
  claimCompletionUploadStatement,
  markAbortedUploadStatement,
  markCompletedUploadStatement,
  markFailedUploadStatement,
  partsCleanupStatement,
  uploadCompletionBatch,
} from './upload-statements'
import { logger } from '../lib/logger'

const MAX_UPLOAD_PARTS = 10_000
const UPLOAD_LIST_LIMIT = MUSIC_LIMITS.taskListMax

const UPLOAD_COLUMNS = `user_id, id, filename, mime, size, format, sha256, client_token, status, r2_key, track_id,
  cover_key, metadata_json, upload_id, parts_json, error, created_at, updated_at`

interface UploadRow {
  user_id: string
  id: string
  filename: string
  mime: string
  size: number
  format: string
  sha256: string
  client_token: string
  status: string
  r2_key: string | null
  track_id: string | null
  cover_key: string | null
  metadata_json: string
  upload_id: string | null
  parts_json: string
  error: string
  created_at: number
  updated_at: number
}

export interface MusicUploadPart {
  partNumber: number
  etag: string
  size: number
}

export interface MusicUploadSnapshot {
  upload: MusicUpload
  r2UploadId: string | null
  metadata: MusicUploadMetadata
  parts: MusicUploadPart[]
}

export interface MusicUploadInitInput {
  filename: unknown
  mime: unknown
  size: unknown
  format: unknown
  metadata: unknown
  sha256?: unknown
  clientToken?: unknown
}

export interface MusicUploadCompletion {
  track: MusicTrack
  upload: MusicUpload
}

/** How many parts a declared size needs; small files are one part. */
export function musicPartCount(size: number, partSize = MUSIC_LIMITS.uploadPartBytes): number {
  if (!Number.isSafeInteger(size) || size <= 0) return 0
  return Math.ceil(size / partSize)
}

/** The exact byte length part `partNumber` must carry; `null` when the number is outside the file. */
export function musicPartLength(
  size: number,
  partNumber: number,
  partSize = MUSIC_LIMITS.uploadPartBytes,
): number | null {
  const count = musicPartCount(size, partSize)
  if (!Number.isSafeInteger(partNumber) || partNumber < 1 || partNumber > count) return null
  const start = (partNumber - 1) * partSize
  return Math.min(partSize, size - start)
}

/** The upload task row, scoped to the account that owns it. */
export class MusicUploadStore {
  constructor(
    private readonly db: D1Database,
    readonly userId: string,
  ) {}

  async get(id: string): Promise<MusicUploadSnapshot | null> {
    const row = await this.db.prepare(
      `SELECT ${UPLOAD_COLUMNS} FROM music_upload WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, id).first<UploadRow>()
    if (!row) return null
    return this.snapshotFromRow(row)
  }

  private async readParts(row: UploadRow): Promise<MusicUploadPart[]> {
    const { results } = await this.db.prepare(
      `SELECT part_number, etag, size FROM music_upload_part
        WHERE user_id = ?1 AND upload_id = ?2 ORDER BY part_number`,
    ).bind(this.userId, row.id).all<{ part_number: number; etag: string; size: number }>()
    if (results.length > 0) {
      return results.map((part) => ({ partNumber: part.part_number, etag: part.etag, size: part.size }))
    }
    const legacy = parseParts(row.parts_json)
    if (legacy.length > 0 && row.status === 'uploading') {
      const now = Date.now()
      await this.db.batch(legacy.map((part) => this.db.prepare(
        `INSERT OR IGNORE INTO music_upload_part (user_id, upload_id, part_number, etag, size, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      ).bind(this.userId, row.id, part.partNumber, part.etag, part.size, now)))
    }
    return legacy
  }

  async listPage(page = 1, limit: number = UPLOAD_LIST_LIMIT): Promise<{ items: MusicUpload[]; total: number; hasMore: boolean }> {
    const capped = Math.max(1, Math.min(UPLOAD_LIST_LIMIT, Math.trunc(limit)))
    const offset = (Math.max(1, Math.trunc(page)) - 1) * capped
    const totalRow = await this.db.prepare(
      `SELECT COUNT(*) AS count FROM music_upload WHERE user_id = ?1`,
    ).bind(this.userId).first<{ count: number }>()
    const total = totalRow?.count ?? 0
    const { results } = await this.db.prepare(
      `SELECT ${UPLOAD_COLUMNS} FROM music_upload
        WHERE user_id = ?1 ORDER BY created_at DESC, id DESC LIMIT ?2 OFFSET ?3`,
    ).bind(this.userId, capped, offset).all<UploadRow>()
    const items = results.map(toUpload)
    return { items, total, hasMore: offset + items.length < total }
  }

  async getByClientToken(clientToken: string): Promise<MusicUploadSnapshot | null> {
    if (!clientToken) return null
    const row = await this.db.prepare(
      `SELECT ${UPLOAD_COLUMNS} FROM music_upload WHERE user_id = ?1 AND client_token = ?2`,
    ).bind(this.userId, clientToken).first<UploadRow>()
    if (!row) return null
    return this.snapshotFromRow(row)
  }

  async findActiveByName(filename: string): Promise<string | null> {
    const row = await this.db.prepare(
      `SELECT id FROM music_upload
        WHERE user_id = ?1 AND status = 'uploading' AND lower(filename) = lower(?2)
        ORDER BY created_at DESC LIMIT 1`,
    ).bind(this.userId, filename).first<{ id: string }>()
    return row?.id ?? null
  }

  private async snapshotFromRow(row: UploadRow): Promise<MusicUploadSnapshot> {
    return {
      upload: toUpload(row),
      r2UploadId: row.upload_id || null,
      metadata: parseStoredUploadMetadata(row.metadata_json, titleFromFilename(row.filename)),
      parts: await this.readParts(row),
    }
  }

  async insert(input: {
    id: string
    filename: string
    mime: string
    size: number
    format: MusicFormat
    sha256?: string
    clientToken?: string
    r2Key: string
    r2UploadId: string
    metadata: MusicUploadMetadata
  }): Promise<boolean> {
    const now = Date.now()
    // Reservation and the active-upload ceiling are one statement: two concurrent starts cannot both
    // observe three free slots and insert a fourth row.
    try {
      const result = await this.db.prepare(
        `INSERT INTO music_upload
           (user_id, id, filename, mime, size, format, sha256, client_token, status, r2_key, upload_id,
            metadata_json, parts_json, created_at, updated_at)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'uploading', ?9, ?10, ?11, '[]', ?12, ?12
          WHERE (SELECT COUNT(*) FROM music_upload WHERE user_id = ?1 AND status = 'uploading') < ?13
            AND (SELECT COALESCE(SUM(size), 0) FROM music_object WHERE user_id = ?1) + ?5
                + (SELECT COALESCE(SUM(size), 0) FROM music_upload WHERE user_id = ?1 AND status = 'uploading') <= ?14`,
      ).bind(
        this.userId,
        input.id,
        input.filename,
        input.mime,
        input.size,
        input.format,
        input.sha256 ?? '',
        input.clientToken ?? '',
        input.r2Key,
        input.r2UploadId,
        JSON.stringify(input.metadata),
        now,
        MUSIC_LIMITS.maxActiveUploads,
        MUSIC_LIMITS.quotaBytes,
      ).run()
      return (result.meta.changes ?? 0) > 0
    } catch (error) {
      // A concurrent init with the same client token loses the unique-index race; treat it as the
      // idempotent duplicate handled by the caller.
      if (input.clientToken && error instanceof Error && /unique/i.test(error.message)) return false
      throw error
    }
  }

  async activeSummary(): Promise<{ count: number; reservedBytes: number }> {
    const row = await this.db.prepare(
      `SELECT COUNT(*) AS count, COALESCE(SUM(size), 0) AS reserved_bytes
         FROM music_upload WHERE user_id = ?1 AND status = 'uploading'`,
    ).bind(this.userId).first<{ count: number; reserved_bytes: number }>()
    return { count: row?.count ?? 0, reservedBytes: row?.reserved_bytes ?? 0 }
  }

  /** Attach the R2 multipart id to a reservation; false means the row stopped being a reservation. */
  async setUploadId(id: string, uploadId: string): Promise<boolean> {
    const result = await this.db.prepare(
      `UPDATE music_upload SET upload_id = ?3, updated_at = ?4
        WHERE user_id = ?1 AND id = ?2 AND status = 'uploading' AND upload_id = ''`,
    ).bind(this.userId, id, uploadId, Date.now()).run()
    return (result.meta.changes ?? 0) > 0
  }

  /**
   * Record one accepted part without touching the others; false means the task stopped accepting
   * parts meanwhile. The existence check and the upsert are one statement, so concurrent PUTs for
   * different parts each insert their own row instead of overwriting a shared list.
   */
  async addPart(id: string, part: MusicUploadPart): Promise<boolean> {
    const now = Date.now()
    const result = await this.db.prepare(
      `INSERT INTO music_upload_part (user_id, upload_id, part_number, etag, size, created_at)
       SELECT ?1, ?2, ?3, ?4, ?5, ?6
        WHERE EXISTS (SELECT 1 FROM music_upload WHERE user_id = ?1 AND id = ?2 AND status = 'uploading')
       ON CONFLICT(user_id, upload_id, part_number)
       DO UPDATE SET etag = excluded.etag, size = excluded.size, created_at = excluded.created_at`,
    ).bind(this.userId, id, part.partNumber, part.etag, part.size, now).run()
    if ((result.meta.changes ?? 0) === 0) return false
    await this.db.prepare(
      `UPDATE music_upload SET updated_at = ?3 WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, id, now).run()
    return true
  }

  async setCoverKey(id: string, coverKey: string): Promise<boolean> {
    const result = await this.db.prepare(
      `UPDATE music_upload SET cover_key = ?3, updated_at = ?4
        WHERE user_id = ?1 AND id = ?2 AND status = 'uploading'`,
    ).bind(this.userId, id, coverKey, Date.now()).run()
    return (result.meta.changes ?? 0) > 0
  }

  async markCompleted(
    id: string,
    input: { trackId: string; format: MusicFormat; size: number },
  ): Promise<void> {
    const results = await this.db.batch([
      markCompletedUploadStatement(this.db, this.userId, id, input),
      partsCleanupStatement(this.db, this.userId, id),
    ])
    if ((results[0]?.meta.changes ?? 0) !== 1) {
      throw new Error('music_upload_complete_claim_lost')
    }
  }

  async markFailed(id: string, error: string): Promise<boolean> {
    const results = await this.db.batch([
      markFailedUploadStatement(this.db, this.userId, id, error),
      partsCleanupStatement(this.db, this.userId, id),
    ])
    return (results[0]?.meta.changes ?? 0) === 1
  }

  /**
   * Take the one completion slot for an upload by moving it from `uploading` to `completing` and
   * clearing `upload_id` in the same UPDATE. Until the final batch commits, parts, cover writes and
   * aborts all refuse to touch a row in `completing`.
   */
  async claimCompletion(id: string): Promise<boolean> {
    const result = await claimCompletionUploadStatement(this.db, this.userId, id).run()
    return (result.meta.changes ?? 0) === 1
  }

  /** Atomically move `uploading` to `aborted`; false means another transition won the row. */
  async markAborted(id: string): Promise<boolean> {
    const result = await markAbortedUploadStatement(this.db, this.userId, id).run()
    if ((result.meta.changes ?? 0) !== 1) return false
    await partsCleanupStatement(this.db, this.userId, id).run()
    return true
  }
}

/** Create the R2 multipart upload and the task row that lets later requests resume it. */
export async function startMusicUpload(
  env: Env,
  userId: string,
  input: MusicUploadInitInput,
): Promise<MusicUploadInit> {
  const bucket = requireMusicBucket(env)
  const rawName = typeof input.filename === 'string' ? input.filename.trim() : ''
  if (!rawName) throw invalidUpload('A filename is required')
  const filename = sanitizeMusicFilename(rawName)
  const format = declaredUploadFormat(filename, input.format)
  if (!format) {
    throw new ApiError(
      415,
      'music_upload_invalid',
      'The file type is not a supported audio or video format',
    )
  }
  if (!Number.isSafeInteger(input.size) || (input.size as number) <= 0) {
    throw invalidUpload('The upload size is invalid')
  }
  const size = input.size as number
  if (size > MUSIC_LIMITS.uploadMaxBytes) {
    throw ApiError.tooLarge(`The file exceeds the ${MUSIC_LIMITS.uploadMaxBytes / (1024 * 1024)} MB limit`)
  }
  const sha256 = typeof input.sha256 === 'string' ? input.sha256.trim().toLowerCase() : ''
  if (sha256 && !/^[0-9a-f]{64}$/.test(sha256)) throw invalidUpload('The file checksum is invalid')
  const clientToken = typeof input.clientToken === 'string' ? input.clientToken.trim().slice(0, 120) : ''

  const musicStore = new MusicStore(env.DB, userId)
  const uploads = new MusicUploadStore(env.DB, userId)
  const metadata = sanitizeUploadMetadata(input.metadata, titleFromFilename(filename))

  if (clientToken) {
    const existing = await uploads.getByClientToken(clientToken)
    if (existing) {
      const partSize = existing.upload.size <= MUSIC_LIMITS.uploadSinglePartBytes
        ? existing.upload.size
        : MUSIC_LIMITS.uploadPartBytes
      return { uploadId: existing.upload.id, partSize, uploadedParts: existing.parts.map((part) => part.partNumber) }
    }
  }
  if (await uploads.findActiveByName(filename)) {
    throw new ApiError(409, 'music_upload_name_conflict', `An upload named ${filename} is already in progress`)
  }

  const id = newId()
  const r2Key = musicObjectKeyFor({ format, userId, trackId: id, quality: 'original' })
  // Reserve the slot before R2 is touched; the conditional insert is the concurrency guard.
  if (!(await uploads.insert({
    id,
    filename,
    mime: MUSIC_MIME_BY_FORMAT[format],
    size,
    format,
    sha256,
    clientToken,
    r2Key,
    r2UploadId: '',
    metadata,
  }))) {
    if (clientToken) {
      const raced = await uploads.getByClientToken(clientToken)
      if (raced) {
        const partSize = raced.upload.size <= MUSIC_LIMITS.uploadSinglePartBytes
          ? raced.upload.size
          : MUSIC_LIMITS.uploadPartBytes
        return { uploadId: raced.upload.id, partSize, uploadedParts: raced.parts.map((part) => part.partNumber) }
      }
    }
    const [usage, active] = await Promise.all([musicStore.quotaUsage(), uploads.activeSummary()])
    if (usage.bytes + active.reservedBytes + size > MUSIC_LIMITS.quotaBytes) {
      throw new ApiError(413, 'music_quota_exceeded', 'The account music storage quota would be exceeded')
    }
    throw new ApiError(
      409,
      'music_upload_busy',
      `Finish or cancel an active upload first; at most ${MUSIC_LIMITS.maxActiveUploads} may run at once`,
    )
  }

  let multipart: R2MultipartUpload
  try {
    multipart = await bucket.createMultipartUpload(r2Key, {
      httpMetadata: {
        contentType: MUSIC_MIME_BY_FORMAT[format],
        cacheControl: MUSIC_AUDIO_CACHE_CONTROL,
      },
      customMetadata: { userId, trackId: id, kind: 'track' },
    })
  } catch (error) {
    logger.warn('music/upload-store', '[inkstone] Music multipart upload could not be created:', error)
    await uploads.markAborted(id).catch((releaseError: unknown) => {
      logger.warn('music/upload-store', '[inkstone] Reserved music upload could not be released:', releaseError)
    })
    throw new ApiError(502, 'music_storage_unavailable', 'The upload could not be started')
  }

  try {
    if (!(await uploads.setUploadId(id, multipart.uploadId))) {
      await abortMultipart(env, r2Key, multipart.uploadId)
      await uploads.markAborted(id)
      throw uploadClosed()
    }
  } catch (error) {
    await abortMultipart(env, r2Key, multipart.uploadId)
    throw error
  }

  const partSize = size <= MUSIC_LIMITS.uploadSinglePartBytes ? size : MUSIC_LIMITS.uploadPartBytes
  return { uploadId: id, partSize, uploadedParts: [] }
}

/** Store one part after checking it is the exact length the declared file size implies. */
export async function uploadMusicPart(
  env: Env,
  userId: string,
  id: string,
  partNumber: number,
  bytes: Uint8Array,
): Promise<MusicUploadPartResult> {
  const bucket = requireMusicBucket(env)
  const uploads = new MusicUploadStore(env.DB, userId)
  const snapshot = await uploads.get(id)
  if (!snapshot) throw uploadNotFound()
  if (snapshot.upload.status !== 'uploading') throw uploadClosed()
  const r2Key = snapshot.upload.r2Key
  const r2UploadId = snapshot.r2UploadId
  if (!r2Key || !r2UploadId) throw uploadClosed()

  const partSize = snapshot.upload.size <= MUSIC_LIMITS.uploadSinglePartBytes
    ? snapshot.upload.size
    : MUSIC_LIMITS.uploadPartBytes
  const expected = musicPartLength(snapshot.upload.size, partNumber, partSize)
  if (expected === null) throw invalidUpload(`Part ${partNumber} is outside this upload`)
  if (bytes.byteLength !== expected) {
    throw invalidUpload(`Part ${partNumber} must be exactly ${expected} bytes`)
  }

  let uploaded: R2UploadedPart
  try {
    uploaded = await bucket.resumeMultipartUpload(r2Key, r2UploadId).uploadPart(partNumber, bytes)
  } catch (error) {
    logger.warn('music/upload-store', '[inkstone] Music upload part could not be stored:', error)
    throw new ApiError(502, 'music_storage_unavailable', 'The upload part could not be stored')
  }

  if (!(await uploads.addPart(id, {
    partNumber: uploaded.partNumber,
    etag: uploaded.etag,
    size: bytes.byteLength,
  }))) {
    throw uploadClosed()
  }
  return { partNumber: uploaded.partNumber, etag: uploaded.etag }
}

/**
 * Release a cover's bytes only when no track, playlist, download or upload task references it.
 *
 * Referenced covers also drop any stale cleanup-queue entry left from an earlier owner, so a queued
 * sweep cannot race a shared object. Callers run this after removing their own reference from the
 * row that held it (abort NULLs `cover_key`, setCoverKey replaces it, playlist updates clear it).
 */
export async function releaseUnreferencedCover(env: Env, musicStore: MusicStore, key: string): Promise<void> {
  if (await musicStore.objectReferenceCount(key) > 0) {
    await musicStore.dropCleanup(key)
    return
  }
  if (await discardMusicObjects(env, musicStore, [key])) {
    await musicStore.unregisterObject(key)
    await musicStore.dropCleanup(key)
  }
}

/** Store the extracted cover under its own immutable key and remember it on the task row. */
const MUSIC_COVER_THUMB_MAX_BYTES = 512 * 1024

export async function storeMusicCoverThumb(
  env: Env,
  userId: string,
  id: string,
  bytes: Uint8Array,
  reportedMime: string,
): Promise<{ key: string }> {
  const uploads = new MusicUploadStore(env.DB, userId)
  const snapshot = await uploads.get(id)
  if (!snapshot) throw uploadNotFound()
  if (snapshot.upload.status !== 'uploading') throw uploadClosed()
  const coverKey = snapshot.upload.coverKey
  if (!coverKey) throw ApiError.conflict('Upload the main cover before its thumbnail')
  if (bytes.byteLength === 0) throw invalidUpload('The cover thumbnail is empty')
  if (bytes.byteLength > MUSIC_COVER_THUMB_MAX_BYTES) {
    throw ApiError.tooLarge(`The cover thumbnail exceeds ${MUSIC_COVER_THUMB_MAX_BYTES / 1024} KB`)
  }
  const image = inspectMusicCover(bytes, reportedMime)
  const key = musicCoverThumbKey(coverKey)
  await putMusicObject(env, key, bytes, {
    contentType: image.mime,
    cacheControl: MUSIC_COVER_CACHE_CONTROL,
    userId,
    trackId: id,
    kind: 'cover',
  })
  return { key }
}

export async function storeMusicCover(
  env: Env,
  userId: string,
  id: string,
  bytes: Uint8Array,
  reportedMime: string,
): Promise<{ key: string }> {
  const musicStore = new MusicStore(env.DB, userId)
  const uploads = new MusicUploadStore(env.DB, userId)
  const snapshot = await uploads.get(id)
  if (!snapshot) throw uploadNotFound()
  if (snapshot.upload.status !== 'uploading') throw uploadClosed()
  if (bytes.byteLength === 0) throw invalidUpload('The cover is empty')
  if (bytes.byteLength > MUSIC_LIMITS.coverMaxBytes) {
    throw ApiError.tooLarge(`The cover exceeds the ${MUSIC_LIMITS.coverMaxBytes / (1024 * 1024)} MB limit`)
  }

  const cover = inspectMusicCover(bytes, reportedMime)
  const sha256 = await sha256Hex(bytes)
  const key = musicCoverContentKeyFor({ userId, sha256, extension: cover.extension })
  const existing = await musicStore.getObject(key)
  // A ledger hit can still lack its R2 bytes if a race already removed them; head-check only on a hit
  // and re-upload when missing, while skipping the write for the common deduplicated case.
  const reusable = existing !== null && (await headMusicObject(env, key)) !== null
  if (!reusable) {
    await putMusicObject(env, key, bytes, {
      contentType: cover.mime,
      cacheControl: MUSIC_COVER_CACHE_CONTROL,
      userId,
      trackId: id,
      kind: 'cover',
    })
    // Covers occupy R2 bytes like audio; without a ledger row the quota would silently exclude them.
    await musicStore.registerObject({
      r2Key: key,
      trackId: id,
      format: 'cover',
      quality: 'original',
      size: bytes.byteLength,
    })
  }
  // Reusing or restoring a cover cancels any deletion queued before its new reference existed.
  await musicStore.dropCleanup(key)

  if (!(await uploads.setCoverKey(id, key))) {
    await releaseUnreferencedCover(env, musicStore, key)
    throw uploadClosed()
  }
  const previous = snapshot.upload.coverKey
  if (previous && previous !== key) {
    await releaseUnreferencedCover(env, musicStore, previous)
  }
  return { key }
}

/**
 * Merge the parts, verify the bytes, then publish the track and its ledger row.
 *
 * The quota lease is taken before the merge. `claimCompletion` moves the task to `completing`, after
 * which parts, cover writes and aborts are refused. The track, object ledger and `completed` row then
 * commit in one `db.batch`; only a failure still owned by that lease discards the merged R2 object.
 */
export async function completeMusicUpload(
  env: Env,
  userId: string,
  id: string,
): Promise<MusicUploadCompletion> {
  const musicStore = new MusicStore(env.DB, userId)
  const uploads = new MusicUploadStore(env.DB, userId)
  const snapshot = await uploads.get(id)
  if (!snapshot) throw uploadNotFound()

  if (snapshot.upload.status === 'completed') {
    const track = snapshot.upload.trackId ? await musicStore.getTrack(snapshot.upload.trackId) : null
    if (track) return { track, upload: snapshot.upload }
    throw uploadClosed()
  }
  if (snapshot.upload.status !== 'uploading') throw uploadClosed()

  const r2Key = snapshot.upload.r2Key
  const r2UploadId = snapshot.r2UploadId
  if (!r2Key || !r2UploadId) throw uploadClosed()

  const expectedParts = musicPartCount(
    snapshot.upload.size,
    snapshot.upload.size <= MUSIC_LIMITS.uploadSinglePartBytes ? snapshot.upload.size : MUSIC_LIMITS.uploadPartBytes,
  )
  const parts = snapshot.parts.toSorted((left, right) => left.partNumber - right.partNumber)
  if (parts.length !== expectedParts || parts.some((part, index) => part.partNumber !== index + 1)) {
    throw invalidUpload('The upload is missing one or more parts')
  }
  return withMusicQuotaLease(env, musicStore, snapshot.upload.size, async () => {
    if (!(await uploads.claimCompletion(id))) {
      const latest = await uploads.get(id)
      if (latest?.upload.status === 'completed') {
        const track = latest.upload.trackId ? await musicStore.getTrack(latest.upload.trackId) : null
        if (track) return { track, upload: latest.upload }
      }
      throw new ApiError(409, 'music_upload_invalid', 'The upload is already being completed or is no longer active.')
    }
    const bucket = requireMusicBucket(env)
    try {
      await bucket.resumeMultipartUpload(r2Key, r2UploadId).complete(
        parts.map((part) => ({ partNumber: part.partNumber, etag: part.etag })),
      )
    } catch (error) {
      logger.warn('music/upload-store', '[inkstone] Music multipart upload could not be completed:', error)
      await abortMultipart(env, r2Key, r2UploadId)
      await uploads.markFailed(id, 'The upload could not be completed')
      throw new ApiError(502, 'music_storage_unavailable', 'The upload could not be completed')
    }

    let published: MusicTrack | null = null
    try {
      const head = await headMusicObject(env, r2Key)
      if (!head) throw invalidUpload('The completed object is missing')
      if (head.size !== snapshot.upload.size) {
        throw invalidUpload('The uploaded size does not match the declared size')
      }

      const declared = isMusicFormat(snapshot.upload.format) ? snapshot.upload.format : null
      if (!declared) throw invalidUpload('The upload format is unknown')
      const header = await readHeaderBytes(env, r2Key, Math.min(MUSIC_MAGIC_HEADER_BYTES, head.size))
      const format = sniffMusicFormat(header, declared)
      if (!format) {
        throw new ApiError(415, 'music_upload_invalid', 'The file is not a supported audio or video container')
      }
      if (!formatCompatibleWithContainer(declared, format)) {
        throw new ApiError(415, 'music_upload_invalid', 'The file content does not match its extension')
      }

      const now = Date.now()
      const batch = uploadCompletionBatch(env.DB, userId, id, snapshot.metadata, {
        format,
        size: head.size,
        r2Key,
        coverKey: snapshot.upload.coverKey,
        sha256: snapshot.upload.sha256 ?? '',
        now,
      })
      const results = await env.DB.batch(batch.statements)
      if ((results[batch.markCompletedIndex]?.meta.changes ?? 0) !== 1) {
        throw new Error('music_upload_complete_claim_lost')
      }

      if (snapshot.metadata.lyrics) {
        // Lyrics stay best-effort after commit so their cache writer remains compatible with other
        // lyric flows; a cache miss never invalidates an already committed upload.
        await musicStore.saveLyric({
          trackKey: `upload:${snapshot.upload.id}`,
          source: 'embedded',
          lrc: snapshot.metadata.lyrics,
          tlyric: snapshot.metadata.tlyric ?? '',
          yrc: '',
        }).catch((error: unknown) => {
          logger.warn('music/upload-store', '[inkstone] Embedded music lyrics could not be cached:', error)
        })
      }
      published = toTrack(batch.row)
    } catch (error) {
      // Only a row this request moved into `failed` (or a pre-existing aborted row from an external
      // transition) may be cleaned up. A `completed` row is kept with its track and R2 bytes.
      const markedFailed = await uploads.markFailed(id, failureMessage(error))
      const current = markedFailed ? null : await uploads.get(id).catch((readError: unknown) => {
        logger.warn('music/upload-store', '[inkstone] Music upload status could not be read after failure:', readError)
        return null
      })
      const effectiveStatus = markedFailed ? 'failed' : current?.upload.status
      if (effectiveStatus === 'completed') {
        const committedTrack = await musicStore.getTrack(snapshot.upload.id)
        if (committedTrack && current) return { track: committedTrack, upload: current.upload }
      } else if (effectiveStatus === 'failed' || effectiveStatus === 'aborted') {
        if (await musicStore.getTrack(snapshot.upload.id)) {
          await musicStore.deleteTrack(snapshot.upload.id).catch((cleanupError: unknown) => {
            logger.warn('music/upload-store', '[inkstone] A failed music upload left its track row to be cleaned up:', cleanupError)
          })
        }
        await musicStore.unregisterObject(r2Key).catch((cleanupError: unknown) => {
          logger.warn('music/upload-store', '[inkstone] A failed music upload left its ledger row to be cleaned up:', cleanupError)
        })
        await discardMusicObjects(env, musicStore, [r2Key])
      }
      if (error instanceof ApiError) throw error
      logger.warn('music/upload-store', '[inkstone] Music upload completion failed:', error)
      throw new ApiError(500, 'internal', 'The upload could not be completed')
    }

    if (!published) throw new ApiError(500, 'internal', 'The upload could not be completed')
    try {
      const saved = await uploads.get(id)
      if (saved?.upload.status === 'completed') return { track: published, upload: saved.upload }
    } catch (error) {
      // The batch already committed the track and `completed` row; a read-back outage must not undo them.
      logger.warn('music/upload-store', '[inkstone] Music upload committed; returning committed result after read-back failed:', error)
    }
    return {
      track: published,
      upload: {
        ...snapshot.upload,
        status: 'completed',
        trackId: published.id,
        coverKey: null,
        format: published.format,
        size: published.size ?? snapshot.upload.size,
        error: '',
      },
    }
  })
}

/** Claim the row as `aborted` first, then abort the multipart session and release the cover. */
export async function abortMusicUpload(env: Env, userId: string, id: string): Promise<void> {
  const musicStore = new MusicStore(env.DB, userId)
  const uploads = new MusicUploadStore(env.DB, userId)
  const snapshot = await uploads.get(id)
  if (!snapshot) throw uploadNotFound()
  if (snapshot.upload.status === 'aborted') return
  if (snapshot.upload.status !== 'uploading') throw uploadClosed()

  if (!(await uploads.markAborted(id))) {
    const latest = await uploads.get(id)
    if (latest?.upload.status === 'aborted') return
    throw uploadClosed()
  }

  if (snapshot.upload.r2Key && snapshot.r2UploadId) {
    await abortMultipart(env, snapshot.upload.r2Key, snapshot.r2UploadId)
  }
  if (snapshot.upload.coverKey) {
    await releaseUnreferencedCover(env, musicStore, snapshot.upload.coverKey)
  }
}

export async function readMusicUpload(
  env: Env,
  userId: string,
  id: string,
): Promise<MusicUploadSnapshot | null> {
  return new MusicUploadStore(env.DB, userId).get(id)
}

async function readHeaderBytes(env: Env, key: string, length: number): Promise<Uint8Array> {
  const object: MusicObjectStream | null = await readMusicObjectRange(env, key, 0, length)
  if (!object) return new Uint8Array()
  return new Uint8Array(await new Response(object.body as BodyInit).arrayBuffer())
}

async function abortMultipart(env: Env, key: string, uploadId: string): Promise<void> {
  try {
    await requireMusicBucket(env).resumeMultipartUpload(key, uploadId).abort()
  } catch (error) {
    // The multipart session may already have expired; the task row still records the failure.
    logger.warn('music/upload-store', '[inkstone] Music multipart upload could not be aborted:', error)
  }
}

function parseParts(raw: string): MusicUploadPart[] {
  let value: unknown
  try {
    value = JSON.parse(raw) as unknown
  } catch (error) {
    logger.warn('music/upload-store', '[inkstone] Music upload parts are not valid JSON:', error)
    return []
  }
  if (!Array.isArray(value)) return []
  const parts: MusicUploadPart[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const record = entry as { partNumber?: unknown; etag?: unknown; size?: unknown }
    if (!Number.isSafeInteger(record.partNumber)) continue
    const partNumber = record.partNumber as number
    if (partNumber < 1 || partNumber > MAX_UPLOAD_PARTS) continue
    if (typeof record.etag !== 'string' || !record.etag) continue
    if (!Number.isSafeInteger(record.size) || (record.size as number) < 0) continue
    parts.push({ partNumber, etag: record.etag, size: record.size as number })
  }
  return parts.sort((left, right) => left.partNumber - right.partNumber)
}

function toUpload(row: UploadRow): MusicUpload {
  return {
    id: row.id,
    filename: row.filename,
    mime: row.mime,
    size: row.size,
    format: row.format,
    sha256: row.sha256,
    status: row.status as MusicUploadStatus,
    r2Key: row.r2_key,
    trackId: row.track_id,
    coverKey: row.cover_key,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function failureMessage(error: unknown): string {
  return error instanceof ApiError ? error.message : 'The upload could not be completed'
}

function invalidUpload(message: string): ApiError {
  return new ApiError(400, 'music_upload_invalid', message)
}

function uploadNotFound(): ApiError {
  return ApiError.notFound('Upload not found')
}

function uploadClosed(): ApiError {
  return new ApiError(409, 'music_upload_invalid', 'The upload is no longer accepting changes')
}
