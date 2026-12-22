import {
  IMGBED_CHANNEL_TYPES,
  buildFileId,
  fileTypeCategory,
  mimeFromExtension,
  resolveFileType,
  sanitizeFileName,
  sanitizeFolderPath,
  type ImgbedChannelType,
  type ImgbedFile,
} from '@shared/imgbed/model'
import { parseSecuritySettings, type ImgbedSecuritySettings } from '@shared/imgbed/settings'
import type { Env } from '../env'
import { readImageSize } from '../lib/image'
import { requestClientIp } from '../lib/request'
import type { ImgbedActor } from './auth'
import { deleteFileRow, fileExists, findActiveFileBySha256, getFile, getSettingsGroup, getSecretRow, insertFile, updateFileMetadata } from './store'
import { UrlGuardError, assertExternalHttpUrl, assertPublicHttpUrl } from './url-guard'
import {
  StorageError,
  clientPublicFileUrl,
  createR2Thumbnail,
  deleteWholeFile,
  putWholeFile,
  type StorageFile,
} from './storage'
import { availableChannelsForUpload, invalidateChannelUsage, resolveFileChannel, type ResolvedChannel } from './channels'
import { imgbedMetric } from './metrics'
import { newId } from '../lib/id'
import { assertUploadAllowed, assertUploadFileType, detectUploadFileType, IMGBED_SINGLE_UPLOAD_MAX_BYTES, sha256 } from './upload-guard'
import { decryptImgbedSecret, IMGBED_SETTINGS_SECRET_SCOPE } from '../lib/crypto'
import { stripImageMetadata } from './metadata'
import { signInternalToken } from './internal-tokens'

export interface UploadQuery {
  uploadChannel?: string
  channelName?: string
  uploadFolder?: string
  uploadNameType?: string
  returnFormat?: string
  autoRetry?: string
}

export interface UploadResult {
  src: string
  url: string
  publicUrl?: string
  id: string
  fileName: string
  fileType: string
  size: number
  width: number | null
  height: number | null
  channel: string
  channelName: string
}

export interface UploadOptions {
  /**
   * Store the row under this id, replacing the row already there.
   *
   * WebDAV PUT is an overwrite: its path is the row id, so the new bytes have to land under a key of
   * their own and the row can only point at them once the upload succeeded. Callers that do not
   * overwrite leave this out and get the usual generated id.
   */
  replaceId?: string
  skipUploadGuard?: boolean
}

const CHANNEL_FALLBACK_ORDER: ImgbedChannelType[] = ['cfr2', 'telegram', 's3', 'huggingface', 'webdav', 'discord']

function isChannelType(value: string): value is ImgbedChannelType {
  return (IMGBED_CHANNEL_TYPES as readonly string[]).includes(value)
}

function channelTypeFromQuery(value: string | undefined): ImgbedChannelType | 'external' {
  if (value === 'external') return 'external'
  if (value && isChannelType(value)) return value
  return 'telegram'
}

export function pickChannel(
  channels: ResolvedChannel[],
  type: ImgbedChannelType,
  name: string | undefined,
  loadBalance: boolean,
  random = Math.random,
): ResolvedChannel | null {
  const candidates = channels.filter((channel) => channel.type === type && channel.enabled)
  if (!candidates.length) return null
  if (name) return candidates.find((channel) => channel.name === name) ?? null
  if (loadBalance && candidates.length > 1) return candidates[Math.floor(random() * candidates.length)] ?? candidates[0]!
  return candidates[0]!
}

export async function lookupAddress(security: ImgbedSecuritySettings, ip: string | null): Promise<string | null> {
  if (!ip || !security.ipQuery.enabled || !security.ipQuery.customApi.url) return null
  try {
    const replace = (value: string) => value.replace(/\{ip\}/g, ip)
    const url = new URL(replace(security.ipQuery.customApi.url))
    for (const param of security.ipQuery.customApi.params) {
      if (param.key) url.searchParams.append(replace(param.key), replace(param.value))
    }
    const safe = await assertPublicHttpUrl(url)
    const response = await fetch(safe, { signal: AbortSignal.timeout(2000) })
    if (!response.ok) return null
    const data = await response.json().catch(() => null) as Record<string, unknown> | null
    if (!data) return null
    const values: string[] = []
    for (const path of security.ipQuery.customApi.responseFields) {
      let current: unknown = data
      for (const segment of path.replace(/\[(\d+)\]/g, '.$1').split('.').filter(Boolean)) {
        if (current === null || typeof current !== 'object') { current = undefined; break }
        current = (current as Record<string, unknown>)[segment]
      }
      if (current !== undefined && current !== null && current !== '') values.push(String(current))
    }
    return values.length ? values.join(', ') : null
  } catch {
    return null
  }
}

