import { Hono } from 'hono'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { ApiError } from '../lib/errors'
import type { AppBindings } from '../env'
import { MusicSmartPlaylistStore, normalizeSmartPlaylistRules } from '../music/smart-playlist-store'
import { evaluateSmartPlaylistSql } from '../music/smart-playlist-sql'

export const musicSmartPlaylistEvaluateRoutes = new Hono<AppBindings>()

musicSmartPlaylistEvaluateRoutes.post('/smart-playlists/evaluate', async (c) => {
  const body = await readJson<{ rules?: unknown }>(c, JSON_BODY_LIMITS.small)
  const rules = normalizeSmartPlaylistRules(body.rules)
  return c.json(await evaluateSmartPlaylistSql(c.env.DB, c.get('userId'), rules))
})

musicSmartPlaylistEvaluateRoutes.post('/smart-playlists/:id/evaluate', async (c) => {
  const store = new MusicSmartPlaylistStore(c.env.DB, c.get('userId'))
  const playlist = await store.get(c.req.param('id'))
  if (!playlist) throw ApiError.notFound('That smart playlist does not exist')
  return c.json(await evaluateSmartPlaylistSql(c.env.DB, c.get('userId'), playlist.rules))
})
