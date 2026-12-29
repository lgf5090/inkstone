// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings } from '../src/worker/env'
import { musicRoutes } from '../src/worker/routes/music'
import { testR2Bucket, type TestR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))
const OWNER = 'a'.repeat(26)
const mocks = vi.hoisted(() => ({ userId: 'user-alice' }))
vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', mocks.userId)
    await next()
  },
  requireOwner: async (_c: unknown, next: () => Promise<void>) => {
    await next()
  },
}))

let db: D1Database
let bucket: TestR2Bucket
const app = new Hono<AppBindings>()
app.onError((error, c) => errorResponse(c, error))
app.route('/api/music', musicRoutes)

function env(): AppBindings['Bindings'] {
  return { DB: db, FILES: bucket } as unknown as AppBindings['Bindings']
}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  return app.request(`/api/music${path}`, init, env())
}

const track = (title: string) => ({
  provider: 'netease', providerId: title, kind: 'song', title,
  artists: [{ id: '1', name: 'Artist' }], album: 'Album', albumId: '9',
  coverUrl: '', durationMs: 1000, format: 'mp3', bitrate: 320000,
})

beforeEach(() => {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  bucket = testR2Bucket()
  mocks.userId = OWNER
})

describe('playlist item order endpoint (P1-26)', () => {
  it('persists a full permutation and rejects partial or duplicate orders', async () => {
    const playlist = await (await send('POST', '/library/playlists', { name: 'Order' })).json() as { id: string }
    const added = await (await send('POST', `/library/playlists/${playlist.id}/items`, {
      tracks: [track('A'), track('B'), track('C')],
    })).json() as { items: Array<{ id: string; title: string }> }
    const ids = added.items.map((item) => item.id).reverse()
    expect((await send('PUT', `/library/playlists/${playlist.id}/items/order`, { trackIds: ids.slice(0, 2) })).status).toBe(400)
    expect((await send('PUT', `/library/playlists/${playlist.id}/items/order`, { trackIds: [ids[0], ids[0], ids[1]] })).status).toBe(400)
    const reordered = await send('PUT', `/library/playlists/${playlist.id}/items/order`, { trackIds: ids })
    expect(reordered.status).toBe(200)
    const listed = await (await send('GET', `/library/playlists/${playlist.id}/items?limit=100`)).json() as { items: Array<{ id: string }> }
    expect(listed.items.map((item) => item.id)).toEqual(ids)
  })
})