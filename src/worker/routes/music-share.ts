/**
 * A playlist's public face: one read-only projection behind an unguessable slug.
 *
 * The owner's account id, storage keys, provider ids and audio never cross this boundary. A slug is
 * generated on request and can be revoked; revoking it is the only thing that makes the address stop
 * answering, so nothing here may outlive a request in a cache except the cover image.
 */
import { Hono, type Context } from 'hono'
import { musicArtistNames } from '@shared/music/format'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { sha256Hex } from '../lib/encoding'
import { isValidSlug } from '../lib/id'
import { createMinuteBudget } from '../lib/rate-limit'
import { requestClientIp } from '../lib/request'
import { MusicStore, type MusicPlaylistItemEntry } from '../music/store'
import { meterPublicShareAcrossIsolates } from '../music/share-limiter'
import { readMusicObjectStream, requireMusicStorage } from '../music/storage'
import { verifySharePassword } from '../music/share-password'
import { signShareStreamToken, verifyShareStreamToken } from '../music/share-access'
import { serveMusicStream } from '../music/stream'
import type { Env } from '../env'

const PUBLIC_TRACKS_MAX = 500
const COVER_MIME_BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
}

export const musicSharePublicRoutes = new Hono<AppBindings>()

const PUBLIC_SHARE_LIMIT = 120
const PUBLIC_SHARE_IP_LIMIT = 300
const PUBLIC_SHARE_WINDOW_MS = 60_000
const PUBLIC_SHARE_MESSAGE = 'Too many requests for this shared playlist. Try again in a minute.'
const publicShareBudget = createMinuteBudget(PUBLIC_SHARE_LIMIT, PUBLIC_SHARE_MESSAGE)
const sharePasswordBudget = createMinuteBudget(12, 'Too many playlist password attempts. Try again in a minute.')
const activePublicStreams = new Map<string, number>()
const PUBLIC_STREAM_CONCURRENCY = 3
let warnedShareMemoryFallback = false

function shareSecret(env: Env): string | null {
  return env.MUSIC_SHARE_SECRET?.trim() || env.SHORTLINKS_SECRET?.trim() || null
}

function passwordFromRequest(c: Context<AppBindings>): string {
  return c.req.header('x-share-password') ?? c.req.query('password') ?? ''
}

function acquirePublicStream(key: string): () => void {
  const active = activePublicStreams.get(key) ?? 0
  if (active >= PUBLIC_STREAM_CONCURRENCY) {
    throw new ApiError(429, 'too_many_attempts', 'Too many concurrent streams for this shared playlist. Try again shortly.')
  }
  activePublicStreams.set(key, active + 1)
  let released = false
  return () => {
    if (released) return
    released = true
    const next = (activePublicStreams.get(key) ?? 1) - 1
    if (next <= 0) activePublicStreams.delete(key)
    else activePublicStreams.set(key, next)
  }
}

async function meterPublicShare(
  c: Context<AppBindings>,
  next: () => Promise<void>,
): Promise<void> {
  c.header('Cache-Control', 'no-store')
  const ip = requestClientIp(c)
  const slug = /\/playlists\/([^/]+)/.exec(c.req.path)?.[1]
    ?? c.req.path.split('/').filter(Boolean).at(-1)
    ?? 'index'
  const slugKey = await sha256Hex(slug)
  const enforce = async (key: string, limit: number): Promise<void> => {
    const shared = await meterPublicShareAcrossIsolates(c.env, key, limit, PUBLIC_SHARE_WINDOW_MS)
    if (shared) {
      if (!shared.allowed) {
        throw new ApiError(429, 'too_many_attempts', PUBLIC_SHARE_MESSAGE, {
          retryAfter: shared.retryAfter,
        })
      }
      return
    }
    if (!warnedShareMemoryFallback) {
      warnedShareMemoryFallback = true
      // Isolate-local metering is a best-effort fallback when the shared DO is unbound or unreachable:
      // log once without link keys or request URLs so operators notice weaker cross-isolate protection.
      console.warn('[inkstone] Music share limiter unavailable; using the in-memory sliding budget')
    }
    publicShareBudget(key)
  }
  await enforce(`ip:${ip}`, PUBLIC_SHARE_IP_LIMIT)
  await enforce(`link:${ip}:${slugKey}`, PUBLIC_SHARE_LIMIT)
  await next()
}

musicSharePublicRoutes.use('*', meterPublicShare)

