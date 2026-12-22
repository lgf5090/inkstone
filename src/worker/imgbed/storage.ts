

import type { ImgbedFile } from '@shared/imgbed/model'
import type { Env } from '../env'
import type { ResolvedChannel } from './channels'
import { imgbedMetric } from './metrics'
import { readStreamWithinLimit } from '../lib/request'
import type { StorageFile } from './storage-providers'
import { StorageError, channelConfig, r2ObjectKey, putWholeFile, s3Client, s3ObjectUrl, getS3Object, deleteS3Object, copyS3Object, telegramBase, deleteTelegramMessage, getTelegramContent, discordHeaders, getDiscordAttachmentUrl, deleteDiscordMessage, huggingFaceHeaders, huggingFaceUrl, webdavUrl, webdavHeaders } from './storage-providers'
export * from './storage-providers'

export async function getWholeFile(
  env: Env,
  channel: ResolvedChannel,
  file: ImgbedFile,
  range?: string | null,
): Promise<Response | null> {
  if ((channel.type as string) === 'external') return null
  const key = file.objectKey || file.id
  if (file.isChunked && (channel.type === 'telegram' || channel.type === 'discord')) {
    const stream = chunkedSourceStream(channel, file)
    if (!stream) return null
    const headers = new Headers()
    const total = (file.parts ?? []).reduce((sum, part) => sum + Number(part.size ?? 0), 0)
    headers.set('Content-Length', String(total))
    return new Response(stream, { status: 200, headers })
  }
  switch (channel.type) {
    case 'cfr2': {
      if (!env.FILES) throw new StorageError('R2 storage is not configured', 503)
      let object: R2ObjectBody | null
      try {
        object = range
          ? await env.FILES.get(key, { range: parseRange(range) })
          : await env.FILES.get(key)
      } catch (error) {
        if (error instanceof StorageError) throw error
        if (range) throw new StorageError('R2 range read failed', 416)
        throw new StorageError('R2 read failed', 502)
      }
      if (!object) return null
      const headers = new Headers()
      object.writeHttpMetadata(headers)
      headers.set('ETag', object.httpEtag)
      const rangeInfo = range && 'range' in object ? object.range : undefined
      let contentLength = object.size
      if (rangeInfo) {
        const offset = 'suffix' in rangeInfo ? Math.max(0, object.size - rangeInfo.suffix) : (rangeInfo.offset ?? 0)
        const length = 'suffix' in rangeInfo ? Math.min(object.size, rangeInfo.suffix) : (rangeInfo.length ?? object.size - offset)
        contentLength = length
        headers.set('Content-Range', `bytes ${offset}-${offset + length - 1}/${object.size}`)
      }
      headers.set('Content-Length', String(contentLength))
      return new Response(object.body, { status: rangeInfo ? 206 : 200, headers })
    }
    case 's3': return await getS3Object(channel, key, range)
    case 'telegram': return await getTelegramContent(channel, key)
    case 'discord': {
      const url = await getDiscordAttachmentUrl(channel, key)
      const response = await fetch(url, range ? { headers: { Range: range } } : undefined)
      if (!response.ok && response.status !== 206) await throwStorageReadError('Discord', response)
      return response
    }
    case 'huggingface': {
      const response = await fetch(huggingFaceUrl(channel, key), {
        headers: range ? { ...huggingFaceHeaders(channel), Range: range } : huggingFaceHeaders(channel),
      })
      if (!response.ok && response.status !== 206) await throwStorageReadError('HuggingFace', response)
      return response
    }
    case 'webdav': {
      const response = await fetch(webdavUrl(channel, key), {
        headers: range ? { ...webdavHeaders(channel), Range: range } : webdavHeaders(channel),
      })
      if (!response.ok && response.status !== 206) await throwStorageReadError('WebDAV', response)
      return response
    }
    default: throw new StorageError('Unsupported channel')
  }
}

async function* readChunkedParts(channel: ResolvedChannel, parts: ImgbedFile['parts']): AsyncGenerator<Uint8Array> {
  for (const part of [...(parts ?? [])].sort((left, right) => left.index - right.index)) {
    const response = channel.type === 'telegram' && part.fileId
      ? await getTelegramContent(channel, part.fileId)
      : channel.type === 'discord' && part.messageId
        ? await fetch(await getDiscordAttachmentUrl(channel, part.messageId))
        : null
    if (!response?.ok || !response.body) throw new StorageError('Chunked part unavailable', 502)
    const reader = response.body.getReader()
    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        if (value.byteLength) yield value
      }
    } finally {
      await reader.cancel().catch(() => {})
    }
  }
}

