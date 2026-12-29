import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicSmartPlaylistStore } from '../src/worker/music/smart-playlist-store'
import { musicRoutes } from '../src/worker/routes/music'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

const USER = 'smart-owner'

let sqlite: DatabaseSync
let env: Env
let app: Hono<AppBindings>

async function post(path: string, body: unknown): Promise<Response> {
  return app.fetch(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    }),
    env,
  )
}

function insertTracks(): void {
  const stmt = sqlite.prepare(
    `INSERT INTO music_track
       (user_id, id, provider, provider_id, kind, title, artists, album, genre, year, duration_ms, format, bitrate, size, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'song', ?, ?, ?, ?, ?, ?, ?, 900, 1024, 1000, 2000)`,
  )
  sqlite.exec('BEGIN')
  try {
    for (let i = 0; i < 1500; i += 1) {
      stmt.run(USER, `up-${i}`, 'upload', `up-${i}`, `Track ${i}`, JSON.stringify([{ id: 'a1', name: 'LocalBand' }]), 'Album U', 'Rock', 2020, 180_000, i < 120 ? 'flac' : 'mp3')
    }
    for (let i = 0; i < 200; i += 1) {
      stmt.run(USER, `on-${i}`, 'netease', `on-${i}`, `Online ${i}`, JSON.stringify([{ id: 'a2', name: 'OnlineBand' }]), 'Album O', 'Jazz', 2022, 200_000, i < 80 ? 'flac' : 'mp3')
    }
    sqlite.exec('COMMIT')
  } catch (error) {
    sqlite.exec('ROLLBACK')
    throw error
  }
  // 80 local flac tracks get >10 plays; 30 online flac tracks get >10 plays.
  const playStmt = sqlite.prepare(`INSERT INTO music_play_daily (user_id, day, track_id, plays, duration_ms) VALUES (?, '2026-12-01', ?, ?, 1000)`)
  for (let i = 0; i < 80; i += 1) playStmt.run(USER, `up-${i}`, 15)
  for (let i = 0; i < 30; i += 1) playStmt.run(USER, `on-${i}`, 20)
  const favStmt = sqlite.prepare(`INSERT INTO music_favorite (user_id, track_id, created_at) VALUES (?, ?, 1000)`)
  favStmt.run(USER, 'on-10')
  favStmt.run(USER, 'on-11')
  favStmt.run(USER, 'up-999')
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  const columns = (sqlite.prepare(`PRAGMA table_info('music_track')`).all() as Array<{ name: string }>).map((row) => row.name)
  if (!columns.includes('genre')) sqlite.exec(`ALTER TABLE music_track ADD COLUMN genre TEXT NOT NULL DEFAULT ''`)
  if (!columns.includes('year')) sqlite.exec(`ALTER TABLE music_track ADD COLUMN year INTEGER`)
  env = testBindings(makeD1(sqlite))
  insertTracks()

  const server = new Hono<AppBindings>()
  server.onError((error, c) => errorResponse(c, error))
  server.use('/api/music/*', async (c, next) => {
    c.set('userId', USER)
    c.set('user', {
      id: USER, username: USER, login: USER, name: USER, avatarUrl: '', role: 'owner', createdAt: 0, settingsRaw: '{}',
    })
    await next()
  })
  server.route('/api/music', musicRoutes)
  app = server
})

afterEach(() => sqlite.close())

describe('server-side parameterized smart playlist evaluation (P1-38)', () => {
  it('evaluates playCount > 10 AND format = flac ordered random with limit 50 in SQL', async () => {
    const store = new MusicSmartPlaylistStore(env.DB, USER)
    const playlist = await store.create({
      name: 'Top 50 Flac',
      rules: {
        version: 2,
        match: 'all',
        query: '',
        source: 'all',
        favoritesOnly: false,
        conditions: [
          { field: 'playCount', op: 'gt', value: 10 },
          { field: 'format', op: 'eq', value: 'flac' },
        ],
        sort: 'random',
        limit: 50,
      },
    })
    expect((playlist.rules as { version?: number }).version).toBe(2)

    const res = await post(`/api/music/library/smart-playlists/${playlist.id}/evaluate`, {})
    expect(res.status).toBe(200)
    const body = (await res.json()) as { items: Array<{ id: string; format: string }> }
    expect(body.items).toHaveLength(50)
    const ids = body.items.map((item) => item.id)
    expect(new Set(ids).size).toBe(50)
    for (const item of body.items) {
      expect(item.format).toBe('flac')
      const plays = sqlite.prepare(`SELECT COALESCE(SUM(plays), 0) AS p FROM music_play_daily WHERE track_id = ?`).get(item.id) as { p: number }
      expect(plays.p).toBeGreaterThan(10)
    }
  })

  it('includes saved online-source tracks in source=all and uses DB favorites instead of client memory', async () => {
    const store = new MusicSmartPlaylistStore(env.DB, USER)
    const onlinePlaylist = await store.create({
      name: 'Online flac',
      rules: {
        version: 2, match: 'all', query: '', source: 'all', favoritesOnly: false,
        conditions: [{ field: 'artist', op: 'contains', value: 'OnlineBand' }, { field: 'format', op: 'eq', value: 'flac' }],
        sort: 'title', limit: 500,
      },
    })
    const res = await post(`/api/music/library/smart-playlists/${onlinePlaylist.id}/evaluate`, {})
    expect(res.status).toBe(200)
    const body = (await res.json()) as { items: Array<{ id: string; provider: string }> }
    expect(body.items.length).toBe(80)
    expect(body.items.every((track) => track.provider === 'netease')).toBe(true)

    const favPlaylist = await store.create({
      name: 'Favs',
      rules: { ...onlinePlaylist.rules, conditions: [], favoritesOnly: true, limit: 100 },
    })
    const favRes = await post(`/api/music/library/smart-playlists/${favPlaylist.id}/evaluate`, {})
    expect(favRes.status).toBe(200)
    const favBody = (await favRes.json()) as { items: Array<{ id: string }> }
    expect(favBody.items.map((t) => t.id).sort()).toEqual(['on-10', 'on-11', 'up-999'])
  })

  it('rejects malicious field/op names with 400 via zod whitelist and never executes injected SQL', async () => {
    const beforeCount = (sqlite.prepare(`SELECT COUNT(*) AS n FROM music_track`).get() as { n: number }).n
    const evilCreate = await post('/api/music/library/smart-playlists', {
      name: 'Evil',
      rules: {
        version: 2, match: 'all', query: '', source: 'all', favoritesOnly: false,
        conditions: [{ field: '1=1; DROP TABLE music_track--', op: 'eq', value: 'x' }],
        sort: 'title', limit: 10,
      },
    })
    expect(evilCreate.status).toBe(400)

    const evilOp = await post('/api/music/library/smart-playlists', {
      name: 'EvilOp',
      rules: {
        version: 2, match: 'all', query: '', source: 'all', favoritesOnly: false,
        conditions: [{ field: 'title', op: '; DROP TABLE music_track--', value: 'x' }],
        sort: 'title', limit: 10,
      },
    })
    expect(evilOp.status).toBe(400)
    const afterCount = (sqlite.prepare(`SELECT COUNT(*) AS n FROM music_track`).get() as { n: number }).n
    expect(afterCount).toBe(beforeCount)
  })
})
