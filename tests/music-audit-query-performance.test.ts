// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicTrackInput } from '../src/worker/music/store-shared'
import type { MusicDriveR2Listing } from '../src/shared/music/api'
import { DEFAULT_MUSIC_SETTINGS } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings } from '../src/worker/env'
import { ApiError, errorResponse } from '../src/worker/lib/errors'
import { sha256Hex } from '../src/worker/lib/encoding'
import { readZip } from '../src/shared/zip'
import { readBackupMusic, type MusicBackupDocument } from '../src/worker/music/backup'
import { MusicStore } from '../src/worker/music/store'
import { musicDriveR2Routes } from '../src/worker/routes/music-drive-r2'
import { transferRoutes } from '../src/worker/routes/transfer'
import { makeD1 } from './doubles/d1-sqlite'

vi.mock('../src/worker/middleware/auth', async (importOriginal) => ({
  ...await importOriginal<Record<string, unknown>>(),
  requireAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))

const USER = 'u1'
const OWNER_B = 'u2'
const USER_ID = '01j0000000000000000000q001'

interface RecordedQuery {
  sql: string
  bindings: unknown[]
  rowCount: number | null
}

function createRecordingDb(base: D1Database): { db: D1Database; queries: RecordedQuery[] } {
  const queries: RecordedQuery[] = []
  const wrapped = {
    prepare(sql: string) {
      const entry: RecordedQuery = { sql, bindings: [], rowCount: null }
      queries.push(entry)
      const stmt = base.prepare(sql)
      const proxy = {
        bind(...values: unknown[]) {
          entry.bindings = values
          stmt.bind(...values)
          return proxy
        },
        async first() { return await stmt.first() },
        async all() {
          const result = await stmt.all()
          entry.rowCount = result.results.length
          return result
        },
        async raw() { return await stmt.raw() },
        async run() { return await stmt.run() },
      }
      return proxy as unknown as D1PreparedStatement
    },
    batch: (statements: D1PreparedStatement[]) => base.batch(statements),
    exec: (sql: string) => base.exec(sql),
  } as unknown as D1Database
  return { db: wrapped, queries }
}

let sqlite: DatabaseSync
let rawDb: D1Database
let db: D1Database
let queries: RecordedQuery[]
let store: MusicStore

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  rawDb = makeD1(sqlite)
  const recording = createRecordingDb(rawDb)
  db = recording.db
  queries = recording.queries
  store = new MusicStore(db, USER)
  sqlite.prepare(
    `INSERT INTO users (id, username, password_hash, login, name, created_at, last_seen_at)
     VALUES (?, ?, 'x', ?, ?, 1, 1)`,
  ).run(USER_ID, USER, USER, USER)
})

afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
})

function trackInput(id: string, patch: Partial<MusicTrackInput> = {}): MusicTrackInput {
  return {
    id,
    provider: 'netease',
    providerId: `prov-${id}`,
    title: `Song ${id}`,
    artists: [{ id: 'ar-1', name: 'Artist One' }],
    durationMs: 180_000,
    format: 'mp3',
    ...patch,
  }
}

