import { DatabaseSync } from 'node:sqlite'
import { pinyin } from 'pinyin-pro'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_MIGRATIONS, SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { runMusicMaintenance } from '../src/worker/music/cleanup'
import { buildTrackSearchIndex } from '../src/worker/music/pinyin-index'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicStore, type MusicTrackInput } from '../src/worker/music/store'
import { uploadTrackStatement } from '../src/worker/music/upload-statements'
import { musicRoutes } from '../src/worker/routes/music'
import { derivePinyinKeys, normalizePinyinQuery, type PinyinReadingFn } from '../src/shared/pinyin-keys'
import { makeD1 } from './doubles/d1-sqlite'
import { testR2Bucket, type TestR2Bucket } from './doubles/bindings'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))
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

const OWNER = 'a'.repeat(26)
const app = new Hono<AppBindings>()
app.onError((error, c) => errorResponse(c, error))
app.route('/api/music', musicRoutes)

let sqlite: DatabaseSync
let db: D1Database
let bucket: TestR2Bucket
let store: MusicStore

function trackInput(overrides: Partial<MusicTrackInput> = {}): MusicTrackInput {
  return {
    provider: 'netease',
    providerId: overrides.providerId ?? 'track-1',
    title: overrides.title ?? 'Song',
    artists: overrides.artists ?? [{ id: 'artist-1', name: 'Artist' }],
    album: overrides.album ?? 'Album',
    ...overrides,
  }
}

function trackBody(title: string, artist: string, album: string, providerId: string) {
  return {
    provider: 'netease',
    providerId,
    kind: 'song',
    title,
    artists: [{ id: `${providerId}-artist`, name: artist }],
    album,
    albumId: 'album-1',
    coverUrl: '',
    durationMs: 1000,
    format: 'mp3',
    bitrate: 320000,
  }
}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  const env = { DB: db, FILES: bucket } as unknown as AppBindings['Bindings']
  return app.request(`/api/music${path}`, init, env)
}

function searchColumns(id: string): { search_pinyin: string; search_initials: string } | undefined {
  return sqlite.prepare('SELECT search_pinyin, search_initials FROM music_track WHERE id = ?').get(id) as
    | { search_pinyin: string; search_initials: string }
    | undefined
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  bucket = testR2Bucket()
  store = new MusicStore(db, OWNER)
  mocks.userId = OWNER
})

afterEach(() => {
  sqlite.close()
})

describe('shared pinyin index derivation', () => {
  it('builds worker keys from the shared derivation and normalizes Latin queries', () => {
    const text = '晴天 周杰伦 叶惠美'
    const keys = derivePinyinKeys(pinyin as unknown as PinyinReadingFn, text)
    expect(keys).not.toBeNull()
    expect(buildTrackSearchIndex('晴天', [{ id: '1', name: '周杰伦' }], '叶惠美')).toEqual({
      pinyin: keys!.full,
      initials: keys!.initials,
    })
    expect(keys!.initials).toBe('qtzjlyhm')
    expect(keys!.full).toContain('qingtian')
    expect(normalizePinyinQuery(' Qing Tian! ')).toBe('qingtian')
  })

  it('indexes uploaded tracks as they are inserted and refreshed', async () => {
    const { statement } = uploadTrackStatement(db, OWNER, {
      id: 'upload-1',
      title: '晴天',
      artists: [{ id: '', name: '周杰伦' }],
      album: '叶惠美',
      durationMs: 1000,
      format: 'mp3',
      bitrate: 320000,
      size: 10,
      r2Key: 'music/mp3/upload-1.mp3',
      coverKey: null,
      gainDb: 0,
      peak: 0,
      loudnessSource: null,
    })
    await statement.run()
    const inserted = searchColumns('upload-1')
    expect(inserted?.search_initials).toBe('qtzjlyhm')
    expect(inserted?.search_pinyin).toContain('qingtian')

    await uploadTrackStatement(db, OWNER, {
      id: 'upload-1',
      title: '七里香',
      artists: [{ id: '', name: '周杰伦' }],
      album: '七里香',
      durationMs: 1000,
      format: 'mp3',
      bitrate: 320000,
      size: 10,
      r2Key: 'music/mp3/upload-1.mp3',
      coverKey: null,
      gainDb: 0,
      peak: 0,
      loudnessSource: null,
    }).statement.run()
    expect(searchColumns('upload-1')?.search_pinyin).toContain('qilixiang')
  })
})

