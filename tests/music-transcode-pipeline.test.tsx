// @vitest-environment jsdom
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import type { MusicTrack } from '../src/shared/music/model'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema-statements'
import { errorResponse } from '../src/worker/lib/errors'
import { musicVariantRoutes } from '../src/worker/routes/music-variants'
import { MusicStore } from '../src/worker/music/store'
import { normalizeMusicSettings as normalizeWorkerSettings } from '../src/worker/music/settings'
import { normalizeMusicSettings as normalizeClientSettings, useMusicSettings } from '../src/client/features/music/store/settings'
import { streamUrlFor } from '../src/client/features/music/player/runtime'
import { getTrackVariant } from '../src/worker/music/repos/variants-repo'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = 'a'.repeat(26)

function track(id: string): MusicTrack {
  return {
    id,
    provider: 'netease',
    providerId: id,
    kind: 'song',
    title: `Track ${id}`,
    artists: [{ id: 'a', name: 'Artist' }],
    album: '',
    albumId: '',
    coverUrl: '',
    coverKey: '',
    durationMs: 200_000,
    format: 'flac',
    bitrate: 900_000,
    size: null,
    sha256: '',
    r2Key: null,
    source: 'netease',
    sourceQuality: 'lossless',
    createdAt: 1,
    updatedAt: 1,
  }
}

let sqlite: DatabaseSync
let env: Env

function app(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((err, c) => errorResponse(c, err))
  instance.use('/api/music/*', async (c, next) => {
    c.set('userId', OWNER)
    await next()
  })
  instance.route('/api/music/library', musicVariantRoutes)
  return instance
}

async function api(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  return await app().fetch(new Request(`http://localhost/api/music/library${path}`, init), env)
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sqlite.close()
})

describe('network transcode preference and external executor pipeline (F-13)', () => {
  it('reports unconfigured explicitly with 503 and never calls an external service', async () => {
    const store = new MusicStore(env.DB, OWNER)
    const created = await store.upsertTrack(track('t1') as never)
    const status = await api('GET', '/transcode/status')
    expect(await status.json()).toEqual({ configured: false })
    const response = await api('POST', `/tracks/${created.id}/variants/transcode`, { quality: 'compact' })
    expect(response.status).toBe(503)
    const body = await response.json() as { code?: string; message?: string }
    expect(JSON.stringify(body)).toContain('music_transcode_unconfigured')
    expect((await api('POST', `/tracks/${created.id}/variants/transcode`, { quality: 'bad' })).status).toBe(400)
  })

  it('calls the configured executor with its bearer secret and validates the returned R2 key', async () => {
    env = testBindings(makeD1(sqlite), {
      MUSIC_TRANSCODE_WORKER_URL: 'https://transcoder.example',
      MUSIC_TRANSCODE_WORKER_SECRET: 's3cret-token',
    })
    const store = new MusicStore(env.DB, OWNER)
    const created = await store.upsertTrack(track('t2') as never)
    expect(await (await api('GET', '/transcode/status')).json()).toEqual({ configured: true })

    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: 'ready',
        r2Key: `music/transcode/${OWNER}/${created.id}-standard.opus`,
        format: 'opus',
        size: 2048,
      }), { status: 200, headers: { 'content-type': 'application/json' } }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ status: 'processing' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        status: 'ready',
        r2Key: 'music/other-user/stolen.opus',
        format: 'opus',
      }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    const ready = await api('POST', `/tracks/${created.id}/variants/transcode`, { quality: 'standard' })
    expect(ready.status).toBe(200)
    expect(await ready.json()).toMatchObject({
      variant: {
        trackId: created.id,
        kind: 'transcode',
        quality: 'standard',
        status: 'ready',
        r2Key: `music/transcode/${OWNER}/${created.id}-standard.opus`,
        format: 'opus',
        size: 2048,
      },
    })
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://transcoder.example/transcode')
    expect(init.method).toBe('POST')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer s3cret-token')
    expect(JSON.parse(String(init.body))).toMatchObject({
      userId: OWNER,
      trackId: created.id,
      provider: 'netease',
      providerId: created.providerId,
      quality: 'standard',
      preferredFormat: 'opus',
    })

    const processing = await api('POST', `/tracks/${created.id}/variants/transcode`, { quality: 'standard' })
    expect(processing.status).toBe(202)
    expect(await processing.json()).toMatchObject({ variant: { status: 'processing' } })

    const invalidKey = await api('POST', `/tracks/${created.id}/variants/transcode`, { quality: 'standard' })
    expect(invalidKey.status).toBe(400)
    expect(await getTrackVariant(store, created.id, 'transcode', 'standard')).toMatchObject({ status: 'processing' })

    const variants = await api('GET', `/tracks/${created.id}/variants/transcode`)
    expect(await variants.json()).toMatchObject({
      configured: true,
      variants: [{ trackId: created.id, kind: 'transcode', quality: 'standard', status: 'processing' }],
    })
  })

  it('normalizes the network transcode preference on both Worker and client settings', () => {
    expect(normalizeWorkerSettings({ transcodeQuality: 'compact' }).transcodeQuality).toBe('compact')
    expect(normalizeWorkerSettings({ transcodeQuality: 'lossless' }).transcodeQuality).toBe('off')
    expect(normalizeClientSettings({ transcodeQuality: 'high' }).transcodeQuality).toBe('high')
    expect(normalizeClientSettings({ transcodeQuality: 'invalid' }).transcodeQuality).toBe('off')
  })

  it('skips transcode variants on cellular unless the local preference allows them', () => {
    const originalNavigator = navigator
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      value: { ...originalNavigator, connection: { type: 'cellular' } },
    })
    try {
      useMusicSettings.setState((state) => ({
        local: { ...state.local, transcodeOnCellular: false },
      }))
      expect(streamUrlFor(track('cell'))).toContain('transcode=skip')
      useMusicSettings.setState((state) => ({
        local: { ...state.local, transcodeOnCellular: true },
      }))
      expect(streamUrlFor(track('cell'))).not.toContain('transcode=skip')
    } finally {
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator })
    }
  })
})