export async function moderateContent(security: ImgbedSecuritySettings, url: string, apiKey = ''): Promise<string> {
  if (!security.moderate.enabled) return 'None'
  const unavailable = (reason: string): never => {
    imgbedMetric('error', 'moderation.failure', { provider: security.moderate.channel, reason })
    throw new StorageError('Content moderation is unavailable', 503, 'moderation_unavailable')
  }
  if (security.moderate.channel === 'moderatecontent.com') {
    if (!apiKey) unavailable('missing-key')
    let response: Response
    try {
      response = await fetch('https://api.moderatecontent.com/moderate/', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ key: apiKey, url }).toString(),
        signal: AbortSignal.timeout(10_000),
      })
    } catch { unavailable('request-failed') }
    if (!response!.ok) unavailable(`http-${response!.status}`)
    const data = await response!.json().catch(() => null) as { rating_label?: string } | null
    if (!data?.rating_label) unavailable('invalid-response')
    return data!.rating_label!
  }
  if (!security.moderate.nsfwApiPath) unavailable('missing-path')
  const target = new URL(security.moderate.nsfwApiPath)
  target.searchParams.set('url', url)
  let response: Response
  try { response = await fetch(target, { signal: AbortSignal.timeout(10_000) }) } catch { unavailable('request-failed') }
  if (!response!.ok) unavailable(`http-${response!.status}`)
  const data = await response!.json().catch(() => null) as { score?: number } | null
  const score = Number(data?.score)
  if (!Number.isFinite(score)) unavailable('invalid-response')
  return score >= 0.9 ? 'adult' : score >= 0.7 ? 'teen' : 'everyone'
}

export async function moderateUploadedImage(
  env: Env,
  db: D1Database,
  request: Request,
  file: { id: string; fileType: string },
): Promise<void> {
  const security = parseSecuritySettings(await getSettingsGroup(db, 'security'))
  if (!security.moderate.enabled || fileTypeCategory(file.fileType) !== 'image') return
  let apiKey = ''
  if (security.moderate.channel === 'moderatecontent.com') {
    const secret = await getSecretRow<{ moderateApiKeyCiphertext?: string }>(db, 'secrets')
    if (secret?.moderateApiKeyCiphertext) {
      const decrypted = await decryptImgbedSecret(env, IMGBED_SETTINGS_SECRET_SCOPE, secret.moderateApiKeyCiphertext)
      apiKey = typeof decrypted?.apiKey === 'string' ? decrypted.apiKey : ''
    }
  }
  const previewToken = await signInternalToken(db, 'moderation_preview_key', file.id, Date.now() + 10 * 60_000)
  const url = `${new URL(request.url).origin}/imgbed/file/${file.id}?moderation=${encodeURIComponent(previewToken)}`
  const label = await moderateContent(security, url, apiKey)
  if (label !== 'None') await updateFileMetadata(db, file.id, { label })
}

function dimensionsOf(bytes: Uint8Array, fileType: string): { width: number; height: number } | null {
  try {
    return readImageSize(bytes, fileType)
  } catch {
    return null
  }
}

