// @vitest-environment node
/**
 * Online playback through the worker: one provider lookup serves repeated Range requests, and the
 * playback path does not spend the discovery/provider budget.
 */
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { MusicProvider, MusicStreamSource } from '../src/worker/music/providers/types'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { DEFAULT_MUSIC_SETTINGS } from '../src/shared/music/model'
import { MusicStore } from '../src/worker/music/store'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { musicRoutes } from '../src/worker/routes/music'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

const USER = '0123456789abcdefghjkmnpqrs'
const SOURCE_URL = 'https://m1.music.126.net/track.mp3'
const AUDIO = new Uint8Array([0x49, 0x44, 0x33, 4, 0, 1, 2, 3, 4, 5])

const providerMock = vi.hoisted(() => ({
  provider: null as unknown,
  options: null as unknown,
}))

vi.mock('../src/worker/music/providers/account', () => ({
  musicProviderFor: async (_env: unknown, _userId: string, options?: unknown) => {
    providerMock.options = options
    return providerMock.provider
  },
}))

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', USER)
    await next()
  },
  requireOwner: async (_c: unknown, next: () => Promise<void>) => {
    await next()
  },
}))

let sqlite: DatabaseSync
let db: D1Database
let env: Env
let app: Hono<AppBindings>

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  env = testBindings(db)
  app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.route('/api/music', musicRoutes)
  providerMock.provider = null
  providerMock.options = null
})

afterEach(() => {
  vi.unstubAllGlobals()
  sqlite.close()
})

