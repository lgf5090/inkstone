/**
 * The upload surface for local music.
 *
 * Bodies here are the client's own bytes, never a path: the server names the R2 key from a fresh id.
 * Parts are capped while they stream in, so a client cannot make the isolate hold an arbitrary
 * request body; the service layer then checks the part number against the declared file size before
 * handing it to R2. All routes require a session, and a missing or foreign id is answered with 404.
 */
import { Hono } from 'hono'
import { MUSIC_LIMITS } from '@shared/music/constants'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { spendCrossIsolateBudget } from '../lib/cross-isolate-limiter'
import { isValidId } from '../lib/id'
import { createMinuteBudget } from '../lib/rate-limit'
import {
  assertDeclaredBodySize,
  readBytesWithinLimit,
  readJson,
} from '../lib/request'
import { requireAuth } from '../middleware/auth'
import {
  abortMusicUpload,
  completeMusicUpload,
  musicPartLength,
  readMusicUpload,
  startMusicUpload,
  uploadMusicPart,
  MusicUploadStore,
} from '../music/upload-store'
import { storeMusicCover, storeMusicCoverThumb } from '../music/upload-cover-store'
import { normalizeMusicLimit, normalizeMusicPage } from '../music/store'

const UPLOAD_INIT_LIMIT = 30
const UPLOAD_INIT_MESSAGE = 'Too many uploads started. Try again in a minute.'
const uploadInitBudget = createMinuteBudget(UPLOAD_INIT_LIMIT, UPLOAD_INIT_MESSAGE)

export const musicUploadRoutes = new Hono<AppBindings>()

musicUploadRoutes.use('*', requireAuth)

musicUploadRoutes.get('/', async (c) => {
  const uploads = new MusicUploadStore(c.env.DB, c.get('userId'))
  const page = normalizeMusicPage(c.req.query('page'))
  const limit = normalizeMusicLimit(c.req.query('limit'))
  return c.json(await uploads.listPage(page, limit))
})

musicUploadRoutes.get('/:id', async (c) => {
  const snapshot = await readMusicUpload(c.env, c.get('userId'), uploadId(c.req.param('id')))
  if (!snapshot) throw ApiError.notFound('Upload not found')
  return c.json({
    upload: snapshot.upload,
    uploadedParts: snapshot.parts.map((part) => part.partNumber),
  })
})

musicUploadRoutes.post('/', async (c) => {
  const userId = c.get('userId')
  uploadInitBudget(userId)
  await spendCrossIsolateBudget(c.env, `music:upload-init:${userId}`, UPLOAD_INIT_LIMIT, UPLOAD_INIT_MESSAGE)
  const body = await readJson<Record<string, unknown>>(c, MUSIC_LIMITS.uploadInitMaxBytes)
  const init = await startMusicUpload(c.env, userId, {
    filename: body.filename,
    mime: body.mime,
    size: body.size,
    format: body.format,
    metadata: body.metadata,
    sha256: body.sha256,
    clientToken: body.clientToken,
  })
  return c.json(init, 201)
})

musicUploadRoutes.put('/:id/parts/:n', async (c) => {
  const snapshot = await readMusicUpload(c.env, c.get('userId'), uploadId(c.req.param('id')))
  if (!snapshot) throw ApiError.notFound('Upload not found')
  if (snapshot.upload.status !== 'uploading') throw uploadClosed()
  const partNumber = partNumberParam(c.req.param('n'), snapshot.upload.size)

  // A small file is one part whose length is the file; a large one is capped at the fixed part size.
  const partLimit = snapshot.upload.size <= MUSIC_LIMITS.uploadSinglePartBytes
    ? snapshot.upload.size
    : MUSIC_LIMITS.uploadPartBytes
  assertDeclaredBodySize(c.req, partLimit)
  const bytes = await readBytesWithinLimit(c.req.raw.body, partLimit)
  const result = await uploadMusicPart(c.env, c.get('userId'), snapshot.upload.id, partNumber, bytes)
  return c.json(result)
})

musicUploadRoutes.put('/:id/cover', async (c) => {
  const id = uploadId(c.req.param('id'))
  const snapshot = await readMusicUpload(c.env, c.get('userId'), id)
  if (!snapshot) throw ApiError.notFound('Upload not found')
  if (snapshot.upload.status !== 'uploading') throw uploadClosed()

  assertDeclaredBodySize(c.req, MUSIC_LIMITS.coverMaxBytes)
  const bytes = await readBytesWithinLimit(c.req.raw.body, MUSIC_LIMITS.coverMaxBytes)
  const result = await storeMusicCover(
    c.env,
    c.get('userId'),
    id,
    bytes,
    c.req.header('content-type') ?? '',
  )
  return c.json(result)
})

musicUploadRoutes.put('/:id/cover/thumb', async (c) => {
  const id = uploadId(c.req.param('id'))
  const snapshot = await readMusicUpload(c.env, c.get('userId'), id)
  if (!snapshot) throw ApiError.notFound('Upload not found')
  if (snapshot.upload.status !== 'uploading') throw uploadClosed()

  const maxBytes = 512 * 1024
  assertDeclaredBodySize(c.req, maxBytes)
  const bytes = await readBytesWithinLimit(c.req.raw.body, maxBytes)
  const result = await storeMusicCoverThumb(
    c.env,
    c.get('userId'),
    id,
    bytes,
    c.req.header('content-type') ?? '',
  )
  return c.json(result)
})

musicUploadRoutes.post('/:id/complete', async (c) => {
  const result = await completeMusicUpload(c.env, c.get('userId'), uploadId(c.req.param('id')))
  return c.json(result)
})

musicUploadRoutes.delete('/:id', async (c) => {
  await abortMusicUpload(c.env, c.get('userId'), uploadId(c.req.param('id')))
  return c.json({ ok: true })
})

function uploadId(value: string | undefined): string {
  if (!value || !isValidId(value)) throw ApiError.notFound('Upload not found')
  return value
}

/** Validate the shape here so a malformed number is a 400 before any byte is read. */
function partNumberParam(value: string | undefined, size: number): number {
  if (!value || !/^\d{1,5}$/.test(value)) {
    throw new ApiError(400, 'music_upload_invalid', 'The part number is invalid')
  }
  const partNumber = Number(value)
  if (musicPartLength(size, partNumber) === null) {
    throw new ApiError(400, 'music_upload_invalid', `Part ${partNumber} is outside this upload`)
  }
  return partNumber
}

function uploadClosed(): ApiError {
  return new ApiError(409, 'music_upload_invalid', 'The upload is no longer accepting changes')
}
