import { Hono, type Context } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readFormDataWithinLimit, readJson, requestClientIp } from '../lib/request'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { sha256Hex } from '../lib/encoding'
import { normalizeLinkUrl } from '@shared/nav/model'
import { MUSIC_COVER_MIME_BY_EXTENSION } from '@shared/music/constants'
import { verifyPassword } from '../lib/password'
import { MusicStore } from '../music/store'
import { MUSIC_COVER_CACHE_CONTROL, readMusicObjectStream } from '../music/storage'
import { serveMusicStream } from '../music/stream'
import { renderSVG } from 'uqr'
import { clearUnlockAttempts, guardUnlockAttempt, issueUnlockToken, unlockExpiry, unlockNotConfigured, verifyUnlockToken } from './unlock'
import { uploadMedia } from './media'
import { canReadBlogAsset } from './asset-access'
import { listPublicCollection } from './collections'
import { applyFriend, listPublicFriends, resolveFriendIcon } from './friends'
import { verifyBlogMediaToken, blogMusicPublicScope, isTrackInBlogMusicScope } from './music-library'
import { findPublishedPostByAlias } from './public-store'
import { loadBlogSettings } from './settings-store'
import { aliasTarget, ownerId } from './public-route-utils'

export const blogPublicResourceRoutes = new Hono<AppBindings>()

blogPublicResourceRoutes.get('/assets/:id', async (c) => {
  const userId = await ownerId(c)
  const row = await c.env.DB
    .prepare(`SELECT object_key, mime, kind FROM blog_assets WHERE user_id = ?1 AND id = ?2`)
    .bind(userId, c.req.param('id'))
    .first<{ object_key: string; mime: string; kind: string }>()
  if (!row) throw ApiError.notFound('Asset not found')
  if (!await canReadBlogAsset(c.env, c.env.DB, userId, c.req.param('id'), c.req.header('x-blog-unlock'), c.req.header('x-blog-album-unlock'))) {
    throw ApiError.notFound('Asset not found')
  }
  if (!c.env.FILES) throw new ApiError(503, 'storage_unavailable', 'Blog storage is not configured')
  const object = await c.env.FILES.get(row.object_key)
  if (!object) throw ApiError.notFound('Asset not found')
  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Type': row.mime || object.httpMetadata?.contentType || 'application/octet-stream',
      'Cache-Control': row.kind === 'pending-icon' ? 'no-store' : 'public, max-age=31536000, immutable',
      'X-Content-Type-Options': 'nosniff',
      ...(object.httpEtag ? { ETag: object.httpEtag } : {}),
    },
  })
})

blogPublicResourceRoutes.get('/redirect', async (c) => {
  const userId = await ownerId(c)
  const from = c.req.query('path') ?? ''
  if (!from.startsWith('/')) return c.json({ found: false })
  const path = from.split('?')[0]
  const row = await c.env.DB.prepare(
    `SELECT to_slug, status FROM blog_redirects WHERE user_id = ?1 AND from_slug = ?2`,
  ).bind(userId, path).first<{ to_slug: string; status: number }>()
  // An explicit redirect always wins; an article alias is the fallback for paths the redirect table
  // does not own. Both are site-relative, so the blog can append its own query and stay on origin.
  if (row) return c.json({ found: true, to: row.to_slug, status: row.status }, 200, { 'Cache-Control': 'public, max-age=0, s-maxage=60' })
  let aliasPath = path
  try {
    aliasPath = decodeURIComponent(path)
  } catch {
    // A malformed escape must not become a 500: the raw path simply will not match an alias.
  }
  const aliasRow = await findPublishedPostByAlias(c.env.DB, userId, aliasPath)
  if (!aliasRow) return c.json({ found: false })
  const settings = await loadBlogSettings(c.env.DB, userId)
  const permalinkEnabled = (settings.permalink as { enable?: boolean }).enable === true
  return c.json(
    { found: true, to: aliasTarget(aliasRow, permalinkEnabled), status: 301 },
    200,
    { 'Cache-Control': 'public, max-age=0, s-maxage=60' },
  )
})

blogPublicResourceRoutes.post('/collections/albums/:slug/unlock', async (c) => {
  const userId = await ownerId(c)
  const album = await c.env.DB.prepare(
    `SELECT id, password_hash, password_hint FROM blog_albums WHERE user_id = ?1 AND slug = ?2 AND published_at IS NOT NULL AND published_at <= ?3`,
  ).bind(userId, c.req.param('slug'), Date.now()).first<{ id: string; password_hash: string | null; password_hint: string }>()
  if (!album) throw ApiError.notFound('Album not found')
  if (!album.password_hash) return c.json({ token: null, notProtected: true }, 200, { 'Cache-Control': 'no-store' })
  const body = await readJson<{ password?: unknown }>(c, 4096)
  const password = typeof body.password === 'string' ? body.password : ''
  const target = `album:${album.id}`
  const ip = requestClientIp(c)
  await guardUnlockAttempt(c.env.DB, target, ip)
  if (!(await verifyPassword(password, album.password_hash))) throw new ApiError(403, 'wrong_password', 'Incorrect password')
  await clearUnlockAttempts(c.env.DB, target, ip)
  const token = await issueUnlockToken(c.env, target, album.password_hash)
  if (!token) throw unlockNotConfigured()
  return c.json({ token, expiresAt: unlockExpiry() }, 200, { 'Cache-Control': 'no-store' })
})

