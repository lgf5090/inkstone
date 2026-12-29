// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { MusicStore } from '../src/worker/music/store'
import { musicDriveWebdavRoutes } from '../src/worker/routes/music-drive-webdav'
import type { MusicTrack } from '../src/shared/music/model'
import { parseRemoteTrackMetadata } from '../src/client/features/music/upload-metadata'
import { testBindings, testR2Bucket, type TestR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'
import { ApiError } from '../src/client/lib/api'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))
vi.mock('../src/client/features/music/upload-metadata', () => ({
  parseRemoteTrackMetadata: vi.fn(),
}))
vi.mock('../src/client/features/music/store/player', () => ({
  useMusicPlayer: { getState: () => ({ updateTrackSnapshot: () => {} }) },
}))
vi.mock('../src/client/features/music/store/library', () => ({
  useMusicLibrary: { getState: () => ({ bumpTrackRevision: () => {}, load: async () => {} }) },
}))

const OWNER = 'a'.repeat(26)
const TARGET = 't'.repeat(26)
const PNG_1PX = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3CnwAAAABJRU5ErkJggg==',
  'base64',
))
const COVER_BLOB = new Blob([PNG_1PX], { type: 'image/png' })

interface ScanColumns {
  metadata_scanned_at: number | null
  metadata_scan_error: string
}

let sqlite: DatabaseSync
let db: D1Database
let env: Env
let store: MusicStore
let bucket: TestR2Bucket
const parseMock = vi.mocked(parseRemoteTrackMetadata)

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((err, c) => errorResponse(c, err))
  instance.use('/api/music/*', async (c, next) => {
    c.set('userId', OWNER)
    await next()
  })
  instance.route('/api/music/drive', musicDriveWebdavRoutes)
  return instance
}

function scanRow(id: string): ScanColumns {
  return sqlite.prepare(
    'SELECT metadata_scanned_at, metadata_scan_error FROM music_track WHERE user_id = ? AND id = ?',
  ).get(OWNER, id) as unknown as ScanColumns
}

function tagsData(overrides: Record<string, unknown> = {}) {
  return {
    title: 'Embedded title',
    artists: ['Tag Singer'] as string[],
    album: '',
    albumArtist: '',
    durationMs: 181_000,
    format: 'flac',
    bitrate: null,
    cover: null,
    gainDb: 0,
    peak: 0,
    loudnessSource: null,
    lyrics: '',
    ...overrides,
  }
}

type AttachMeta = Parameters<ReturnType<typeof useMusicApiSpy>>[1]
interface AttachOptions {
  background?: boolean
  force?: boolean
  scanError?: string
}

async function postMetadata(trackId: string, metadata: AttachMeta, options?: AttachOptions) {
  const params = new URLSearchParams()
  if (options?.background) params.set('background', '1')
  if (options?.force) params.set('force', '1')
  if (options?.scanError) params.set('scanError', options.scanError)
  const suffix = params.size > 0 ? `?${params.toString()}` : ''
  const form = new FormData()
  const { cover, ...fields } = metadata
  form.append('metadata', JSON.stringify(fields))
  if (cover) {
    const bytes = new Uint8Array(await cover.arrayBuffer())
    form.append('cover', new File([bytes], 'cover.png', { type: cover.type || 'image/png' }))
  }
  const response = await app().fetch(new Request(
    `http://localhost/api/music/drive/imported/${encodeURIComponent(trackId)}/metadata${suffix}`,
    { method: 'POST', body: form },
  ), env)
  const body = await response.json() as { track?: MusicTrack; error?: { code?: string; message?: string } }
  if (!response.ok) {
    throw new ApiError(response.status, body.error?.code ?? 'unknown', body.error?.message ?? 'request failed')
  }
  return { track: body.track! }
}

function useMusicApiSpy() {
  // Type helper only; runtime spy is installed per fresh module registry.
  return null as unknown as typeof import('../src/client/features/music/api').musicApi
}

