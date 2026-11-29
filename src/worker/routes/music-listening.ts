import { Hono } from 'hono'
import type { MusicListeningRoomUpdate, MusicListeningStatus } from '@shared/music/api'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import {
  closeMusicListeningRoom,
  getMusicListeningRoom,
  MUSIC_LISTENING_POSITION_MAX_MS,
  notifyMusicListeningRoom,
  updateMusicListeningRoom,
} from '../music/listening-room'
import { MusicStore } from '../music/store'

const BODY_LIMIT = 8 * 1024

function playlistId(value: string | undefined): string {
  if (!value || value.length > 128) throw ApiError.notFound('That playlist does not exist')
  return value
}

function revision(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw ApiError.badRequest('expectedRevision must be a non-negative integer')
  }
  return value
}

function position(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value > MUSIC_LISTENING_POSITION_MAX_MS) {
    throw ApiError.badRequest('positionMs is outside the supported range')
  }
  return value
}

export const musicListeningRoutes = new Hono<AppBindings>()

musicListeningRoutes.get('/listening/:playlistId', async (c) => {
  const id = playlistId(c.req.param('playlistId'))
  const caller = new MusicStore(c.env.DB, c.get('userId'))
  const access = await caller.resolvePlaylistAccess(id)
  if (!access) throw ApiError.notFound('That playlist does not exist')
  const room = await getMusicListeningRoom(c.env.DB, access.ownerId, id)
  return c.json({ room })
})

musicListeningRoutes.put('/listening/:playlistId', async (c) => {
  const id = playlistId(c.req.param('playlistId'))
  const caller = new MusicStore(c.env.DB, c.get('userId'))
  const access = await caller.resolvePlaylistAccess(id)
  if (!access) throw ApiError.notFound('That playlist does not exist')
  if (access.role !== 'owner') throw new ApiError(403, 'forbidden', 'Only the playlist owner controls the listening room')
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  if (body.status !== 'playing' && body.status !== 'paused') {
    throw ApiError.badRequest('status must be playing or paused')
  }
  if (body.currentTrackId !== null && (typeof body.currentTrackId !== 'string' || body.currentTrackId.length > 128)) {
    throw ApiError.badRequest('currentTrackId must be a track id or null')
  }
  if (body.heartbeat !== undefined && typeof body.heartbeat !== 'boolean') {
    throw ApiError.badRequest('heartbeat must be a boolean')
  }
  const input: MusicListeningRoomUpdate = {
    expectedRevision: revision(body.expectedRevision),
    currentTrackId: body.currentTrackId,
    status: body.status as MusicListeningStatus,
    positionMs: position(body.positionMs),
    ...(body.heartbeat === true ? { heartbeat: true } : {}),
  }
  const room = await updateMusicListeningRoom(c.env.DB, access.ownerId, id, input)
  if (!input.heartbeat) {
    await notifyMusicListeningRoom(c.env, access.ownerId, id, room.revision, c.req.header('X-Inkstone-Origin') ?? null)
  }
  return c.json({ room })
})

musicListeningRoutes.delete('/listening/:playlistId', async (c) => {
  const id = playlistId(c.req.param('playlistId'))
  const caller = new MusicStore(c.env.DB, c.get('userId'))
  const access = await caller.resolvePlaylistAccess(id)
  if (!access) throw ApiError.notFound('That playlist does not exist')
  if (access.role !== 'owner') throw new ApiError(403, 'forbidden', 'Only the playlist owner controls the listening room')
  const room = await getMusicListeningRoom(c.env.DB, access.ownerId, id)
  await closeMusicListeningRoom(c.env.DB, access.ownerId, id)
  if (room) {
    await notifyMusicListeningRoom(c.env, access.ownerId, id, room.revision, c.req.header('X-Inkstone-Origin') ?? null)
  }
  return c.json({ ok: true })
})