blogPublicResourceRoutes.get('/collections/albums/:slug', async (c) => {
  const userId = await ownerId(c)
  const album = await c.env.DB.prepare(
    `SELECT * FROM blog_albums WHERE user_id = ?1 AND slug = ?2 AND published_at IS NOT NULL AND published_at <= ?3`,
  ).bind(userId, c.req.param('slug'), Date.now()).first<Record<string, unknown>>()
  if (!album) throw ApiError.notFound('Album not found')
  if (typeof album.password_hash === 'string' && album.password_hash
    && !(await verifyUnlockToken(c.env, `album:${album.id}`, c.req.header('x-blog-album-unlock'), album.password_hash))) {
    throw new ApiError(403, 'forbidden', 'This album is protected', { protected: true, hint: album.password_hint })
  }
  const { results: photos } = await c.env.DB.prepare(
    `SELECT id, asset_id, caption, alt, taken_at, position FROM blog_photos
     WHERE user_id = ?1 AND album_id = ?2 ORDER BY position, id`,
  ).bind(userId, String(album.id)).all<{ id: string; asset_id: string; caption: string; alt: string; taken_at: string; position: number }>()
  return c.json({
    album: {
      id: album.id, slug: album.slug, title: album.title, description: album.description,
      coverUrl: album.cover_asset_id ? `/api/blog/assets/${album.cover_asset_id}` : null,
      date: album.date, location: album.location,
      tags: (() => { try { const parsed = JSON.parse(String(album.tags ?? '[]')) as unknown; return Array.isArray(parsed) ? parsed : [] } catch { return [] } })(),
      layout: typeof album.layout === 'string' && album.layout ? album.layout : 'grid',
      columns: album.columns, publishedAt: album.published_at,
    },
    photos: photos.map((photo) => ({
      id: photo.id, assetId: photo.asset_id, url: `/api/blog/assets/${photo.asset_id}`,
      caption: photo.caption, alt: photo.alt, takenAt: photo.taken_at, position: photo.position,
    })),
  }, 200, { 'Cache-Control': 'no-store' })
})

blogPublicResourceRoutes.get('/collections/compass', async (c) => {
  const userId = await ownerId(c)
  const { results: shelves } = await c.env.DB.prepare(
    `SELECT id, key, name, icon, blurb, position FROM blog_compass_shelves WHERE user_id = ?1 ORDER BY position, name`,
  ).bind(userId).all<Record<string, unknown>>()
  const { results: entries } = await c.env.DB.prepare(
    `SELECT shelf_id, label, href, note, icon, image, position FROM blog_compass_entries
     WHERE user_id = ?1 ORDER BY position, label`,
  ).bind(userId).all<Record<string, unknown>>()
  const byShelf = new Map<string, Record<string, unknown>[]>()
  for (const entry of entries) {
    const key = String(entry.shelf_id)
    const list = byShelf.get(key) ?? []
    list.push(entry)
    byShelf.set(key, list)
  }
  return c.json({
    items: shelves.map((shelf) => ({ ...shelf, entries: byShelf.get(String(shelf.id)) ?? [] })),
  }, 200, { 'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300' })
})

blogPublicResourceRoutes.get('/friends', async (c) => {
  const userId = await ownerId(c)
  return c.json(await listPublicFriends(c.env.DB, userId), 200, {
    'Cache-Control': 'no-store',
  })
})

blogPublicResourceRoutes.post('/friends/apply', async (c) => {
  const userId = await ownerId(c)
  const body = await readJson<Record<string, unknown>>(c, 16 * 1024)
  if (typeof body.website === 'string' && body.website.trim()) {
    throw ApiError.badRequest('Invalid friend application')
  }
  const ipKey = `blog-friend-apply:${await sha256Hex(`${requestClientIp(c)}|${userId}`)}`
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: ipKey, maxAttempts: 5, windowMs: 60 * 60 * 1000, lockMs: 60 * 60 * 1000 }]),
    'Too many friend requests',
  )
  try {
    return c.json(await applyFriend(c.env.DB, userId, body), 201)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw ApiError.badRequest(error instanceof Error ? error.message : 'Check the friend application fields')
  }
})

blogPublicResourceRoutes.post('/friends/icon', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, 4096)
  const url = typeof body.url === 'string' ? body.url : ''
  const ipKey = `blog-friend-icon:${await sha256Hex(`${requestClientIp(c)}|${url}`)}`
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: ipKey, maxAttempts: 20, windowMs: 60 * 60 * 1000, lockMs: 10 * 60 * 1000 }]),
    'Too many icon requests',
  )
  try {
    return c.json({ icon: await resolveFriendIcon(url) })
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw ApiError.badRequest('The icon could not be read')
  }
})

