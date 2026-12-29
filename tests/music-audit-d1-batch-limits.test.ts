// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

import type { MusicTrack } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { MusicStore } from '../src/worker/music/store'
import * as blocklistRepo from '../src/worker/music/repos/blocklist-repo'
import { filterBlockedTracks } from '../src/worker/music/repos/blocklist-repo'
import { musicSyncRoutes } from '../src/worker/routes/music-sync'
import { musicDriveR2Routes } from '../src/worker/routes/music-drive-r2'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = 'c'.repeat(26)

const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('/api/music/*', async (c, next) => {
  const userId = c.req.header('x-test-user') || OWNER
  c.set('userId', userId)
  c.set('user', { id: userId, username: userId, login: userId, name: userId, avatarUrl: '', role: 'owner', createdAt: 0, settingsRaw: '{}' })
  await next()
})
app.route('/api/music', musicSyncRoutes)
app.route('/api/music/drive', musicDriveR2Routes)

let sqlite: DatabaseSync
let db: D1Database
let env: Env
let sqlLog: string[] = []
let batchCalls = 0

function resetSqlStats(): void {
  sqlLog = []
  batchCalls = 0
}

function seedObjects(count: number, withTracks: boolean): string[] {
  const keys: string[] = []
  const insertObject = sqlite.prepare(
    `INSERT INTO music_object (user_id, r2_key, track_id, format, quality, size, sha256, created_at)
     VALUES (?1, ?2, ?3, 'mp3', 'standard', 100, '', 1)`,
  )
  const insertTrack = sqlite.prepare(
    `INSERT INTO music_track
       (user_id, id, provider, provider_id, title, artists, album, album_id, cover_url, cover_key,
        duration_ms, format, size, sha256, r2_key, source, source_quality, created_at, updated_at)
     VALUES (?1, ?2, 'upload', ?2, ?2, '[]', '', '', '', '', 120000, 'mp3', 16, '', ?3, '', '', 1, 1)`,
  )
  for (let i = 1; i <= count; i++) {
    const key = `music/mp3/${OWNER}/batch-${i}.mp3`
    const trackId = withTracks ? `track-${i}` : null
    insertObject.run(OWNER, key, trackId)
    if (trackId) insertTrack.run(OWNER, trackId, key)
    keys.push(key)
  }
  return keys
}

function blocklistCount(userId = OWNER): number {
  const row = sqlite.prepare('SELECT COUNT(*) AS count FROM music_blocklist WHERE user_id = ?').get(userId) as { count: number }
  return Number(row.count)
}

async function putBlocklist(keys: unknown, userId?: string): Promise<Response> {
  return app.request('/api/music/blocklist', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...(userId ? { 'x-test-user': userId } : {}) },
    body: JSON.stringify({ keys }),
  }, env)
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  const base = makeD1(sqlite, { maxBoundParameters: 100, maxBatchStatements: 80 })
  db = {
    ...base,
    prepare(sql: string) {
      sqlLog.push(sql)
      return base.prepare(sql)
    },
    async batch(statements: D1PreparedStatement[]) {
      batchCalls++
      return base.batch(statements)
    },
  } as D1Database
  env = testBindings(db)
  resetSqlStats()
})

afterEach(() => {
  sqlite.close()
  vi.restoreAllMocks()
})

describe('P1-37 /r2/move bounded keys and chunked D1 updates', () => {
  it('rejects 150 keys with 400 and moves zero objects', async () => {
    const keys = seedObjects(150, false)
    const response = await app.request('/api/music/drive/r2/move', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ keys, targetDir: 'moved' }),
    }, env)
    expect(response.status).toBe(400)
    const movedRows = sqlite.prepare("SELECT COUNT(*) AS count FROM music_object WHERE user_id = ? AND folder_path = 'moved'").get(OWNER) as { count: number }
    expect(Number(movedRows.count)).toBe(0)
  })

  it('moves 80 keys successfully without exceeding 100 bind variables per statement', async () => {
    const keys = seedObjects(80, false)
    const response = await app.request('/api/music/drive/r2/move', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ keys, targetDir: 'moved' }),
    }, env)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { moved: string[]; skipped: string[] }
    expect(body.moved).toHaveLength(80)
    expect(body.skipped).toEqual([])
    // makeD1 was constructed with maxBoundParameters: 100, so any wider bind above would have thrown.
  })
})

