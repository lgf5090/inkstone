import { Hono, type Context } from 'hono'
import { deleteCookie, getCookie } from 'hono/cookie'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireImgbedActor, resolveImgbedActor, type ImgbedActor } from './auth'
import { assertGuestClaimQuota, GUEST_CLAIM_COOKIE, releaseGuestClaimReservation, reserveGuestClaimQuota } from './guest-claims'
import { StorageError, createR2Thumbnail, getWholeFile } from './storage'
import { moderateUploadedImage, uploadSingle, type UploadQuery, type UploadResult } from './upload-service'
import { buildFileId, resolveFileType, sanitizeFileName, sanitizeFolderPath, type ImgbedFile, type ImgbedPart, type ImgbedChannelType } from '@shared/imgbed/model'
import { deleteFileRow, deleteUploadParts, fileExists, getSettingsGroup, insertFile, listUploadParts, upsertUploadPart } from './store'
import { parseSecuritySettings, parseUploadSettings } from '@shared/imgbed/settings'
import { lookupAddress } from './upload-service'
import { assertUploadAllowed, assertUploadFileType, detectUploadFileType, readUploadBody, readUploadForm, readUploadJson } from './upload-guard'
import { availableChannelsForUpload, invalidateChannelUsage, resolveSessionChannel } from './channels'
import { pickChannel } from './upload-service'
import { abortMultipart, completeMultipart, createMultipart, deleteWholeFile, putDiscordPart, putTelegramPart, uploadMultipartPart, type MultipartSession } from './storage'
import { newId } from '../lib/id'
import { ImgbedSettingsError } from '@shared/imgbed/settings'
import { imgbedMetric } from './metrics'
import { UrlGuardError, assertPublicHttpUrl } from './url-guard'
import { stripImageMetadata } from './metadata'
import { readStreamWithinLimit, requestClientIp } from '../lib/request'
import { isImgbedClientProfile } from '@shared/imgbed/client-profiles'
import { profileFiles, profileSuccess, profileUploadForm } from './client-profiles'
import { getImgbedCorsSecurity } from './cors-settings'
import { signInternalToken, verifyInternalToken } from './internal-tokens'

export const imgbedUploadRoutes = new Hono<AppBindings>()

function queryFrom(requestUrl: string): UploadQuery {
  const url = new URL(requestUrl)
  return {
    uploadChannel: url.searchParams.get('uploadChannel') ?? undefined,
    channelName: url.searchParams.get('channelName') ?? undefined,
    uploadFolder: url.searchParams.get('uploadFolder') ?? undefined,
    uploadNameType: url.searchParams.get('uploadNameType') ?? undefined,
    returnFormat: url.searchParams.get('returnFormat') ?? undefined,
    autoRetry: url.searchParams.get('autoRetry') ?? undefined,
  }
}

function clientCorsHeaders(origin: string | undefined, allowedOrigins: readonly string[]): Record<string, string> {
  if (!origin || !allowedOrigins.includes(origin)) return { Vary: 'Origin' }
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'authorization, content-type, x-inkstone-client',
    'Access-Control-Expose-Headers': 'retry-after',
    Vary: 'Origin',
  }
}

export async function imgbedCorsPreflight(c: Context<AppBindings>): Promise<Response> {
  const security = await getImgbedCorsSecurity(c.env.DB)
  for (const [name, value] of Object.entries(clientCorsHeaders(c.req.header('origin'), security.access.allowedClientOrigins))) c.header(name, value)
  return c.body(null, 204)
}

imgbedUploadRoutes.use('*', async (c, next) => {
  await next()
  const origin = c.req.header('origin')
  if (!origin) return
  const security = await getImgbedCorsSecurity(c.env.DB)
  for (const [name, value] of Object.entries(clientCorsHeaders(origin, security.access.allowedClientOrigins))) c.header(name, value)
})

imgbedUploadRoutes.options('*', imgbedCorsPreflight)