blogPublicResourceRoutes.post('/friends/icon-upload', async (c) => {
  const userId = await ownerId(c)
  const ipKey = `blog-friend-icon-upload:${await sha256Hex(`${requestClientIp(c)}|${userId}`)}`
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: ipKey, maxAttempts: 10, windowMs: 60 * 60 * 1000, lockMs: 30 * 60 * 1000 }]),
    'Too many icon uploads',
  )
  const form = await readFormDataWithinLimit(c.req, 256 * 1024 + 64 * 1024).catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) throw ApiError.badRequest('Choose an image file')
  if (file.size <= 0 || file.size > 256 * 1024) throw ApiError.badRequest('The icon must be at most 256 KB')
  if (!/^image\/(png|jpeg|gif|webp|avif)$/i.test(file.type)) throw ApiError.badRequest('Choose a PNG, JPEG, GIF, WebP or AVIF image')
  try {
    const item = await uploadMedia({ FILES: c.env.FILES }, c.env.DB, userId, file, Date.now(), { pendingIcon: true, maxBytes: 256 * 1024 })
    return c.json({ icon: item.url }, 201)
  } catch (error) {
    throw ApiError.badRequest(error instanceof Error ? error.message : 'The icon could not be stored')
  }
})

blogPublicResourceRoutes.get('/friends/qr', async (c) => {
  const raw = (c.req.query('url') ?? '').trim().slice(0, 2048)
  const url = normalizeLinkUrl(raw)
  if (!url || !/^https?:\/\//i.test(url)) throw ApiError.badRequest('Enter a valid http(s) address')
  const svg = renderSVG(url, { ecc: 'M', border: 2 })
  return new Response(svg, {
    status: 200,
    headers: {
      'content-type': 'image/svg+xml; charset=utf-8',
      'cache-control': 'public, max-age=300',
      'x-content-type-options': 'nosniff',
    },
  })
})

async function publicMusicTrack(c: Context<AppBindings>, kind: 'audio' | 'cover') {
  const userId = await ownerId(c)
  const trackId = c.req.param('trackId') ?? ''
  const settings = await loadBlogSettings(c.env.DB, userId)
  const scope = blogMusicPublicScope(settings.music)
  if (!scope.active) throw ApiError.notFound('Blog music library is not enabled')
  if (!trackId || !(await verifyBlogMediaToken(c.env, kind, userId, trackId, c.req.query('t'), Date.now(), scope.version))) {
    throw ApiError.forbidden('The music link is invalid or has expired')
  }
  if (!(await isTrackInBlogMusicScope(c.env.DB, userId, trackId, scope))) {
    throw ApiError.notFound('Track is not in the public music scope')
  }
  const track = await new MusicStore(c.env.DB, userId).getTrack(trackId)
  if (!track || !track.r2Key) throw ApiError.notFound('Track not found')
  return track
}

/**
 * The owner's audio, read through a short-lived token instead of an R2 key.
 *
 * `serveMusicStream` keeps its Range/ETag handling, so the browser seeks normally; the response stays
 * private because the token is per-track rather than a public object address.
 */
blogPublicResourceRoutes.get('/music/audio/:trackId', async (c) => {
  const track = await publicMusicTrack(c, 'audio')
  return serveMusicStream(c.env, track, c.req.raw)
})

/** A cover image behind the same token; an uploaded cover is the only image read from R2 here. */
blogPublicResourceRoutes.get('/music/cover/:trackId', async (c) => {
  const track = await publicMusicTrack(c, 'cover')
  if (!track.coverKey) throw ApiError.notFound('This track has no stored cover')
  const object = await readMusicObjectStream(c.env, track.coverKey)
  if (!object) throw ApiError.notFound('This track cover is no longer stored')
  const extension = track.coverKey.split('.').pop()?.toLowerCase() ?? ''
  const etag = object.etag
  if (etag && c.req.header('if-none-match')?.split(',').some((tag) => tag.trim() === etag)) {
    return c.body(null, 304, {
      ETag: etag,
      'Cache-Control': MUSIC_COVER_CACHE_CONTROL,
      'X-Content-Type-Options': 'nosniff',
    })
  }
  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Type': object.contentType ?? MUSIC_COVER_MIME_BY_EXTENSION[extension] ?? 'application/octet-stream',
      'Content-Disposition': 'inline',
      'Cache-Control': MUSIC_COVER_CACHE_CONTROL,
      'X-Content-Type-Options': 'nosniff',
      ...(etag ? { ETag: etag } : {}),
      ...(object.size === null ? {} : { 'Content-Length': String(object.size) }),
    },
  })
})

blogPublicResourceRoutes.get('/collections/:kind', async (c) => {
  const userId = await ownerId(c)
  // Friend links moved to the nav app; only its dedicated projection above may serve them.
  if (c.req.param('kind') === 'friends') throw ApiError.notFound('Collection not found')
  return c.json({ items: await listPublicCollection(c.env.DB, userId, c.req.param('kind')) }, 200, {
    'Cache-Control': 'public, max-age=0, s-maxage=60, stale-while-revalidate=300',
  })
})
