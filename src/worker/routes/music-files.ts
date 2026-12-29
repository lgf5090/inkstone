/**
 * Byte-serving routes for the music app.
 *
 * Every path here is owner-scoped: the track is looked up through `MusicStore`, whose queries all
 * carry the session's user id, so another account's id is a 404 and never a 403. Streaming is a GET
 * (and HEAD) and deliberately does not require the client header — an `<audio>` element cannot send
 * one. The stream itself lives in `music/stream.ts`; this file only resolves the track, its cover and
 * the export headers.
 */
import { Hono, type Context } from 'hono'
import { MUSIC_LIMITS, MUSIC_MIME_BY_FORMAT, isMusicFormat } from '@shared/music/constants'
import { parseMusicAlistProviderId, parseMusicWebdavProviderId, type MusicTrack } from '@shared/music/model'
import type { AppBindings, Env } from '../env'
import type { ApiErrorCode } from '@shared/types'
import { ApiError } from '../lib/errors'
import { contentDisposition } from '../lib/http-range'
import { readStreamWithinLimit } from '../lib/request'
import { spendCrossIsolateBudget } from '../lib/cross-isolate-limiter'
import { createMinuteBudget } from '../lib/rate-limit'
import { requireAuth } from '../middleware/auth'
import { MusicStore } from '../music/store'
import { musicProviderFor, mountIdOfTrack } from '../music/providers/account'
import { MusicProviderError } from '../music/providers/types'
import { isMusicSourceId } from '../music/providers/capabilities'
import { createMusicSourceResolver } from '../music/providers/source'
import { resolveMusicWebdav } from '../music/cloud/config'
import { fetchAlistStream, resolveAlistMount } from '../music/cloud/alist'
import { fetchMusicObject } from '../music/cloud/webdav'
import {
  MUSIC_COVER_CACHE_CONTROL,
  hasMusicStorage,
  headMusicObject,
  musicCoverThumbKey,
  readMusicObjectStream,
  requireMusicStorage,
  type MusicObjectStream,
} from '../music/storage'
import {
  fetchRelayableMusicSource,
  isAllowedMusicSourceHost,
  serveMusicStream,
} from '../music/stream'
import { logger } from '../lib/logger'
import { getTrackVariant } from '../music/repos/variants-repo'

const COVER_MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
}
const COVER_FETCH_TIMEOUT_MS = 15_000
const PROVIDER_COVER_LIMIT = 60
const PROVIDER_COVER_MESSAGE = 'Too many cover requests. Try again in a minute.'
const providerCoverBudget = createMinuteBudget(PROVIDER_COVER_LIMIT, PROVIDER_COVER_MESSAGE)
/** Raster formats only: an SVG from a cover host is markup, not a picture this route should relay. */
const COVER_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif'])
/** Netease's image CDN labels JPEG as `image/jpg`, which is not the registered `image/jpeg` type. */
const COVER_MIME_ALIASES: Record<string, string> = { 'image/jpg': 'image/jpeg' }
/** Netease's image CDN serves the same picture at a requested size; a card never needs the full file. */
const COVER_THUMBNAIL_HOST_SUFFIX = '.music.126.net'
const COVER_THUMBNAIL_QUERY = '500y500'
/**
 * A cover host whose proxied fetch just failed goes straight to the CDN for this long, so one dead
 * egress path cannot stall every card on the page behind its own header timeout.
 */
const COVER_DIRECT_FALLBACK_MS = 60_000
const coverDirectUntil = new Map<string, number>()

export const musicFileRoutes = new Hono<AppBindings>()

musicFileRoutes.use('*', requireAuth)

