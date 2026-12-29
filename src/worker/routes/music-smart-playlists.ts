import { Hono } from 'hono'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { ApiError } from '../lib/errors'
import type { AppBindings } from '../env'
import { MusicStore } from '../music/store'
import { MusicSmartPlaylistStore, normalizeSmartPlaylistRules } from '../music/smart-playlist-store'
import { evaluateSmartPlaylistSql, SMART_PLAYLIST_PAGE_SIZE_MAX, type SmartPlaylistPaging } from '../music/smart-playlist-sql'

export const musicSmartPlaylistEvaluateRoutes = new Hono<AppBindings>()

function pagingOf(body: { page?: unknown; pageSize?: unknown }): SmartPlaylistPaging | undefined {
  if (body.page === undefined && body.pageSize === undefined) return undefined
  const page = body.page === undefined ? 1 : Number(body.page)
  const pageSize = body.pageSize === undefined ? 50 : Number(body.pageSize)
  if (!Number.isFinite(page) || !Number.isFinite(pageSize)) throw ApiError.badRequest('Smart playlist paging must be numeric')
  if (Math.trunc(page) < 1) throw ApiError.badRequest('Page must be at least 1')
  if (Math.trunc(pageSize) < 1 || Math.trunc(pageSize) > SMART_PLAYLIST_PAGE_SIZE_MAX) {
    throw ApiError.badRequest(`Page size must be between 1 and ${SMART_PLAYLIST_PAGE_SIZE_MAX}`)
  }
  return { page: Math.trunc(page), pageSize: Math.trunc(pageSize) }
}

musicSmartPlaylistEvaluateRoutes.post('/smart-playlists/evaluate', async (c) => {
  const body = await readJson<{ rules?: unknown; page?: unknown; pageSize?: unknown }>(c, JSON_BODY_LIMITS.small)
  const rules = normalizeSmartPlaylistRules(body.rules)
  return c.json(await evaluateSmartPlaylistSql(c.env.DB, c.get('userId'), rules, pagingOf(body)))
})

musicSmartPlaylistEvaluateRoutes.post('/smart-playlists/:id/evaluate', async (c) => {
  const body = await readJson<{ page?: unknown; pageSize?: unknown }>(c, JSON_BODY_LIMITS.small)
  const store = new MusicSmartPlaylistStore(c.env.DB, c.get('userId'))
  const playlist = await store.get(c.req.param('id'))
  if (!playlist) throw ApiError.notFound('That smart playlist does not exist')
  return c.json(await evaluateSmartPlaylistSql(c.env.DB, c.get('userId'), playlist.rules, pagingOf(body)))
})

musicSmartPlaylistEvaluateRoutes.post('/smart-playlists/:id/snapshot', async (c) => {
  const body = await readJson<{ name?: unknown }>(c, JSON_BODY_LIMITS.small)
  const smartStore = new MusicSmartPlaylistStore(c.env.DB, c.get('userId'))
  const smartPlaylist = await smartStore.get(c.req.param('id'))
  if (!smartPlaylist) throw ApiError.notFound('That smart playlist does not exist')
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 200) : ''
  if (!name) throw ApiError.badRequest('A playlist name is required')
  const evaluation = await evaluateSmartPlaylistSql(c.env.DB, c.get('userId'), smartPlaylist.rules)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const playlist = await store.createPlaylist({
    name,
    description: `Snapshot of ${smartPlaylist.name}`.slice(0, 500),
    coverUrl: '',
    folderId: null,
  })
  const trackCount = await store.addPlaylistItems(playlist.id, evaluation.items.map((track) => track.id)) ?? 0
  return c.json({ playlist, trackCount }, 201)
})