function chunkedSourceStream(channel: ResolvedChannel, file: ImgbedFile): ReadableStream<Uint8Array> | null {
  if (!file.parts?.length) return null
  const iterator = readChunkedParts(channel, file.parts)
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const next = await iterator.next()
        if (next.done) controller.close()
        else controller.enqueue(next.value)
      } catch (error) {
        controller.error(error)
      }
    },
    async cancel() {
      await iterator.return(undefined).catch(() => {})
    },
  })
}

async function throwStorageReadError(provider: string, response: Response): Promise<never> {
  await response.body?.cancel().catch(() => {})
  if (response.status === 416) throw new StorageError(`${provider} range not satisfiable`, 416)
  if (response.status === 404) throw new StorageError(`${provider} object not found`, 404)
  throw new StorageError(`${provider} read failed (${response.status})`, 502)
}

function parseRange(value: string): R2Range {
  const suffix = /^bytes=-(\d+)$/.exec(value)
  if (suffix) {
    const length = Number(suffix[1])
    if (!length) throw new StorageError('Invalid range', 416)
    return { suffix: length }
  }
  const match = /^bytes=(\d+)-(\d*)$/.exec(value)
  if (!match) throw new StorageError('Unsupported range', 416)
  const offset = Number(match[1])
  if (!match[2]) return { offset }
  const end = Number(match[2])
  if (end < offset) throw new StorageError('Invalid range', 416)
  return { offset, length: end - offset + 1 }
}

export async function deleteWholeFile(env: Env, channel: ResolvedChannel, file: ImgbedFile): Promise<void> {
  if ((channel.type as string) === 'external') return
  const key = file.objectKey || file.id
  switch (channel.type) {
    case 'cfr2':
      if (!env.FILES) throw new StorageError('R2 storage is not configured', 503)
      if (key) await env.FILES.delete(key)
      return
    case 's3': await deleteS3Object(channel, key); return
    case 'telegram': {
      const messageIds = new Set((file.parts ?? []).map((part) => part.messageId).filter((id): id is string => Boolean(id)))
      if (!messageIds.size) {
        imgbedMetric('warn', 'maintenance.failure', { stage: 'telegram-delete', error: 'missing_message_id' })
        return
      }
      for (const messageId of messageIds) await deleteTelegramMessage(channel, messageId)
      return
    }
    case 'discord': {
      const failures: string[] = []
      for (const part of file.parts ?? []) {
        if (!part.messageId) continue
        try { await deleteDiscordMessage(channel, part.messageId) } catch (error) { failures.push((error as Error).message) }
      }
      if (!file.isChunked && key) {
        try { await deleteDiscordMessage(channel, key) } catch (error) { failures.push((error as Error).message) }
      }
      if (failures.length) throw new StorageError(`Discord delete failed: ${failures.join('; ')}`, 502)
      return
    }
    case 'huggingface': {
      const repo = channelConfig(channel, 'repo', '')
      const response = await fetch(`https://huggingface.co/api/datasets/${repo}/commit/main`, {
        method: 'POST',
        headers: { ...huggingFaceHeaders(channel), 'Content-Type': 'application/json' },
        body: JSON.stringify({ summary: `delete ${file.id}`, deletedEntries: [{ path: key }] }),
      })
      await response.body?.cancel().catch(() => {})
      if (!response.ok) throw new StorageError(`HuggingFace delete failed (${response.status})`, 502)
      return
    }
    case 'webdav': {
      const response = await fetch(webdavUrl(channel, key), { method: 'DELETE', headers: webdavHeaders(channel) })
      await response.body?.cancel().catch(() => {})
      if (!response.ok && response.status !== 404) throw new StorageError(`WebDAV delete failed (${response.status})`, 502)
      return
    }
    default: throw new StorageError('Unsupported channel')
  }
}

export interface CopyWholeFileOptions {
  overwrite?: boolean
}