musicFileRoutes.get('/stream/:trackId', async (c) => {
  const id = c.req.param('trackId')
  if (!id || id.length > 128) throw ApiError.notFound('Track not found')
  const userId = c.get('userId')
  const caller = new MusicStore(c.env.DB, userId)
  const localTrack = await caller.getTrack(id) ?? await caller.findTrackByProviderId(id)
  const access = localTrack ? { ownerId: userId } : await caller.resolveTrackAccess(id)
  if (!access) throw ApiError.notFound('Track not found')
  const playbackUserId = access.ownerId
  // Content comes from the track owner's row, while getPlaybackTrack's account parameter reads the
  // caller's cookie ciphertext, settings and source override (accountUserId = userId above).
  const playback = await new MusicStore(c.env.DB, playbackUserId).getPlaybackTrack(id, userId)
  if (!playback) throw ApiError.notFound('Track not found')
  const { track, settings, cookieCiphertext, sourceOverride } = playback
  let response: Response
  if (settings?.transcodeQuality && settings.transcodeQuality !== 'off' && c.req.query('download') !== '1' && c.req.query('transcode') !== 'skip') {
    const ownerStore = new MusicStore(c.env.DB, playbackUserId)
    const variant = await getTrackVariant(ownerStore, track.id, 'transcode', settings.transcodeQuality)
    if (variant?.status === 'ready' && variant.r2Key) {
      response = await serveMusicStream(c.env, {
        ...track,
        r2Key: variant.r2Key,
        format: variant.format || track.format,
        sourceQuality: variant.quality,
      }, c.req.raw)
      return response
    }
  }
  if (track.provider === 'webdav') response = await serveWebdavTrack(c, track, playbackUserId)
  else if (track.provider === 'alist') response = await serveAlistTrack(c, track, playbackUserId)
  else {
    // Online platform cookies are sealed to the caller's id and must be opened by musicProviderFor
    // with that same id. Subsonic mounts belong to the track owner and keep the owner's mount store.
    const providerUserId = track.provider === 'subsonic' ? playbackUserId : userId
    const provider = track.r2Key ? undefined : await musicProviderFor(c.env, providerUserId, {
      spendBudget: false,
      ...(isMusicSourceId(track.provider) ? { source: track.provider } : {}),
      ...(track.provider === 'netease' ? { cookieCiphertext } : {}),
      ...(track.provider === 'subsonic' ? { mountId: mountIdOfTrack(track.providerId, track.providerMeta) } : {}),
    })
    const effectiveSettings = settings && (sourceOverride === 'official' || sourceOverride === 'custom')
      ? {
          ...settings,
          sourcePriority: [sourceOverride, ...settings.sourcePriority.filter((entry) => entry !== sourceOverride)] as Array<'official' | 'custom'>,
        }
      : settings
    const resolver = effectiveSettings ? createMusicSourceResolver(track, effectiveSettings, { allowedInsecureOrigin: c.env.MUSIC_ALLOW_INSECURE_RESOLVER_ORIGIN }) : undefined
    const quality = settings ? settings.sourceQuality[track.provider] ?? settings.quality : undefined
    const cacheKey = track.r2Key ? undefined : `${userId}:${track.id}:${quality ?? ''}:${settings?.quality ?? ''}:${resolver?.cacheKey ?? ''}`
    response = await serveMusicStream(c.env, track, c.req.raw, provider, quality, resolver, cacheKey)
  }
  return c.req.query('download') === '1' ? await musicDownloadResponse(response, track) : response
})

async function musicDownloadResponse(response: Response, track: MusicTrack): Promise<Response> {
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined)
    throw new ApiError(409, 'music_source_unavailable', 'This source cannot be downloaded through the app because it redirects to an external host.')
  }
  const headers = new Headers(response.headers)
  headers.set('Content-Disposition', contentDisposition('application/octet-stream', exportFilename(track)))
  headers.set('Cache-Control', 'private, no-store')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

/**
 * A WebDAV reference played through this worker.
 *
 * The client's Range is forwarded untouched; the upstream 206 is relayed and an upstream 200 stays a
 * 200 (the browser plays a full body just as well). Bytes are never held: the body is the upstream
 * stream. The reference embeds the target it was imported from, so a changed target is refused
 * rather than silently reading a same-named file from a different server.
 */
