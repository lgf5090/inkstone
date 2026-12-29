import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { MusicStore } from '../src/worker/music/store'
import { musicDriveWebdavRoutes } from '../src/worker/routes/music-drive-webdav'
import { fetchMusicObject } from '../src/worker/music/cloud/webdav'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const { TARGET } = vi.hoisted(() => ({ TARGET: 't'.repeat(26) }))

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))
vi.mock('../src/worker/music/cloud/config', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/worker/music/cloud/config')>(),
  resolveMusicWebdav: vi.fn(async () => ({
    targetId: TARGET,
    dir: '',
    base: new URL('https://dav.example.com/'),
    auth: 'Basic test',
  })),
}))
vi.mock('../src/worker/music/cloud/webdav', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/worker/music/cloud/webdav')>(),
  fetchMusicObject: vi.fn(),
}))

const OWNER = 'a'.repeat(26)
const PNG_1PX = new Uint8Array(Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lK3CnwAAAABJRU5ErkJggg==',
  'base64',
))

let sqlite: DatabaseSync
let env: Env
let store: MusicStore
const fetchMock = vi.mocked(fetchMusicObject)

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

async function requestSidecar(trackId: string, kind: string, path: string): Promise<Response> {
  const params = new URLSearchParams({ kind, path })
  return await app().fetch(new Request(
    `http://localhost/api/music/drive/imported/${encodeURIComponent(trackId)}/sidecar?${params.toString()}`,
  ), env)
}

async function createTrack(provider: 'webdav' | 'alist' = 'webdav') {
  return await store.upsertTrack({
    provider,
    providerId: provider === 'webdav' ? `${TARGET}:Album/song.flac` : `mount-1:Album/song.flac`,
    kind: 'song',
    title: 'song',
    format: 'flac',
    r2Key: null,
    source: provider,
    sourceQuality: 'original',
  })
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
  store = new MusicStore(env.DB, OWNER)
  fetchMock.mockReset()
})

afterEach(() => {
  vi.restoreAllMocks()
  sqlite.close()
})

describe('imported remote sidecar route (F-02)', () => {
  it('downloads an allowed same-folder lrc or cover with bounded bytes and strict path validation', async () => {
    const track = await createTrack()
    fetchMock.mockImplementation(async (_ctx, path) => {
      if (path.endsWith('.lrc')) {
        return new Response('[00:01.00]Remote lyric', {
          status: 206,
          headers: { 'content-range': 'bytes 0-18/19', 'content-type': 'text/plain' },
        })
      }
      return new Response(PNG_1PX, {
        status: 206,
        headers: { 'content-range': `bytes 0-${PNG_1PX.length - 1}/${PNG_1PX.length}`, 'content-type': 'image/png' },
      })
    })

    const lrc = await requestSidecar(track.id, 'lrc', 'Album/song.lrc')
    expect(lrc.status).toBe(200)
    expect(await lrc.text()).toBe('[00:01.00]Remote lyric')
    expect(lrc.headers.get('content-type')).toContain('text/plain')
    expect(fetchMock.mock.calls[0]?.[1]).toBe('Album/song.lrc')
    expect(fetchMock.mock.calls[0]?.[2]).toBe(`bytes=0-${256 * 1024 - 1}`)

    const cover = await requestSidecar(track.id, 'cover', 'Album/cover.png')
    expect(cover.status).toBe(200)
    expect(cover.headers.get('content-type')).toBe('image/png')
    expect(new Uint8Array(await cover.arrayBuffer())).toEqual(PNG_1PX)

    const callsBefore = fetchMock.mock.calls.length
    expect((await requestSidecar(track.id, 'lrc', 'Other/song.lrc')).status).toBe(400)
    expect((await requestSidecar(track.id, 'lrc', 'Album/song.flac')).status).toBe(400)
    expect((await requestSidecar(track.id, 'lrc', 'Album/song.lrcx')).status).toBe(400)
    expect((await requestSidecar(track.id, 'cover', 'Album/../cover.png')).status).toBe(400)
    expect((await requestSidecar(track.id, 'lyrics', 'Album/song.lrc')).status).toBe(400)
    expect(fetchMock.mock.calls.length).toBe(callsBefore)
    expect(sqlite.prepare('SELECT deleted_at FROM music_track WHERE id = ?').get(track.id)).toBeTruthy()
  })

  it('rejects oversized sidecars and non-reference tracks before touching the remote', async () => {
    const track = await createTrack()
    fetchMock.mockResolvedValue(new Response(PNG_1PX, {
      status: 206,
      headers: { 'content-range': `bytes 0-${PNG_1PX.length - 1}/${5 * 1024 * 1024 + 1}`, 'content-type': 'image/png' },
    }))
    expect((await requestSidecar(track.id, 'cover', 'Album/song.png')).status).toBe(413)

    const uploaded = await store.upsertTrack({
      provider: 'upload',
      providerId: 'up-1',
      kind: 'song',
      title: 'uploaded',
      format: 'mp3',
      r2Key: 'music/mp3/u/up-1.mp3',
      source: 'upload',
      sourceQuality: 'original',
    })
    expect((await requestSidecar(uploaded.id, 'lrc', 'Album/song.lrc')).status).toBe(400)
    expect((await requestSidecar('missing-track', 'lrc', 'Album/song.lrc')).status).toBe(404)
  })

  it('stores sidecar lyrics with the sidecar source and preserves manual lyrics on force rescrape', async () => {
    const track = await createTrack()
    const form = new FormData()
    form.append('metadata', JSON.stringify({
      title: 'Scraped title',
      artists: ['Singer'],
      album: 'Album',
      durationMs: 180_000,
      lyrics: '[00:01.00]Sidecar lyric',
    }))
    const response = await app().fetch(new Request(
      `http://localhost/api/music/drive/imported/${encodeURIComponent(track.id)}/metadata?force=1&lyricSource=sidecar`,
      { method: 'POST', body: form },
    ), env)
    expect(response.status).toBe(200)
    const trackKey = `webdav:${track.providerId}`
    expect((await store.getLyric(trackKey))?.source).toBe('sidecar')
    expect((await store.getLyric(trackKey))?.lrc).toBe('[00:01.00]Sidecar lyric')

    await store.saveLyric({ trackKey, source: 'manual', lrc: '[00:01.00]Manual lyric' })
    const manualForm = new FormData()
    manualForm.append('metadata', JSON.stringify({
      title: 'Scraped title',
      artists: ['Singer'],
      album: 'Album',
      durationMs: 180_000,
      lyrics: '[00:01.00]Sidecar replacement',
    }))
    const second = await app().fetch(new Request(
      `http://localhost/api/music/drive/imported/${encodeURIComponent(track.id)}/metadata?force=1&lyricSource=sidecar`,
      { method: 'POST', body: manualForm },
    ), env)
    expect(second.status).toBe(200)
    expect((await store.getLyric(trackKey))?.source).toBe('manual')
    expect((await store.getLyric(trackKey))?.lrc).toBe('[00:01.00]Manual lyric')
  })
})
