/**
 * The image cache behind the YouTube rows.
 *
 * A list of fifty rows would otherwise ask Google for fifty pictures on every render. Thumbnails,
 * channel icons and comment avatars are fetched once, validated, and kept in R2 under the fixed
 * `YouTube/` prefix; a deployment without R2 still gets the picture, but with a short-lived cache
 * header and no write. Video thumbnails are public and shared; channel icons are validated against
 * the requesting saved source before a shared cache entry is reused.
 */
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { NO_REDIRECT } from '../lib/no-redirect'
import { readStreamWithinLimit } from '../lib/request'

const FETCH_TIMEOUT_MS = 15_000
const MAX_IMAGE_BYTES = 2 * 1024 * 1024
const CACHED_MAX_AGE_SECONDS = 86_400
const CACHED_TTL_MS = CACHED_MAX_AGE_SECONDS * 1_000
const PASSTHROUGH_MAX_AGE_SECONDS = 3_600
const IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif'])

export const THUMBNAIL_PREFIX = 'YouTube/images/thumbnails/'
export const CHANNEL_ICON_PREFIX = 'YouTube/icons/channels/'
export const AVATAR_PREFIX = 'YouTube/images/avatars/'
export const PREVIEW_PREFIX = 'YouTube/images/previews/'
export const THUMBNAIL_SOURCE_BASE = 'https://i.ytimg.com/vi'
export const CHANNEL_ICON_HOSTS = new Set(['yt3.googleusercontent.com', 'yt3.ggpht.com'])
export const YOUTUBE_IMAGE_HOSTS = new Set([...CHANNEL_ICON_HOSTS, 'i.ytimg.com'])

export function thumbnailKey(videoId: string): string {
  return `${THUMBNAIL_PREFIX}${videoId}.jpg`
}

function isLoopbackHost(hostname: string): boolean {
  const name = hostname.toLowerCase()
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]'
}

/** The image origin a deployment may route through its own local adapter. */
export function youtubeImageBase(env: Env): string {
  const raw = (env.YOUTUBE_IMAGE_BASE ?? '').trim() || THUMBNAIL_SOURCE_BASE
  let url: URL
  try {
    url = new URL(raw)
  }
  catch {
    throw new ApiError(500, 'internal', 'YOUTUBE_IMAGE_BASE must be an https URL')
  }
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && isLoopbackHost(url.hostname))) {
    throw new ApiError(500, 'internal', 'YOUTUBE_IMAGE_BASE must use https (http is only allowed for a loopback host)')
  }
  if (url.username || url.password || url.search || url.hash) {
    throw new ApiError(500, 'internal', 'YOUTUBE_IMAGE_BASE may not carry credentials, a query or a fragment')
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

export function thumbnailSource(videoId: string, base: string = THUMBNAIL_SOURCE_BASE): string {
  return `${base}/${videoId}/mqdefault.jpg`
}

export function channelIconKey(channelId: string): string {
  return `${CHANNEL_ICON_PREFIX}${channelId}.jpg`
}

export async function avatarCacheKey(source: string): Promise<string> {
  return await remoteImageKey(AVATAR_PREFIX, source)
}

export async function previewImageKey(source: string): Promise<string> {
  return await remoteImageKey(PREVIEW_PREFIX, source)
}

async function remoteImageKey(prefix: string, source: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(source))
  const hex = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('')
  return `${prefix}${hex}.jpg`
}

export async function deleteChannelIconCache(env: Env, channelId: string): Promise<void> {
  if (!env.FILES) return
  const key = channelIconKey(channelId)
  try {
    await env.FILES.delete(key)
  }
  catch (error) {
    console.warn('[youtube] channel icon cache delete failed', key, error)
  }
}

/**
 * The icon address a saved channel row may be fetched from.
 *
 * The snapshot is written by the client, so its `thumbnailUrl` is not trusted as a fetch target: only
 * an https address on one of Google's two image hosts is allowed, and anything else is refused
 * before the network is touched.
 */
export function channelIconSource(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(404, 'youtube_not_found', 'The saved channel has no icon')
  }
  return allowedImageSource(value, 'The saved channel icon address', CHANNEL_ICON_HOSTS)
}

export function avatarSource(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, 'bad_request', 'The avatar address is not valid')
  }
  return allowedImageSource(value, 'The avatar address', CHANNEL_ICON_HOSTS)
}

export function previewImageSource(value: unknown): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new ApiError(400, 'bad_request', 'The image address is not valid')
  }
  return allowedImageSource(value, 'The image address', YOUTUBE_IMAGE_HOSTS)
}

function allowedImageSource(value: string, label: string, hosts: ReadonlySet<string>): string {
  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    throw new ApiError(400, 'bad_request', `${label} is not valid`)
  }
  if (
    url.protocol !== 'https:'
    || Boolean(url.username)
    || Boolean(url.password)
    || !hosts.has(url.hostname.toLowerCase())
  ) {
    throw new ApiError(400, 'bad_request', `${label} is not allowed`)
  }
  return url.href
}

function normalizeImageType(value: string): string | null {
  const type = value.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return IMAGE_TYPES.has(type) ? type : null
}

function imageHeaders(contentType: string, maxAgeSeconds: number, etag: string | null): Headers {
  const headers = new Headers({
    'Content-Type': contentType,
    'Cache-Control': `private, max-age=${maxAgeSeconds}`,
    'X-Content-Type-Options': 'nosniff',
  })
  if (etag) headers.set('ETag', etag)
  return headers
}