export async function copyWholeFile(
  env: Env,
  channel: ResolvedChannel,
  file: ImgbedFile,
  newId: string,
  commit: (objectKey: string) => Promise<void>,
  options: CopyWholeFileOptions = {},
): Promise<{ objectKey: string; metadata: Record<string, string> }> {
  if (newId === file.id) throw new StorageError('Source and destination are the same', 400)
  if ((channel.type as string) === 'external') {
    await commit('')
    return { objectKey: '', metadata: {} }
  }
  const overwrite = options.overwrite === true
  const oldKey = file.objectKey || file.id
  if (channel.type === 'cfr2') {
    if (!env.FILES) throw new StorageError('R2 storage is not configured', 503)
    const object = await env.FILES.get(oldKey)
    if (!object) throw new StorageError('R2 object not found', 404)
    const newKey = r2ObjectKey(`${newId}.${crypto.randomUUID()}`, file.fileType, newId)
    const written = await env.FILES.put(newKey, object.body, {
      httpMetadata: { contentType: file.fileType },
      ...(overwrite ? {} : { onlyIf: { etagDoesNotMatch: '*' } }),
    })
    if (!written) throw new StorageError('The target file already exists', 409)
    try { await commit(newKey) }
    catch (error) {
      await env.FILES.delete(newKey).catch((cleanupError) => {
        imgbedMetric('warn', 'maintenance.failure', { stage: 'r2-copy-rollback', error: (cleanupError as Error).message })
      })
      throw error
    }
    return { objectKey: newKey, metadata: {} }
  }
  if (channel.type === 's3') {
    const newKey = `${newId}.${crypto.randomUUID()}`
    await copyS3Object(channel, oldKey, newKey, file.fileType, overwrite)
    try { await commit(newKey) }
    catch (error) {
      await deleteS3Object(channel, newKey).catch((cleanupError) => {
        imgbedMetric('warn', 'maintenance.failure', { stage: 's3-copy-rollback', error: (cleanupError as Error).message })
      })
      throw error
    }
    return { objectKey: newKey, metadata: { S3FileKey: newKey } }
  }
  if (channel.type === 'webdav' && !file.isChunked) {
    if (channelConfig(channel, 'createDirectory', true) === true) {
      let prefix = ''
      for (const folder of newId.split('/').slice(0, -1)) {
        prefix = prefix ? `${prefix}/${folder}` : folder
        await fetch(webdavUrl(channel, prefix), { method: 'MKCOL', headers: webdavHeaders(channel) })
          .then((response) => response.body?.cancel()).catch((error) => {
            imgbedMetric('warn', 'maintenance.failure', { stage: 'webdav-copy-mkcol', error: (error as Error).message })
          })
      }
    }
    const response = await fetch(webdavUrl(channel, oldKey), {
      method: 'COPY',
      headers: { ...webdavHeaders(channel), Destination: webdavUrl(channel, newId), Overwrite: overwrite ? 'T' : 'F' },
    })
    await response.body?.cancel().catch(() => {})
    if (!response.ok) throw new StorageError(`WebDAV copy failed (${response.status})`, response.status === 412 ? 409 : 502)
    try { await commit(newId) }
    catch (error) {
      await fetch(webdavUrl(channel, newId), { method: 'DELETE', headers: webdavHeaders(channel) })
        .then((cleanup) => cleanup.body?.cancel()).catch((cleanupError) => {
          imgbedMetric('warn', 'maintenance.failure', { stage: 'webdav-copy-rollback', error: (cleanupError as Error).message })
        })
      throw error
    }
    return { objectKey: newId, metadata: { WebDAVFilePath: newId } }
  }

  const response = await getWholeFile(env, channel, file)
  if (!response) throw new StorageError('Source object not found', 404)
  const bytes = await readStreamWithinLimit(response.body, 100 * 1024 * 1024)
  if (!bytes) throw new StorageError('Source object is too large to copy', 413)
  const copied = await putWholeFile(env, channel, { id: newId, fileName: file.fileName, fileType: file.fileType, bytes })
  try { await commit(copied.objectKey) }
  catch (error) {
    await deleteWholeFile(env, channel, { ...file, id: newId, objectKey: copied.objectKey, parts: null, isChunked: false }).catch((cleanupError) => {
      imgbedMetric('warn', 'maintenance.failure', { stage: 'copy-rollback', error: (cleanupError as Error).message })
    })
    throw error
  }
  return { objectKey: copied.objectKey, metadata: copied.metadata as Record<string, string> }
}