describe('P1-37 blocklist all-or-nothing writes, bounded reads and storage error codes', () => {
  it('returns 400 and writes zero rows when the last key in a bulk PUT is malformed', async () => {
    expect((await putBlocklist(['track:netease:existing-1'])).status).toBe(200)
    const before = blocklistCount()
    const response = await putBlocklist(['track:netease:valid-first', 'artist:Valid Artist', 'not-a-blocklist-key'])
    expect(response.status).toBe(400)
    expect(blocklistCount()).toBe(before)

    const controlKey = await putBlocklist(['track:netease:bad\u0000ctrl'])
    expect(controlKey.status).toBe(400)
    expect(blocklistCount()).toBe(before)

    const overBatch = await putBlocklist(Array.from({ length: 501 }, (_, i) => `track:netease:${i}`))
    expect(overBatch.status).toBe(400)
    expect(blocklistCount()).toBe(before)
  })

  it('writes a bulk PUT in one bounded batch with constant SELECT count and no full-table row readback', async () => {
    const keys = Array.from({ length: 400 }, (_, i) => `track:netease:new-${i}`)
    resetSqlStats()
    const response = await putBlocklist(keys)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { items: Array<{ key: string }> }
    expect(Array.isArray(body.items)).toBe(true)
    expect(blocklistCount()).toBe(400)

    expect(batchCalls).toBe(1)
    const selectCount = sqlLog.filter((sql) => /^\s*SELECT\b/i.test(sql)).length
    expect(selectCount).toBeLessThanOrEqual(2)
    const fullRowSelects = sqlLog.filter((sql) => /SELECT\s+user_id\s*,\s*scope\s*,\s*provider\b/i.test(sql)).length
    expect(fullRowSelects).toBe(0)
    const insertStatements = sqlLog.filter((sql) => /^\s*INSERT\b/i.test(sql)).length
    expect(insertStatements).toBeLessThanOrEqual(6)
  })

  it('propagates D1 storage failures as 500 instead of misreporting them as 400 input errors', async () => {
    vi.spyOn(db, 'batch').mockRejectedValueOnce(new Error('simulated D1 storage outage'))
    const response = await putBlocklist(['track:netease:storage-fail-test'])
    expect(response.status).toBe(500)
    expect(blocklistCount()).toBe(0)
  })

  it('rate limits blocklist writes per userId with 429 after exceeding the minute budget', async () => {
    const RATE_LIMIT = 30
    const userId = 'blocklist-rate-isolated-user'
    for (let i = 0; i < RATE_LIMIT; i++) {
      const ok = await putBlocklist([`track:netease:rl-${i}`], userId)
      expect(ok.status).toBe(200)
    }
    const limited = await putBlocklist(['track:netease:rl-over-limit'], userId)
    expect(limited.status).toBe(429)
  })

  it('queries blocklist only for keys relevant to candidate daily/FM tracks', async () => {
    const insert = sqlite.prepare(
      `INSERT INTO music_blocklist (user_id, scope, provider, provider_id, artist_key, created_at)
       VALUES (?, ?, ?, ?, ?, 1)`,
    )
    for (let i = 0; i < 60; i++) insert.run(OWNER, 'artist', '', '', `unrelated artist ${i}`)
    insert.run(OWNER, 'track', 'netease', '100', '')
    insert.run(OWNER, 'artist', '', '', 'blocked singer')

    const candidates = [
      { provider: 'netease', providerId: '100', artists: [{ id: 'a', name: 'Someone' }] },
      { provider: 'netease', providerId: '200', artists: [{ id: 'b', name: 'Blocked Singer' }] },
      { provider: 'netease', providerId: '300', artists: [{ id: 'c', name: 'Unrelated Artist 500' }] },
    ] as MusicTrack[]

    const keysForTracks = (blocklistRepo as Record<string, unknown>).listBlocklistKeysForTracks as
      ((store: MusicStore, tracks: readonly MusicTrack[]) => Promise<Array<{ key: string }>>) | undefined
    expect(typeof keysForTracks).toBe('function')
    if (!keysForTracks) return

    const relevant = await keysForTracks(new MusicStore(db, OWNER), candidates)
    expect(relevant.map((item) => item.key).sort()).toEqual(['artist:blocked singer', 'track:netease:100'])
    const filtered = filterBlockedTracks(candidates, relevant)
    expect(filtered.map((track) => track.providerId)).toEqual(['300'])
  })
})

describe('P1-37 batch R2 soft-trash set-based statements', () => {
  it('soft-trashes 80 owned objects and their tracks in one small db.batch with <=100 binds each', async () => {
    const keys = seedObjects(80, true)
    // Include one foreign/missing key to confirm ownership filtering is preserved.
    const response = await app.request('/api/music/drive/r2/trash', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ keys: [...keys, 'music/mp3/missing/foreign.mp3'] }),
    }, env)
    expect(response.status).toBe(200)
    const body = (await response.json()) as { removed: string[]; skipped: Array<{ key: string; reason: string }> }
    expect(body.removed).toHaveLength(80)
    expect(body.skipped).toHaveLength(1)
    expect(body.skipped[0]?.reason).toBe('missing')

    const activeLeft = sqlite.prepare('SELECT COUNT(*) AS count FROM music_object WHERE user_id = ? AND deleted_at IS NULL').get(OWNER) as { count: number }
    expect(Number(activeLeft.count)).toBe(0)
    const activeTracksLeft = sqlite.prepare('SELECT COUNT(*) AS count FROM music_track WHERE user_id = ? AND deleted_at IS NULL').get(OWNER) as { count: number }
    expect(Number(activeTracksLeft.count)).toBe(0)
    // Old code issued one env.DB.batch per key (81 here); set-based path uses a small constant count.
    expect(batchCalls).toBeLessThanOrEqual(2)
  })
})
