// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings } from '../src/worker/env'
import { musicRoutes } from '../src/worker/routes/music'
import { makeD1 } from './doubles/d1-sqlite'

const ALICE = 'a'.repeat(26)
const BOB = 'b'.repeat(26)
const CAROL = 'c'.repeat(26)
const mocks = vi.hoisted(() => ({ userId: 'a'.repeat(26) }))

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', mocks.userId)
    await next()
  },
  requireOwner: async (_c: unknown, next: () => Promise<void>) => { await next() },
}))

const track = {
  provider: 'netease', providerId: '42', kind: 'song', title: 'Shared song',
  artists: [{ id: '1', name: 'Artist' }], album: '', albumId: '', coverUrl: '',
  durationMs: 60_000, format: 'mp3', bitrate: 320_000,
}

let db: D1Database
let sqlite: DatabaseSync
let notifications: Array<{ userId: string; body: Record<string, unknown> }>
const app = new Hono<AppBindings>()
app.onError((error, c) => errorResponse(c, error))
app.route('/api/music', musicRoutes)

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const namespace = {
    idFromName: (name: string) => name,
    get: (name: string) => ({
      fetch: async (_url: string, request: RequestInit) => {
        notifications.push({ userId: name, body: JSON.parse(String(request.body)) as Record<string, unknown> })
        return new Response(null, { status: 204 })
      },
    }),
  }
  return app.request(`/api/music${path}`, init, {
    DB: db,
    SYNC_HUB: namespace,
    DO_AUTH_KEY: 'test-key',
  } as unknown as AppBindings['Bindings'])
}

async function json<T>(response: Response): Promise<T> {
  return await response.json() as T
}

async function playlistWithTrack(): Promise<{ playlistId: string; trackId: string }> {
  const created = await send('POST', '/library/playlists', { name: 'Together' })
  const { id: playlistId } = await json<{ id: string }>(created)
  const added = await send('POST', `/library/playlists/${playlistId}/items`, { tracks: [track] })
  const { items } = await json<{ items: Array<{ id: string }> }>(added)
  return { playlistId, trackId: items[0]!.id }
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  notifications = []
  mocks.userId = ALICE
  const now = Date.now()
  for (const [id, username] of [[ALICE, 'alice'], [BOB, 'bobby'], [CAROL, 'carol']] as const) {
    sqlite.prepare(
      `INSERT INTO users (id, username, password_hash, login, name, avatar_url, role, settings, created_at, last_seen_at)
       VALUES (?, ?, 'x', ?, ?, '', 'member', '{}', 1, ?)`,
    ).run(id, username, username, username, now)
  }
})

