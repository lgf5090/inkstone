import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicPodcastProgressStore } from '../src/worker/music/podcast-progress-store'
import { musicLibraryRoutes } from '../src/worker/routes/music-library'
import { testR2Bucket, type TestR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'
import type { MusicTrack } from '../src/shared/music/model'

const OWNER = 'a'.repeat(26)
const OTHER = 'b'.repeat(26)

function episode(programId: string, title: string, overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id: `song-${programId}`,
    provider: 'netease',
    providerId: `song-${programId}`,
    kind: 'podcast',
    title,
    artists: [{ id: 'show-1', name: 'Show Host' }],
    album: 'Show',
    albumId: 'show-1',
    coverUrl: 'https://cover.example/show.jpg',
    coverKey: '',
    durationMs: 60_000,
    format: '',
    bitrate: null,
    size: null,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: '',
    programId,
    description: 'Episode notes',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

let sqlite: DatabaseSync
let db: D1Database
let bucket: TestR2Bucket
let store: MusicPodcastProgressStore
let currentUser = OWNER

const app = new Hono<AppBindings>()
app.use('*', async (c, next) => {
  c.set('userId', currentUser)
  await next()
})
app.onError((error, c) => errorResponse(c, error))
app.route('/api/music/library', musicLibraryRoutes)

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const env = { DB: db, FILES: bucket } as unknown as Env
  return app.request(`/api/music/library${path}`, init, env)
}

async function json<T>(response: Response): Promise<T> {
  return await response.json() as T
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  bucket = testR2Bucket()
  store = new MusicPodcastProgressStore(db, OWNER)
  currentUser = OWNER
})

afterEach(() => {
  sqlite.close()
})

describe('podcast progress, unfinished, later and stats stores', () => {
  it('keeps track snapshots across progress updates and lists only unfinished episodes', async () => {
    const first = episode('ep-1', 'First episode')
    await store.save('ep-1', 12_000, 60_000, first)
    await store.save('ep-1', 30_000, 60_000)
    const loaded = await store.get('ep-1')
    expect(loaded).toMatchObject({ programId: 'ep-1', positionMs: 30_000, listened: false, track: expect.objectContaining({ title: 'First episode' }) })

    await store.save('ep-2', 59_500, 60_000, episode('ep-2', 'Finished episode'))
    await store.save('ep-3', 5_000, 60_000, episode('ep-3', 'Another unfinished'))
    const unfinished = await store.listUnfinished()
    expect(unfinished.map((item) => item.programId).sort()).toEqual(['ep-1', 'ep-3'])
    expect(unfinished.every((item) => item.track.kind === 'podcast')).toBe(true)

    const other = new MusicPodcastProgressStore(db, OTHER)
    expect(await other.get('ep-1')).toBeNull()
    expect(await other.listUnfinished()).toEqual([])
  })

  it('aggregates independent podcast stats without touching music history', async () => {
    await store.save('ep-1', 30_000, 60_000, episode('ep-1', 'Half done'))
    await store.save('ep-2', 60_000, 60_000, episode('ep-2', 'Finished'))
    await store.addLater('ep-3', episode('ep-3', 'Saved for later'))

    const stats = await store.stats()
    expect(stats).toMatchObject({
      tracked: 2,
      finished: 1,
      inProgress: 1,
      totalListenedMs: 90_000,
      completionRate: 0.5,
      laterCount: 1,
    })
    expect(stats.recent.map((item) => item.programId).sort()).toEqual(['ep-1', 'ep-2'])
    const history = await db.prepare('SELECT COUNT(*) AS count FROM music_history').first<{ count: number }>()
    expect(history?.count).toBe(0)
  })

  it('stores, lists and removes later-listen episodes per account', async () => {
    const saved = await store.addLater('ep-1', episode('ep-1', 'Later episode'))
    expect(saved).toMatchObject({ programId: 'ep-1', track: expect.objectContaining({ title: 'Later episode' }) })
    expect(await store.listLater()).toEqual([expect.objectContaining({ programId: 'ep-1' })])
    expect(await new MusicPodcastProgressStore(db, OTHER).listLater()).toEqual([])
    expect(await store.removeLater('ep-1')).toBe(true)
    expect(await store.removeLater('ep-1')).toBe(false)
    expect(await store.listLater()).toEqual([])
  })
})