function uploadFailure(c: { json: (body: unknown, status?: number) => Response }, error: unknown): Response {
  if (error instanceof ApiError) {
    return c.json({ error: { code: error.code, message: error.message } }, error.status)
  }
  if (error instanceof StorageError) {
    return c.json({ error: { code: error.code, message: error.message } }, error.status as 400 | 413 | 415 | 502 | 503)
  }
  if (error instanceof ImgbedSettingsError) {
    return c.json({ error: { code: 'INVALID_SETTINGS', message: error.message } }, 400)
  }
  console.warn('[inkstone] image-bed upload failed:', error)
  return c.json({ error: { code: 'UPLOAD_FAILED', message: 'The upload failed' } }, 500)
}

function resumeTokenFromRequest(c: Context<AppBindings>): string | null {
  return c.req.header('x-imgbed-resume-token') ?? new URL(c.req.url).searchParams.get('resumeToken')
}

async function assertSessionAccess(c: Context<AppBindings>, row: { id: string; actor_key: string }, actor: ImgbedActor): Promise<void> {
  if (row.actor_key === actor.actorKey) return
  if (row.actor_key.startsWith('guest:') && actor.kind === 'guest'
    && await verifyInternalToken(c.env.DB, 'upload_resume_key', row.id, resumeTokenFromRequest(c))) return
  throw ApiError.forbidden('This upload belongs to another actor')
}

async function requireUploadActor(c: Context<AppBindings>): Promise<ImgbedActor> {
  const actor = await resolveImgbedActor(c)
  if (actor) {
    const authorized = await requireImgbedActor(c, 'upload')
    if (!authorized) throw ApiError.unauthenticated()
    return authorized
  }
  if (c.req.header('authorization')) throw ApiError.unauthenticated()
  if (getCookie(c, GUEST_CLAIM_COOKIE)) {
    deleteCookie(c, GUEST_CLAIM_COOKIE, { path: '/' })
  }
  const upload = parseUploadSettings(await getSettingsGroup(c.env.DB, 'upload'))
  if (!upload.guestUpload.enabled) throw ApiError.unauthenticated()
  const ip = requestClientIp(c.req.raw, c.env.TRUSTED_PROXY_CIDRS)
  return { kind: 'guest', userId: 'guest', role: null, scopes: ['upload'], actorKey: `guest:${ip}` }
}

async function queryForActor(c: Context<AppBindings>, actor: ImgbedActor, query: UploadQuery): Promise<UploadQuery> {
  if (actor.kind !== 'guest') return query
  if (actor.guestClaim) return { ...query, uploadFolder: actor.guestClaim.folder, uploadChannel: undefined, channelName: undefined, uploadNameType: undefined }
  const upload = parseUploadSettings(await getSettingsGroup(c.env.DB, 'upload'))
  return { ...query, uploadFolder: upload.guestUpload.folder, uploadChannel: undefined, channelName: undefined, uploadNameType: undefined }
}

imgbedUploadRoutes.post('/upload', async (c) => {
  try {
    const actor = await requireUploadActor(c)
    await assertUploadAllowed(c.env, c.req.raw, actor.kind === 'guest')
    const form = await readUploadForm(c.req.raw)
    const reservation = actor.guestClaim && form.get('file') instanceof File
      ? await reserveGuestClaimQuota(c.env.DB, actor.guestClaim, (form.get('file') as File).size, (form.get('file') as File).name)
      : null
    const query = await queryForActor(c, actor, queryFrom(c.req.url))
    try {
      const result = await uploadSingle(c.env, c.env.DB, actor, c.req.raw, form, query, { skipUploadGuard: true })
      return c.json([result])
    } finally {
      if (reservation) await releaseGuestClaimReservation(c.env.DB, reservation).catch((cleanupError) => {
        imgbedMetric('warn', 'maintenance.failure', { stage: 'guest-quota-release', error: (cleanupError as Error).message })
      })
    }
  } catch (error) {
    return uploadFailure(c, error)
  }
})