export async function uploadSingle(
  env: Env,
  db: D1Database,
  actor: ImgbedActor,
  request: Request,
  form: FormData,
  query: UploadQuery,
  options: UploadOptions = {},
): Promise<UploadResult> {
  const page = await getSettingsGroup(db, 'page')
  const upload = await getSettingsGroup(db, 'upload')
  const security = parseSecuritySettings(await getSettingsGroup(db, 'security'))
  const others = await getSettingsGroup(db, 'others')
  const existing = options.replaceId ? await getFile(db, options.replaceId, true) : null
  const ip = options.skipUploadGuard
    ? requestClientIp(request, env.TRUSTED_PROXY_CIDRS)
    : await assertUploadAllowed(env, request)

  const requestedType = channelTypeFromQuery(query.uploadChannel ?? page.defaultUploadChannel)
  const external = requestedType === 'external'
  const file = form.get('file')
  const externalUrl = form.get('url')
  let externalName = 'external'
  if (external && typeof externalUrl === 'string') {
    try { externalName = new URL(externalUrl).pathname.split('/').pop() || 'external' } catch { externalName = 'external' }
  }
  const fileName = sanitizeFileName(external ? externalName : file instanceof File ? file.name : '')
  if (!fileName) throw new StorageError('fileType or fileName is wrong', 400)
  let fileType = external ? mimeFromExtension(fileName) : resolveFileType(fileName, file instanceof File ? file.type : 'text/plain')
  if (!external) assertUploadFileType(fileName, fileType, upload.allowedFileTypes)
  if (file instanceof File && file.size > upload.maxFileSizeMB * 1024 * 1024) throw new StorageError(`File exceeds ${upload.maxFileSizeMB} MB`, 413, 'file_too_large')
  if (file instanceof File && file.size > IMGBED_SINGLE_UPLOAD_MAX_BYTES) throw new StorageError('This request is too large for a single upload; use the chunked endpoint', 413, 'file_too_large')
  let bytes: Uint8Array = file instanceof File ? new Uint8Array(await file.arrayBuffer()) : new Uint8Array()
  if (!external) {
    fileType = detectUploadFileType(fileName, fileType, bytes)
    assertUploadFileType(fileName, fileType, upload.allowedFileTypes)
    if (upload.stripMetadata) bytes = stripImageMetadata(bytes, fileType)
  }
  const size = external ? 0 : bytes.byteLength
  if (size > upload.maxFileSizeMB * 1024 * 1024) throw new StorageError(`File exceeds ${upload.maxFileSizeMB} MB`, 413, 'file_too_large')
  if (size > IMGBED_SINGLE_UPLOAD_MAX_BYTES) throw new StorageError('This request is too large for a single upload; use the chunked endpoint', 413, 'file_too_large')

  const checksum = external ? null : await sha256(bytes)
  const duplicate = !external && !options.replaceId && checksum && actor.kind !== 'guest'
    ? await findActiveFileBySha256(db, size, checksum, actor.kind === 'session' && actor.role === 'owner' ? undefined : { userId: actor.userId })
    : null
  if (duplicate) {
    const src = query.returnFormat === 'full'
      ? `${new URL(request.url).origin}/imgbed/file/${duplicate.id}`
      : `/imgbed/file/${duplicate.id}`
    const duplicateChannel = await resolveFileChannel(env, db, duplicate)
    const publicUrl = duplicateChannel ? clientPublicFileUrl(duplicateChannel, duplicate.id, duplicate.fileType, duplicate.fileName) : ''
    return {
      src, url: src, ...(publicUrl ? { publicUrl } : {}), id: duplicate.id,
      fileName: duplicate.fileName, fileType: duplicate.fileType, size: duplicate.sizeBytes,
      width: duplicate.width, height: duplicate.height, channel: duplicate.channel, channelName: duplicate.channelName,
    }
  }

  const folder = sanitizeFolderPath(query.uploadFolder ?? page.defaultFolder)
  const nameType = (query.uploadNameType ?? page.defaultNameType) as 'default' | 'index' | 'origin' | 'short'
  const id = options.replaceId ?? await buildFileId({
    fileName, fileType, folder, nameType,
    exists: (candidate) => fileExists(db, candidate),
  })
  // An overwrite writes the new bytes under a key of their own; the old object keeps serving until the
  // row is switched to the new one. Sharing the key would replace the original before the upload is
  // known to have succeeded, which is the failure this exists to prevent.
  const storageId = options.replaceId ? `${options.replaceId}~${newId()}` : id
  const dimensions = fileTypeCategory(fileType) === 'image' ? dimensionsOf(bytes, fileType) : null
  const address = await lookupAddress(security, ip)
  const now = Date.now()

  if (external) {
    if (typeof externalUrl !== 'string') throw new StorageError('A valid external URL is required', 400)
    let safe: URL
    try { safe = await assertExternalHttpUrl(externalUrl.trim()) }
    catch (error) {
      if (error instanceof UrlGuardError) throw new StorageError('A public http(s) external URL is required', 400, 'invalid_external_url')
      throw error
    }
    await insertFile(db, {
      id, objectKey: '', fileName, fileType, sizeBytes: 0, width: null, height: null,
      uploadIp: ip, uploadAddress: address, source: 'external', externalLink: safe.href,
      channel: 'External', channelName: 'External', channelId: 'external', uploaderId: actor.userId, galleryPublished: others.publicBrowse.autoPublish, createdAt: now,
    })
    return {
      src: `/imgbed/file/${id}`, url: `/imgbed/file/${id}`,
      id, fileName, fileType, size: 0, width: null, height: null,
      channel: 'External', channelName: 'External',
    }
  }

  const channels = await availableChannelsForUpload(env, db)
  const available = channels.filter((channel) => channel.enabled)
  const chosen = pickChannel(available, requestedType, query.channelName, upload.loadBalance[requestedType] === true)
    ?? available[0]
    ?? null
  if (!chosen) throw new StorageError(`No enabled ${requestedType} channel is configured`, 400, 'no_channel')

  const storageFile: StorageFile = { id: storageId, fileName, fileType, bytes }
  const attempts: ResolvedChannel[] = [chosen]
  if (query.autoRetry !== 'false') {
    for (const type of CHANNEL_FALLBACK_ORDER) {
      if (type === requestedType) continue
      const channel = pickChannel(available, type, undefined, false)
      if (channel) attempts.push(channel)
    }
  }
  let lastError: unknown = null
  let channel: ResolvedChannel | null = null
  let put: Awaited<ReturnType<typeof putWholeFile>> | null = null
  for (const attempt of attempts) {
    try {
      put = await putWholeFile(env, attempt, storageFile)
      channel = attempt
      break
    } catch (error) {
      lastError = error
      if (error instanceof StorageError && (error.status === 400 || error.status === 413)) continue
    }
  }
  if (!put || !channel) {
    throw lastError instanceof StorageError ? lastError : new StorageError('All upload channels failed', 502)
  }

  const thumbnailKey = fileTypeCategory(fileType) === 'image' ? await createR2Thumbnail(env, id, fileType, bytes) : ''
  const telegramParts = channel.type === 'telegram' && put.metadata.TgMessageId !== undefined
    ? [{ index: 0, fileId: put.objectKey, messageId: String(put.metadata.TgMessageId), size }]
    : null
  const fileRecord = {
    id: storageId, objectKey: put.objectKey, thumbnailKey, fileName, fileType, sizeBytes: size, sha256: checksum,
    width: null, height: null, uploadIp: ip, uploadAddress: address,
    listType: 'None' as const, label: 'None' as const, directory: '', source: channel.type,
    externalLink: null, channel: canonicalChannel(channel),
    channelName: channel.name, channelId: channel.id, isChunked: false, parts: telegramParts, uploaderId: actor.userId,
    favorite: false, pinned: false, deletedAt: null, viewCount: 0, bandwidthBytes: 0,
    createdAt: now, updatedAt: now, tags: [],
  } satisfies ImgbedFile
  try {
    await insertFile(db, {
      id, objectKey: put.objectKey, thumbnailKey, fileName, fileType, sizeBytes: size, sha256: checksum,
      width: dimensions?.width ?? null, height: dimensions?.height ?? null,
      uploadIp: ip, uploadAddress: address, label: 'None',
      source: channel.type, channel: canonicalChannel(channel), channelName: channel.name, channelId: channel.id,
      parts: telegramParts, uploaderId: actor.userId, galleryPublished: existing ? existing.galleryPublished !== false : others.publicBrowse.autoPublish, createdAt: now,
    })
    await moderateUploadedImage(env, db, request, { id, fileType })
    invalidateChannelUsage()
  } catch (error) {
    await deleteFileRow(db, id).catch((cleanupError) => {
      imgbedMetric('warn', 'maintenance.failure', { stage: 'upload-row-rollback', error: (cleanupError as Error).message })
    })
    await deleteWholeFile(env, channel, fileRecord).catch((cleanupError) => {
      imgbedMetric('warn', 'maintenance.failure', { stage: 'upload-object-rollback', error: (cleanupError as Error).message })
    })
    throw error
  }

  const src = query.returnFormat === 'full'
    ? `${new URL(request.url).origin}/imgbed/file/${id}`
    : `/imgbed/file/${id}`
  const publicUrl = clientPublicFileUrl(channel, id, fileType, fileName) || undefined
  return {
    src, url: src, ...(publicUrl ? { publicUrl } : {}), id, fileName, fileType, size,
    width: dimensions?.width ?? null, height: dimensions?.height ?? null,
    channel: canonicalChannel(channel),
    channelName: channel.name,
  }
}

function canonicalChannel(channel: ResolvedChannel): string {
  switch (channel.type) {
    case 'cfr2': return 'CloudflareR2'
    case 'telegram': return 'TelegramNew'
    case 's3': return 'S3'
    case 'discord': return 'Discord'
    case 'huggingface': return 'HuggingFace'
    case 'webdav': return 'WebDAV'
    default: return channel.type
  }
}
