// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MUSIC_LIMITS } from '../src/shared/music/constants'
import { DEFAULT_MUSIC_SETTINGS, type MusicTrack } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { applyBackupMusic, MUSIC_BACKUP_VERSION, type MusicBackupDocument } from '../src/worker/music/backup'
import { MusicStore } from '../src/worker/music/store'
import type { Env } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'

const USER = 'u1'

const RESTORE_TABLES = [
  'music_track',
  'music_playlist_folder',
  'music_playlist',
  'music_playlist_item',
  'music_favorite',
  'music_history',
  'music_recent',
  'music_object',
  'music_source_override',
  'music_subscription',
  'music_mount',
] as const

let sqlite: DatabaseSync
let db: D1Database
let store: MusicStore
let bucket: ReturnType<typeof testR2Bucket>
let headSpy: ReturnType<typeof vi.spyOn>
let env: Env

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  store = new MusicStore(db, USER)
  bucket = testR2Bucket()
  headSpy = vi.spyOn(bucket, 'head')
  env = testBindings(db, { FILES: bucket })
})

afterEach(() => {
  vi.restoreAllMocks()
  sqlite.close()
})

function track(id: string, overrides: Partial<MusicTrack> = {}): MusicTrack {
  return {
    id,
    provider: 'netease',
    providerId: `provider-${id}`,
    kind: 'song',
    title: `Title ${id}`,
    artists: [{ id: 'ar1', name: 'Artist' }],
    album: '',
    albumId: '',
    coverUrl: 'https://example.test/cover.jpg',
    coverKey: '',
    durationMs: 180_000,
    format: 'mp3',
    bitrate: 320_000,
    size: 1_024,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: '',
    createdAt: 1_000,
    updatedAt: 2_000,
    ...overrides,
  }
}

function documentOf(overrides: Partial<MusicBackupDocument> = {}): MusicBackupDocument {
  return {
    version: MUSIC_BACKUP_VERSION,
    exportedAt: '2026-01-01T00:00:00.000Z',
    settings: null,
    tracks: [],
    folders: [],
    playlists: [],
    playlistItems: [],
    favorites: [],
    history: [],
    recent: [],
    objects: [],
    sourceOverrides: [],
    subscriptions: [],
    mounts: [],
    ...overrides,
  }
}