async function serveWebdavTrack(c: Context<AppBindings>, track: MusicTrack, ownerId: string): Promise<Response> {
  const reference = parseMusicWebdavProviderId(track.providerId)
  if (!reference) {
    throw new ApiError(
      502,
      'music_source_unavailable',
      'This track no longer points at a WebDAV file. Import it again from the cloud drive.',
    )
  }
  const contentType = isMusicFormat(track.format) ? MUSIC_MIME_BY_FORMAT[track.format] : null
  if (!contentType || !/^(?:audio|video)\//.test(contentType)) {
    throw new ApiError(502, 'music_source_unavailable', 'This WebDAV track has no playable media type.')
  }
  const store = new MusicStore(c.env.DB, ownerId)
  const ctx = await resolveMusicWebdav(c.env, store, ownerId)
  if (reference.targetId !== ctx.targetId) {
    throw new ApiError(
      502,
      'music_source_unavailable',
      'This track was imported from a different WebDAV target. Import it again from the cloud drive.',
    )
  }
  const request = c.req.raw
  const upstream = await fetchMusicObject(ctx, reference.path, request.headers.get('Range'), request.signal)
  const headers = new Headers({
    'Content-Type': contentType,
    'Content-Disposition': 'inline',
    'Accept-Ranges': 'bytes',
    // A reference can change under the reader; nothing here is immutable or shared.
    'Cache-Control': 'private, max-age=0',
    'X-Content-Type-Options': 'nosniff',
  })
  const length = upstream.headers.get('Content-Length')
  if (length) headers.set('Content-Length', length)
  if (upstream.status === 206) {
    const range = upstream.headers.get('Content-Range')
    if (range) headers.set('Content-Range', range)
  }
  const status = upstream.status === 206 ? 206 : 200
  return new Response(await bodyForMethod(request.method, upstream), { status, headers })
}

/** An Alist reference: the mount resolves a fresh download address on every play. */
async function serveAlistTrack(c: Context<AppBindings>, track: MusicTrack, ownerId: string): Promise<Response> {
  const reference = parseMusicAlistProviderId(track.providerId)
  if (!reference) {
    throw new ApiError(
      502,
      'music_source_unavailable',
      'This track no longer points at an Alist file. Import it again from the cloud drive.',
    )
  }
  const contentType = isMusicFormat(track.format) ? MUSIC_MIME_BY_FORMAT[track.format] : null
  if (!contentType || !/^(?:audio|video)\//.test(contentType)) {
    throw new ApiError(502, 'music_source_unavailable', 'This Alist track has no playable media type.')
  }
  const store = new MusicStore(c.env.DB, ownerId)
  const ctx = await resolveAlistMount(c.env, store, reference.mountId)
  const request = c.req.raw
  const upstream = await fetchAlistStream(ctx, reference.path, request.headers.get('Range'), request.signal)
  if (upstream.status >= 400) {
    await upstream.body?.cancel().catch(() => undefined)
    throw new ApiError(502, 'music_source_unavailable', 'The Alist file host refused this file.')
  }
  const headers = new Headers({
    'Content-Type': contentType,
    'Content-Disposition': 'inline',
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=0',
    'X-Content-Type-Options': 'nosniff',
  })
  const length = upstream.headers.get('Content-Length')
  if (length) headers.set('Content-Length', length)
  if (upstream.status === 206) {
    const range = upstream.headers.get('Content-Range')
    if (range) headers.set('Content-Range', range)
  }
  return new Response(await bodyForMethod(request.method, upstream), {
    status: upstream.status === 206 ? 206 : 200,
    headers,
  })
}

/** A HEAD answer has no body; cancel the upstream transfer instead of letting it run to completion. */
async function bodyForMethod(method: string, upstream: Response): Promise<BodyInit | null> {
  if (method !== 'HEAD') return upstream.body
  try {
    await upstream.body?.cancel()
  } catch (error) {
    logger.warn('routes/music-files', '[inkstone] HEAD cloud-music stream body could not be cancelled:', error)
  }
  return null
}

