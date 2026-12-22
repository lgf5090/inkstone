import { Hono, type Context } from 'hono'
import type { AppBindings } from '../env'
import type { ImgbedFile, ImgbedPart } from '@shared/imgbed/model'
import { getFileRow, getSettingsGroup, recordFileAccess, rowToFile } from './store'
import { parseSecuritySettings } from '@shared/imgbed/settings'
import { resolveFileChannel } from './channels'
import { getWholeFile, StorageError } from './storage'
import { fileAccessDecision } from './access'
import { canImgbedLibraryPreview, isImgbedPrivilegedActor, resolveImgbedActor } from './auth'
import { loadSession } from '../middleware/auth'
import { getDiscordAttachmentUrl, getTelegramContent } from './storage'
import { imgbedResponseHeaders, imgbedTransformHeaders, imgbedTransformPolicy, type ImgbedTransformPolicy } from './file-headers'
import { IMGBED_ACCESS_SAMPLE_DENOMINATOR, servedBytes, shouldSampleAccess } from './access-stats'
import { imgbedMetric } from './metrics'
import { resolveFileShare } from './shares'
import { isFileInAlbum, resolveAlbumShare } from './albums'
import { isShareToken, readShareCookie, shareIsUnlocked } from './share-access'
import { verifyInternalToken } from './internal-tokens'

export const imgbedServeRoutes = new Hono<AppBindings>()

const BLOCKED_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#111827"/><text x="50%" y="50%" fill="#f9fafb" font-family="sans-serif" font-size="28" text-anchor="middle">Blocked</text></svg>'
const WHITELIST_SVG = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="360"><rect width="640" height="360" fill="#1f2937"/><text x="50%" y="50%" fill="#f9fafb" font-family="sans-serif" font-size="28" text-anchor="middle">Whitelist enabled</text></svg>'

function warnBodyCleanup(error: unknown): void {
  console.warn('[inkstone] image-bed response body cleanup failed', error)
}

function denied(reason: 'blocked' | 'whitelist' | 'domain'): Response {
  const body = reason === 'whitelist' ? WHITELIST_SVG : BLOCKED_SVG
  return new Response(body, {
    status: 403,
    headers: {
      'Content-Type': 'image/svg+xml',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "sandbox; default-src 'none'; style-src 'unsafe-inline'",
      'X-Content-Type-Options': 'nosniff',
    },
  })
}

async function resolveChannel(env: AppBindings['Bindings'], db: D1Database, file: ImgbedFile) {
  return resolveFileChannel(env, db, file)
}

async function fetchChunkPart(channel: NonNullable<Awaited<ReturnType<typeof resolveChannel>>>, part: ImgbedPart): Promise<Response | null> {
  if (channel.type === 'telegram' && part.fileId) return getTelegramContent(channel, part.fileId)
  if (channel.type === 'discord' && part.messageId) return fetch(await getDiscordAttachmentUrl(channel, part.messageId))
  return null
}

function sliceResponseRange(response: Response, start: number, end: number, total: number): Response {
  const body = response.body
  if (!body) return response
  const reader = body.getReader()
  let offset = 0
  let remaining = end - start + 1
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        while (remaining > 0) {
          const { done, value } = await reader.read()
          if (done) {
            controller.close()
            return
          }
          let chunk = value
          if (offset + chunk.byteLength <= start) {
            offset += chunk.byteLength
            continue
          }
          if (offset < start) {
            chunk = chunk.subarray(start - offset)
            offset = start
          }
          if (chunk.byteLength > remaining) chunk = chunk.subarray(0, remaining)
          remaining -= chunk.byteLength
          offset += chunk.byteLength
          controller.enqueue(chunk)
          if (remaining === 0) {
            await reader.cancel().catch(() => {})
            controller.close()
          }
          return
        }
      } catch (error) {
        controller.error(error)
      }
    },
    cancel() {
      return reader.cancel()
    },
  })
  const headers = new Headers(response.headers)
  headers.delete('content-encoding')
  headers.set('Content-Range', `bytes ${start}-${end}/${total}`)
  headers.set('Content-Length', String(end - start + 1))
  return new Response(stream, { status: 206, headers })
}

function parseByteRange(value: string, total: number): { start: number; end: number } | null {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value)
  if (!match || (!match[1] && !match[2])) return null
  if (!match[1]) {
    const suffix = Number(match[2])
    if (!Number.isFinite(suffix) || suffix <= 0) return null
    return { start: Math.max(0, total - suffix), end: total - 1 }
  }
  const start = Number(match[1])
  const end = match[2] ? Number(match[2]) : total - 1
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) return null
  return { start, end: Math.min(end, total - 1) }
}

