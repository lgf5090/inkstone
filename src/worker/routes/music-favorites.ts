/**
 * Account favourites routes under /api/music/library.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { MusicStore, normalizeMusicLimit, normalizeMusicPage } from '../music/store'
import { PROVIDER_ID_MAX, SMALL_BODY_LIMIT, FAVORITE_BODY_LIMIT, text, trackInputOf } from './music-library-shared'

const musicLibraryRoutes = new Hono<AppBindings>()

musicLibraryRoutes.get('/favorites', async (c) => {
  const page = normalizeMusicPage(c.req.query('page'))
  const limit = normalizeMusicLimit(c.req.query('limit'))
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json(await store.listFavorites({ page, limit }))
})

musicLibraryRoutes.post('/favorites', async (c) => {
  const body = await readJson<{ track?: unknown; trackId?: unknown }>(c, FAVORITE_BODY_LIMIT)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const trackId = body.track !== undefined
    ? (await store.upsertTrack(trackInputOf(body.track))).id
    : text(body.trackId, PROVIDER_ID_MAX, 'Track id', true)
  if (!(await store.addFavorite(trackId))) throw ApiError.notFound('That track does not exist')
  return c.json({ ok: true, trackId })
})

musicLibraryRoutes.delete('/favorites/:trackId', async (c) => {
  const trackId = c.req.param('trackId') ?? ''
  const store = new MusicStore(c.env.DB, c.get('userId'))
  if (!(await store.getTrack(trackId))) throw ApiError.notFound('That track does not exist')
  await store.removeFavorite(trackId)
  return c.json({ ok: true })
})

musicLibraryRoutes.patch('/favorites/:trackId', async (c) => {
  const body = await readJson<{ pinned?: unknown }>(c, SMALL_BODY_LIMIT)
  if (typeof body.pinned !== 'boolean') throw ApiError.badRequest('pinned must be a boolean')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const favorite = await store.setFavoritePinned(c.req.param('trackId') ?? '', body.pinned)
  if (!favorite) throw ApiError.notFound('That favourite does not exist')
  return c.json(favorite)
})

export { musicLibraryRoutes as musicFavoritesRoutes }
