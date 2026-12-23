import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  CreateCustomSpecSchema,
  UpdateCustomSpecSchema,
  CreateIdPhotoRecordSchema,
  RenameIdPhotoRecordSchema,
  MAX_RECORDS_PER_USER,
  QueryIdPhotoRecordsSchema,
  UpdateIdPhotoSettingsSchema,
} from '@shared/tools/id-photo/schemas'
import type { AppBindings, Env } from '../env'
import { findSpecById } from '@shared/tools/id-photo/specs'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { createMinuteBudget } from '../lib/rate-limit'
import {
  deleteIdPhotoFromR2,
  getIdPhotoContentType,
  readIdPhotoFromR2,
  uploadIdPhotoToR2,
} from '../tools/id-photo/r2'
import { IdPhotoStore, type StoredIdPhotoRecord } from '../tools/id-photo/store'
import type { IdPhotoRecord } from '@shared/tools/id-photo/types'

export const toolsIdPhotoRoutes = new Hono<AppBindings>()

toolsIdPhotoRoutes.use('*', requireAuth)

function getUserId(c: Context<AppBindings>): string {
  const user = c.get('user')
  const userId = user?.id || c.get('userId')
  if (!userId) {
    throw ApiError.unauthenticated()
  }
  return userId
}

function getStore(c: Context<AppBindings>): IdPhotoStore {
  return new IdPhotoStore(c.env.DB, getUserId(c))
}

const MAX_JSON_BODY_BYTES = 16 * 1024 * 1024
const MAX_BASE64_CHARS = 6_000_000
const BASE64_PATTERN = /^[A-Za-z0-9+/]*={0,2}$/

async function parseBody<T>(c: Context<AppBindings>, schema: z.ZodType<T>): Promise<T> {
  const declared = Number(c.req.header('content-length') ?? '0')
  if (Number.isFinite(declared) && declared > MAX_JSON_BODY_BYTES) {
    throw ApiError.tooLarge('Request body is too large')
  }
  let text: string
  try {
    text = await c.req.text()
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  if (text.length > MAX_JSON_BODY_BYTES) {
    throw ApiError.tooLarge('Request body is too large')
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  const result = schema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    const message = issue ? `${issue.path.join('.')}: ${issue.message}` : 'Validation failed'
    throw ApiError.badRequest(message)
  }
  return result.data
}

const recordsWriteBudget = createMinuteBudget(24, 'Too many archived photos in one minute, try again shortly')
const specsWriteBudget = createMinuteBudget(30, 'Too many specification changes in one minute, try again shortly')
const settingsWriteBudget = createMinuteBudget(30, 'Too many settings changes in one minute, try again shortly')

const ORPHAN_DRAIN_LIMIT = 8

async function deleteStorageObject(env: Env, key: string): Promise<boolean> {
  try {
    await deleteIdPhotoFromR2(env.FILES, key)
    return true
  } catch {
    // The caller keeps the key on the queue, so a refused delete is recorded rather than dropped.
    return false
  }
}

/**
 * A storage object is only really gone once R2 confirms it. The record row is dropped first, so a
 * key whose delete refused goes on the queue and the next archive read retries it instead of leaving
 * the bytes billed forever.
 */
async function deleteOrQueue(
  env: Env,
  store: IdPhotoStore,
  keys: readonly string[],
): Promise<{ cleaned: number; queued: number }> {
  const wanted = keys.filter((key) => key.length > 0)
  const failed: string[] = []
  for (const key of wanted) {
    if (!(await deleteStorageObject(env, key))) failed.push(key)
  }
  const queued = await store.queueOrphans(failed)
  return { cleaned: wanted.length - failed.length, queued }
}

async function drainOrphans(env: Env, store: IdPhotoStore): Promise<number> {
  const keys = await store.listOrphans(ORPHAN_DRAIN_LIMIT)
  if (keys.length === 0) return 0
  const cleared: string[] = []
  for (const key of keys) {
    if (await deleteStorageObject(env, key)) cleared.push(key)
  }
  await store.forgetOrphans(cleared)
  return cleared.length
}

/**
 * The declared fileType is a client claim, so the bytes decide what a stored portrait really is:
 * a mislabelled upload would otherwise be served back with a content type it does not match.
 */
function sniffImageFormat(bytes: Uint8Array): 'png' | 'jpg' | 'webp' | null {
  if (bytes.length > 12 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png'
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg'
  if (
    bytes.length > 15 &&
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) return 'webp'
  return null
}

function decodeBase64OrDataUrl(data: string): { bytes: Uint8Array; contentType?: string } {
  let raw = data
  let contentType: string | undefined
  const match = data.match(/^data:([^;]+);base64,(.*)$/s)
  if (match) {
    contentType = match[1]
    raw = match[2]
  }

  const trimmed = raw.trim()
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_BASE64_CHARS ||
    trimmed.length % 4 === 1 ||
    !BASE64_PATTERN.test(trimmed)
  ) {
    throw ApiError.badRequest('Invalid base64 payload')
  }

  try {
    const binary = atob(trimmed)
    const bytes = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i)
    }
    return { bytes, contentType }
  } catch {
    throw ApiError.badRequest('Invalid base64 payload')
  }
}