imgbedUploadRoutes.post('/profiles/:profile/upload', async (c) => {
  const profile = c.req.param('profile')
  if (!isImgbedClientProfile(profile)) return c.json({ error: { code: 'UNKNOWN_PROFILE', message: 'Unknown client profile' } }, 404)
  try {
    const actor = await requireUploadActor(c)
    await assertUploadAllowed(c.env, c.req.raw, actor.kind === 'guest')
    const form = await readUploadForm(c.req.raw)
    const files = profileFiles(form, profile)
    if (!files.length) throw ApiError.badRequest('No file was uploaded')
    if (profile === 'custom-image-auto-uploader' && files.length !== 1) throw ApiError.badRequest('This profile accepts one file at a time')
    const query = { ...await queryForActor(c, actor, queryFrom(c.req.url)), returnFormat: 'full' }
    const results: UploadResult[] = []
    for (const file of files) {
      const reservation = actor.guestClaim ? await reserveGuestClaimQuota(c.env.DB, actor.guestClaim, file.size, file.name) : null
      try {
        results.push(await uploadSingle(c.env, c.env.DB, actor, c.req.raw, profileUploadForm(file), query, { skipUploadGuard: true }))
      } finally {
        if (reservation) await releaseGuestClaimReservation(c.env.DB, reservation).catch((cleanupError) => {
          imgbedMetric('warn', 'maintenance.failure', { stage: 'guest-quota-release', error: (cleanupError as Error).message })
        })
      }
    }
    return c.json(profileSuccess(profile, results))
  } catch (error) {
    const failure = uploadFailure(c, error)
    if (profile === 'custom-image-auto-uploader') {
      const message = error instanceof ApiError || error instanceof StorageError ? error.message : 'The upload failed'
      return c.json({ status: false, message }, failure.status as 400 | 401 | 403 | 404 | 413 | 415 | 429 | 500 | 502 | 503)
    }
    return failure
  }
})

interface SessionRow {
  id: string
  actor_key: string
  file_name: string
  file_type: string
  folder: string
  name_type: string
  channel: string
  channel_name: string
  channel_id: string
  declared_size: number
  total_parts: number
  part_size: number
  remote_upload_id: string
  object_key: string
  status: string
  file_id: string | null
  expires_at: number
}

async function session(
  c: { env: AppBindings['Bindings'] },
  id: string,
  options: { allowFailed?: boolean } = {},
): Promise<SessionRow> {
  const row = await c.env.DB.prepare('SELECT * FROM imgbed_upload_sessions WHERE id = ?1').bind(id).first<SessionRow>()
  if (!row) throw ApiError.notFound('Upload session not found')
  if (!options.allowFailed && row.status === 'failed') throw new ApiError(410, 'upload_session_failed', 'Upload session failed')
  if (row.expires_at < Date.now()) throw new ApiError(410, 'upload_session_expired', 'Upload session expired')
  return row
}

export function boundedPartSizeMB(configured: number, type: string): number {
  const channelMax = type === 'discord' ? 9 : type === 'telegram' ? 16 : 64
  return Math.max(5, Math.min(channelMax, Number.isFinite(configured) ? configured : 16))
}

function canonical(type: string): string {
  return type === 'cfr2' ? 'CloudflareR2' : type === 'telegram' ? 'TelegramNew' : type === 's3' ? 'S3'
    : type === 'discord' ? 'Discord' : type === 'huggingface' ? 'HuggingFace' : 'WebDAV'
}

