/** Persist upload cover originals and their derived thumbnails before a track is completed. */
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { sha256Hex } from '../lib/encoding'
import { inspectMusicCover } from './metadata'
import {
  MUSIC_COVER_CACHE_CONTROL,
  headMusicObject,
  musicCoverContentKeyFor,
  musicCoverThumbKey,
  putMusicObject,
} from './storage'
import { MusicStore } from './store'
import { releaseUnreferencedCover, MusicUploadStore } from './upload-store'

const MUSIC_COVER_THUMB_MAX_BYTES = 512 * 1024

function uploadNotFound(): ApiError {
  return ApiError.notFound('Upload not found')
}

function uploadClosed(): ApiError {
  return new ApiError(409, 'music_upload_invalid', 'The upload is no longer accepting changes')
}

/** Store the extracted cover under its own immutable key and remember it on the task row. */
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
  if (bytes.byteLength === 0) throw new ApiError(400, 'music_upload_invalid', 'The cover thumbnail is empty')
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
  if (bytes.byteLength === 0) throw new ApiError(400, 'music_upload_invalid', 'The cover is empty')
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