/** Internal storage keys stay on the server; clients see a public DTO with a print-sheet flag. */
function toPublicRecord(record: StoredIdPhotoRecord): IdPhotoRecord {
  return {
    id: record.id,
    userId: record.userId,
    title: record.title,
    specId: record.specId,
    specName: record.specName,
    widthPx: record.widthPx,
    heightPx: record.heightPx,
    widthMm: record.widthMm,
    heightMm: record.heightMm,
    dpi: record.dpi,
    bgColor: record.bgColor,
    optionsJson: record.optionsJson,
    hasPrintSheet: Boolean(record.printR2Key),
    fileType: record.fileType,
    fileSize: record.fileSize,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  }
}

function fileHeaders(
  c: Context<AppBindings>,
  name: string,
  fileType: string,
  object?: R2ObjectBody,
): Headers {
  const headers = new Headers()
  headers.set('Content-Type', getIdPhotoContentType(fileType))
  const download = Boolean(c.req.query('download'))
  headers.set('Cache-Control', download ? 'private, no-store' : 'private, max-age=300')
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Referrer-Policy', 'no-referrer')
  if (object) {
    const etag = object.httpEtag || (object.etag ? `"${object.etag}"` : '')
    if (etag) headers.set('ETag', etag)
    if (object.uploaded instanceof Date) headers.set('Last-Modified', object.uploaded.toUTCString())
    headers.set('Content-Length', String(object.size))
  }
  if (download) {
    headers.set('Content-Disposition', `attachment; filename="idphoto-${name}.${fileType}"`)
  }
  return headers
}

function ifNoneMatchMatches(header: string | undefined, etag: string): boolean {
  if (!header || !etag) return false
  return header.split(',').some((tag) => tag.trim() === etag || tag.trim() === '*')
}

toolsIdPhotoRoutes.get('/records', async (c) => {
  const store = getStore(c)
  const query = QueryIdPhotoRecordsSchema.safeParse(c.req.query())
  if (!query.success) {
    const issue = query.error.issues[0]
    const message = issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid query parameters'
    throw ApiError.badRequest(message)
  }

  const result = await store.listRecords(query.data)
  // Opening the archive is the cheapest moment to finish an interrupted delete.
  await drainOrphans(c.env, store)
  return c.json({
    ok: true,
    data: {
      records: result.records.map(toPublicRecord),
      total: result.total,
      nextCursor: result.nextCursor,
      orphansPending: await store.countOrphans(),
    },
  })
})