imgbedUploadRoutes.post('/uploads/init', async (c) => {
  try {
    const actor = await requireUploadActor(c)
    await assertUploadAllowed(c.env, c.req.raw, actor.kind === 'guest')
    const body = await readUploadJson<{
      fileName?: string; fileType?: string; size?: number; folder?: string; nameType?: string;
      channel?: string; channelName?: string
    } | null>(c.req.raw)
    const fileName = sanitizeFileName(body?.fileName ?? '')
    const size = Number(body?.size ?? 0)
    if (!fileName || !Number.isFinite(size) || size <= 0) throw ApiError.badRequest('fileName and size are required')
    if (size > 5 * 1024 * 1024 * 1024) throw new StorageError('File exceeds the 5 GB limit', 413, 'file_too_large')
    if (actor.guestClaim) await assertGuestClaimQuota(c.env.DB, actor.guestClaim, size)
    const page = await getSettingsGroup(c.env.DB, 'page')
    const upload = await getSettingsGroup(c.env.DB, 'upload')
    const configuredMax = Math.max(1, Number(upload.maxFileSizeMB) || 5000) * 1024 * 1024
    if (size > configuredMax) throw new StorageError(`File exceeds ${upload.maxFileSizeMB} MB`, 413, 'file_too_large')
    const guest = actor.kind === 'guest'
    const requested = (guest ? page.defaultUploadChannel : body?.channel ?? page.defaultUploadChannel) as ImgbedChannelType
    const channels = await availableChannelsForUpload(c.env, c.env.DB)
    const channel = pickChannel(channels, requested, guest ? '' : body?.channelName, upload.loadBalance[requested] === true) ?? channels[0] ?? null
    if (!channel) throw new StorageError('No upload channel is configured', 400, 'no_channel')
    const fileType = resolveFileType(fileName, body?.fileType)
    assertUploadFileType(fileName, fileType, upload.allowedFileTypes)
    const folder = sanitizeFolderPath(actor.guestClaim ? actor.guestClaim.folder : guest ? upload.guestUpload.folder : body?.folder ?? page.defaultFolder)
    const nameType = (guest ? page.defaultNameType : body?.nameType ?? page.defaultNameType) as 'default' | 'index' | 'origin' | 'short'
    const fileId = await buildFileId({ fileName, fileType, folder, nameType, exists: (candidate) => fileExists(c.env.DB, candidate) })
    const id = newId()
    const expiresAt = Date.now() + 24 * 3600 * 1000
    if (channel.type === 'huggingface' || channel.type === 'webdav') {
      if (size > Math.min(configuredMax, 100 * 1024 * 1024)) throw new StorageError('This channel does not support files above 100 MB', 413, 'file_too_large')
      return c.json({ mode: 'single', uploadId: '', partSize: 0, totalParts: 0, channel: channel.type, channelName: channel.name })
    }
    const partSizeMB = boundedPartSizeMB(Number(upload.partSizeMB), channel.type)
    const partSize = partSizeMB * 1024 * 1024
    const totalParts = Math.ceil(size / partSize)
    if (totalParts > 10_000) throw new StorageError('Too many parts', 413, 'too_many_parts')
    let multipart: MultipartSession | null = null
    if (channel.type === 'cfr2' || channel.type === 's3') {
      multipart = await createMultipart(c.env, channel, { id: fileId, fileName, fileType, bytes: new Uint8Array() })
    }
    const now = Date.now()
    const insertSql = actor.guestClaim
      ? `INSERT INTO imgbed_upload_sessions
           (id, actor_key, file_name, file_type, folder, name_type, channel, channel_name, channel_id, declared_size,
            total_parts, part_size, remote_upload_id, object_key, status, file_id, created_at, expires_at)
         SELECT ?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,'uploading',?15,?16,?17
          WHERE COALESCE((SELECT SUM(file_size_bytes) FROM imgbed_files
              WHERE uploader_id = ?2 AND directory = ?5 AND deleted_at IS NULL), 0)
              + COALESCE((SELECT SUM(declared_size) FROM imgbed_upload_sessions
              WHERE actor_key = ?2 AND status IN ('uploading', 'completing') AND expires_at > ?16), 0) + ?10 <= ?18`
      : `INSERT INTO imgbed_upload_sessions
           (id, actor_key, file_name, file_type, folder, name_type, channel, channel_name, channel_id, declared_size,
            total_parts, part_size, remote_upload_id, object_key, status, file_id, created_at, expires_at)
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?13,?14,'uploading',?15,?16,?17)`
    const binds: unknown[] = [id, actor.actorKey, fileName, fileType, folder, nameType, channel.type, channel.name, channel.id, size,
      totalParts, partSize, multipart?.uploadId ?? '', multipart?.objectKey ?? '', fileId, now, expiresAt]
    if (actor.guestClaim) binds.push(actor.guestClaim.quotaBytes)
    const inserted = await c.env.DB.prepare(insertSql).bind(...binds as [unknown, ...unknown[]]).run()
    if ((inserted.meta.changes ?? 0) === 0) {
      if (multipart) await abortMultipart(c.env, channel, { uploadId: multipart.uploadId, objectKey: multipart.objectKey })
      throw new ApiError(413, 'quota_exceeded', 'Guest upload quota exceeded')
    }
    const resumeToken = actor.kind === 'guest' && !actor.guestClaim
      ? await signInternalToken(c.env.DB, 'upload_resume_key', id, expiresAt)
      : undefined
    return c.json({
      mode: channel.type === 'telegram' || channel.type === 'discord' ? 'chunked' : 'multipart',
      uploadId: id, partSize, totalParts, channel: channel.type, channelName: channel.name,
      ...(resumeToken ? { resumeToken } : {}),
    })
  } catch (error) { return uploadFailure(c, error) }
})