describe('online music stream', () => {
  it('serves repeated ranges from one provider lookup and does not spend the provider budget', async () => {
    const source: MusicStreamSource = {
      url: SOURCE_URL,
      expiresAt: Date.now() + 10 * 60_000,
      format: 'mp3',
      bitrate: 320_000,
      size: AUDIO.byteLength,
      quality: 'exhigh',
      level: 'hires',
      gain: 3.2,
      peak: 0.9,
      freeTrial: false,
    }
    const stream = vi.fn(async () => source)
    providerMock.provider = { id: 'netease', stream } as unknown as MusicProvider

    const track = await new MusicStore(db, USER).upsertTrack({
      provider: 'netease',
      providerId: '42',
      title: 'Online',
      format: 'mp3',
      size: AUDIO.byteLength,
    })

    const ranges: Array<string | null> = []
    vi.stubGlobal('fetch', async (_input: URL | string, init: RequestInit = {}) => {
      const range = new Headers(init.headers).get('range')
      ranges.push(range)
      const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')
      const start = Number(match?.[1] ?? 0)
      const end = Math.min(Number(match?.[2] ?? AUDIO.byteLength - 1), AUDIO.byteLength - 1)
      const body = AUDIO.slice(start, end + 1)
      return new Response(body, {
        status: 206,
        headers: {
          'content-type': 'audio/mpeg',
          'content-length': String(body.byteLength),
          'content-range': `bytes ${start}-${end}/${AUDIO.byteLength}`,
        },
      })
    })

    const first = await app.fetch(new Request(
      `http://localhost/api/music/media/stream/${track.id}`,
      { headers: { range: 'bytes=0-3' } },
    ), env)
    expect(first.status).toBe(206)
    expect(first.headers.get('x-music-quality')).toBe('hires')
    expect(first.headers.get('x-music-gain')).toBe('3.2')
    expect(first.headers.get('x-music-peak')).toBe('0.9')
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(AUDIO.slice(0, 4))
    expect(first.headers.get('cache-control')).toBe('private, max-age=300')
    const etag = first.headers.get('etag')
    expect(etag).toMatch(/^"[a-f0-9]{32}"$/)

    const second = await app.fetch(new Request(
      `http://localhost/api/music/media/stream/${track.id}`,
      { headers: { range: 'bytes=4-9' } },
    ), env)
    expect(second.status).toBe(206)
    expect(new Uint8Array(await second.arrayBuffer())).toEqual(AUDIO.slice(4))
    expect(stream).toHaveBeenCalledTimes(1)
    expect(ranges).toEqual(['bytes=0-3', 'bytes=4-9'])
    expect(providerMock.options).toMatchObject({ spendBudget: false })

    const revalidated = await app.fetch(new Request(
      `http://localhost/api/music/media/stream/${track.id}`,
      { headers: { 'if-none-match': etag! } },
    ), env)
    expect(revalidated.status).toBe(304)
    expect(revalidated.headers.get('cache-control')).toBe('private, max-age=300')
    expect(revalidated.headers.get('etag')).toBe(etag)
    expect(revalidated.headers.get('x-music-quality')).toBe('hires')
    expect(ranges).toEqual(['bytes=0-3', 'bytes=4-9'])

    const download = await app.fetch(new Request(
      `http://localhost/api/music/media/stream/${track.id}?download=1`,
      { headers: { range: 'bytes=0-9' } },
    ), env)
    expect(download.status).toBe(206)
    expect(download.headers.get('content-disposition')).toContain('attachment')
    expect(download.headers.get('content-disposition')).toContain('Online.mp3')
    expect(download.headers.get('cache-control')).toBe('private, no-store')
    expect(new Uint8Array(await download.arrayBuffer())).toEqual(AUDIO)
    expect(stream).toHaveBeenCalledTimes(1)
    expect(download.headers.get('cache-control')).toBe('private, no-store')
  })

  it('keeps a free-trial preview out of the browser cache', async () => {
    const source: MusicStreamSource = {
      url: SOURCE_URL,
      expiresAt: Date.now() + 10 * 60_000,
      format: 'mp3',
      bitrate: 128_000,
      size: AUDIO.byteLength,
      quality: 'standard',
      level: 'standard',
      gain: 0,
      peak: 0,
      freeTrial: true,
    }
    providerMock.provider = { id: 'netease', stream: vi.fn(async () => source) } as unknown as MusicProvider
    const track = await new MusicStore(db, USER).upsertTrack({
      provider: 'netease', providerId: '44', title: 'Trial', format: 'mp3', size: AUDIO.byteLength,
    })
    vi.stubGlobal('fetch', async () => new Response(AUDIO, {
      status: 200,
      headers: { 'content-type': 'audio/mpeg', 'content-length': String(AUDIO.byteLength), 'etag': '"upstream"' },
    }))
    const response = await app.fetch(new Request(
      `http://localhost/api/music/media/stream/${track.id}`,
      { headers: { 'if-none-match': '"upstream"' } },
    ), env)
    expect(response.status).toBe(200)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(response.headers.get('x-music-free-trial')).toBe('1')
  })

  it('caches a custom resolver answer across repeated range requests', async () => {
    const store = new MusicStore(db, USER)
    await store.saveSettings({
      ...DEFAULT_MUSIC_SETTINGS,
      customResolverEnabled: true,
      customResolverUrl: 'https://resolver.example.test/audio',
      customResolverMethod: 'GET',
      customResolverParams: {},
      customResolverResponsePath: '',
      customResolverQualityMap: {},
      sourcePriority: ['custom', 'official'],
    })
    const official = vi.fn()
    providerMock.provider = { id: 'netease', stream: official } as unknown as MusicProvider
    const track = await store.upsertTrack({
      provider: 'netease', providerId: '43', title: 'Custom', format: 'mp3', size: AUDIO.byteLength,
    })
    let resolverCalls = 0
    vi.stubGlobal('fetch', async (input: URL | string, init: RequestInit = {}) => {
      const url = new URL(String(input))
      if (url.hostname === 'resolver.example.test') {
        resolverCalls += 1
        return new Response(JSON.stringify('https://m1.music.126.net/custom.mp3'), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }
      const range = new Headers(init.headers).get('range')
      const match = /^bytes=(\d+)-(\d+)$/.exec(range ?? '')
      const start = Number(match?.[1] ?? 0)
      const end = Math.min(Number(match?.[2] ?? AUDIO.byteLength - 1), AUDIO.byteLength - 1)
      const body = AUDIO.slice(start, end + 1)
      return new Response(body, {
        status: 206,
        headers: {
          'content-type': 'audio/mpeg',
          'content-length': String(body.byteLength),
          'content-range': `bytes ${start}-${end}/${AUDIO.byteLength}`,
        },
      })
    })
    for (const range of ['bytes=0-3', 'bytes=4-9']) {
      const response = await app.fetch(new Request(
        `http://localhost/api/music/media/stream/${track.id}`,
        { headers: { range } },
      ), env)
      expect(response.status).toBe(206)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      expect(response.headers.get('etag')).toBeNull()
      await response.arrayBuffer()
    }
    expect(resolverCalls).toBe(1)
    expect(official).not.toHaveBeenCalled()
  })
})