toolsIdPhotoRoutes.post('/records', async (c) => {
  const store = getStore(c)
  const userId = getUserId(c)

  recordsWriteBudget(userId)
  const body = await parseBody(c, CreateIdPhotoRecordSchema)
  if ((await store.countRecords()) >= MAX_RECORDS_PER_USER) {
    throw new ApiError(409, 'conflict', `The archive holds at most ${MAX_RECORDS_PER_USER} photos`)
  }

  const photo = decodeBase64OrDataUrl(body.fileData)
  const format = sniffImageFormat(photo.bytes)
  if (!format) {
    throw ApiError.badRequest('Only PNG, JPEG and WebP images can be archived')
  }

  const recordId = `idp_${crypto.randomUUID()}`
  const fileSize = photo.bytes.byteLength
  let r2Key = ''
  let printR2Key = ''

  try {
    r2Key = (await uploadIdPhotoToR2(c.env.FILES, userId, recordId, format, photo.bytes, false)).key

    if (body.printFileData) {
      const printPhoto = decodeBase64OrDataUrl(body.printFileData)
      if (sniffImageFormat(printPhoto.bytes) !== format) {
        throw ApiError.badRequest('The print sheet must use the same image format as the photo')
      }
      printR2Key = (
        await uploadIdPhotoToR2(c.env.FILES, userId, recordId, format, printPhoto.bytes, true)
      ).key
    }

    const record = await store.createRecord({
      id: recordId,
      title: body.title || `${body.specName || 'ID Photo'} - ${new Date().toISOString().slice(0, 10)}`,
      specId: body.specId,
      specName: body.specName,
      widthPx: body.widthPx,
      heightPx: body.heightPx,
      widthMm: body.widthMm,
      heightMm: body.heightMm,
      dpi: body.dpi,
      bgColor: body.bgColor,
      optionsJson: JSON.stringify(body.options),
      r2Key,
      printR2Key,
      fileType: format,
      fileSize,
    })

    return c.json({ ok: true, data: toPublicRecord(record) }, 201)
  } catch (error) {
    try {
      await deleteOrQueue(c.env, store, [r2Key, printR2Key])
    } catch (cleanupError) {
      console.error('[tools-id-photo] failed to clean up objects after archive failure', cleanupError)
    }
    throw error
  }
})

toolsIdPhotoRoutes.get('/records/:id', async (c) => {
  const store = getStore(c)
  const id = c.req.param('id')
  const record = await store.getRecord(id)
  if (!record) {
    throw ApiError.notFound('Record not found')
  }
  return c.json({ ok: true, data: toPublicRecord(record) })
})

toolsIdPhotoRoutes.delete('/records/:id', async (c) => {
  const store = getStore(c)
  const id = c.req.param('id')
  const keys = await store.deleteRecord(id)
  if (!keys) {
    throw ApiError.notFound('Record not found')
  }

  const outcome = await deleteOrQueue(c.env, store, [keys.r2Key, keys.printR2Key])
  if (outcome.queued > 0) {
    // A delete that just failed storage may succeed on an immediate retry; otherwise the queue stays.
    try {
      await drainOrphans(c.env, store)
    } catch (error) {
      console.error('[tools-id-photo] failed to drain orphan queue after delete', error)
    }
  }

  return c.json({
    ok: true,
    data: {
      deleted: true,
      storageCleaned: outcome.queued === 0,
      orphansQueued: outcome.queued,
    },
  })
})

toolsIdPhotoRoutes.patch('/records/:id', async (c) => {
  const store = getStore(c)
  recordsWriteBudget(getUserId(c))
  const body = await parseBody(c, RenameIdPhotoRecordSchema)
  const record = await store.updateRecordTitle(c.req.param('id'), body.title)
  if (!record) {
    throw ApiError.notFound('Record not found')
  }
  return c.json({ ok: true, data: toPublicRecord(record) })
})