export interface MoveWholeFileOptions {
  overwrite?: boolean
}

export async function moveWholeFile(
  env: Env,
  channel: ResolvedChannel,
  file: ImgbedFile,
  newId: string,
  newFileType: string,
  commit: (objectKey: string) => Promise<void>,
  options: MoveWholeFileOptions = {},
): Promise<{ objectKey: string; metadata: Record<string, string> }> {
  if (newId === file.id) {
    await commit(file.objectKey)
    return { objectKey: file.objectKey, metadata: {} }
  }
  if ((channel.type as string) === 'external') {
    await commit('')
    return { objectKey: '', metadata: {} }
  }
  const oldKey = file.objectKey || file.id
  const overwrite = options.overwrite === true
  switch (channel.type) {
    case 'cfr2': {
      if (!env.FILES) throw new StorageError('R2 storage is not configured', 503)
      const object = await env.FILES.get(oldKey)
      if (!object) throw new StorageError('R2 object not found', 404)
      const newKey = r2ObjectKey(newId, newFileType, newId)
      const written = await env.FILES.put(newKey, object.body, {
        httpMetadata: { contentType: newFileType },
        ...(overwrite ? {} : { onlyIf: { etagDoesNotMatch: '*' } }),
      })
      if (!written) throw new StorageError('The target file already exists', 409)
      try {
        await commit(newKey)
      } catch (error) {
        await env.FILES.delete(newKey).catch((cleanupError) => {
          imgbedMetric('warn', 'maintenance.failure', { stage: 'r2-move-rollback', error: (cleanupError as Error).message })
        })
        throw error
      }
      await env.FILES.delete(oldKey).catch((cleanupError) => {
        imgbedMetric('warn', 'maintenance.failure', { stage: 'r2-move-cleanup', error: (cleanupError as Error).message })
      })
      return { objectKey: newKey, metadata: {} }
    }
    case 's3': {
      const newKey = newId
      await copyS3Object(channel, oldKey, newKey, newFileType, overwrite)
      try {
        await commit(newKey)
      } catch (error) {
        await deleteS3Object(channel, newKey).catch((cleanupError) => {
          imgbedMetric('warn', 'maintenance.failure', { stage: 's3-move-rollback', error: (cleanupError as Error).message })
        })
        throw error
      }
      await deleteS3Object(channel, oldKey).catch((cleanupError) => {
        imgbedMetric('warn', 'maintenance.failure', { stage: 's3-move-cleanup', error: (cleanupError as Error).message })
      })
      return { objectKey: newKey, metadata: { S3FileKey: newKey } }
    }
    case 'webdav': {
      if (file.isChunked) {
        const response = await getWholeFile(env, channel, file)
        if (!response) throw new StorageError('Source object not found', 404)
        const bytes = await readStreamWithinLimit(response.body, 100 * 1024 * 1024)
        if (!bytes) throw new StorageError('Source object is too large to move', 413)
        const copied = await putWholeFile(env, channel, { id: newId, fileName: file.fileName, fileType: newFileType, bytes })
        try { await commit(copied.objectKey) }
        catch (error) {
          await deleteWholeFile(env, channel, { ...file, id: newId, objectKey: copied.objectKey, parts: null, isChunked: false }).catch((cleanupError) => {
            imgbedMetric('warn', 'maintenance.failure', { stage: 'webdav-move-rollback', error: (cleanupError as Error).message })
          })
          throw error
        }
        await deleteWholeFile(env, channel, file).catch((cleanupError) => {
          imgbedMetric('warn', 'maintenance.failure', { stage: 'webdav-move-cleanup', error: (cleanupError as Error).message })
        })
        return { objectKey: copied.objectKey, metadata: copied.metadata as Record<string, string> }
      }
      if (channelConfig(channel, 'createDirectory', true) === true) {
        const folders = newId.split('/').slice(0, -1)
        let prefix = ''
        for (const folder of folders) {
          prefix = prefix ? `${prefix}/${folder}` : folder
          await fetch(webdavUrl(channel, prefix), { method: 'MKCOL', headers: webdavHeaders(channel) })
            .then((res) => res.body?.cancel()).catch((error) => {
              imgbedMetric('warn', 'maintenance.failure', { stage: 'webdav-mkcol', error: (error as Error).message })
            })
        }
      }
      const response = await fetch(webdavUrl(channel, oldKey), {
        method: 'MOVE',
        headers: { ...webdavHeaders(channel), Destination: webdavUrl(channel, newId), Overwrite: overwrite ? 'T' : 'F' },
      })
      await response.body?.cancel().catch(() => {})
      if (!response.ok) throw new StorageError(`WebDAV move failed (${response.status})`, response.status === 412 ? 409 : 502)
      try {
        await commit(newId)
      } catch (error) {
        await fetch(webdavUrl(channel, newId), {
          method: 'MOVE',
          headers: { ...webdavHeaders(channel), Destination: webdavUrl(channel, oldKey), Overwrite: 'F' },
        }).then((res) => res.body?.cancel()).catch((cleanupError) => {
          imgbedMetric('warn', 'maintenance.failure', { stage: 'webdav-move-rollback', error: (cleanupError as Error).message })
        })
        throw error
      }
      return { objectKey: newId, metadata: { WebDAVFilePath: newId } }
    }
    case 'telegram':
    case 'discord':
      await commit(oldKey)
      return { objectKey: oldKey, metadata: {} }
    case 'huggingface':
      throw new StorageError('HuggingFace rename is not supported', 400)
    default:
      throw new StorageError('Unsupported channel')
  }
}