/**
 * A provider image, proxied so the browser never talks to the CDN directly.
 *
 * Discovery shelves carry cover URLs that expire and name an upstream host. Routing them through the
 * same allowlist and cache policy as track covers keeps a reader's address off the CDN and keeps the
 * image loader same-origin.
 */
musicFileRoutes.get('/provider-cover', async (c) => {
  const url = c.req.query('url') ?? ''
  if (!url || url.length > 2_048) throw ApiError.badRequest('A cover address is required')
  const userId = c.get('userId')
  providerCoverBudget(userId)
  await spendCrossIsolateBudget(c.env, `music:provider-cover:${userId}`, PROVIDER_COVER_LIMIT, PROVIDER_COVER_MESSAGE)
  return proxiedProviderCoverResponse(url, c.req.raw, c.env.MUSIC_COVER_HOSTS)
})

musicFileRoutes.get('/mount-cover', async (c) => {
  const mountId = c.req.query('mountId') ?? ''
  const coverId = c.req.query('coverId') ?? ''
  if (!mountId || mountId.length > 64 || !coverId || coverId.length > 256) {
    throw ApiError.badRequest('A valid mount and cover id are required')
  }
  providerCoverBudget(c.get('userId'))
  await spendCrossIsolateBudget(
    c.env,
    `music:mount-cover:${c.get('userId')}`,
    PROVIDER_COVER_LIMIT,
    PROVIDER_COVER_MESSAGE,
  )
  let provider
  try {
    provider = await musicProviderFor(c.env, c.get('userId'), { source: 'subsonic', mountId })
  } catch (error) {
    // Hide mount existence across users as 404 rather than surfacing internal provider codes.
    if (error instanceof Error && 'status' in error && ((error as { status: unknown }).status === 404 || (error as { status: unknown }).status === 409)) {
      throw ApiError.notFound('The Subsonic mount does not exist or is not active')
    }
    throw error
  }
  if (!provider.fetchCoverArt) throw ApiError.notFound('This mount cannot serve covers')
  try {
    return await provider.fetchCoverArt(coverId)
  } catch (error) {
    if (error instanceof MusicProviderError) {
      const status = error.status === 400 || error.status === 401 || error.status === 403 || error.status === 404
        || error.status === 409 || error.status === 410 || error.status === 413 || error.status === 415
        || error.status === 422 || error.status === 429 || error.status === 500 || error.status === 502
        || error.status === 503
        ? error.status
        : 502
      const code: ApiErrorCode = error.code === 'mount_required'
        ? 'music_mount_required'
        : error.code === 'source_unavailable'
          ? 'music_source_unavailable'
          : error.code === 'auth_required'
            ? 'music_provider_auth_required'
            : error.code === 'source_disabled'
              ? 'music_source_disabled'
              : error.code === 'not_found'
                ? 'not_found'
                : 'music_provider_unavailable'
      throw new ApiError(status, code, error.message)
    }
    throw error
  }
})

musicFileRoutes.get('/cover/:trackId', async (c) => {
  const track = await ownedTrack(c, 'trackId')

  if (track.coverKey && hasMusicStorage(c.env)) {
    const thumbRequested = c.req.query('w') === 'thumb'
    const keys = thumbRequested ? [musicCoverThumbKey(track.coverKey), track.coverKey] : [track.coverKey]
    for (const key of keys) {
      const stored = await storedMusicObjectResponse(
        c.env,
        key,
        c.req.header('if-none-match'),
        (object) => storedCoverResponse(object, track, c.req.header('if-none-match')),
      )
      if (stored) return stored
    }
  }
  if (track.coverUrl.startsWith('/api/music/media/mount-cover')) return c.redirect(track.coverUrl, 302)
  if (track.coverUrl) return proxiedProviderCoverResponse(track.coverUrl, c.req.raw, c.env.MUSIC_COVER_HOSTS)
  if (track.coverKey) requireMusicStorage(c.env)
  throw ApiError.notFound('This track has no cover')
})