imgbedUploadRoutes.get('/uploads/:id', async (c) => {
  try {
    const actor = await requireUploadActor(c)
    const row = await session(c, c.req.param('id'))
    await assertSessionAccess(c, row, actor)
    const parts = await listUploadParts(c.env.DB, row.id)
    return c.json({
      uploadId: row.id,
      fileName: row.file_name,
      fileType: row.file_type,
      size: row.declared_size,
      partSize: row.part_size,
      totalParts: row.total_parts,
      folder: row.folder,
      nameType: row.name_type,
      channel: row.channel,
      channelName: row.channel_name,
      status: row.status,
      fileId: row.file_id,
      uploadedParts: parts.map((part) => part.index),
    })
  } catch (error) { return uploadFailure(c, error) }
})

imgbedUploadRoutes.put('/uploads/:id/parts/:index', async (c) => {
  try {
    const actor = await requireUploadActor(c)
    await assertUploadAllowed(c.env, c.req.raw, actor.kind === 'guest', { rateLimit: false })
    const row = await session(c, c.req.param('id'))
    await assertSessionAccess(c, row, actor)
    if (row.status !== 'uploading') throw ApiError.conflict('Upload session is not accepting parts')
    const index = Number(c.req.param('index'))
    if (!Number.isInteger(index) || index < 0 || index >= row.total_parts) throw ApiError.badRequest('Invalid part index')
    let bytes = await readUploadBody(c.req.raw, row.part_size + 1024)
    if (index === 0) {
      const upload = await getSettingsGroup(c.env.DB, 'upload')
      const detected = detectUploadFileType(row.file_name, row.file_type, bytes)
      assertUploadFileType(row.file_name, detected, upload.allowedFileTypes)
      if (upload.stripMetadata) {
        const expectedSize = row.total_parts === 1 ? row.declared_size : row.part_size
        if (bytes.byteLength !== expectedSize) throw new StorageError('Uploaded size does not match the declared size', 400, 'size_mismatch')
        bytes = stripImageMetadata(bytes, detected, row.total_parts > 1)
      }
      if (detected !== row.file_type) {
        row.file_type = detected
        await c.env.DB.prepare('UPDATE imgbed_upload_sessions SET file_type = ?2 WHERE id = ?1').bind(row.id, detected).run()
      }
    }
    const channel = await resolveSessionChannel(c.env, c.env.DB, { channel: row.channel, channelName: row.channel_name, channelId: row.channel_id })
    if (!channel) throw new StorageError('The upload channel is no longer configured', 503)
    let part: Record<string, unknown>
    if (channel.type === 'telegram') {
      const result = await putTelegramPart(channel, { id: row.file_id ?? row.object_key, fileName: row.file_name, fileType: row.file_type, bytes }, index)
      part = { ...result }
    } else if (channel.type === 'discord') {
      const result = await putDiscordPart(channel, { id: row.file_id ?? row.object_key, fileName: row.file_name, fileType: row.file_type, bytes }, index)
      part = { ...result }
    } else {
      const result = await uploadMultipartPart(c.env, channel, { uploadId: row.remote_upload_id, objectKey: row.object_key }, index, bytes)
      part = { ...result, index, size: bytes.byteLength }
    }
    await upsertUploadPart(c.env.DB, row.id, {
      index,
      partNumber: part.partNumber === undefined ? null : Number(part.partNumber),
      etag: part.etag === undefined ? null : String(part.etag),
      fileId: part.fileId === undefined ? null : String(part.fileId),
      messageId: part.messageId === undefined ? null : String(part.messageId),
      size: Number(part.size ?? bytes.byteLength),
    })
    return c.json({ ok: true, part })
  } catch (error) { return uploadFailure(c, error) }
})