async function* chunkBytes(
  parts: ImgbedPart[],
  channel: NonNullable<Awaited<ReturnType<typeof resolveChannel>>>,
  range: { start: number; end: number } | null,
): AsyncGenerator<Uint8Array> {
  let cursor = 0
  for (const part of parts) {
    const size = Number(part.size ?? 0)
    const partStart = cursor
    const partEnd = cursor + size - 1
    cursor += size
    if (range && (partEnd < range.start || partStart > range.end)) continue
    const response = await fetchChunkPart(channel, part)
    if (!response?.ok) throw new Error('Chunked part unavailable')
    if (!response.body) throw new Error('Chunked part has no body')
    const reader = response.body.getReader()
    const skip = range ? Math.max(0, range.start - partStart) : 0
    let remaining = range ? Math.max(0, Math.min(size, range.end - partStart + 1) - skip) : size
    let skipped = 0
    try {
      while (remaining > 0) {
        const { done, value } = await reader.read()
        if (done) break
        let chunk = value
        if (skipped < skip) {
          const take = Math.min(skip - skipped, chunk.byteLength)
          skipped += take
          chunk = chunk.subarray(take)
        }
        if (!chunk.byteLength) continue
        const take = Math.min(remaining, chunk.byteLength)
        yield chunk.subarray(0, take)
        remaining -= take
      }
      if (remaining > 0) throw new Error('Chunked part ended before its declared size')
    } finally {
      await reader.cancel().catch(warnBodyCleanup)
    }
  }
}

async function chunkedResponse(file: ImgbedFile, channel: NonNullable<Awaited<ReturnType<typeof resolveChannel>>>, range: string | null, headers: Headers): Promise<Response | null> {
  const parts = (file.parts ?? []).toSorted((a, b) => a.index - b.index)
  if (!parts.length) return null
  const total = parts.reduce((sum, part) => sum + Number(part.size ?? 0), 0)
  headers.set('ETag', `"${file.createdAt}-${total}"`)
  const parsed = range ? parseByteRange(range, total) : null
  if (range && !parsed) return new Response('Range Not Satisfiable', { status: 416, headers: { 'Content-Range': `bytes */${total}` } })
  const length = parsed ? parsed.end - parsed.start + 1 : total
  if (parsed) headers.set('Content-Range', `bytes ${parsed.start}-${parsed.end}/${total}`)
  headers.set('Content-Length', String(length))
  const iterator = chunkBytes(parts, channel, parsed)
  const stream = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await iterator.next()
        if (done) controller.close()
        else controller.enqueue(value)
      } catch (error) {
        controller.error(error)
      }
    },
    async cancel() {
      await iterator.return(undefined)
    },
  })
  return new Response(stream, { status: parsed ? 206 : 200, headers })
}

async function transformResponse(
  env: AppBindings['Bindings'],
  response: Response,
  fileType: string,
  policy: ImgbedTransformPolicy,
  headers: Headers,
  head: boolean,
  outputFormat = fileType,
): Promise<Response> {
  const originalFallback = async (): Promise<Response> => {
    const contentRange = response.headers.get('content-range')
    const contentLength = response.headers.get('content-length')
    if (contentRange && !headers.has('Content-Range')) headers.set('Content-Range', contentRange)
    if (contentLength && !headers.has('Content-Length')) headers.set('Content-Length', contentLength)
    if (head) await response.body?.cancel().catch(warnBodyCleanup)
    return new Response(head ? null : response.body, { status: response.status, headers })
  }
  if (!env.IMAGES) {
    if (policy.fallback) return originalFallback()
    await response.body?.cancel().catch(warnBodyCleanup)
    return new Response('Image resizing is not configured', { status: 503 })
  }
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(fileType)) {
    if (policy.fallback) return originalFallback()
    await response.body?.cancel().catch(warnBodyCleanup)
    return new Response('Unsupported image type for resizing', { status: 415 })
  }
  if (response.status !== 200) {
    if (policy.fallback) return originalFallback()
    await response.body?.cancel().catch(warnBodyCleanup)
    return new Response('Image resizing requires a full response', { status: 416 })
  }
  const fallback = policy.fallback ? response.clone() : null
  try {
    const images = env.IMAGES as unknown as {
      input(body: ReadableStream): { transform(options: Record<string, unknown>): { output(options: Record<string, unknown>): Promise<{ response(): Response }> } }
    }
    const output = await images.input(response.body as ReadableStream)
      .transform({ ...(policy.width ? { width: policy.width } : {}), ...(policy.height ? { height: policy.height } : {}), ...(policy.fit ? { fit: policy.fit } : {}) })
      .output({ format: outputFormat })
    const transformed = output.response()
    const merged = imgbedTransformHeaders(headers, transformed, policy)
    if (outputFormat !== fileType) {
      const negotiatedEtag = headers.get('ETag')
      if (negotiatedEtag) merged.set('ETag', negotiatedEtag)
    }
    if (fallback) void fallback.body?.cancel().catch(warnBodyCleanup)
    if (head) void transformed.body?.cancel().catch(warnBodyCleanup)
    return new Response(head ? null : transformed.body, { status: transformed.status, headers: merged })
  } catch (error) {
    console.warn('[inkstone] image resize failed:', error)
    if (!fallback) return new Response('Image resizing failed', { status: 422 })
    if (head) {
      void fallback.body?.cancel().catch(warnBodyCleanup)
      return new Response(null, { status: fallback.status, headers })
    }
    return new Response(fallback.body, { status: fallback.status, headers })
  }
}