toolsIdPhotoRoutes.get('/records/:id/file', async (c) => {
  const store = getStore(c)
  const id = c.req.param('id')
  const record = await store.getRecord(id)
  if (!record || !record.r2Key) {
    throw ApiError.notFound('Record or file not found')
  }

  const obj = await readIdPhotoFromR2(c.env.FILES, record.r2Key)
  if (!obj) {
    throw ApiError.notFound('File not found in storage')
  }

  const headers = fileHeaders(c, record.id, record.fileType, obj)
  if (!c.req.query('download') && ifNoneMatchMatches(c.req.header('if-none-match'), headers.get('ETag') ?? '')) {
    return new Response(null, { status: 304, headers })
  }
  return new Response(obj.body, { status: 200, headers })
})

toolsIdPhotoRoutes.get('/records/:id/print-file', async (c) => {
  const store = getStore(c)
  const id = c.req.param('id')
  const record = await store.getRecord(id)
  if (!record || !record.printR2Key) {
    throw ApiError.notFound('Print sheet file not found')
  }

  const obj = await readIdPhotoFromR2(c.env.FILES, record.printR2Key)
  if (!obj) {
    throw ApiError.notFound('Print sheet not found in storage')
  }

  const headers = fileHeaders(c, `${record.id}-print`, record.fileType, obj)
  if (!c.req.query('download') && ifNoneMatchMatches(c.req.header('if-none-match'), headers.get('ETag') ?? '')) {
    return new Response(null, { status: 304, headers })
  }
  return new Response(obj.body, { status: 200, headers })
})

toolsIdPhotoRoutes.get('/specs', async (c) => {
  const store = getStore(c)
  const specs = await store.listSpecs()
  return c.json({ ok: true, data: specs })
})

toolsIdPhotoRoutes.post('/specs', async (c) => {
  const store = getStore(c)
  specsWriteBudget(getUserId(c))
  const body = await parseBody(c, CreateCustomSpecSchema)
  const specId = `spec_${crypto.randomUUID()}`

  const widthPx = Math.round((body.widthMm / 25.4) * body.dpi)
  const heightPx = Math.round((body.heightMm / 25.4) * body.dpi)

  const spec = await store.createSpec({
    id: specId,
    name: body.name,
    category: body.category,
    countryCode: body.countryCode,
    widthMm: body.widthMm,
    heightMm: body.heightMm,
    widthPx,
    heightPx,
    dpi: body.dpi,
    recommendedBgColors: body.recommendedBgColors,
    faceRatioMin: body.faceRatioMin,
    faceRatioMax: body.faceRatioMax,
    fileSizeMaxKb: body.fileSizeMaxKb,
  })

  return c.json({ ok: true, data: spec }, 201)
})

toolsIdPhotoRoutes.patch('/specs/:id', async (c) => {
  const store = getStore(c)
  specsWriteBudget(getUserId(c))
  const body = await parseBody(c, UpdateCustomSpecSchema)
  const spec = await store.updateSpec(c.req.param('id'), body)
  if (!spec) {
    throw ApiError.notFound('Spec not found')
  }
  return c.json({ ok: true, data: spec })
})

toolsIdPhotoRoutes.delete('/specs/:id', async (c) => {
  const store = getStore(c)
  specsWriteBudget(getUserId(c))
  const id = c.req.param('id')
  const deleted = await store.deleteSpec(id)
  if (!deleted) {
    throw ApiError.notFound('Spec not found')
  }
  return c.json({ ok: true, data: { deleted: true } })
})

toolsIdPhotoRoutes.get('/settings', async (c) => {
  const store = getStore(c)
  const settings = await store.getSettings()
  return c.json({ ok: true, data: settings })
})

toolsIdPhotoRoutes.put('/settings', async (c) => {
  const store = getStore(c)
  settingsWriteBudget(getUserId(c))
  const body = await parseBody(c, UpdateIdPhotoSettingsSchema)
  if (body.defaultSpecId && !findSpecById(body.defaultSpecId) && !(await store.specExists(body.defaultSpecId))) {
    throw ApiError.badRequest('Unknown defaultSpecId')
  }
  const updated = await store.updateSettings(body)
  return c.json({ ok: true, data: updated })
})