async function loadEnricher() {
  vi.resetModules()
  const { musicApi } = await import('../src/client/features/music/api')
  vi.spyOn(musicApi, 'attachImportedMetadata').mockImplementation((...args) => {
    const [trackId, metadata] = args
    const options = (args as unknown as [string, AttachMeta, AttachOptions?])[2]
    return postMetadata(trackId, metadata, options) as ReturnType<typeof musicApi.attachImportedMetadata>
  })
  return await import('../src/client/features/music/cloud-metadata')
}

async function freshTracks(ids: string[]): Promise<MusicTrack[]> {
  const tracks = await Promise.all(ids.map(async (id) => await store.getTrack(id)))
  return tracks.filter((track): track is MusicTrack => track !== null)
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  // Keep this test runnable both before and after the schema migration is integrated.
  const columns = new Set(
    (sqlite.prepare('PRAGMA table_info(music_track)').all() as Array<{ name: string }>).map((row) => row.name),
  )
  if (!columns.has('metadata_scanned_at')) {
    sqlite.exec('ALTER TABLE music_track ADD COLUMN metadata_scanned_at INTEGER')
  }
  if (!columns.has('metadata_scan_error')) {
    sqlite.exec("ALTER TABLE music_track ADD COLUMN metadata_scan_error TEXT NOT NULL DEFAULT ''")
  }
  db = makeD1(sqlite)
  bucket = testR2Bucket()
  env = testBindings(db, { FILES: bucket })
  store = new MusicStore(db, OWNER)

  parseMock.mockReset()
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  sqlite.close()
})