function acceptsImageType(accept: string, mime: string): boolean {
  return accept.split(',').some((part) => {
    const [type, ...params] = part.split(';').map((value) => value.trim().toLowerCase())
    if (type !== mime) return false
    const quality = params.find((param) => param.startsWith('q='))
    return !quality || Number(quality.slice(2)) > 0
  })
}

function negotiatedImageFormat(accept: string, fileType: string): string {
  for (const mime of ['image/avif', 'image/webp']) {
    if (mime === fileType) continue
    if (acceptsImageType(accept, mime)) return mime.split('/')[1]!
  }
  return ''
}

imgbedServeRoutes.get('/file/*', handleFile)
imgbedServeRoutes.on('HEAD', '/file/*', handleFile)

async function handleFile(c: Context<AppBindings>): Promise<Response> {
  const raw = c.req.path.replace(/^\/imgbed\/file\//, '')
  let id: string
  try { id = decodeURIComponent(raw) } catch { return new Response('Bad file id', { status: 400 }) }
  if (!id || id.includes('..') || id.includes('\\') || /[\u0000-\u001f]/.test(id)) return new Response('Bad file id', { status: 400 })
  const db = c.env.DB
  const row = await getFileRow(db, id)
  if (!row || row.deleted_at !== null) return new Response('File not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
  const file = rowToFile(row)
  const respond = (response: Response): Response => {
    if (c.req.method === 'GET' && (response.status === 200 || response.status === 206)) {
      const requestKey = c.req.header('cf-ray') ?? c.req.header('x-request-id') ?? crypto.randomUUID()
      if (shouldSampleAccess(requestKey)) {
        const weight = IMGBED_ACCESS_SAMPLE_DENOMINATOR
        const bytes = servedBytes(response, file) * weight
        const task = recordFileAccess(db, file.id, weight, bytes, file.createdAt).catch((error) => {
          imgbedMetric('warn', 'access_stats.failure', { fileId: file.id, error: error instanceof Error ? error.message : 'write_failed' })
        })
        try {
          c.executionCtx.waitUntil(task)
        } catch (error) {
          // Standalone Hono requests have no Worker lifecycle context. The write is already observed by
          // the catch above; production always registers it with waitUntil.
          imgbedMetric('warn', 'access_stats.failure', { stage: 'waitUntil', error: error instanceof Error ? error.message : 'missing_context' })
        }
      }
    }
    return response
  }
  const security = parseSecuritySettings(await getSettingsGroup(db, 'security'))
  const url = new URL(c.req.url)
  const shareToken = url.searchParams.get('share')
  const albumToken = url.searchParams.get('album')
  if (shareToken && albumToken) return new Response('Choose one share token', { status: 400, headers: { 'Cache-Control': 'no-store' } })
  if ((shareToken || albumToken) && url.searchParams.has('password')) {
    return new Response('Passwords are not accepted in URLs', { status: 400, headers: { 'Cache-Control': 'no-store' } })
  }
  let sharedAccess = false
  if (shareToken) {
    if (!isShareToken(shareToken)) return new Response('Share not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
    const share = await resolveFileShare(db, shareToken)
    if (!share || share.fileId !== id) return new Response('Share not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
    if (!await shareIsUnlocked(db, await readShareCookie(c, share.tokenHash), share)) {
      return new Response('Password required', { status: 401, headers: { 'Cache-Control': 'private, no-store', 'Vary': 'Cookie' } })
    }
    sharedAccess = true
  }
  if (albumToken) {
    if (!isShareToken(albumToken)) return new Response('Album share not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
    const share = await resolveAlbumShare(db, albumToken)
    if (!share || !await isFileInAlbum(db, share.id, id)) {
      return new Response('Album share not found', { status: 404, headers: { 'Cache-Control': 'no-store' } })
    }
    if (!await shareIsUnlocked(db, await readShareCookie(c, share.tokenHash), share)) {
      return new Response('Password required', { status: 401, headers: { 'Cache-Control': 'private, no-store', 'Vary': 'Cookie' } })
    }
    sharedAccess = true
  }
  const fromAdmin = url.searchParams.get('from') === 'admin'
  if (fromAdmin) await loadSession(c, async () => {})
  const actor = fromAdmin ? await resolveImgbedActor(c) : null
  if (fromAdmin && !canImgbedLibraryPreview(actor, file)) {
    // Members requesting files they do not own receive 404 to avoid revealing existence.
    const status = actor && actor.kind !== 'guest' ? 404 : 401
    return new Response(status === 404 ? 'File not found' : 'Admin authentication required', { status, headers: { 'Cache-Control': 'no-store' } })
  }
  const moderationVerified = !actor && await verifyInternalToken(db, 'moderation_preview_key', id, url.searchParams.get('moderation'))
  const adminPrivileged = isImgbedPrivilegedActor(actor) || moderationVerified
  const decision = fileAccessDecision({
    file, access: security.access,
    referer: c.req.header('referer') ?? null,
    requestHost: url.hostname,
    admin: adminPrivileged,
    fetchDest: c.req.header('sec-fetch-dest') ?? null,
  })
  if (!decision.allowed) return denied(decision.reason ?? 'blocked')
  if (file.source === 'external') {
    if (!sharedAccess) return respond(Response.redirect(file.externalLink ?? '', 302))
    return new Response(null, {
      status: 302,
      headers: { Location: file.externalLink ?? '', 'Cache-Control': 'private, no-store' },
    })
  }
  if (url.searchParams.get('thumbnail') === '1' && file.thumbnailKey && c.env.FILES) {
    const thumbnail = await c.env.FILES.get(file.thumbnailKey)
    if (thumbnail) {
      const headers = new Headers()
      thumbnail.writeHttpMetadata(headers)
      headers.set('Content-Type', 'image/webp')
      headers.set('Cache-Control', sharedAccess || moderationVerified ? 'private, no-store' : actor ? 'private, max-age=60' : 'public, max-age=300')
      headers.set('X-Content-Type-Options', 'nosniff')
      if (sharedAccess) headers.set('Vary', 'Cookie')
      if (c.req.method === 'HEAD') {
        await thumbnail.body?.cancel()
        return respond(new Response(null, { status: 200, headers }))
      }
      return respond(new Response(thumbnail.body, { status: 200, headers }))
    }
  }
  const transform = imgbedTransformPolicy(url.searchParams, security.access)
  if (!transform.ok) return new Response(transform.message, { status: transform.status, headers: { 'Cache-Control': 'no-store' } })
  const range = c.req.header('range') ?? null
  if (transform.policy.requested && range) return new Response('Image transformation cannot be combined with a range request', { status: 400, headers: { 'Cache-Control': 'no-store' } })
  const thumbnailFallback = url.searchParams.get('thumbnail') === '1' && !file.thumbnailKey && !range && !transform.policy.requested
    && security.access.imageTransformEnabled && Boolean(c.env.IMAGES) && ['image/jpeg', 'image/png', 'image/webp'].includes(file.fileType)

  const channel = await resolveChannel(c.env, db, file)
  if (!channel) return new Response('Channel is not configured', { status: 503 })
  const headers = imgbedResponseHeaders(file, {
    admin: Boolean(actor),
    download: url.searchParams.get('download') === '1',
    cacheControl: sharedAccess || moderationVerified ? 'private, no-store' : undefined,
  })
  if (sharedAccess) headers.set('Vary', 'Range, Cookie')
  if (file.isChunked) {
    const reconstructed = await chunkedResponse(file, channel, range, headers)
    if (!reconstructed) return new Response('Chunked file is incomplete', { status: 502 })
    if (thumbnailFallback) {
      reconstructed.headers.set('Vary', 'Range, Accept')
      return respond(await transformResponse(c.env, reconstructed, file.fileType, { requested: true, width: 480, height: 360, fit: 'cover', fallback: true }, reconstructed.headers, c.req.method === 'HEAD', 'webp'))
    }
    if (transform.policy.requested) {
      const transformed = await transformResponse(c.env, reconstructed, file.fileType, transform.policy, reconstructed.headers, c.req.method === 'HEAD')
      if (transformed !== reconstructed) return respond(transformed)
    }
    if (c.req.method === 'HEAD') {
      await reconstructed.body?.cancel().catch(warnBodyCleanup)
      return new Response(null, { status: reconstructed.status, headers: reconstructed.headers })
    }
    return respond(reconstructed)
  }
  let response: Response | null
  let fetchRange: string | null = range
  let validatedRange: { start: number; end: number } | null = null
  if (range) {
    const parsed = parseByteRange(range, file.sizeBytes)
    if (!parsed) {
      return new Response('Range Not Satisfiable', {
        status: 416,
        headers: { 'Content-Range': `bytes */${file.sizeBytes}`, 'Cache-Control': 'no-store' },
      })
    }
    validatedRange = parsed
    fetchRange = `bytes=${parsed.start}-${parsed.end}`
  }
  try {
    response = await getWholeFile(c.env, channel, file, fetchRange)
  } catch (error) {
    if (error instanceof StorageError) {
      const status = error.status === 404 || error.status === 416 || error.status === 413 || error.status === 503 ? error.status : 502
      return new Response(error.message, {
        status,
        headers: {
          'Cache-Control': 'no-store',
          ...(status === 416 ? { 'Content-Range': `bytes */${file.sizeBytes}` } : {}),
        },
      })
    }
    throw error
  }
  if (!response) return new Response('File not found', { status: 404 })
  if (validatedRange && response.status === 200 && response.body) {
    const sliced = sliceResponseRange(response, validatedRange.start, validatedRange.end, file.sizeBytes)
    response = sliced
  }
  const etag = response.headers.get('etag') ?? `"${file.createdAt}-${file.sizeBytes}"`
  const accept = c.req.header('accept') ?? ''
  const negotiatedFormat = !transform.policy.requested && !thumbnailFallback && security.access.imageTransformEnabled && !range && c.env.IMAGES
    && ['image/jpeg', 'image/png', 'image/webp'].includes(file.fileType)
    ? negotiatedImageFormat(accept, file.fileType)
    : ''
  const responseEtag = negotiatedFormat ? `${etag.replace(/"$/, '')}-${negotiatedFormat}"` : etag
  headers.set('ETag', responseEtag)
  if (negotiatedFormat) headers.set('Vary', 'Range, Accept')
  const inm = c.req.header('if-none-match')
  if (!thumbnailFallback && inm && inm === responseEtag) {
    await response.body?.cancel().catch(warnBodyCleanup)
    return new Response(null, { status: 304, headers })
  }
  const contentRange = response.headers.get('content-range')
  const contentLength = response.headers.get('content-length')
  if (contentRange) headers.set('Content-Range', contentRange)
  if (contentLength) headers.set('Content-Length', contentLength)
  if (thumbnailFallback) {
    headers.set('Vary', headers.get('Vary') ? `${headers.get('Vary')}, Accept` : 'Accept')
    return respond(await transformResponse(c.env, response, file.fileType, { requested: true, width: 480, height: 360, fit: 'cover', fallback: true }, headers, c.req.method === 'HEAD', 'webp'))
  }
  if (negotiatedFormat) {
    return transformResponse(c.env, response, file.fileType, { requested: false, fallback: true }, headers, c.req.method === 'HEAD', negotiatedFormat)
  }
  if (transform.policy.requested) {
    const transformed = await transformResponse(c.env, response, file.fileType, transform.policy, headers, c.req.method === 'HEAD')
    if (transformed !== response) return respond(transformed)
  }
  if (c.req.method === 'HEAD') {
    await response.body?.cancel().catch(warnBodyCleanup)
    return new Response(null, { status: response.status, headers })
  }
  return respond(new Response(response.body, { status: response.status, headers }))
}