describe('music listening rooms', () => {
  it('enforces membership, owner control, track membership and expected revisions', async () => {
    const { playlistId, trackId } = await playlistWithTrack()
    expect(await json<{ room: unknown }>(await send('GET', `/library/listening/${playlistId}`))).toEqual({ room: null })

    mocks.userId = CAROL
    expect((await send('GET', `/library/listening/${playlistId}`)).status).toBe(404)
    expect((await send('PUT', `/library/listening/${playlistId}`, {
      expectedRevision: 0, currentTrackId: null, status: 'paused', positionMs: 0,
    })).status).toBe(404)

    mocks.userId = ALICE
    const started = await send('PUT', `/library/listening/${playlistId}`, {
      expectedRevision: 0, currentTrackId: trackId, status: 'playing', positionMs: 1_000,
    })
    expect(started.status).toBe(200)
    expect(await json<{ room: { revision: number } }>(started)).toMatchObject({ room: { revision: 1 } })
    expect((await send('PUT', `/library/listening/${playlistId}`, {
      expectedRevision: 0, currentTrackId: trackId, status: 'paused', positionMs: 2_000,
    })).status).toBe(409)
    expect((await send('PUT', `/library/listening/${playlistId}`, {
      expectedRevision: 1, currentTrackId: 'missing', status: 'paused', positionMs: 0,
    })).status).toBe(404)

    await send('POST', `/library/playlists/${playlistId}/members`, { username: 'bobby' })
    mocks.userId = BOB
    await send('POST', `/library/playlist-invitations/${playlistId}/response`, { status: 'accepted' })
    expect((await send('GET', `/library/listening/${playlistId}`)).status).toBe(200)
    expect((await send('DELETE', `/library/listening/${playlistId}`)).status).toBe(403)
    expect((await send('GET', `/library/listening/${playlistId}`)).status).toBe(200)
    expect((await send('PUT', `/library/listening/${playlistId}`, {
      expectedRevision: 1, currentTrackId: trackId, status: 'paused', positionMs: 0,
    })).status).toBe(403)
  })

  it('removes access on revocation and cleans expired rooms', async () => {
    const { playlistId, trackId } = await playlistWithTrack()
    await send('POST', `/library/playlists/${playlistId}/members`, { username: 'bobby' })
    mocks.userId = BOB
    await send('POST', `/library/playlist-invitations/${playlistId}/response`, { status: 'accepted' })
    mocks.userId = ALICE
    await send('PUT', `/library/listening/${playlistId}`, {
      expectedRevision: 0, currentTrackId: trackId, status: 'paused', positionMs: 0,
    })
    notifications.length = 0
    expect((await send('DELETE', `/library/playlists/${playlistId}/members/${BOB}`)).status).toBe(200)
    expect(notifications.map((entry) => entry.userId)).toEqual([BOB])
    mocks.userId = BOB
    expect((await send('GET', `/library/listening/${playlistId}`)).status).toBe(404)

    mocks.userId = ALICE
    sqlite.prepare('UPDATE music_listening_room SET expires_at = 1 WHERE user_id = ?1 AND playlist_id = ?2')
      .run(ALICE, playlistId)
    expect(await json<{ room: unknown }>(await send('GET', `/library/listening/${playlistId}`))).toEqual({ room: null })
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM music_listening_room').get()).toEqual({ count: 0 })
  })

  it('closes the room for every member when the owner leaves', async () => {
    const { playlistId, trackId } = await playlistWithTrack()
    await send('POST', `/library/playlists/${playlistId}/members`, { username: 'bobby' })
    mocks.userId = BOB
    await send('POST', `/library/playlist-invitations/${playlistId}/response`, { status: 'accepted' })
    mocks.userId = ALICE
    await send('PUT', `/library/listening/${playlistId}`, {
      expectedRevision: 0, currentTrackId: trackId, status: 'playing', positionMs: 0,
    })
    notifications.length = 0

    expect((await send('DELETE', `/library/listening/${playlistId}`)).status).toBe(200)
    expect(await json<{ room: unknown }>(await send('GET', `/library/listening/${playlistId}`))).toEqual({ room: null })
    expect(notifications.map((entry) => entry.userId).sort()).toEqual([ALICE, BOB].sort())
  })

  it('fans out only to the owner and accepted editors', async () => {
    const { playlistId, trackId } = await playlistWithTrack()
    await send('POST', `/library/playlists/${playlistId}/members`, { username: 'bobby' })
    await send('POST', `/library/playlists/${playlistId}/members`, { username: 'carol' })
    mocks.userId = BOB
    await send('POST', `/library/playlist-invitations/${playlistId}/response`, { status: 'accepted' })
    mocks.userId = ALICE
    await send('PUT', `/library/listening/${playlistId}`, {
      expectedRevision: 0, currentTrackId: trackId, status: 'playing', positionMs: 0,
    })

    expect(notifications.map((entry) => entry.userId).sort()).toEqual([ALICE, BOB].sort())
    expect(notifications.every((entry) => entry.body.musicRoom)).toBe(true)
    expect(notifications[0]?.body.musicRoom).toEqual({ playlistId, revision: 1 })
  })
})