/** A playlist cover uploaded by its owner: the same private cache as a track cover. */
musicFileRoutes.get('/cover/playlist/:playlistId', async (c) => {
  const id = c.req.param('playlistId')
  if (!id || id.length > 128) throw ApiError.notFound('Playlist not found')
  const caller = new MusicStore(c.env.DB, c.get('userId'))
  const access = await caller.resolvePlaylistAccess(id)
  if (!access) throw ApiError.notFound('Playlist not found')
  const store = access.ownerId === c.get('userId') ? caller : new MusicStore(c.env.DB, access.ownerId)
  const key = await store.getPlaylistCoverKey(id)
  if (!key) throw ApiError.notFound('This playlist has no cover')
  requireMusicStorage(c.env)
  const stored = await storedMusicObjectResponse(
    c.env,
    key,
    c.req.header('if-none-match'),
    (object) => storedImageResponse(object, key, c.req.header('if-none-match')),
  )
  if (stored) return stored
  throw ApiError.notFound('This playlist cover is no longer stored')
})

musicFileRoutes.get('/export/track/:id', async (c) => {
  // Original uploaded bytes are private to their owner; playlist collaboration grants playback and
  // track curation, never master-file export.
  const track = await ownedTrack(c, 'id', true)
  if (!track.r2Key) {
    throw new ApiError(409, 'music_source_unavailable', 'The track has no file stored in the music library')
  }
  requireMusicStorage(c.env)
  const object = await readMusicObjectStream(c.env, track.r2Key)
  if (!object) throw ApiError.notFound('The track file is no longer stored')

  const filename = exportFilename(track)
  const headers = new Headers({
    'Content-Type': trackMime(track) ?? object.contentType ?? 'application/octet-stream',
    'Content-Disposition': contentDisposition('application/octet-stream', filename),
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
    'Accept-Ranges': 'bytes',
  })
  if (object.size !== null) headers.set('Content-Length', String(object.size))
  return new Response(object.body as BodyInit, { headers })
})

async function ownedTrack(
  c: Context<AppBindings>,
  param: 'trackId' | 'id',
  ownerOnly = false,
): Promise<MusicTrack> {
  const id = c.req.param(param)
  // Provider ids are numeric or opaque strings, while a row this deployment created is a 26-char id.
  // Resolving the provider identity as a fallback is what lets a track played straight from search
  // stream before the reader has saved it to the library.
  if (!id || id.length > 128) throw ApiError.notFound('Track not found')
  const caller = new MusicStore(c.env.DB, c.get('userId'))
  const localTrack = await caller.getTrack(id) ?? await caller.findTrackByProviderId(id)
  if (ownerOnly) {
    if (!localTrack) throw ApiError.notFound('Track not found')
    return localTrack
  }
  const access = localTrack ? { ownerId: c.get('userId') } : await caller.resolveTrackAccess(id)
  if (!access) throw ApiError.notFound('Track not found')
  const store = access.ownerId === c.get('userId') ? caller : new MusicStore(c.env.DB, access.ownerId)
  const track = await store.getTrack(id) ?? await store.findTrackByProviderId(id)
  if (!track) throw ApiError.notFound('Track not found')
  return track
}

function storedCoverResponse(
  object: { body: ReadableStream<Uint8Array>; size: number | null; contentType: string | null; etag: string | null },
  track: MusicTrack,
  ifNoneMatch?: string,
): Response {
  return storedImageResponse(object, track.coverKey ?? '', ifNoneMatch)
}

function etagMatches(etag: string | null, ifNoneMatch?: string): boolean {
  return Boolean(etag && ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim() === etag))
}

async function storedMusicObjectResponse(
  env: Env,
  key: string,
  ifNoneMatch: string | undefined,
  render: (object: MusicObjectStream) => Response,
): Promise<Response | null> {
  if (ifNoneMatch) {
    const head = await headMusicObject(env, key)
    if (etagMatches(head?.etag ?? null, ifNoneMatch)) {
      return new Response(null, { status: 304, headers: { ETag: head!.etag! } })
    }
  }
  const object = await readMusicObjectStream(env, key)
  return object ? render(object) : null
}