function rowCount(table: string): number {
  return (sqlite.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`).get(USER) as { n: number }).n
}

function tableSnapshot(table: string): string {
  const rows = sqlite.prepare(`SELECT * FROM ${table} WHERE user_id = ? ORDER BY rowid`).all(USER)
  return JSON.stringify(rows)
}

async function putObject(key: string, size: number): Promise<void> {
  await bucket.put(key, new Uint8Array(size))
}

async function seedLedgerObject(key: string, size: number): Promise<void> {
  await db.prepare(
    `INSERT INTO music_object (user_id, r2_key, track_id, format, quality, size, sha256, created_at)
     VALUES (?1, ?2, NULL, 'mp3', 'original', ?3, '', 1000)`,
  ).bind(USER, key, size).run()
}

describe('P1-36 backup restore object verification and quota', () => {
  it('clears missing r2/cover keys, keeps online provider, heads unique keys once and writes only real ledger objects at head size', async () => {
    const realAudio = 'music/mp3/u1/real.mp3'
    const missingAudio = 'music/mp3/u1/ghost.mp3'
    const missingCover = 'music/covers/u1/missing.jpg'
    await putObject(realAudio, 4_096)

    const doc = documentOf({
      tracks: [
        track('t-online', { r2Key: missingAudio, coverKey: missingCover, source: 'netease' }),
        track('t-real', { r2Key: realAudio, coverKey: missingCover }),
      ],
      objects: [
        { r2Key: realAudio, trackId: 't-real', format: 'mp3', quality: 'original', size: 123, sha256: '', createdAt: 1_000 },
        { r2Key: missingAudio, trackId: 't-online', format: 'mp3', quality: 'original', size: 999, sha256: '', createdAt: 1_000 },
      ],
    })
    const verifyContext = { env }
    const summary = await applyBackupMusic(db, USER, JSON.stringify(doc), verifyContext)

    expect(headSpy).toHaveBeenCalledTimes(3)
    expect(headSpy.mock.calls.map((call: unknown[]) => call[0]).sort()).toEqual([missingAudio, missingCover, realAudio].sort())

    const online = await store.getTrack('t-online')
    expect(online).toMatchObject({ r2Key: null, coverKey: '', coverUrl: 'https://example.test/cover.jpg', provider: 'netease', providerId: 'provider-t-online' })
    const real = await store.getTrack('t-real')
    expect(real).toMatchObject({ r2Key: realAudio, coverKey: '' })

    const ledger = sqlite.prepare('SELECT r2_key AS key, size FROM music_object WHERE user_id = ?').all(USER)
    expect(ledger).toEqual([{ key: realAudio, size: 4_096 }])
    expect((await store.quotaUsage()).bytes).toBe(4_096)
    expect(summary).toMatchObject({ missingObjects: 2 })
  })

  it('rejects a single playlist carrying 5001 items with 400 before writing any rows', async () => {
    const tracks = Array.from({ length: 5_001 }, (_, index) => track(`p-item-${index}`))
    const playlistItems = tracks.map((item, index) => ({
      playlistId: 'p-big',
      trackId: item.id,
      position: index,
      addedAt: 1_000 + index,
    }))
    const doc = documentOf({
      tracks,
      playlistItems,
      playlists: [{
        id: 'p-big', name: 'Oversized', description: '', coverUrl: '', coverKey: '',
        provider: 'local', providerId: '', kind: 'manual', folderId: null,
        sortOrder: 0, pinnedAt: null, createdAt: 1_000, updatedAt: 1_000,
      }],
    })
    const verifyContext = { env }
    await expect(applyBackupMusic(db, USER, JSON.stringify(doc), verifyContext)).rejects.toMatchObject({ status: 400 })
    for (const table of RESTORE_TABLES) expect(rowCount(table)).toBe(0)
  })

  it('rejects when existing ledger bytes plus new real object bytes exceed the account quota', async () => {
    const existingKey = 'music/mp3/u1/existing.mp3'
    await seedLedgerObject(existingKey, MUSIC_LIMITS.quotaBytes - 1_000)
    const newKey = 'music/mp3/u1/new-large.mp3'
    await putObject(newKey, 2_000)

    const doc = documentOf({
      tracks: [track('t-new', { r2Key: newKey })],
      objects: [{ r2Key: newKey, trackId: 't-new', format: 'mp3', quality: 'original', size: 2_000, sha256: '', createdAt: 1_000 }],
    })
    const verifyContext = { env }
    await expect(applyBackupMusic(db, USER, JSON.stringify(doc), verifyContext))
      .rejects.toMatchObject({ status: 413, code: 'music_quota_exceeded' })
    expect(rowCount('music_track')).toBe(0)
    expect(rowCount('music_object')).toBe(1)
    expect((await store.quotaUsage()).bytes).toBe(MUSIC_LIMITS.quotaBytes - 1_000)
  })

  it('does not double-count an r2_key already in the target ledger as new quota bytes', async () => {
    const sharedKey = 'music/mp3/u1/shared.mp3'
    await putObject(sharedKey, 100)
    await seedLedgerObject(sharedKey, MUSIC_LIMITS.quotaBytes - 500)

    const doc = documentOf({
      tracks: [track('t-shared', { r2Key: sharedKey })],
      objects: [{ r2Key: sharedKey, trackId: 't-shared', format: 'mp3', quality: 'original', size: 100, sha256: '', createdAt: 1_000 }],
    })
    const verifyContext = { env }
    await applyBackupMusic(db, USER, JSON.stringify(doc), verifyContext)
    expect(await store.getTrack('t-shared')).toMatchObject({ r2Key: sharedKey })
    expect(rowCount('music_object')).toBe(1)
  })
})

describe('P1-36 backup restore batch rollback', () => {
  it('restores pre-import rows and settings when batch 2 fails mid-restore', async () => {
    await applyBackupMusic(db, USER, JSON.stringify(documentOf({
      tracks: [track('existing-1', { title: 'Before title' })],
      settings: { ...DEFAULT_MUSIC_SETTINGS, quality: 'hires' },
    })))
    const beforeTables = Object.fromEntries(RESTORE_TABLES.map((table) => [table, tableSnapshot(table)]))
    expect(Object.keys(beforeTables)).toHaveLength(11)

    const manyTracks = Array.from({ length: 4_500 }, (_, index) => track(`bulk-${index}`))
    const doc = documentOf({
      tracks: manyTracks,
      settings: { ...DEFAULT_MUSIC_SETTINGS, quality: 'lossless' },
    })

    let batchCalls = 0
    const faultContext: {
      env: Env
      batchExecutor?: (statements: D1PreparedStatement[]) => Promise<void>
    } = {
      env,
      batchExecutor: async (statements) => {
        batchCalls += 1
        if (batchCalls === 2) throw new Error('injected batch two failure')
        await db.batch(statements)
      },
    }

    await expect(applyBackupMusic(db, USER, JSON.stringify(doc), faultContext))
      .rejects.toThrow('injected batch two failure')
    expect(batchCalls).toBeGreaterThanOrEqual(2)
    for (const table of RESTORE_TABLES) {
      expect(tableSnapshot(table)).toBe(beforeTables[table])
    }
    expect((await store.getSettings())?.quality).toBe('hires')
  })
})