describe('track search index synchronization', () => {
  it('writes pinyin keys on insert, batch upsert and metadata edits', async () => {
    const first = await store.upsertTrack(trackInput({ providerId: 'one', title: '晴天', artists: [{ id: '1', name: '周杰伦' }], album: '叶惠美' }))
    expect(searchColumns(first.id)).toMatchObject({ search_initials: 'qtzjlyhm' })
    expect(searchColumns(first.id)?.search_pinyin).toContain('qingtian')

    await store.upsertTrack(trackInput({ providerId: 'one', title: '七里香', artists: [{ id: '1', name: '周杰伦' }], album: '七里香' }))
    expect(searchColumns(first.id)?.search_pinyin).toContain('qilixiang')

    const batch = await store.upsertTracks([
      trackInput({ providerId: 'two', title: '稻香', artists: [{ id: '1', name: '周杰伦' }], album: '魔杰座' }),
    ])
    expect(searchColumns(batch[0]!.id)?.search_initials).toContain('dx')
    expect(searchColumns(batch[0]!.id)?.search_pinyin).toContain('daoxiang')

    await store.updateTrackMetadata(first.id, { title: '夜曲', artists: [{ id: '1', name: '周杰伦' }], album: '十一月的萧邦' })
    expect(searchColumns(first.id)?.search_pinyin).toContain('yequ')

    await store.attachEmbeddedMetadata(first.id, {
      title: '告白气球',
      artists: [{ id: '1', name: '周杰伦' }],
      album: '周杰伦的床边故事',
      durationMs: 1000,
      bitrate: 320000,
      coverKey: '',
    })
    expect(searchColumns(first.id)?.search_pinyin).toContain('gaobaiqiqiu')
  })

  it('backfills legacy rows in bounded batches and maintenance runs the same backfill', async () => {
    sqlite.prepare(
      `INSERT INTO music_track (user_id, id, provider, provider_id, title, artists, album, created_at, updated_at)
       VALUES (?, 'legacy-1', 'netease', 'legacy-1', '晴天', '[{"id":"1","name":"周杰伦"}]', '叶惠美', 1, 1)`,
    ).run(OWNER)
    sqlite.prepare(
      `INSERT INTO music_track (user_id, id, provider, provider_id, title, artists, album, created_at, updated_at)
       VALUES (?, 'legacy-2', 'netease', 'legacy-2', '七里香', '[{"id":"1","name":"周杰伦"}]', '七里香', 2, 2)`,
    ).run(OWNER)
    expect(searchColumns('legacy-1')).toEqual({ search_pinyin: '', search_initials: '' })

    expect(await store.backfillTrackSearchIndex(1)).toBe(1)
    expect(searchColumns('legacy-1')?.search_pinyin).toContain('qingtian')
    expect(searchColumns('legacy-2')).toEqual({ search_pinyin: '', search_initials: '' })
    expect(await store.backfillTrackSearchIndex(1)).toBe(1)
    expect(searchColumns('legacy-2')?.search_pinyin).toContain('qilixiang')

    sqlite.prepare(
      `INSERT INTO music_track (user_id, id, provider, provider_id, title, artists, album, created_at, updated_at)
       VALUES (?, 'legacy-3', 'netease', 'legacy-3', '稻香', '[{"id":"1","name":"周杰伦"}]', '魔杰座', 3, 3)`,
    ).run(OWNER)
    const env = { DB: db, FILES: bucket } as unknown as Env
    const result = await runMusicMaintenance(env)
    expect(result.searchIndexBackfilled).toBe(1)
    expect(searchColumns('legacy-3')?.search_pinyin).toContain('daoxiang')
  })
})

