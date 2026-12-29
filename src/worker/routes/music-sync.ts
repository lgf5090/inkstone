import { Hono } from 'hono'
import type { MusicTrack } from '@shared/music/model'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { MusicStore } from '../music/store'
import {
  addBlocklistKey,
  clearBlocklistRows,
  listBlocklistRows,
  removeBlocklistKey,
} from '../music/repos/blocklist-repo'
import { listPlaybackSessions, upsertPlaybackSession } from '../music/repos/playback-session-repo'

export const musicSyncRoutes = new Hono<AppBindings>()

musicSyncRoutes.get('/blocklist', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json({ items: await listBlocklistRows(store) })
})

musicSyncRoutes.put('/blocklist', async (c) => {
  const body = await readJson<{ keys?: unknown }>(c, 32 * 1024)
  if (!Array.isArray(body.keys) || body.keys.length > 500) {
    throw ApiError.badRequest('A list of up to 500 blocklist keys is required')
  }
  const store = new MusicStore(c.env.DB, c.get('userId'))
  for (const raw of body.keys) {
    if (typeof raw !== 'string') throw ApiError.badRequest('Blocklist keys must be strings')
    try {
      await addBlocklistKey(store, raw)
    } catch {
      throw ApiError.badRequest('A blocklist key has an invalid format')
    }
  }
  return c.json({ items: await listBlocklistRows(store) })
})

musicSyncRoutes.post('/blocklist', async (c) => {
  const body = await readJson<{ key?: unknown }>(c, 4 * 1024)
  if (typeof body.key !== 'string') throw ApiError.badRequest('A blocklist key is required')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  try {
    const item = await addBlocklistKey(store, body.key)
    return c.json({ item })
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw ApiError.badRequest('The blocklist key is invalid')
  }
})

musicSyncRoutes.delete('/blocklist', async (c) => {
  const key = c.req.query('key') ?? ''
  const store = new MusicStore(c.env.DB, c.get('userId'))
  try {
    const removed = key ? await removeBlocklistKey(store, key) : false
    return c.json({ removed })
  } catch {
    throw ApiError.badRequest('The blocklist key is invalid')
  }
})

musicSyncRoutes.delete('/blocklist/all', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const removed = await clearBlocklistRows(store)
  return c.json({ removed })
})

function validDeviceId(value: string): string {
  const id = value.trim()
  if (!/^[A-Za-z0-9_-]{4,128}$/.test(id)) throw ApiError.badRequest('A valid device id is required')
  return id
}

musicSyncRoutes.get('/playback-sessions', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const excludeDevice = (c.req.query('excludeDevice') ?? '').trim()
  const excludeInstance = (c.req.query('excludeInstance') ?? '').trim()
  const items = await listPlaybackSessions(store, excludeDevice || undefined, excludeInstance || undefined)
  return c.json({ sessions: items })
})

musicSyncRoutes.put('/playback-sessions/:deviceId', async (c) => {
  const deviceId = validDeviceId(c.req.param('deviceId') ?? '')
  const body = await readJson<Record<string, unknown>>(c, 1024 * 1024)
  const track = body.track && typeof body.track === 'object' ? body.track as MusicTrack : null
  const queue = Array.isArray(body.queue) ? body.queue.filter((item): item is MusicTrack => Boolean(item && typeof item === 'object')) : []
  if (track && (typeof track.id !== 'string' || typeof track.title !== 'string')) {
    throw ApiError.badRequest('Invalid session track')
  }
  if (queue.some((item) => typeof item.id !== 'string')) {
    throw ApiError.badRequest('Invalid session queue')
  }
  const positionMs = typeof body.positionMs === 'number' ? body.positionMs : 0
  if (!Number.isFinite(positionMs) || positionMs < 0) throw ApiError.badRequest('Invalid playback position')
  const instanceId = typeof body.instanceId === 'string' && body.instanceId.trim() ? validDeviceId(body.instanceId) : undefined
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const session = await upsertPlaybackSession(store, {
    deviceId,
    instanceId,
    deviceLabel: typeof body.deviceLabel === 'string' ? body.deviceLabel.slice(0, 120) : '',
    track,
    queue,
    positionMs,
    playing: body.playing === true,
  })
  return c.json({ session })
})