musicSharePublicRoutes.get('/playlists/:slug', async (c) => {
  const found = await sharedPlaylist(c)
  const store = new MusicStore(c.env.DB, found.userId)
  const items: MusicPlaylistItemEntry[] = []
  let total = 0
  // The store caps one page at a hundred rows; the public projection walks pages up to its own ceiling.
  for (let page = 1; page <= PUBLIC_TRACKS_MAX / 100; page += 1) {
    const answer = await store.listPlaylistItems(found.playlist.id, { page, limit: 100 })
    if (!answer) break
    total = answer.total
    items.push(...answer.items)
    if (!answer.hasMore || items.length >= PUBLIC_TRACKS_MAX) break
  }
  const visible = items.slice(0, PUBLIC_TRACKS_MAX)
  const secret = shareSecret(c.env)
  const shareVersion = found.playlist.shareVersion ?? 1
  const streamMode = found.playlist.shareMode === 'stream' && Boolean(secret)
  const tracks = await Promise.all(visible.map(async (item) => {
    const base = {
      position: item.position,
      title: item.track.title,
      artists: musicArtistNames(item.track),
      album: item.track.album,
      durationMs: item.track.durationMs,
      format: item.track.format,
    }
    if (!streamMode || !secret || !item.track.r2Key) return base
    const { token } = await signShareStreamToken(secret, found.playlist.shareSlug ?? '', item.track.id, shareVersion)
    return {
      ...base,
      streamUrl: `/api/public/music/playlists/${encodeURIComponent(found.playlist.shareSlug ?? '')}/stream/${encodeURIComponent(item.track.id)}?token=${encodeURIComponent(token)}`,
    }
  }))
  const password = passwordFromRequest(c)
  return c.json({
    playlist: {
      name: found.playlist.name,
      description: found.playlist.description,
      coverUrl: publicCoverUrl(found.playlist.coverUrl, found.playlist.shareSlug, password),
      trackCount: found.playlist.trackCount,
      updatedAt: found.playlist.updatedAt,
      ...(found.playlist.shareMode === 'stream' ? { shareMode: 'stream' as const } : {}),
      ...(found.playlist.sharePasswordProtected ? { passwordProtected: true } : {}),
    },
    tracks,
    truncated: total > tracks.length,
  }, 200, { 'Cache-Control': 'no-store' })
})

musicSharePublicRoutes.get('/playlists/:slug/stream/:trackId', async (c) => {
  const found = await sharedPlaylist(c, true)
  if (found.playlist.shareMode !== 'stream') throw new ApiError(404, 'music_share_stream_invalid', 'This shared playlist does not allow audio streaming')
  const secret = shareSecret(c.env)
  if (!secret) throw new ApiError(503, 'music_share_stream_unconfigured', 'Public playlist streaming is not configured')
  const slug = c.req.param('slug') ?? ''
  const trackId = c.req.param('trackId') ?? ''
  const token = c.req.query('token') ?? ''
  const valid = await verifyShareStreamToken(secret, token, slug, trackId, found.playlist.shareVersion ?? 1)
  if (!valid) throw new ApiError(403, 'music_share_stream_invalid', 'This public playback link is invalid or expired')
  const store = new MusicStore(c.env.DB, found.userId)
  const track = await store.getTrack(trackId)
  if (!track?.r2Key) throw new ApiError(404, 'music_share_stream_invalid', 'This track is not available for public streaming')
  const release = acquirePublicStream(`${slug}:${requestClientIp(c)}`)
  try {
    const response = await serveMusicStream(c.env, track, c.req.raw)
    if (!response.body) {
      release()
      return response
    }
    const reader = response.body.getReader()
    const body = new ReadableStream<Uint8Array>({
      async pull(controller) {
        try {
          const { done, value } = await reader.read()
          if (done) {
            release()
            controller.close()
            return
          }
          if (value) controller.enqueue(value)
        } catch (error) {
          release()
          controller.error(error)
        }
      },
      async cancel(reason) {
        release()
        await reader.cancel(reason).catch(() => undefined)
      },
    })
    return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
  } catch (error) {
    release()
    throw error
  }
})