describe('podcast center HTTP routes', () => {
  it('saves progress with a validated snapshot, lists unfinished/later episodes and returns stats', async () => {
    const body = {
      positionMs: 15_000,
      durationMs: 60_000,
      track: {
        ...episode('prog-1', 'Route episode'),
        r2Key: 'music/mp3/foreign.mp3',
      },
    }
    const saved = await send('PUT', '/podcasts/prog-1/progress', body)
    expect(saved.status).toBe(200)
    const savedBody = await json<{ progress: { programId: string; track: MusicTrack } }>(saved)
    expect(savedBody.progress).toMatchObject({
      programId: 'prog-1',
      track: expect.objectContaining({ title: 'Route episode', providerId: 'song-prog-1', programId: 'prog-1' }),
    })
    expect(savedBody.progress.track.r2Key).toBeNull()

    const unfinished = await send('GET', '/podcasts/unfinished')
    expect(unfinished.status).toBe(200)
    const unfinishedBody = await json<{ items: Array<{ programId: string; track: MusicTrack }> }>(unfinished)
    expect(unfinishedBody.items).toHaveLength(1)
    expect(unfinishedBody.items[0]?.track.title).toBe('Route episode')

    const addLater = await send('PUT', '/podcasts/prog-2/later', { track: episode('prog-2', 'Later route episode') })
    expect(addLater.status).toBe(200)
    expect(await json<{ item: { programId: string } }>(addLater)).toMatchObject({ item: { programId: 'prog-2' } })

    const later = await send('GET', '/podcasts/later')
    expect(await json<{ items: Array<{ programId: string }> }>(later)).toMatchObject({
      items: [{ programId: 'prog-2' }],
    })

    const stats = await send('GET', '/podcasts/stats')
    expect(await json<{ tracked: number; inProgress: number; laterCount: number }>(stats)).toMatchObject({
      tracked: 1,
      finished: 0,
      inProgress: 1,
      laterCount: 1,
    })

    currentUser = OTHER
    expect(await json<{ items: unknown[] }>(await send('GET', '/podcasts/later'))).toEqual({ items: [] })
    expect(await json<{ tracked: number }>(await send('GET', '/podcasts/stats'))).toMatchObject({ tracked: 0 })

    currentUser = OWNER
    const removed = await send('DELETE', '/podcasts/prog-2/later')
    expect(await json<{ removed: boolean }>(removed)).toEqual({ removed: true })
    const missingTrack = await send('PUT', '/podcasts/prog-3/later', {})
    expect(missingTrack.status).toBe(400)
  })
})

describe('podcast center schema migrations', () => {
  it('creates snapshot columns and the later-listen table for fresh and legacy databases', () => {
    const fresh = new DatabaseSync(':memory:')
    for (const statement of MUSIC_SCHEMA_STATEMENTS) fresh.exec(statement)
    const freshTables = (fresh.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as Array<{ name: string }>)
      .map((row) => row.name)
    expect(freshTables).toContain('music_podcast_later')
    const freshColumns = (fresh.prepare(`PRAGMA table_info(music_podcast_progress)`).all() as Array<{ name: string }>)
      .map((row) => row.name)
    expect(freshColumns).toContain('track_snapshot')
    fresh.close()

    const legacy = new DatabaseSync(':memory:')
    legacy.exec(`CREATE TABLE music_podcast_progress (
      user_id TEXT NOT NULL,
      program_id TEXT NOT NULL,
      position_ms INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (user_id, program_id)
    )`)
    for (const version of [664, 665]) {
      const migration = SCHEMA_MIGRATIONS.find((entry) => entry.version === version)
      expect(migration).toBeDefined()
      for (const statement of migration!.statements) legacy.exec(statement)
    }
    const columns = (legacy.prepare(`PRAGMA table_info(music_podcast_progress)`).all() as Array<{ name: string }>)
      .map((row) => row.name)
    expect(columns).toContain('track_snapshot')
    const indexes = (legacy.prepare(`SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'music_podcast_later'`).all() as Array<{ name: string }>)
      .map((row) => row.name)
    expect(indexes).toContain('idx_music_podcast_later_added')
    legacy.close()
  })
})