export async function testChannel(env: Env, channel: ResolvedChannel): Promise<{ ok: boolean; message: string }> {
  try {
    switch (channel.type) {
      case 'cfr2':
        if (!env.FILES) return { ok: false, message: 'R2 binding is missing' }
        await env.FILES.list({ limit: 1 })
        return { ok: true, message: 'R2 binding is reachable' }
      case 's3': {
        const aws = s3Client(channel)
        const response = await aws.fetch(s3ObjectUrl(channel, ''), { method: 'HEAD', redirect: 'manual' })
        await response.body?.cancel().catch(() => {})
        return { ok: response.ok || response.status === 403, message: `S3 answered HTTP ${response.status}` }
      }
      case 'telegram': {
        const response = await fetch(`${telegramBase(channel)}/getMe`)
        return { ok: response.ok, message: `Telegram answered HTTP ${response.status}` }
      }
      case 'discord': {
        const channelId = channelConfig(channel, 'channelId', '')
        const response = await fetch(`https://discord.com/api/v10/channels/${channelId}`, { headers: discordHeaders(channel) })
        await response.body?.cancel().catch(() => {})
        return { ok: response.ok, message: `Discord answered HTTP ${response.status}` }
      }
      case 'huggingface': {
        const response = await fetch(`https://huggingface.co/api/datasets/${channelConfig(channel, 'repo', '')}`, { headers: huggingFaceHeaders(channel) })
        await response.body?.cancel().catch(() => {})
        return { ok: response.ok, message: `HuggingFace answered HTTP ${response.status}` }
      }
      case 'webdav': {
        const response = await fetch(webdavUrl(channel, ''), { method: 'PROPFIND', headers: { ...webdavHeaders(channel), Depth: '0' } })
        await response.body?.cancel().catch(() => {})
        return { ok: response.status < 500, message: `WebDAV answered HTTP ${response.status}` }
      }
      default:
        return { ok: false, message: 'External links need no connection' }
    }
  } catch (error) {
    return { ok: false, message: error instanceof Error ? error.message : 'Channel test failed' }
  }
}

export interface MultipartSession {
  uploadId: string
  objectKey: string
}