imgbedUploadRoutes.post('/uploads/:id/complete', async (c) => {
  let claimedSessionId: string | null = null
  let objectCommitted = false
  try {
    const actor = await requireUploadActor(c)
    const ip = await assertUploadAllowed(c.env, c.req.raw, actor.kind === 'guest')
    const row = await session(c, c.req.param('id'))
    await assertSessionAccess(c, row, actor)
    if (row.status === 'completed' && row.file_id) {
      return c.json({
        src: `/imgbed/file/${row.file_id}`,
        url: `/imgbed/file/${row.file_id}`,
        id: row.file_id,
        size: row.declared_size,
        channel: canonical(row.channel),
        channelName: row.channel_name,
      })
    }
    if (row.status !== 'uploading') throw ApiError.conflict('Upload session is already being completed')
    const claim = await c.env.DB.prepare("UPDATE imgbed_upload_sessions SET status = 'completing' WHERE id = ?1 AND status = 'uploading'")
      .bind(row.id).run()
    if ((claim.meta.changes ?? 0) === 0) throw ApiError.conflict('Upload session is already being completed')
    claimedSessionId = row.id
    const upload = await getSettingsGroup(c.env.DB, 'upload')
    assertUploadFileType(row.file_name, row.file_type, upload.allowedFileTypes)
    const parts = await listUploadParts(c.env.DB, row.id)
    if (parts.length !== row.total_parts) throw ApiError.badRequest(`Expected ${row.total_parts} parts, received ${parts.length}`)
    const size = parts.reduce((sum, part) => sum + part.size, 0)
    if (!upload.stripMetadata && size !== row.declared_size) throw new StorageError('Uploaded size does not match the declared size', 400, 'size_mismatch')
    const channel = await resolveSessionChannel(c.env, c.env.DB, { channel: row.channel, channelName: row.channel_name, channelId: row.channel_id })
    if (!channel) throw new StorageError('The upload channel is no longer configured', 503)
    const security = parseSecuritySettings(await getSettingsGroup(c.env.DB, 'security'))
    const address = await lookupAddress(security, ip)
    const now = Date.now()
    let objectKey = row.object_key
    let storedParts: ImgbedPart[] | null = null
    if (channel.type === 'cfr2' || channel.type === 's3') {
      const multipartParts = parts.map((part) => ({ partNumber: part.partNumber ?? part.index + 1, etag: part.etag ?? '' }))
      if (multipartParts.some((part) => !part.etag)) throw new StorageError('A multipart part is incomplete', 400)
      const metadata = await completeMultipart(c.env, channel, { uploadId: row.remote_upload_id, objectKey: row.object_key }, multipartParts)
      objectCommitted = true
      objectKey = row.object_key
      if (metadata.S3FileKey) objectKey = metadata.S3FileKey
    } else {
      storedParts = parts.map((part) => ({
        index: part.index, size: part.size,
        ...(part.fileId ? { fileId: part.fileId } : {}),
        ...(part.messageId ? { messageId: part.messageId } : {}),
      }))
      objectCommitted = true
    }
    const previewFile = {
      id: row.file_id!, objectKey, thumbnailKey: '', fileName: row.file_name, fileType: row.file_type, category: 'images',
      sizeBytes: size, sha256: null, width: null, height: null, uploadIp: ip, uploadAddress: address,
      listType: 'None' as const, label: 'None' as const, directory: '', source: channel.type,
      externalLink: null, channel: canonical(channel.type), channelName: channel.name, channelId: channel.id,
      isChunked: Boolean(storedParts), parts: storedParts, uploaderId: actor!.userId,
      galleryPublished: true, favorite: false, pinned: false, deletedAt: null, viewCount: 0, bandwidthBytes: 0,
      createdAt: now, updatedAt: now, tags: [],
    } satisfies ImgbedFile
    let thumbnailKey = ''
    if (['image/jpeg', 'image/png', 'image/webp'].includes(row.file_type) && size <= 10 * 1024 * 1024) {
      try {
        const response = await getWholeFile(c.env, channel, previewFile)
        const bytes = response?.body ? await readStreamWithinLimit(response.body, 10 * 1024 * 1024) : null
        if (bytes) thumbnailKey = await createR2Thumbnail(c.env, row.file_id!, row.file_type, bytes)
      } catch (error) {
        imgbedMetric('warn', 'maintenance.failure', { stage: 'chunk-thumbnail', error: error instanceof Error ? error.message : 'failed' })
      }
    }
    const fileRecord = {
      ...previewFile, thumbnailKey,
    } satisfies ImgbedFile
    try {
      await insertFile(c.env.DB, {
        id: fileRecord.id, objectKey, thumbnailKey, fileName: row.file_name, fileType: row.file_type, sizeBytes: size, sha256: null,
        width: null, height: null, uploadIp: ip, uploadAddress: address, source: channel.type,
        channel: canonical(channel.type), channelName: channel.name, channelId: channel.id, isChunked: Boolean(storedParts),
        parts: storedParts, uploaderId: actor!.userId, createdAt: now,
      })
      await moderateUploadedImage(c.env, c.env.DB, c.req.raw, fileRecord)
      invalidateChannelUsage()
    } catch (error) {
      await deleteFileRow(c.env.DB, fileRecord.id).catch((cleanupError) => {
        imgbedMetric('warn', 'maintenance.failure', { stage: 'chunk-row-rollback', error: (cleanupError as Error).message })
      })
      await deleteWholeFile(c.env, channel, fileRecord).catch((cleanupError) => {
        imgbedMetric('warn', 'maintenance.failure', { stage: 'chunk-object-rollback', error: (cleanupError as Error).message })
      })
      throw error
    }
    await c.env.DB.prepare("UPDATE imgbed_upload_sessions SET status = 'completed', file_id = ?2, expires_at = ?3 WHERE id = ?1")
      .bind(row.id, row.file_id, Date.now() + 3600 * 1000).run()
    await deleteUploadParts(c.env.DB, row.id)
    return c.json({ src: `/imgbed/file/${row.file_id}`, url: `/imgbed/file/${row.file_id}`, id: row.file_id, size, channel: canonical(channel.type), channelName: channel.name })
  } catch (error) {
    if (claimedSessionId) {
      const status = error instanceof ApiError ? error.status : error instanceof StorageError ? error.status : 500
      const nextStatus = objectCommitted || (status >= 400 && status < 500) ? 'failed' : 'uploading'
      await c.env.DB.prepare("UPDATE imgbed_upload_sessions SET status = ?2 WHERE id = ?1 AND status = 'completing'").bind(claimedSessionId, nextStatus).run()
        .catch((cleanupError) => imgbedMetric('warn', 'maintenance.failure', { stage: 'upload-session-fail', error: (cleanupError as Error).message }))
    }
    return uploadFailure(c, error)
  }
})

