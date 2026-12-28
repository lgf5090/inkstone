// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

import type { MusicTrack } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { filterBlockedTracks, listBlocklistRows } from '../src/worker/music/repos/blocklist-repo'
import { MusicStore } from '../src/worker/music/store'
import { musicRoutes } from '../src/worker/routes/music'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = 'c'.repeat(26)
const OTHER = 'd'.repeat(26)

const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('/api/music/*', async (c, next) => {
  const userId = c.req.header('x-test-user') || OWNER
  c.set('userId', userId)
  c.set('user', {
    id: userId, username: userId, login: userId, name: userId, avatarUrl: '', role: 'owner', createdAt: 0, settingsRaw: '{}',
  })
  await next()
})
app.route('/api/music', musicRoutes)

let sqlite: DatabaseSync

function track(id: string, artistName: string): MusicTrack {
  return {
    id: `netease:${id}`, provider: 'netease', providerId: id, kind: 'song', title: `Song ${id}`,
    artists: [{ id: '1', name: artistName }], album: 'A', albumId: 'a1', coverUrl: '', coverKey: '',
    durationMs: 180_000, format: 'mp3', bitrate: 128_000, size: 4_000_000, sha256: '', r2Key: '',
    source: '', sourceQuality: '', fee: 0, gainDb: 0, peak: 0, loudnessSource: '', description: '',
    createdAt: 0, updatedAt: 0,
  } as unknown as MusicTrack
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
})

afterEach(() => {
  sqlite.close()
})

describe('blocklist & cross-device playback session routes (FG-11 / FG-13)', () => {
  it('scopes blocklist CRUD per user and round-trips bulk sync', async () => {
    const db = makeD1(sqlite)
    const env: Env = testBindings(db)
    const add = await app.request('/api/music/blocklist', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: 'track:netease:123' }),
    }, env)
    expect(add.status).toBe(200)
    const bulk = await app.request('/api/music/blocklist', {
      method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ keys: ['artist:周杰伦', 'track:qq:456'] }),
    }, env)
    expect(bulk.status).toBe(200)

    const own = await app.request('/api/music/blocklist', {}, env)
    const ownBody = await own.json() as { items: Array<{ key: string }> }
    expect(ownBody.items.map((item) => item.key).sort()).toEqual(['artist:周杰伦', 'track:netease:123', 'track:qq:456'].sort())

    const other = await app.request('/api/music/blocklist', { headers: { 'x-test-user': OTHER } }, env)
    expect(((await other.json()) as { items: unknown[] }).items).toEqual([])

    // filterBlockedTracks skips blocked track and blocked artist entries
    const items = await listBlocklistRows(new MusicStore(db, OWNER))
    const filtered = filterBlockedTracks([track('123', 'A'), track('999', '周杰伦'), track('888', 'B')], items)
    expect(filtered.map((item) => item.providerId)).toEqual(['888'])

    const removed = await app.request(`/api/music/blocklist?key=${encodeURIComponent('track:qq:456')}`, { method: 'DELETE' }, env)
    expect(((await removed.json()) as { removed: boolean }).removed).toBe(true)
    const cleared = await app.request('/api/music/blocklist/all', { method: 'DELETE' }, env)
    expect(((await cleared.json()) as { removed: number }).removed).toBe(2)

    const invalid = await app.request('/api/music/blocklist', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: 'bad' }),
    }, env)
    expect(invalid.status).toBe(400)
  })

  it('keeps per-user playback sessions with monotonic versions and newest position', async () => {
    const db = makeD1(sqlite)
    const env: Env = testBindings(db)
    const first = await app.request('/api/music/playback-sessions/device-alpha', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceLabel: 'Laptop', track: track('1', 'Artist'), queue: [track('1', 'Artist'), track('2', 'Artist')], positionMs: 12_500, playing: true }),
    }, env)
    expect(first.status).toBe(200)
    const second = await app.request('/api/music/playback-sessions/device-alpha', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceLabel: 'Laptop', track: track('2', 'Artist'), queue: [track('2', 'Artist')], positionMs: 30_000, playing: false }),
    }, env)
    const secondBody = (await second.json()) as { session: { version: number; positionMs: number; playing: boolean } }
    expect(secondBody.session.version).toBe(2)
    expect(secondBody.session.positionMs).toBe(30_000)
    expect(secondBody.session.playing).toBe(false)

    const listOwn = await app.request('/api/music/playback-sessions?excludeDevice=device-beta', {}, env)
    const sessions = ((await listOwn.json()) as { sessions: Array<{ deviceId: string; track: MusicTrack | null }> }).sessions
    expect(sessions).toHaveLength(1)
    expect(sessions[0]?.deviceId).toBe('device-alpha')
    expect(sessions[0]?.track?.providerId).toBe('2')

    const excludeSelf = await app.request('/api/music/playback-sessions?excludeDevice=device-alpha', {}, env)
    expect(((await excludeSelf.json()) as { sessions: unknown[] }).sessions).toHaveLength(0)

    const otherUser = await app.request('/api/music/playback-sessions', { headers: { 'x-test-user': OTHER } }, env)
    expect(((await otherUser.json()) as { sessions: unknown[] }).sessions).toHaveLength(0)
  })
})