export function storedImageResponse(
  object: { body: ReadableStream<Uint8Array>; size: number | null; contentType: string | null; etag: string | null },
  key: string,
  ifNoneMatch?: string,
): Response {
  const extension = key.split('.').pop()?.toLowerCase() ?? ''
  const contentType = object.contentType ?? COVER_MIME_BY_EXTENSION[extension] ?? 'application/octet-stream'
  const etag = object.etag
  if (etag && ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim() === etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        'Cache-Control': MUSIC_COVER_CACHE_CONTROL,
        'Vary': 'Cookie',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }
  const headers = new Headers({
    'Content-Type': contentType,
    'Content-Disposition': 'inline',
    'Cache-Control': MUSIC_COVER_CACHE_CONTROL,
    'Vary': 'Cookie',
    'X-Content-Type-Options': 'nosniff',
  })
  if (etag) headers.set('ETag', etag)
  if (object.size !== null) headers.set('Content-Length', String(object.size))
  return new Response(object.body as BodyInit, { headers })
}

/**
 * Whether a cover URL may be relayed: the Netease image CDN hosts, plus any bare host an operator
 * listed in `MUSIC_COVER_HOSTS`. Without the host list this endpoint would be an open image proxy.
 */
function isAllowedCoverHost(hostname: string, extraHosts?: string): boolean {
  if (isAllowedMusicSourceHost(hostname)) return true
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return (extraHosts ?? '').split(',')
    .map((entry) => entry.trim().toLowerCase().replace(/\.$/, ''))
    .some((entry) => entry.length > 0 && entry === host)
}

/**
 * Where a card may load a cover from when this deployment cannot fetch it: only the allowlisted
 * Netease CDN, over public HTTPS without credentials. An operator-added host stays on the proxy
 * because the page's CSP does not name it.
 */
function coverFallbackTarget(target: string): { host: string; url: string } | null {
  let parsed: URL
  try {
    parsed = new URL(target)
  } catch {
    return null
  }
  if (parsed.protocol !== 'https:' || (parsed.port && parsed.port !== '443')) return null
  if (!isAllowedMusicSourceHost(parsed.hostname)) return null
  parsed.username = ''
  parsed.password = ''
  return { host: parsed.hostname.toLowerCase(), url: parsed.toString() }
}

function directCoverRedirect(target: string): Response {
  return new Response(null, {
    status: 302,
    headers: {
      Location: target,
      'Cache-Control': 'private, no-store',
      'X-Cover-Direct': '1',
    },
  })
}

/**
 * A provider cover URL, proxied through the public-HTTPS guard. A URL outside the cover host
 * allowlist is refused before any fetch; the response stays capped at the cover ceiling and is
 * never shared. When the upstream fetch fails or answers a non-200, the Netease CDN address itself
 * is handed back as a redirect so the card still shows its picture; the reader's browser can reach
 * a CDN this Worker's egress cannot.
 */
function assertAllowedCoverUrl(raw: string, extraHosts?: string): void {
  let parsed: URL
  try {
    parsed = new URL(raw)
  } catch {
    throw ApiError.badRequest('The cover address is not a valid URL')
  }
  if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !isAllowedCoverHost(parsed.hostname, extraHosts)) {
    throw ApiError.forbidden('This cover host is not allowed')
  }
}

/**
 * Provider cover URLs arrive over both schemes. The browser page is HTTPS, so an HTTP cover is
 * mixed content; the relay policy also refuses it before the request. Netease's CDN answers HTTPS
 * for the same path, and its `param` query returns a card-sized file instead of a multi-megabyte
 * original. Other hosts are only upgraded, never resized.
 */
function coverFetchUrl(raw: string): string {
  let url: URL
  try {
    url = new URL(raw)
  } catch {
    return raw
  }
  if (url.protocol === 'http:') url.protocol = 'https:'
  if (url.hostname.toLowerCase().endsWith(COVER_THUMBNAIL_HOST_SUFFIX) && !url.searchParams.has('param')) {
    url.searchParams.set('param', COVER_THUMBNAIL_QUERY)
  }
  return url.toString()
}