imgbedUploadRoutes.delete('/uploads/:id', async (c) => {
  try {
    const actor = await requireUploadActor(c)
    await assertUploadAllowed(c.env, c.req.raw, actor.kind === 'guest')
    const row = await session(c, c.req.param('id'), { allowFailed: true })
    await assertSessionAccess(c, row, actor)
    if (row.status === 'completing') throw ApiError.conflict('Upload session is being completed')
    if (row.remote_upload_id) {
      const channel = await resolveSessionChannel(c.env, c.env.DB, { channel: row.channel, channelName: row.channel_name, channelId: row.channel_id })
      if (channel) await abortMultipart(c.env, channel, { uploadId: row.remote_upload_id, objectKey: row.object_key })
    }
    await deleteUploadParts(c.env.DB, row.id)
    await c.env.DB.prepare('DELETE FROM imgbed_upload_sessions WHERE id = ?1').bind(row.id).run()
    return c.json({ ok: true })
  } catch (error) { return uploadFailure(c, error) }
})

async function readCapped(response: Response, cap: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get('content-length') ?? 0)
  if (declared > cap) {
    await response.body?.cancel().catch(() => {})
    throw new ApiError(413, 'payload_too_large', 'The remote file exceeds 10 MB')
  }
  const chunks: Uint8Array[] = []
  let total = 0
  const reader = response.body?.getReader()
  if (!reader) return new Uint8Array()
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > cap) {
      await reader.cancel().catch(() => {})
      throw new ApiError(413, 'payload_too_large', 'The remote file exceeds 10 MB')
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength }
  return bytes
}