function insertPlaylist(userId: string, id: string, name: string, sortOrder = 0, pinnedAt: number | null = null): void {
  sqlite.prepare(
    `INSERT INTO music_playlist (user_id, id, name, sort_order, pinned_at, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(userId, id, name, sortOrder, pinnedAt, 1_700_000_000_000 + sortOrder, 1_700_000_000_000 + sortOrder)
}

function insertMember(userId: string, ownerId: string, playlistId: string, status: 'accepted' | 'pending', role = 'editor'): void {
  sqlite.prepare(
    `INSERT INTO music_playlist_member (user_id, owner_user_id, playlist_id, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 1, 1)`,
  ).run(userId, ownerId, playlistId, role, status)
}

function insertPlaylistItem(ownerId: string, playlistId: string, trackId: string, position: number): void {
  sqlite.prepare(
    `INSERT INTO music_playlist_item (user_id, playlist_id, track_id, position, added_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(ownerId, playlistId, trackId, position, 1_700_000_000_000 + position)
}

describe('P1-43 listPlaylists query shape and correctness', () => {
  it('aggregates track counts once without correlated COUNT subqueries or owner-mixing', async () => {
    for (let index = 0; index < 12; index++) {
      await store.upsertTrack(trackInput(`t-${index}`))
    }
    insertPlaylist(USER, 'own-a', 'Same Name', 0)
    insertPlaylist(USER, 'own-b', 'Same Name', 1)
    insertPlaylist(USER, 'own-empty', 'Empty List', 2)
    insertPlaylist(USER, 'own-pinned', 'Pinned List', 3, 999_999_999_999_999)
    for (let i = 0; i < 3; i++) insertPlaylistItem(USER, 'own-a', `t-${i}`, i)
    for (let i = 0; i < 2; i++) insertPlaylistItem(USER, 'own-b', `t-${i}`, i)

    insertPlaylist(OWNER_B, 'shared-1', 'Shared From U2', 0)
    const ownerBStore = new MusicStore(db, OWNER_B)
    for (let i = 0; i < 4; i++) await ownerBStore.upsertTrack(trackInput(`t-${i + 5}`))
    for (let i = 0; i < 4; i++) insertPlaylistItem(OWNER_B, 'shared-1', `t-${i + 5}`, i)
    insertMember(USER, OWNER_B, 'shared-1', 'accepted', 'editor')

    insertPlaylist(OWNER_B, 'shared-pending', 'Pending Only', 0)
    insertMember(USER, OWNER_B, 'shared-pending', 'pending')

    // A colliding playlist_id under the viewer's user_id must not be counted for the owner's list.
    insertPlaylistItem(USER, 'shared-1', 't-11', 99)
    // Another account's unrelated playlist and items with the same id must stay invisible.
    insertPlaylist('u3', 'other-playlist', 'Other User Private', 0)
    insertPlaylistItem('u3', 'other-playlist', 't-11', 0)

    queries.length = 0
    const first = await store.listPlaylists()
    expect(queries).toHaveLength(1)
    const sql = queries[0]!.sql
    // Pre-aggregated derived table join, not a per-row correlated COUNT(*) scalar subquery.
    expect(sql).not.toMatch(/\(\s*SELECT\s+COUNT\(\*\)/i)

    const byId = new Map(first.map((item) => [item.id, item]))
    expect(byId.size).toBe(first.length)
    expect(first.map((item) => item.id).sort()).toEqual(['own-a', 'own-b', 'own-empty', 'own-pinned', 'shared-1'].sort())
    expect(byId.get('own-a')?.trackCount).toBe(3)
    expect(byId.get('own-b')?.trackCount).toBe(2)
    expect(byId.get('own-empty')?.trackCount).toBe(0)
    const shared = byId.get('shared-1')!
    expect(shared.trackCount).toBe(4)
    expect(shared.ownerId).toBe(OWNER_B)
    expect(shared.role).toBe('editor')
    expect(shared.folderId).toBeNull()
    expect(byId.get('own-a')?.name).toBe('Same Name')
    expect(byId.get('own-b')?.name).toBe('Same Name')
    expect(first[0]?.id).toBe('own-pinned')

    // Growing the playlist count by 50 must not add per-playlist count queries.
    for (let i = 0; i < 50; i++) {
      insertPlaylist(USER, `bulk-${i}`, `Bulk ${i}`, 10 + i)
    }
    queries.length = 0
    const bulk = await store.listPlaylists()
    expect(bulk).toHaveLength(first.length + 50)
    expect(new Set(bulk.map((item) => item.id)).size).toBe(bulk.length)
    expect(queries).toHaveLength(1)
  })

  it('uses a constant number of D1 round trips for playlists as data grows', async () => {
    insertPlaylist(USER, 'p1', 'One')
    insertPlaylistItem(USER, 'p1', 't1', 0)
    const smallCount = queries.length
    await store.listPlaylists()
    const smallStatements = queries.length - smallCount

    for (let i = 0; i < 40; i++) {
      insertPlaylist(USER, `px-${i}`, `Playlist ${i}`)
      insertPlaylistItem(USER, `px-${i}`, `tx-${i}`, 0)
    }
    queries.length = 0
    await store.listPlaylists()
    expect(queries).toHaveLength(smallStatements)
    expect(smallStatements).toBe(1)
  })
})

describe('P1-43 queryObjectRows SQL shape, ordering and deep pagination', () => {
  async function seedObjects(): Promise<void> {
    const insert = sqlite.prepare(
      `INSERT INTO music_object (user_id, r2_key, track_id, format, quality, size, sha256, created_at, deleted_at, display_name, folder_path)
       VALUES (?, ?, ?, ?, 'original', ?, '', ?, ?, ?, ?)`,
    )
    for (let i = 0; i < 300; i++) {
      const trashed = i >= 285 ? 1_700_000_100_000 : null
      const trackId = i % 3 === 0 ? `track-${i}` : null
      const key = `music/mp3/u1/${String(i).padStart(4, '0')}.mp3`
      insert.run(USER, key, trackId, i % 2 === 0 ? 'mp3' : 'flac', (i * 37) % 1000 + 1, 1_700_000_000_000 + i, trashed, i % 11 === 0 ? `Display ${i}` : null, i % 5 === 0 ? 'sub' : '')
    }
    // Two tracks share one cover key: non-deleted newer row must win the cover fallback name.
    for (const [id, title, coverKey, createdAt] of [
      ['shared-cover-old', 'Old Cover Song', 'music/covers/u1/shared.png', 100],
      ['shared-cover-deleted', 'Deleted Cover Song', 'music/covers/u1/deleted-cover.png', 500],
      ['shared-cover-new', 'New Cover Song', 'music/covers/u1/shared.png', 200],
    ] as const) {
      const inserted = await store.upsertTrack(trackInput(id, { title, coverKey }))
      sqlite.prepare('UPDATE music_track SET created_at = ? WHERE user_id = ? AND id = ?').run(createdAt, USER, inserted.id)
    }
    await store.upsertTrack(trackInput('special%name', { title: 'Percent 100% Track', artists: [{ id: 'ar-2', name: 'Artist_Unique' }] }))

    sqlite.prepare(
      `INSERT INTO music_object (user_id, r2_key, track_id, format, quality, size, sha256, created_at, display_name, folder_path)
       VALUES (?, 'music/covers/u1/shared.png', 'missing-track', 'cover', 'original', 88, '', 1700000009999, NULL, '')`,
    ).run(USER)
    sqlite.prepare(
      `UPDATE music_object SET track_id = NULL WHERE user_id = ? AND r2_key = 'music/covers/u1/shared.png'`,
    ).run(USER)
    sqlite.prepare(
      `INSERT INTO music_object (user_id, r2_key, track_id, format, quality, size, sha256, created_at, display_name, folder_path)
       VALUES (?, 'music/covers/u1/deleted-cover.png', NULL, 'cover', 'original', 99, '', 1700000010000, NULL, '')`,
    ).run(USER)
    sqlite.prepare(
      `UPDATE music_track SET deleted_at = 1700000500000 WHERE user_id = ? AND id = 'shared-cover-deleted'`,
    ).run(USER)
    sqlite.prepare(
      `INSERT INTO music_object (user_id, r2_key, track_id, format, quality, size, sha256, created_at, display_name, folder_path)
       VALUES (?, 'music/mp3/u1/percent.mp3', 'special%name', 'mp3', 'original', 77, '', 1700000011000, NULL, '')`,
    ).run(USER)
  }

  it('resolves direct and cover-linked titles without per-row correlated subqueries and preserves page results', async () => {
    await seedObjects()
    queries.length = 0
    const createdDesc = await store.listObjects(500, 0, '')
    expect(queries).toHaveLength(1)
    const entrySql = queries[0]!.sql
    expect(entrySql).not.toMatch(/ON\s+c\.id\s*=\s*\(/i)
    expect(createdDesc).toHaveLength(231)
    expect(createdDesc[0]?.r2Key).toBe('music/mp3/u1/percent.mp3')

    const sharedCover = createdDesc.find((item) => item.r2Key === 'music/covers/u1/shared.png')!
    expect(sharedCover.title).toBe('New Cover Song')
    expect(sharedCover.durationMs).toBe(180_000)

    const byNameAsc = await store.listObjects(50, 0, '', { sort: 'name', order: 'asc' })
    expect(byNameAsc).toHaveLength(50)
    const byNameDesc = await store.listObjects(50, 0, '', { sort: 'name', order: 'desc' })
    expect(byNameDesc[0]?.r2Key).not.toBe(byNameAsc[0]?.r2Key)

    const bySizeAsc = await store.listObjects(30, 0, '', { sort: 'size', order: 'asc' })
    for (let i = 1; i < bySizeAsc.length; i++) {
      expect(bySizeAsc[i - 1]!.size).toBeLessThanOrEqual(bySizeAsc[i]!.size)
    }

    const folder = await store.listObjects(100, 0, 'sub')
    expect(folder.length).toBeGreaterThan(0)
    expect(folder.every((item) => item.folderPath === 'sub')).toBe(true)
    const page1 = await store.listObjects(25, 0, '', { sort: 'created', order: 'desc' })
    const page2 = await store.listObjects(25, 25, '', { sort: 'created', order: 'desc' })
    expect(page1[0]?.r2Key).toBe(createdDesc[0]?.r2Key)
    expect(page2[0]?.r2Key).toBe(createdDesc[25]?.r2Key)
    expect(page1.some((item) => page2.some((other) => other.r2Key === item.r2Key))).toBe(false)

    const literalPercent = await store.listObjects(50, 0, '', { query: '100%' })
    expect(literalPercent.map((item) => item.r2Key)).toEqual(['music/mp3/u1/percent.mp3'])
    expect(literalPercent[0]?.title).toBe('Percent 100% Track')
    const onlyPercentSign = await store.listObjects(500, 0, '', { query: '%' })
    expect(onlyPercentSign.map((item) => item.r2Key)).toEqual(['music/mp3/u1/percent.mp3'])
    const literalUnderscore = await store.listObjects(50, 0, '', { query: 'Artist_Unique' })
    expect(literalUnderscore).toHaveLength(1)
    expect(literalUnderscore[0]?.artists[0]?.name).toBe('Artist_Unique')

    const trash = await store.listTrashedObjects(50, 0, { query: 'Music' })
    expect(trash).toHaveLength(15)
    expect(trash.every((item) => item.r2Key.length > 0)).toBe(true)

    // EXPLAIN QUERY PLAN on the actual emitted SQL must not execute a correlated track loop per row.
    const plan = sqlite.prepare(`EXPLAIN QUERY PLAN ${entrySql}`).all(...queries[0]!.bindings as never[]) as Array<{ detail: string }>
    expect(plan.some((row) => /SCAN\s+(?:t2|c)\b/i.test(row.detail))).toBe(false)
  })

  it('rejects million-row deep OFFSET requests with a clear 400 instead of scanning OFFSET rows', async () => {
    await seedObjects()
    await expect(store.listObjects(500, 4_999_500, '')).rejects.toMatchObject({ status: 400 } as Partial<ApiError>)

    queries.length = 0
    await expect(store.listTrashedObjects(500, 4_999_500)).rejects.toMatchObject({ status: 400 } as Partial<ApiError>)
    expect(queries.filter((entry) => entry.rowCount !== null)).toHaveLength(0)

    const app = new Hono<AppBindings>()
    app.onError((err, c) => errorResponse(c, err))
    app.use('*', async (c, next) => {
      c.set('userId', USER)
      await next()
    })
    app.route('/api/music/drive', musicDriveR2Routes)
    const deepResponse = await app.request('/api/music/drive/r2?page=10000&limit=500', {}, { DB: db } as AppBindings['Bindings'])
    expect(deepResponse.status).toBe(400)

    const normalResponse = await app.request('/api/music/drive/r2?page=2&limit=50&sort=created&order=desc', {}, { DB: db } as AppBindings['Bindings'])
    expect(normalResponse.status).toBe(200)
    const listing = await normalResponse.json() as MusicDriveR2Listing
    expect(listing.page).toBe(2)
    expect(listing.entries.length).toBe(50)
  })
})

async function seedLargeLibrary(trackCount = 1_500): Promise<void> {
  await store.upsertTrack(trackInput('seed-anchor'))
  // Insert directly in one transaction so timestamps tie across hundreds of rows (cursor tie-break test).
  const insertTrack = sqlite.prepare(
    `INSERT INTO music_track (user_id, id, provider, provider_id, kind, title, artists, album, cover_url, cover_key,
                              duration_ms, format, size, created_at, updated_at)
     VALUES (?, ?, 'netease', ?, 'song', ?, '[{"id":"ar","name":"歌手甲"}]', '专辑A', '', '', 180000, 'flac', 1024, ?, ?)`,
  )
  sqlite.exec('BEGIN')
  try {
    for (let i = 0; i < trackCount; i++) {
      const created = 1_700_000_000_000 + Math.floor(i / 20)
      insertTrack.run(USER, `bulk-track-${String(i).padStart(5, '0')}`, `bulk-prov-${i}`, `歌曲 标题 ${i} 🎵`, created, created)
    }
    const insertHistory = sqlite.prepare(
      `INSERT INTO music_history (user_id, id, track_id, played_at, duration_played, completed)
       VALUES (?, ?, ?, ?, 60000, 1)`,
    )
    for (let i = 0; i < 1_200; i++) {
      insertHistory.run(USER, `hist-${String(i).padStart(5, '0')}`, `bulk-track-${String(i % trackCount).padStart(5, '0')}`, 1_700_000_100_000 + (i % 10))
    }
    const insertObject = sqlite.prepare(
      `INSERT INTO music_object (user_id, r2_key, format, quality, size, created_at) VALUES (?, ?, 'flac', 'lossless', 2048, ?)`,
    )
    for (let i = 0; i < 1_100; i++) {
      insertObject.run(USER, `music/flac/u1/obj-${String(i).padStart(5, '0')}.flac`, 1_700_000_200_000 + (i % 7))
    }
    sqlite.exec('COMMIT')
  } catch (error) {
    sqlite.exec('ROLLBACK')
    throw error
  }
  await store.saveSettings({ ...DEFAULT_MUSIC_SETTINGS, quality: 'lossless' })
}

async function readStreamSlowly(stream: ReadableStream<Uint8Array>, sliceBytes = 997): Promise<string> {
  const reader = stream.getReader()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let text = ''
  let pending: Uint8Array = new Uint8Array(0)
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    const combined = new Uint8Array(pending.byteLength + value.byteLength)
    combined.set(pending, 0)
    combined.set(value, pending.byteLength)
    pending = combined
    while (pending.byteLength >= sliceBytes) {
      text += decoder.decode(pending.subarray(0, sliceBytes), { stream: true })
      pending = pending.subarray(sliceBytes)
    }
  }
  text += decoder.decode(pending, { stream: false })
  return text
}

function withoutTimestamp(doc: MusicBackupDocument): Omit<MusicBackupDocument, 'exportedAt'> {
  const { exportedAt: _exportedAt, ...rest } = doc
  return rest
}

describe('P1-43 streaming backup export', () => {
  it('streams cursor-batched JSON chunks without loading full tables and matches legacy format', async () => {
    await seedLargeLibrary(1_500)
    const backupStreamModule = await import('../src/worker/music/backup-stream') as unknown as {
      BACKUP_STREAM_BATCH_SIZE: number
      streamBackupMusic: (database: D1Database, userId: string, options?: { exportedAt?: string }) => Promise<ReadableStream<Uint8Array> | null>
    }
    const batchSize = backupStreamModule.BACKUP_STREAM_BATCH_SIZE
    expect(batchSize).toBe(500)

    const reference = JSON.parse((await readBackupMusic(rawDb, USER))!) as MusicBackupDocument
    expect(reference.tracks.length).toBe(1_501)

    queries.length = 0
    const stream = await backupStreamModule.streamBackupMusic(db, USER, { exportedAt: '2026-12-29T00:00:00.000Z' })
    expect(stream).not.toBeNull()
    // Opening the stream must not eagerly buffer the whole table: only cheap existence/settings reads so far.
    const eagerRows = queries.reduce((sum, entry) => sum + (entry.rowCount ?? 0), 0)
    expect(eagerRows).toBeLessThan(100)

    queries.length = 0
    const text = await readStreamSlowly(stream!, 997)
    const parsed = JSON.parse(text) as MusicBackupDocument
    expect(parsed.tracks.length).toBe(1_501)
    expect(parsed.history.length).toBe(1_200)
    expect(parsed.objects.length).toBe(1_100)
    expect(parsed.settings?.quality).toBe('lossless')

    const batchQueries = queries.filter((entry) => entry.sql.includes('LIMIT'))
    expect(batchQueries.length).toBeGreaterThan(0)
    for (const entry of batchQueries) {
      expect(entry.rowCount).not.toBeNull()
      expect(entry.rowCount!).toBeLessThanOrEqual(batchSize)
    }
    expect(withoutTimestamp(parsed)).toEqual(withoutTimestamp(reference))

    expect(await backupStreamModule.streamBackupMusic(db, 'u-empty-user')).toBeNull()
  })

  it('serves an HTTP ZIP export whose streamed music.json matches byte size, sha256 and readBackupMusic', async () => {
    await seedLargeLibrary(1_200)
    vi.stubGlobal('FixedLengthStream', class extends TransformStream<Uint8Array, Uint8Array> {
      constructor(_length: bigint) { super() }
    })

    const app = new Hono<AppBindings>()
    app.onError((err, c) => errorResponse(c, err))
    app.use('*', async (c, next) => {
      c.set('userId', USER)
      await next()
    })
    app.route('/api', transferRoutes)

    queries.length = 0
    const response = await app.request(
      '/api/export?format=zip',
      {},
      { DB: db } as AppBindings['Bindings'],
      { waitUntil() {}, passThroughOnException() {} } as unknown as ExecutionContext,
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toBe('application/zip')
    expect(response.headers.get('Content-Disposition')).toMatch(/^attachment; filename="inkstone-backup-.*\.zip"$/)

    // Read the response body with small slow pulls to exercise incremental streaming.
    const reader = response.body!.getReader()
    const chunks: Uint8Array[] = []
    let totalBytes = 0
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      chunks.push(value)
      totalBytes += value.byteLength
    }
    const zipBytes = new Uint8Array(totalBytes)
    let offset = 0
    for (const chunk of chunks) {
      zipBytes.set(chunk, offset)
      offset += chunk.byteLength
    }
    const entries = await readZip(zipBytes, { maxEntryBytes: 96 * 1024 * 1024, maxTotalBytes: 96 * 1024 * 1024 })
    const musicEntry = entries.find((entry) => entry.path.endsWith('music.json'))
    expect(musicEntry).toBeDefined()
    const manifestEntry = entries.find((entry) => entry.path.endsWith('manifest.json'))!
    const manifest = JSON.parse(new TextDecoder().decode(manifestEntry.data)) as {
      music: { bytes: number; sha256: string; path: string }
    }
    expect(manifest.music.path).toBe(musicEntry!.path)
    expect(manifest.music.bytes).toBe(musicEntry!.data.byteLength)
    expect(manifest.music.sha256).toBe(await sha256Hex(musicEntry!.data))

    const streamedDoc = JSON.parse(new TextDecoder().decode(musicEntry!.data)) as MusicBackupDocument
    const referenceDoc = JSON.parse((await readBackupMusic(rawDb, USER))!) as MusicBackupDocument
    expect(withoutTimestamp(streamedDoc)).toEqual(withoutTimestamp(referenceDoc))

    // Every music_track batch pulled from D1 was bounded by the 500-row cursor page size.
    const trackReads = queries.filter((entry) => entry.sql.includes('FROM music_track') && (entry.rowCount ?? 0) > 0)
    expect(trackReads.length).toBeGreaterThan(3)
    for (const entry of trackReads) {
      expect(entry.rowCount!).toBeLessThanOrEqual(500)
    }
  })
})