async function proxiedProviderCoverResponse(url: string, request: Request, extraHosts?: string): Promise<Response> {
  assertAllowedCoverUrl(url, extraHosts)
  const fetchUrl = coverFetchUrl(url)
  const fallback = coverFallbackTarget(fetchUrl)
  if (fallback && (coverDirectUntil.get(fallback.host) ?? 0) > Date.now()) return directCoverRedirect(fallback.url)
  let upstream: Response
  try {
    upstream = await fetchRelayableMusicSource(fetchUrl, {
      headers: { Accept: 'image/*' },
      signal: AbortSignal.timeout(COVER_FETCH_TIMEOUT_MS),
    })
  } catch (error) {
    if (!fallback) throw error
    logger.warn(
      'routes/music-files',
      '[inkstone] Cover proxy fetch failed; redirecting to the cover CDN:',
      error instanceof Error ? error.message : error,
    )
    coverDirectUntil.set(fallback.host, Date.now() + COVER_DIRECT_FALLBACK_MS)
    return directCoverRedirect(fallback.url)
  }
  if (upstream.status !== 200) {
    await discardBody(upstream)
    if (fallback) {
      logger.warn('routes/music-files', '[inkstone] Cover proxy upstream answered', upstream.status, '; redirecting to the cover CDN')
      return directCoverRedirect(fallback.url)
    }
    throw new ApiError(502, 'music_source_unavailable', 'The cover could not be loaded')
  }
  const declaredType = (upstream.headers.get('content-type') ?? '').split(';', 1)[0]?.trim().toLowerCase() ?? ''
  const contentType = COVER_MIME_ALIASES[declaredType] ?? declaredType
  if (!COVER_MIME_TYPES.has(contentType)) {
    await discardBody(upstream)
    throw new ApiError(502, 'music_source_unavailable', 'The cover source did not return a supported image')
  }
  const declared = Number(upstream.headers.get('content-length') ?? '')
  if (Number.isFinite(declared) && declared > MUSIC_LIMITS.coverMaxBytes) {
    await discardBody(upstream)
    throw ApiError.tooLarge(`Covers must be ${Math.round(MUSIC_LIMITS.coverMaxBytes / (1024 * 1024))} MB or smaller.`)
  }
  const etag = upstream.headers.get('etag')
  const ifNoneMatch = request.headers.get('if-none-match')
  if (etag && ifNoneMatch && ifNoneMatch.split(',').some((tag) => tag.trim() === etag)) {
    await discardBody(upstream)
    return new Response(null, { status: 304, headers: { ETag: etag } })
  }
  const bytes = await readStreamWithinLimit(upstream.body, MUSIC_LIMITS.coverMaxBytes)
  if (bytes === null) {
    throw ApiError.tooLarge(`Covers must be ${Math.round(MUSIC_LIMITS.coverMaxBytes / (1024 * 1024))} MB or smaller.`)
  }
  const headers = new Headers({
    'Content-Type': contentType,
    'Content-Disposition': 'inline',
    'Cache-Control': 'private, max-age=3600',
    'Content-Length': String(bytes.byteLength),
    'X-Content-Type-Options': 'nosniff',
  })
  if (etag) headers.set('ETag', etag)
  return new Response(bytes, { headers })
}

async function discardBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  } catch {
    // The refused response is dropped with its body; nothing downstream reads it.
  }
}

function trackMime(track: MusicTrack): string | null {
  return isMusicFormat(track.format) ? MUSIC_MIME_BY_FORMAT[track.format] : null
}

function exportFilename(track: MusicTrack): string {
  const extension = isMusicFormat(track.format)
    ? track.format
    : track.r2Key?.split('.').pop()?.toLowerCase() ?? 'bin'
  return `${track.title || 'track'}.${extension}`
}