imgbedUploadRoutes.post('/fetch-url', async (c) => {
  try {
    const actor = await requireUploadActor(c)
    await assertUploadAllowed(c.env, c.req.raw, actor.kind === 'guest')
    const body = await readUploadJson<{ url?: unknown }>(c.req.raw)
    const raw = typeof body?.url === 'string' ? body.url.trim() : ''
    if (!raw || raw.length > 2048) throw new ApiError(400, 'bad_request', 'A URL is required')
    let current: URL
    try { current = await assertPublicHttpUrl(raw) }
    catch (error) { if (error instanceof UrlGuardError) throw new ApiError(400, 'bad_request', error.message); throw error }
    let response: Response | null = null
    for (let hop = 0; hop < 5; hop++) {
      response = await fetch(current, { redirect: 'manual', signal: AbortSignal.timeout(10_000) })
      if (response.status >= 300 && response.status < 400) {
        const location = response.headers.get('location')
        if (!location) break
        const next = new URL(location, current)
        try { current = await assertPublicHttpUrl(next) }
        catch (error) { if (error instanceof UrlGuardError) throw new ApiError(400, 'bad_request', 'Redirect to a disallowed target'); throw error }
        await response.body?.cancel().catch(() => {})
        continue
      }
      break
    }
    if (!response || !response.ok) throw new ApiError(502, 'internal', 'The URL could not be fetched')
    const bytes = await readCapped(response, 10 * 1024 * 1024)
    const headers = new Headers()
    headers.set('Content-Type', response.headers.get('content-type') ?? 'application/octet-stream')
    const disposition = response.headers.get('content-disposition')
    if (disposition) headers.set('Content-Disposition', disposition)
    headers.set('Cache-Control', 'no-store')
    return new Response(bytes, { status: 200, headers })
  } catch (error) {
    if (error instanceof ApiError) throw error
    if (error instanceof StorageError) return c.json({ error: { code: 'UPLOAD_FAILED', message: error.message } }, error.status as 400 | 413 | 502 | 503)
    console.warn('[inkstone] image-bed fetch-url failed:', error)
    return c.json({ error: { code: 'FETCH_FAILED', message: 'The URL could not be fetched' } }, 502)
  }
})