function matchesIfNoneMatch(header: string | null | undefined, etag: string | null): boolean {
  if (!header || !etag) return false
  const trim = (value: string) => value.trim().replace(/^W\//, '')
  if (header.trim() === '*') return true
  const target = trim(etag)
  return header.split(',').some((candidate) => trim(candidate) === target)
}

function notModifiedResponse(headers: Headers): Response {
  const conditional = new Headers()
  const etag = headers.get('ETag')
  const cacheControl = headers.get('Cache-Control')
  if (etag) conditional.set('ETag', etag)
  if (cacheControl) conditional.set('Cache-Control', cacheControl)
  return new Response(null, { status: 304, headers: conditional })
}

function usableCachedImage(
  cached: R2ObjectBody,
  source: string,
): { contentType: string, maxAgeSeconds: number } | null {
  if (cached.size === 0 || cached.size > MAX_IMAGE_BYTES) return null
  if (cached.customMetadata?.source !== source) return null
  const fetchedAt = Date.parse(cached.customMetadata.fetchedAt ?? '')
  const age = Date.now() - fetchedAt
  if (!Number.isFinite(fetchedAt) || age < 0 || age >= CACHED_TTL_MS) return null
  const contentType = normalizeImageType(cached.httpMetadata?.contentType ?? '')
  if (!contentType) return null
  return {
    contentType,
    maxAgeSeconds: Math.max(1, Math.ceil((CACHED_TTL_MS - age) / 1_000)),
  }
}

async function discardCachedImage(cached: R2ObjectBody): Promise<void> {
  try {
    await cached.body?.cancel()
  }
  catch {
    console.warn('[youtube] cached image body disposal failed', cached.key)
  }
}

async function discard(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  }
  catch {
    // The refused body is dropped with the response; nothing downstream reads it.
  }
}

async function fetchImage(source: string): Promise<Response> {
  let response: Response
  try {
    response = await fetch(source, {
      headers: { accept: 'image/jpeg, image/png, image/webp, image/gif' },
      redirect: NO_REDIRECT,
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    })
  }
  catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    throw new ApiError(
      502,
      'youtube_upstream',
      timedOut ? 'The image source did not answer within 15 seconds' : 'The image source could not be reached',
    )
  }
  if (response.status === 404) {
    await discard(response)
    throw new ApiError(404, 'youtube_not_found', 'The image was not found')
  }
  if (!response.ok) {
    await discard(response)
    throw new ApiError(502, 'youtube_upstream', `The image source answered ${response.status}`)
  }
  return response
}

async function storeImage(
  bucket: R2Bucket,
  key: string,
  bytes: Uint8Array,
  contentType: string,
  source: string,
): Promise<string | null> {
  try {
    const object = await bucket.put(key, bytes, {
      httpMetadata: {
        contentType,
        cacheControl: `private, max-age=${CACHED_MAX_AGE_SECONDS}`,
      },
      customMetadata: {
        source,
        fetchedAt: new Date().toISOString(),
      },
    })
    return object.httpEtag || `"${object.etag}"`
  }
  catch (error) {
    // The picture is already in hand; a cache that refused the write costs a refetch next time and
    // must not fail the reader's request, but it is still reported.
    console.warn('[youtube] image cache write failed', key, error)
    return null
  }
}

/**
 * Serve one image: R2 first, then the validated source, then write the bytes back.
 *
 * A zero-byte object is treated as a miss, because an interrupted write leaves a key that exists but
 * cannot be shown. Without an R2 binding nothing is written and the cache header is the short one.
 */
export async function serveYouTubeImage(
  env: Env,
  key: string,
  source: string,
  ifNoneMatch?: string | null,
): Promise<Response> {
  const bucket = env.FILES
  if (bucket) {
    const cached = await bucket.get(key)
    if (cached) {
      const usable = usableCachedImage(cached, source)
      if (usable) {
        const etag = cached.httpEtag || `"${cached.etag}"`
        const headers = imageHeaders(usable.contentType, usable.maxAgeSeconds, etag)
        if (matchesIfNoneMatch(ifNoneMatch, etag)) {
          await discardCachedImage(cached)
          return notModifiedResponse(headers)
        }
        headers.set('Content-Length', String(cached.size))
        return new Response(cached.body as BodyInit, { headers })
      }
      await discardCachedImage(cached)
    }
  }

  const upstream = await fetchImage(source)
  const contentType = normalizeImageType(upstream.headers.get('content-type') ?? '')
  if (!contentType) {
    await discard(upstream)
    throw new ApiError(502, 'youtube_upstream', 'The image source did not return a supported image')
  }
  const declared = Number(upstream.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > MAX_IMAGE_BYTES) {
    await discard(upstream)
    throw new ApiError(502, 'youtube_upstream', 'The image is too large to cache')
  }
  let bytes: Uint8Array | null
  try {
    bytes = await readStreamWithinLimit(upstream.body, MAX_IMAGE_BYTES)
  }
  catch {
    throw new ApiError(502, 'youtube_upstream', 'The image source returned an unreadable image')
  }
  if (bytes === null || bytes.byteLength === 0) {
    throw new ApiError(502, 'youtube_upstream', 'The image source returned an unreadable image')
  }

  if (!bucket) {
    return new Response(bytes as BodyInit, {
      headers: imageHeaders(contentType, PASSTHROUGH_MAX_AGE_SECONDS, null),
    })
  }
  const etag = await storeImage(bucket, key, bytes, contentType, source)
  if (matchesIfNoneMatch(ifNoneMatch, etag)) {
    return notModifiedResponse(imageHeaders(contentType, CACHED_MAX_AGE_SECONDS, etag))
  }
  return new Response(bytes as BodyInit, {
    headers: imageHeaders(contentType, CACHED_MAX_AGE_SECONDS, etag),
  })
}