musicSharePublicRoutes.get('/playlists/:slug/cover', async (c) => {
  const found = await sharedPlaylist(c)
  const key = await new MusicStore(c.env.DB, found.userId).getPlaylistCoverKey(found.playlist.id)
  if (!key) throw ApiError.notFound('This playlist has no cover')
  requireMusicStorage(c.env)
  const object = await readMusicObjectStream(c.env, key)
  if (!object) throw ApiError.notFound('This playlist cover is no longer stored')
  const extension = key.split('.').pop()?.toLowerCase() ?? ''
  const headers = new Headers({
    'Content-Type': object.contentType ?? COVER_MIME_BY_EXTENSION[extension] ?? 'application/octet-stream',
    'Content-Disposition': 'inline',
    // Revoking the slug is the only way this address stops answering; a stored copy would outlive it.
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  if (object.size !== null) headers.set('Content-Length', String(object.size))
  return new Response(object.body as BodyInit, { headers })
})

async function sharedPlaylist(c: Context<AppBindings>, skipPassword = false) {
  const slug = c.req.param('slug') ?? ''
  if (!isValidSlug(slug)) throw ApiError.notFound('That shared playlist does not exist')
  const found = await new MusicStore(c.env.DB, '').findPlaylistByShareSlug(slug)
  if (!found) throw ApiError.notFound('That shared playlist does not exist')
  const expiresAt = found.playlist.shareExpiresAt ?? null
  if (expiresAt !== null && Date.now() >= expiresAt) {
    throw ApiError.notFound('That shared playlist does not exist')
  }
  if (!skipPassword && found.playlist.sharePasswordProtected) {
    const provided = passwordFromRequest(c)
    sharePasswordBudget(`${slug}:${requestClientIp(c)}`)
    if (!provided) throw new ApiError(401, 'music_share_password_required', 'This shared playlist requires a password')
    const stored = await new MusicStore(c.env.DB, '').playlistSharePasswordHash(found.playlist.id)
    if (!stored || !(await verifySharePassword(provided, stored))) {
      throw new ApiError(401, 'music_share_password_required', 'This shared playlist requires a password')
    }
  }
  return found
}

/** Uploaded covers point at the owner's private media route; the public page gets its own address. */
function publicCoverUrl(coverUrl: string, slug: string | null, password = ''): string {
  if (!slug) return ''
  if (coverUrl.startsWith('/api/music/media/cover/playlist/')) {
    const existing = cacheBust(coverUrl)
    const query = new URLSearchParams(existing ? existing.slice(1) : '')
    if (password) query.set('password', password)
    const suffix = query.toString()
    return `/api/public/music/playlists/${slug}/cover${suffix ? `?${suffix}` : ''}`
  }
  return /^https?:\/\//i.test(coverUrl) ? secureHttpUrl(coverUrl) : ''
}

/** Netease still hands out http:// covers; a public page and its OG tag must not be mixed content. */
function secureHttpUrl(value: string): string {
  return /^http:\/\//i.test(value) ? `https://${value.slice('http://'.length)}` : value
}

function cacheBust(coverUrl: string): string {
  const query = coverUrl.split('?', 2)[1]
  return query ? `?${query}` : ''
}

export const musicSharePageRoutes = new Hono<AppBindings>()

musicSharePageRoutes.use('*', meterPublicShare)

musicSharePageRoutes.get('/:slug', async (c) => {
  const slug = c.req.param('slug')
  if (!isValidSlug(slug)) return renderShell(c, null)

  const row = await new MusicStore(c.env.DB, '').getSharedPlaylistMeta(slug)
  return renderShell(c, row)
})

async function renderShell(
  c: Context<AppBindings>,
  row: { name: string; description: string; coverUrl: string; coverKey: string } | null,
) {
  const url = new URL(c.req.url)
  const shell = await c.env.ASSETS.fetch(new Request(new URL('/index.html', url.origin)))
  if (!shell.ok) return shell

  const siteName = c.env.APP_NAME || 'Inkstone'
  const title = row?.name || 'Shared playlist'
  const description = row?.description || `A playlist shared from ${siteName}`
  const slug = c.req.param('slug') ?? ''
  const image = row?.coverKey
    ? `<meta property="og:image" content="${escapeHtml(`${url.origin}/api/public/music/playlists/${slug}/cover`)}" />`
    : /^https?:\/\//i.test(row?.coverUrl ?? '')
      ? `<meta property="og:image" content="${escapeHtml(secureHttpUrl(row?.coverUrl ?? ''))}" />`
      : ''
  const meta = [
    `<title>${escapeHtml(title)} · ${escapeHtml(siteName)}</title>`,
    `<meta property="og:type" content="music.playlist" />`,
    `<meta property="og:title" content="${escapeHtml(title)}" />`,
    `<meta property="og:site_name" content="${escapeHtml(siteName)}" />`,
    `<meta property="og:description" content="${escapeHtml(description)}" />`,
    image,
    `<meta name="twitter:card" content="summary" />`,
    `<meta name="robots" content="noindex, nofollow" />`,
  ].filter(Boolean).join('\n    ')

  const shellHtml = (await shell.text()).replace(/<title>[\s\S]*?<\/title>/i, '')
  const headEnd = shellHtml.indexOf('</head>')
  const html = headEnd < 0
    ? shellHtml
    : `${shellHtml.slice(0, headEnd)}    ${meta}\n  ${shellHtml.slice(headEnd)}`
  return c.html(html, 200, { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' })
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}