export async function createMultipart(
  env: Env,
  channel: ResolvedChannel,
  file: StorageFile,
): Promise<MultipartSession> {
  if (channel.type === 'cfr2') {
    if (!env.FILES) throw new StorageError('R2 storage is not configured', 503)
    const key = r2ObjectKey(file.id, file.fileType, file.fileName)
    const upload = await env.FILES.createMultipartUpload(key, { httpMetadata: { contentType: file.fileType } })
    return { uploadId: upload.uploadId, objectKey: key }
  }
  if (channel.type === 's3') {
    const aws = s3Client(channel)
    const url = new URL(s3ObjectUrl(channel, file.id))
    url.searchParams.set('uploads', '')
    const response = await aws.fetch(url.toString(), { method: 'POST', headers: { 'Content-Type': file.fileType }, redirect: 'manual' })
    const xml = await response.text()
    if (!response.ok) throw new StorageError(`S3 multipart init failed (${response.status})`, 502)
    const uploadId = /<UploadId>([^<]+)<\/UploadId>/.exec(xml)?.[1]
    if (!uploadId) throw new StorageError('S3 did not return an upload id')
    return { uploadId, objectKey: file.id }
  }
  throw new StorageError('This channel does not support multipart uploads', 400)
}

export async function uploadMultipartPart(
  env: Env,
  channel: ResolvedChannel,
  session: MultipartSession,
  index: number,
  bytes: Uint8Array,
): Promise<{ partNumber: number; etag: string }> {
  const partNumber = index + 1
  if (channel.type === 'cfr2') {
    if (!env.FILES) throw new StorageError('R2 storage is not configured', 503)
    const part = await env.FILES.resumeMultipartUpload(session.objectKey, session.uploadId).uploadPart(partNumber, bytes)
    return { partNumber, etag: part.etag }
  }
  if (channel.type === 's3') {
    const aws = s3Client(channel)
    const url = new URL(s3ObjectUrl(channel, session.objectKey))
    url.searchParams.set('partNumber', String(partNumber))
    url.searchParams.set('uploadId', session.uploadId)
    const response = await aws.fetch(url.toString(), { method: 'PUT', body: bytes as unknown as BodyInit, redirect: 'manual' })
    await response.body?.cancel().catch(() => {})
    if (!response.ok) throw new StorageError(`S3 part ${partNumber} failed (${response.status})`, 502)
    const etag = response.headers.get('etag')
    if (!etag) throw new StorageError(`S3 did not return an ETag for part ${partNumber}`)
    return { partNumber, etag }
  }
  throw new StorageError('This channel does not support multipart uploads', 400)
}

export async function completeMultipart(
  env: Env,
  channel: ResolvedChannel,
  session: MultipartSession,
  parts: { partNumber: number; etag: string }[],
): Promise<Record<string, string>> {
  if (channel.type === 'cfr2') {
    if (!env.FILES) throw new StorageError('R2 storage is not configured', 503)
    await env.FILES.resumeMultipartUpload(session.objectKey, session.uploadId).complete(parts)
    return {}
  }
  if (channel.type === 's3') {
    const aws = s3Client(channel)
    const url = new URL(s3ObjectUrl(channel, session.objectKey))
    url.searchParams.set('uploadId', session.uploadId)
    const body = `<CompleteMultipartUpload>${parts.map((part) => `<Part><PartNumber>${part.partNumber}</PartNumber><ETag>${part.etag.replace(/[<>&]/g, '')}</ETag></Part>`).join('')}</CompleteMultipartUpload>`
    const response = await aws.fetch(url.toString(), { method: 'POST', body, headers: { 'Content-Type': 'application/xml' }, redirect: 'manual' })
    await response.body?.cancel().catch(() => {})
    if (!response.ok) throw new StorageError(`S3 multipart complete failed (${response.status})`, 502)
    return { S3FileKey: session.objectKey }
  }
  throw new StorageError('This channel does not support multipart uploads', 400)
}

export async function abortMultipart(env: Env, channel: ResolvedChannel, session: MultipartSession): Promise<void> {
  try {
    if (channel.type === 'cfr2' && env.FILES) {
      await env.FILES.resumeMultipartUpload(session.objectKey, session.uploadId).abort()
    } else if (channel.type === 's3') {
      const aws = s3Client(channel)
      const url = new URL(s3ObjectUrl(channel, session.objectKey))
      url.searchParams.set('uploadId', session.uploadId)
      const response = await aws.fetch(url.toString(), { method: 'DELETE', redirect: 'manual' })
      await response.body?.cancel().catch(() => {})
    }
  } catch (error) {
    imgbedMetric('warn', 'maintenance.failure', { stage: 'multipart-abort', channel: channel.type, error: (error as Error).message })
  }
}