describe('P1-10 persistent WebDAV/Alist metadata scan state and non-destructive writeback', () => {
  it('marks a cover-less import scanned in SQLite so a fresh module instance never re-downloads it', async () => {
    const trackA = await store.upsertTrack({
      provider: 'webdav',
      providerId: `${TARGET}:Lossless/quiet.flac`,
      kind: 'song',
      title: 'quiet',
      format: 'flac',
      source: 'webdav',
    })
    parseMock.mockResolvedValue({ ok: true, data: tagsData({ title: 'Quiet Tag Title', album: 'Silent LP' }) })

    const firstModule = await loadEnricher()
    expect(await firstModule.enrichImportedTracks(await freshTracks([trackA.id]))).toBe(1)
    expect(parseMock).toHaveBeenCalledTimes(1)
    const afterFirst = scanRow(trackA.id)
    expect(afterFirst.metadata_scanned_at).not.toBeNull()
    expect(afterFirst.metadata_scanned_at).toBeGreaterThan(0)
    expect(afterFirst.metadata_scan_error).toBe('')
    expect((await store.getTrack(trackA.id))?.coverKey).toBe('')

    // Simulate a browser refresh or a second isolate: brand-new module memory, tracks read from DB.
    const secondModule = await loadEnricher()
    expect(await secondModule.enrichImportedTracks(await freshTracks([trackA.id]))).toBe(0)
    expect(parseMock).toHaveBeenCalledTimes(1)
  })

  it('keeps user-edited title and manual locked lyrics while filling only genuinely empty fields', async () => {
    const trackB = await store.upsertTrack({
      provider: 'alist',
      providerId: `${TARGET}:Music/user-song.flac`,
      kind: 'song',
      title: 'user-song',
      album: '',
      format: 'flac',
      source: 'alist',
    })
    await store.updateTrackMetadata(trackB.id, { title: 'User Chosen Title', artists: [{ id: '', name: 'User Artist' }] })
    const trackKey = `alist:${trackB.providerId}`
    await store.saveLyric({ trackKey, source: 'manual', lrc: '[00:01.00]user manual lyric' })

    parseMock.mockResolvedValue({
      ok: true,
      data: tagsData({
        title: 'Embedded Different Title',
        artists: ['Tag Singer'],
        album: 'Filled Empty Album',
        durationMs: 95_000,
        lyrics: '[00:05.00]embedded lyric line',
        cover: COVER_BLOB,
      }),
    })

    const { enrichImportedTracks } = await loadEnricher()
    await enrichImportedTracks(await freshTracks([trackB.id]))

    const updated = await store.getTrack(trackB.id)
    expect(updated?.title).toBe('User Chosen Title')
    expect(updated?.artists.map((artist) => artist.name)).toEqual(['User Artist'])
    // Fields that were genuinely empty get filled.
    expect(updated?.album).toBe('Filled Empty Album')
    expect(updated?.durationMs).toBe(95_000)
    expect(updated?.coverKey).toBeTruthy()
    expect(bucket.objects.has(updated!.coverKey)).toBe(true)

    const lyric = await store.getLyric(trackKey)
    expect(lyric?.source).toBe('manual')
    expect(lyric?.lrc).toBe('[00:01.00]user manual lyric')
    expect(scanRow(trackB.id).metadata_scanned_at).not.toBeNull()
  })

  it('persists a safe scan error code without secret URLs and stops automatic repeat scans until manual retry', async () => {
    const trackC = await store.upsertTrack({
      provider: 'webdav',
      providerId: `${TARGET}:Broken/broken.flac`,
      kind: 'song',
      title: 'broken',
      format: 'flac',
      source: 'webdav',
    })
    parseMock
      .mockResolvedValueOnce({ ok: false, error: 'HTTP 401 from https://user:secret-password@dav.example.com/Broken/broken.flac' })
      .mockResolvedValueOnce({ ok: true, data: tagsData({ title: 'Recovered Title', album: 'Recovered' }) })

    const first = await loadEnricher()
    await first.enrichImportedTracks(await freshTracks([trackC.id]))
    expect(parseMock).toHaveBeenCalledTimes(1)
    const failedRow = scanRow(trackC.id)
    expect(failedRow.metadata_scanned_at).not.toBeNull()
    expect(failedRow.metadata_scan_error).toBeTruthy()
    expect(failedRow.metadata_scan_error).not.toContain('secret')
    expect(failedRow.metadata_scan_error).not.toContain('http')
    expect((await store.getTrack(trackC.id))?.title).toBe('broken')

    // Next automatic pass (even from a fresh isolate) does not hammer the remote file again.
    const second = await loadEnricher()
    await second.enrichImportedTracks(await freshTracks([trackC.id]))
    expect(parseMock).toHaveBeenCalledTimes(1)

    // An explicit manual rescan is allowed and clears the recorded error on success.
    const third = await loadEnricher()
    await third.enrichImportedTracks(await freshTracks([trackC.id]), { force: true })
    expect(parseMock).toHaveBeenCalledTimes(2)
    expect(scanRow(trackC.id).metadata_scan_error).toBe('')
    expect((await store.getTrack(trackC.id))?.title).toBe('Recovered Title')
  })

  it('skips repeat background posts on the server even before the client list reloads', async () => {
    const track = await store.upsertTrack({
      provider: 'webdav',
      providerId: `${TARGET}:Album/race.mp3`,
      kind: 'song',
      title: 'race',
      format: 'mp3',
      source: 'webdav',
    })
    const postBackground = async (title: string) => {
      const form = new FormData()
      form.append('metadata', JSON.stringify({ title, album: 'First Album', durationMs: 10_000 }))
      return await app().fetch(new Request(
        `http://localhost/api/music/drive/imported/${track.id}/metadata?background=1`,
        { method: 'POST', body: form },
      ), env)
    }

    expect((await postBackground('First Pass')).status).toBe(200)
    const stamped = await store.getTrack(track.id)
    expect(stamped?.metadataScannedAt).toBeTruthy()

    expect((await postBackground('Second Isolate')).status).toBe(200)
    const unchanged = await store.getTrack(track.id)
    expect(unchanged?.title).toBe('First Pass')
    expect(unchanged?.album).toBe('First Album')
    expect(unchanged?.metadataScannedAt).toBe(stamped?.metadataScannedAt)
  })
})
