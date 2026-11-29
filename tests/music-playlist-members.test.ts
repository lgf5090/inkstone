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
  requireOwner: async (_c: unknown, next: () => Promise<void>) => {
    await next()
  },
}))

const track = {
  provider: 'netease', providerId: '42', kind: 'song', title: 'Shared song',
  artists: [{ id: '1', name: 'Artist' }], album: '', albumId: '', coverUrl: '',
  durationMs: 1_000, format: 'mp3', bitrate: 320_000,
}

let db: D1Database
let sqlite: DatabaseSync
const app = new Hono<AppBindings>()
app.onError((error, c) => errorResponse(c, error))
app.route('/api/music', musicRoutes)

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  return app.request(`/api/music${path}`, init, { DB: db } as AppBindings['Bindings'])
}

async function json<T>(response: Response): Promise<T> {
  return await response.json() as T
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  mocks.userId = ALICE
  const now = Date.now()
  for (const [id, username] of [[ALICE, 'alice'], [BOB, 'bobby'], [CAROL, 'carol']] as const) {
    sqlite.prepare(
      `INSERT INTO users (id, username, password_hash, login, name, avatar_url, role, settings, created_at, last_seen_at)
       VALUES (?, ?, 'x', ?, ?, '', 'member', '{}', 1, ?)`,
    ).run(id, username, username, username, now)
  }
})

describe('playlist collaboration', () => {
  it('invites, accepts, shares editor writes with the owner, and removes access', async () => {
    const created = await send('POST', '/library/playlists', { name: 'Shared mix' })
    const playlist = await json<{ id: string }>(created)
    expect(created.status).toBe(201)

    expect((await send('POST', `/library/playlists/${playlist.id}/members`, { username: 'BOBBY' })).status).toBe(202)
    expect((await send('GET', `/library/playlists/${playlist.id}/members`)).status).toBe(200)

    mocks.userId = BOB
    const shelf = await json<{ invites: Array<{ playlistId: string; ownerName: string }> }>(await send('GET', '/library/playlists'))
    expect(shelf.invites).toEqual([expect.objectContaining({ playlistId: playlist.id, ownerName: 'alice' })])
    expect((await send('POST', `/library/playlist-invitations/${playlist.id}/response`, { status: 'accepted' })).status).toBe(200)

    expect((await send('POST', `/library/playlists/${playlist.id}/items`, { tracks: [track] })).status).toBe(200)
    const editorView = await json<{ items: Array<{ title: string }> }>(await send('GET', `/library/playlists/${playlist.id}/items`))
    expect(editorView.items.map((item) => item.title)).toContain('Shared song')

    mocks.userId = ALICE
    const ownerView = await json<{ items: Array<{ title: string }> }>(await send('GET', `/library/playlists/${playlist.id}/items`))
    expect(ownerView.items.map((item) => item.title)).toContain('Shared song')
    const members = await json<{ members: Array<{ userId: string; status: string }> }>(await send('GET', `/library/playlists/${playlist.id}/members`))
    expect(members.members).toContainEqual(expect.objectContaining({ userId: BOB, status: 'accepted' }))
    expect((await send('DELETE', `/library/playlists/${playlist.id}/members/${BOB}`)).status).toBe(200)

    mocks.userId = BOB
    expect((await send('GET', `/library/playlists/${playlist.id}/items`)).status).toBe(404)
  })

  it('returns 404 for non-members and keeps owner-only operations unavailable to editors', async () => {
    const playlist = await json<{ id: string }>(await send('POST', '/library/playlists', { name: 'Private' }))
    mocks.userId = CAROL
    expect((await send('GET', `/library/playlists/${playlist.id}/items`)).status).toBe(404)
    expect((await send('POST', `/library/playlists/${playlist.id}/items`, { tracks: [track] })).status).toBe(404)

    mocks.userId = ALICE
    await send('POST', `/library/playlists/${playlist.id}/members`, { username: 'bobby' })
    mocks.userId = BOB
    await send('POST', `/library/playlist-invitations/${playlist.id}/response`, { status: 'accepted' })
    expect((await send('PATCH', `/library/playlists/${playlist.id}`, { name: 'Changed', pinned: true })).status).toBe(404)
    expect((await send('POST', `/library/playlists/${playlist.id}/share`)).status).toBe(404)
    expect((await send('DELETE', `/library/playlists/${playlist.id}`)).status).toBe(404)
    expect((await send('DELETE', `/library/playlists/${playlist.id}/cover`)).status).toBe(404)
  })
})
