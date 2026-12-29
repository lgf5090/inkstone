import { Hono } from 'hono'
import type { MusicTrack } from '@shared/music/model'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { createMinuteBudget } from '../lib/rate-limit'
import { MusicStore } from '../music/store'
import {
  addBlocklistKey,
  addBlocklistKeys,
  clearBlocklistRows,
  listBlocklistRows,
  parseBlocklistKey,
  removeBlocklistKey,
} from '../music/repos/blocklist-repo'
import { claimPlaybackTakeover, listPlaybackSessions, PLAYBACK_TRACK_JSON_MAX_BYTES, upsertPlaybackSession } from '../music/repos/playback-session-repo'
import { integer, record, text, trackInputOf } from './music-library-shared'

export const musicSyncRoutes = new Hono<AppBindings>()

const blocklistWriteBudget = createMinuteBudget(30, 'Too many blocklist changes. Try again in a minute.')

musicSyncRoutes.get('/blocklist', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  return c.json({ items: await listBlocklistRows(store) })
})

musicSyncRoutes.put('/blocklist', async (c) => {
  const body = await readJson<{ keys?: unknown }>(c, 32 * 1024)
  if (!Array.isArray(body.keys) || body.keys.length > 500) {
    throw ApiError.badRequest('A list of up to 500 blocklist keys is required')
  }
  const userId = c.get('userId')
  blocklistWriteBudget(userId)
  const keys: string[] = []
  for (const raw of body.keys) {
    if (typeof raw !== 'string') throw ApiError.badRequest('Blocklist keys must be strings')
    try {
      parseBlocklistKey(raw)
    } catch {
      throw ApiError.badRequest('A blocklist key has an invalid format')
    }
    keys.push(raw)
  }
  const store = new MusicStore(c.env.DB, userId)
  await addBlocklistKeys(store, keys)
  return c.json({ items: await listBlocklistRows(store) })
})

musicSyncRoutes.post('/blocklist', async (c) => {
  const body = await readJson<{ key?: unknown }>(c, 4 * 1024)
  if (typeof body.key !== 'string') throw ApiError.badRequest('A blocklist key is required')
  const userId = c.get('userId')
  blocklistWriteBudget(userId)
  try {
    parseBlocklistKey(body.key)
  } catch {
    throw ApiError.badRequest('The blocklist key is invalid')
  }
  const store = new MusicStore(c.env.DB, userId)
  const item = await addBlocklistKey(store, body.key)
  return c.json({ item })
})

musicSyncRoutes.delete('/blocklist', async (c) => {
  const key = c.req.query('key') ?? ''
  const store = new MusicStore(c.env.DB, c.get('userId'))
  try {
    parseBlocklistKey(key)
  } catch {
    throw ApiError.badRequest('The blocklist key is invalid')
  }
  const removed = key ? await removeBlocklistKey(store, key) : false
  return c.json({ removed })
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

/** Validate a queue/current track snapshot and whitelist its fields before persistence. */
function sessionTrackOf(value: unknown): MusicTrack {
  const raw = record(value, 'Each session track')
  if (!Array.isArray(raw.artists)) throw ApiError.badRequest('Session track artists must be a list')
  const id = text(raw.id, 256, 'Track id', true)
  const input = trackInputOf(raw)
  return {
    id,
    provider: input.provider,
    providerId: input.providerId,
    kind: input.kind ?? 'song',
    title: input.title,
    artists: input.artists ?? [],
    album: input.album ?? '',
    albumId: input.albumId ?? '',
    coverUrl: input.coverUrl ?? '',
    coverKey: text(raw.coverKey, 512, 'Cover key'),
    durationMs: input.durationMs ?? 0,
    format: input.format ?? '',
    bitrate: input.bitrate ?? null,
    size: input.size ?? null,
    sha256: text(raw.sha256, 128, 'SHA-256'),
    r2Key: raw.r2Key === undefined || raw.r2Key === null ? null : text(raw.r2Key, 512, 'R2 key'),
    source: text(raw.source, 32, 'Source'),
    sourceQuality: text(raw.sourceQuality, 32, 'Source quality'),
    ...(input.fee !== undefined && input.fee !== null ? { fee: input.fee } : {}),
    ...(input.providerMeta ? { providerMeta: input.providerMeta } : {}),
    ...(input.programId ? { programId: input.programId } : {}),
    ...(input.description ? { description: input.description } : {}),
    createdAt: integer(raw.createdAt, 0, Number.MAX_SAFE_INTEGER, 0, 'Created at'),
    updatedAt: input.updatedAt ?? 0,
  }
}

function expectedVersionOf(value: unknown): number | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    throw ApiError.badRequest('expectedVersion must be a positive integer')
  }
  return value
}

musicSyncRoutes.get('/playback-sessions', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const excludeDevice = (c.req.query('excludeDevice') ?? '').trim()
  const excludeInstance = (c.req.query('excludeInstance') ?? '').trim()
  const includeSelf = c.req.query('includeSelf') === '1'
  const items = await listPlaybackSessions(store, excludeDevice || undefined, excludeInstance || undefined, 10, includeSelf)
  return c.json({ sessions: items })
})

musicSyncRoutes.post('/playback-sessions/:deviceId/takeover', async (c) => {
  const target = validDeviceId(c.req.param('deviceId') ?? '')
  const body = await readJson<{ byInstanceId?: unknown }>(c, 4 * 1024)
  if (typeof body.byInstanceId !== 'string') throw ApiError.badRequest('byInstanceId is required')
  const byInstanceId = validDeviceId(body.byInstanceId)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const session = await claimPlaybackTakeover(store, target, byInstanceId)
  if (!session) throw ApiError.notFound('That playback session does not exist')
  return c.json({ session })
})

musicSyncRoutes.put('/playback-sessions/:deviceId', async (c) => {
  const deviceId = validDeviceId(c.req.param('deviceId') ?? '')
  const body = await readJson<Record<string, unknown>>(c, 1024 * 1024)
  let track: MusicTrack | null = null
  if (body.track !== undefined && body.track !== null) {
    // Reject oversized raw snapshots by UTF-8 bytes before field-length checks; never slice JSON text.
    const rawTrackBytes = new TextEncoder().encode(JSON.stringify(body.track)).byteLength
    if (rawTrackBytes > PLAYBACK_TRACK_JSON_MAX_BYTES) throw ApiError.tooLarge('Session track snapshot is too large')
    track = sessionTrackOf(body.track)
  }
  // Reject the whole request on any malformed queue item rather than silently dropping half the queue.
  if (body.queue !== undefined && !Array.isArray(body.queue)) throw ApiError.badRequest('Session queue must be a list')
  const queue: MusicTrack[] = Array.isArray(body.queue) ? body.queue.map((item) => sessionTrackOf(item)) : []
  const expectedVersion = expectedVersionOf(body.expectedVersion)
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
    ...(expectedVersion !== undefined ? { expectedVersion } : {}),
  })
  return c.json({ session })
})