describe('server-side pinyin search', () => {
  beforeEach(async () => {
    await store.upsertTrack(trackInput({
      providerId: 'rain-clearing',
      title: '雨过天晴',
      artists: [{ id: '1', name: '周杰伦' }],
      album: '叶惠美',
    }))
    await store.upsertTrack(trackInput({
      providerId: 'sunny-day',
      title: '晴天',
      artists: [{ id: '1', name: '周杰伦' }],
      album: '叶惠美',
    }))
    await store.upsertTrack(trackInput({
      providerId: 'seven-mile',
      title: '七里香',
      artists: [{ id: '1', name: '周杰伦' }],
      album: '七里香',
    }))
  })

  it('orders playlist matches by literal/pinyin prefix across pages with a stable total', async () => {
    const playlist = await store.createPlaylist({ name: 'Pinyin', tags: [] })
    const ids = (await store.listTracksByProvider('netease')).map((track) => track.id)
    await store.addPlaylistItems(playlist.id, ids)

    const first = await store.listPlaylistItems(playlist.id, { q: 'qing', page: 1, limit: 1 })
    expect(first?.total).toBe(2)
    expect(first?.items.map((item) => item.track.title)).toEqual(['晴天'])
    expect(first?.hasMore).toBe(true)

    const second = await store.listPlaylistItems(playlist.id, { q: 'qing', page: 2, limit: 1 })
    expect(second?.total).toBe(2)
    expect(second?.items.map((item) => item.track.title)).toEqual(['雨过天晴'])
    expect(second?.hasMore).toBe(false)

    const initials = await store.listPlaylistItems(playlist.id, { q: 'zjl' })
    expect(initials?.total).toBe(3)
    const titlePrefix = await store.listPlaylistItems(playlist.id, { q: 'qt' })
    expect(titlePrefix?.total).toBe(1)
    expect(titlePrefix?.items[0]?.track.title).toBe('晴天')

    const literal = await store.listPlaylistItems(playlist.id, { q: '晴' })
    expect(literal?.items.map((item) => item.track.title)).toEqual(['晴天', '雨过天晴'])
  })

  it('serves pinyin playlist search through the local playlist detail and item routes', async () => {
    const playlist = await (await send('POST', '/library/playlists', { name: 'Pinyin route' })).json() as { id: string }
    const added = await send('POST', `/library/playlists/${playlist.id}/items`, {
      tracks: [
        trackBody('雨过天晴', '周杰伦', '叶惠美', 'route-1'),
        trackBody('晴天', '周杰伦', '叶惠美', 'route-2'),
        trackBody('七里香', '周杰伦', '七里香', 'route-3'),
      ],
    })
    expect(added.status).toBe(200)

    const detail = await send('GET', `/playlists/${playlist.id}?provider=local&page=1&limit=1&q=qing`)
    expect(detail.status).toBe(200)
    const detailBody = await detail.json() as { tracks: Array<{ title: string }>; total: number; hasMore: boolean }
    expect(detailBody.total).toBe(2)
    expect(detailBody.tracks.map((track) => track.title)).toEqual(['晴天'])
    expect(detailBody.hasMore).toBe(true)

    const itemPage = await send('GET', `/library/playlists/${playlist.id}/items?page=2&limit=1&q=qing`)
    expect(itemPage.status).toBe(200)
    const itemBody = await itemPage.json() as { items: Array<{ title: string }>; total: number; hasMore: boolean }
    expect(itemBody.total).toBe(2)
    expect(itemBody.items.map((track) => track.title)).toEqual(['雨过天晴'])
    expect(itemBody.hasMore).toBe(false)

    const initials = await send('GET', `/playlists/${playlist.id}?provider=local&limit=10&q=qt`)
    const initialsBody = await initials.json() as { tracks: Array<{ title: string }>; total: number }
    expect(initialsBody.total).toBe(1)
    expect(initialsBody.tracks.map((track) => track.title)).toEqual(['晴天'])
  })

  it('applies the same pinyin matching and prefix ordering to history search', async () => {
    const tracks = await store.listTracksByProvider('netease')
    const rain = tracks.find((track) => track.title === '雨过天晴')!
    const sunny = tracks.find((track) => track.title === '晴天')!
    const seven = tracks.find((track) => track.title === '七里香')!
    await store.recordHistory({ trackId: seven.id, playedAt: 1_000, contextType: 'library' })
    await store.recordHistory({ trackId: sunny.id, playedAt: 2_000, contextType: 'library' })
    await store.recordHistory({ trackId: rain.id, playedAt: 3_000, contextType: 'library' })

    const first = await store.listHistory({ q: 'qing', page: 1, limit: 1 })
    expect(first.total).toBe(2)
    expect(first.items.map((item) => item.track.title)).toEqual(['晴天'])
    expect(first.hasMore).toBe(true)

    const second = await store.listHistory({ q: 'qing', page: 2, limit: 1 })
    expect(second.total).toBe(2)
    expect(second.items.map((item) => item.track.title)).toEqual(['雨过天晴'])
    expect(second.hasMore).toBe(false)
  })
})

describe('music schema search columns', () => {
  function tableColumns(database: DatabaseSync, table: string): string[] {
    return (database.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>)
      .map((row) => row.name)
  }

  function tableIndexes(database: DatabaseSync, table: string): string[] {
    return (database.prepare(
      `SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = ?1`,
    ).all(table) as Array<{ name: string }>).map((row) => row.name)
  }

  it('creates the search columns and indexes in a fresh schema', () => {
    const fresh = new DatabaseSync(':memory:')
    for (const statement of MUSIC_SCHEMA_STATEMENTS) fresh.exec(statement)
    expect(tableColumns(fresh, 'music_track')).toEqual(expect.arrayContaining(['search_pinyin', 'search_initials']))
    expect(tableIndexes(fresh, 'music_track')).toEqual(expect.arrayContaining([
      'idx_music_track_search_pinyin',
      'idx_music_track_search_initials',
    ]))
    fresh.close()
  })

  it('migrates a track table from before version 663 with both search columns and indexes', () => {
    const legacy = new DatabaseSync(':memory:')
    legacy.exec(`CREATE TABLE music_track (
      user_id TEXT NOT NULL,
      id TEXT NOT NULL,
      deleted_at INTEGER,
      PRIMARY KEY (user_id, id)
    )`)
    for (const version of [663, 670]) {
      const migration = SCHEMA_MIGRATIONS.find((entry) => entry.version === version)
      expect(migration).toBeDefined()
      for (const statement of migration!.statements) legacy.exec(statement)
    }
    expect(tableColumns(legacy, 'music_track')).toEqual(expect.arrayContaining(['search_pinyin', 'search_initials']))
    expect(tableIndexes(legacy, 'music_track')).toEqual(expect.arrayContaining([
      'idx_music_track_search_pinyin',
      'idx_music_track_search_initials',
    ]))
    legacy.close()
  })
})
