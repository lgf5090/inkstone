/**
 * Listening history and recent-container routes under /api/music/library.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import type { MusicHistoryEntry } from '@shared/music/model'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { MUSIC_PAGE_LIMIT_MAX, MusicStore, normalizeMusicLimit, normalizeMusicPage, type MusicHistoryInput } from '../music/store'
import { TITLE_MAX, PROVIDER_ID_MAX, SMALL_BODY_LIMIT, DURATION_MAX_MS, text, integer, historyPlayedAt, isRecentKind, coverUrl, trackInputOf } from './music-library-shared'

const musicLibraryRoutes = new Hono<AppBindings>()

musicLibraryRoutes.get('/history', async (c) => {
  const page = normalizeMusicPage(c.req.query('page'))
  const limit = normalizeMusicLimit(c.req.query('limit'))
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json(await store.listHistory({ page, limit, q: c.req.query('q') }))
})

musicLibraryRoutes.get('/history/summary', async (c) => {
  const timezoneOffset = integer(c.req.query('tzOffset'), -840, 840, 0, 'Timezone offset')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json(await store.historySummary(timezoneOffset))
})

musicLibraryRoutes.delete('/history/track/:trackId', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json({ ok: true, removed: await store.deleteHistoryForTrack(c.req.param('trackId') ?? '') })
})

musicLibraryRoutes.delete('/history/:id', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  if (!(await store.deleteHistory(c.req.param('id')))) {
    throw ApiError.notFound('That play does not exist')
  }
  return c.json({ ok: true })
})

musicLibraryRoutes.delete('/history', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json({ ok: true, removed: await store.clearHistory() })
})

musicLibraryRoutes.post('/history', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, SMALL_BODY_LIMIT)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const trackId = body.track !== undefined
    ? (await store.upsertTrack(trackInputOf(body.track))).id
    : text(body.trackId, PROVIDER_ID_MAX, 'Track id', true)
  const input: MusicHistoryInput = {
    trackId,
    playedAt: historyPlayedAt(body.playedAt),
    durationPlayed: integer(body.durationPlayed, 0, DURATION_MAX_MS, 0, 'Played duration'),
    completed: body.completed === true,
    contextType: text(body.contextType, 32, 'Context type'),
    contextId: text(body.contextId, PROVIDER_ID_MAX, 'Context id'),
    timezoneOffset: integer(body.timezoneOffset, -840, 840, 0, 'Timezone offset'),
  }
  const entry: MusicHistoryEntry | null = await store.recordHistory(input)
  if (!entry) throw ApiError.notFound('That track does not exist')
  return c.json({ ok: true, entry })
})

musicLibraryRoutes.get('/recent', async (c) => {
  const limit = normalizeMusicLimit(c.req.query('limit'), MUSIC_PAGE_LIMIT_MAX)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json({ items: await store.listRecent(limit) })
})

musicLibraryRoutes.post('/recent', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, SMALL_BODY_LIMIT)
  if (!isRecentKind(body.kind)) throw ApiError.badRequest('That recent kind is not supported')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const entry = await store.touchRecent({
    kind: body.kind,
    providerId: text(body.providerId, PROVIDER_ID_MAX, 'Provider id', true),
    name: text(body.name, TITLE_MAX, 'Name', true),
    coverUrl: coverUrl(body.coverUrl),
  })
  return c.json({ ok: true, entry })
})

export { musicLibraryRoutes as musicHistoryRoutes }
