// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { MUSIC_LIMITS } from '../src/shared/music/constants'
import { DEFAULT_MUSIC_SETTINGS } from '../src/shared/music/model'
import type { MusicProvider } from '../src/worker/music/providers/types'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicStore, type MusicTrackInput } from '../src/worker/music/store'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { musicRoutes } from '../src/worker/routes/music'
import { createMusicDiscoveryRoutes } from '../src/worker/routes/music-discovery'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const OWNER = 'user-owner'
const MEMBER = 'user-member'

interface CallOptions {
  user?: string | null
  role?: 'owner' | 'member'
  body?: unknown
}

function testApp(): Hono<AppBindings> {
  const app = new Hono<AppBindings>()
  app.onError((err, c) => errorResponse(c, err))
  app.use('/api/music/*', async (c, next) => {
    const userId = c.req.header('x-test-user')
    if (userId) {
      const role = c.req.header('x-test-role') === 'owner' ? 'owner' : 'member'
      c.set('userId', userId)
      c.set('user', {
        id: userId,
        username: userId,
        login: userId,
        name: userId,
        avatarUrl: '',
        role,
        createdAt: 0,
        settingsRaw: '{}',
      })
    }
    await next()
  })
  app.route('/api/music', musicRoutes)
  return app
}

const app = testApp()

async function call(
  method: string,
  path: string,
  options: CallOptions = {},
): Promise<Response> {
  const userId = options.user === undefined ? OWNER : options.user
  const headers: Record<string, string> = {}
  if (userId) {
    headers['x-test-user'] = userId
    headers['x-test-role'] = options.role ?? 'member'
  }
  if (method !== 'GET' && method !== 'HEAD') headers['X-Inkstone-Client'] = '1'
  let body: string | undefined
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  return app.fetch(new Request(`http://localhost${path}`, { method, headers, body }), env)
}

async function json<T>(response: Response): Promise<T> {
  return await response.json() as T
}

let sqlite: DatabaseSync
let env: Env

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
})

afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
})

function track(overrides: Partial<MusicTrackInput> = {}): MusicTrackInput {
  return {
    provider: 'netease',
    providerId: '42',
    kind: 'song',
    title: 'A Song',
    artists: [{ id: '7', name: 'An Artist' }],
    album: 'An Album',
    albumId: '9',
    coverUrl: 'https://p1.music.126.net/cover.jpg',
    durationMs: 180_000,
    format: 'mp3',
    bitrate: 320_000,
    ...overrides,
  }
}

describe('music route authentication and health', () => {
  it('refuses every path without a session, including health', async () => {
    for (const path of ['/api/music/health', '/api/music/home', '/api/music/library', '/api/music/library/playback-state']) {
      const response = await call('GET', path, { user: null })
      expect(response.status).toBe(401)
      expect((await json<{ error: { code: string } }>(response)).error.code).toBe('unauthenticated')
    }
    const match = await call('POST', '/api/music/library/lyrics/local-1/match', { user: null })
    expect(match.status).toBe(401)
    const playback = await call('PUT', '/api/music/library/playback-state', {
      user: null,
      body: { trackId: 'track-1', positionMs: 1, durationMs: 2 },
    })
    expect(playback.status).toBe(401)
    expect((await json<{ error: { code: string } }>(match)).error.code).toBe('unauthenticated')
  })

  it('reports provider and storage without any credential', async () => {
    const response = await call('GET', '/api/music/health')
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain('cookie')
    const bodyJson = JSON.parse(text) as Record<string, unknown>
    expect(bodyJson).toMatchObject({
      provider: 'native',
      storage: 'none',
    })
    expect(bodyJson).not.toHaveProperty('deprecations')
    expect(response.headers.get('Deprecation')).toBeNull()
  })

  it('keeps private source-override and Alist management endpoints free of fake deprecation headers', async () => {
    const response = await call('DELETE', '/api/music/settings/source-overrides/netease%3A42')
    expect(response.status).toBe(200)
    expect(response.headers.get('Deprecation')).toBeNull()
    expect(response.headers.get('Sunset')).toBeNull()
    expect(response.headers.get('Link')).toBeNull()

    const patchBad = await call('PATCH', '/api/music/drive/alist/missing-id', { body: 'not-an-object' })
    expect(patchBad.status).toBe(400)
    expect(patchBad.headers.get('Deprecation')).toBeNull()
    expect(patchBad.headers.get('Sunset')).toBeNull()

    const testMissing = await call('POST', '/api/music/drive/alist/missing-id/test', { body: {} })
    expect(testMissing.status).toBe(404)
    expect(testMissing.headers.get('Deprecation')).toBeNull()
    expect(testMissing.headers.get('Link')).toBeNull()
  })
})

describe('discovery routes', () => {
  function discoveryApp(overrides: Partial<Record<keyof MusicProvider, unknown>> = {}) {
    const calls: string[] = []
    const provider = {
      playlistCategories: async () => {
        calls.push('categories')
        return [{ name: 'Pop', hot: true }]
      },
      playlist: async (id: string) => {
        calls.push(`playlist:${id}`)
        return {
          playlist: {
            id,
            provider: 'netease',
            providerId: id,
            name: `Playlist ${id}`,
            description: '',
            coverUrl: '',
            trackCount: 0,
          },
          tracks: [],
          total: 0,
          hasMore: false,
        }
      },
      search: async (query: { type: string; limit: number; offset: number }) => {
        calls.push(`search:${query.limit}:${query.offset}`)
        return {
          type: query.type,
          tracks: [],
          albums: [],
          playlists: [],
          mvs: [],
          radios: [],
          total: 0,
          hasMore: false,
        }
      },
      ...overrides,
    } as unknown as MusicProvider
    const local = new Hono<AppBindings>()
    local.onError((err, c) => errorResponse(c, err))
    local.route('/api/music', createMusicDiscoveryRoutes({
      provider: async () => provider,
      translate: (error) => error,
    }))
    return { local, calls }
  }

  it('claims static segments before the id route', async () => {
    const { local, calls } = discoveryApp()
    const categories = await local.fetch(new Request('http://localhost/api/music/playlists/categories'))
    expect(categories.status).toBe(200)
    await expect(json(categories)).resolves.toEqual({ items: [{ name: 'Pop', hot: true }] })
    expect(calls).toEqual(['categories'])

    const detail = await local.fetch(new Request('http://localhost/api/music/playlists/123'))
    expect(detail.status).toBe(200)
    expect(calls).toEqual(['categories', 'playlist:123'])
  })

  it('caches the home shelf per user and provider login for a short window', async () => {
    let homeCalls = 0
    const local = new Hono<AppBindings>()
    local.onError((err, c) => errorResponse(c, err))
    local.use('/api/music/*', async (c, next) => {
      c.set('userId', c.req.header('x-test-user') ?? 'user-a')
      await next()
    })
    local.route('/api/music', createMusicDiscoveryRoutes({
      provider: async () => ({
        home: async () => {
          homeCalls += 1
          return { dailyTracks: [], fmEnabled: false, recommendedPlaylists: [], hotArtists: [], newAlbums: [], newTracks: [] }
        },
      }) as unknown as MusicProvider,
      translate: (error) => error,
    }))
    const stored = new Map<string, Response>()
    const cache = {
      match: async (request: Request) => stored.get(request.url)?.clone(),
      put: async (request: Request, response: Response) => { stored.set(request.url, response.clone()) },
    }
    vi.stubGlobal('caches', { default: cache })
    const home = (user: string) => new Request('http://localhost/api/music/home', { headers: { 'x-test-user': user } })

    expect((await local.fetch(home('user-a'), env)).status).toBe(200)
    expect((await local.fetch(home('user-a'), env)).status).toBe(200)
    expect(homeCalls).toBe(1)
    // Another account never reads this shelf: the cache key carries the caller.
    expect((await local.fetch(home('user-b'), env)).status).toBe(200)
    expect(homeCalls).toBe(2)
    // Once the entry is gone, the next read reaches the provider again.
    stored.clear()
    expect((await local.fetch(home('user-a'), env)).status).toBe(200)
    expect(homeCalls).toBe(3)
    // Connecting a provider account changes the key, so the personalised shelf is rebuilt.
    await new MusicStore(env.DB, 'user-a').saveAccount({
      accountId: '99', nickname: 'N', avatarUrl: '', cookieCiphertext: 'cipher',
    })
    expect((await local.fetch(home('user-a'), env)).status).toBe(200)
    expect(homeCalls).toBe(4)
  })

  it('merges multiple search sources and reports the ones that failed', async () => {
    const seen: string[] = []
    const local = new Hono<AppBindings>()
    local.onError((err, c) => errorResponse(c, err))
    local.route('/api/music', createMusicDiscoveryRoutes({
      provider: async (_c, options) => {
        const source = options?.source ?? 'netease'
        seen.push(source)
        if (source === 'qq') throw new Error('qq timeout')
        return {
          search: async (query: { type: string }) => ({
            type: query.type,
            tracks: [{
              id: `${source}-1`,
              provider: source,
              providerId: `${source}-1`,
              kind: 'song',
              title: `${source} song`,
              artists: [],
              album: '',
              albumId: '',
              coverUrl: '',
              coverKey: '',
              durationMs: 1_000,
              format: 'mp3',
              bitrate: null,
              size: null,
              sha256: '',
              r2Key: null,
              source,
              sourceQuality: '',
            }],
            artists: [],
            albums: [],
            playlists: [],
            users: [],
            mvs: [],
            radios: [],
            total: 1,
            hasMore: false,
          }),
        } as unknown as MusicProvider
      },
      translate: () => ({ code: 'music_provider_unavailable', message: 'down' }),
    }))
    const response = await local.fetch(new Request(
      'http://localhost/api/music/search?q=hello&type=song&sources=netease,qq,kugou',
    ))
    expect(response.status).toBe(200)
    const body = await json<{ tracks: Array<{ provider: string }>; sourceErrors: Record<string, string> }>(response)
    expect(seen.sort()).toEqual(['kugou', 'netease', 'qq'])
    expect(body.tracks.map((item) => item.provider).sort()).toEqual(['kugou', 'netease'])
    expect(body.sourceErrors).toEqual({ qq: 'music_provider_unavailable' })

    const invalid = await local.fetch(new Request(
      'http://localhost/api/music/search?q=hello&type=song&sources=netease,unknown',
    ))
    expect(invalid.status).toBe(400)
  })

  it('clamps page and limit before they reach the provider', async () => {
    const { local, calls } = discoveryApp()

    const second = await local.fetch(new Request(
      'http://localhost/api/music/search?q=hello&type=song&page=2&limit=500',
    ))
    expect(second.status).toBe(200)
    expect(calls).toContain('search:100:100')

    const floored = await local.fetch(new Request(
      'http://localhost/api/music/search?q=hello&type=song&page=0&limit=0',
    ))
    expect(floored.status).toBe(200)
    expect(calls).toContain('search:1:0')
  })

  it('pages an album whose upstream detail returns every song at once', async () => {
    const albumIds: string[] = []
    const { local } = discoveryApp({
      album: async (id: string) => {
        albumIds.push(id)
        return {
          album: {
            id,
            name: 'Album',
            coverUrl: '',
            artists: [],
            publishTime: 0,
            trackCount: 5,
          },
          description: '',
          tracks: Array.from({ length: 5 }, (_, index) => ({
            id: String(index + 1),
            provider: 'netease',
            providerId: String(index + 1),
            kind: 'song',
            title: `Track ${index + 1}`,
            artists: [],
            album: 'Album',
            albumId: id,
            coverUrl: '',
            coverKey: '',
            durationMs: 1_000,
            format: 'mp3',
            bitrate: null,
            size: null,
            sha256: '',
            r2Key: null,
            source: 'netease',
            sourceQuality: '',
            createdAt: 0,
            updatedAt: 0,
          })),
          total: 5,
          hasMore: false,
        }
      },
    })

    const second = await local.fetch(new Request('http://localhost/api/music/albums/9?page=2&limit=2'))
    expect(second.status).toBe(200)
    await expect(json(second)).resolves.toMatchObject({
      total: 5,
      hasMore: true,
      tracks: [{ id: '3' }, { id: '4' }],
    })

    const last = await local.fetch(new Request('http://localhost/api/music/albums/9?page=3&limit=2'))
    await expect(json(last)).resolves.toMatchObject({
      total: 5,
      hasMore: false,
      tracks: [{ id: '5' }],
    })
    expect(albumIds).toEqual(['9', '9'])
  })

  it('rejects an unknown search type', async () => {
    const { local } = discoveryApp()
    const response = await local.fetch(new Request('http://localhost/api/music/search?q=x&type=video'))
    expect(response.status).toBe(400)
  })

  it('maps MV area codes to the upstream labels', async () => {
    const queries: Array<Record<string, unknown>> = []
    const { local } = discoveryApp({
      mvList: async (query: unknown) => {
        queries.push(query as Record<string, unknown>)
        return { items: [], total: 0, hasMore: false }
      },
    })
    const expected: Record<string, string> = {
      ALL: '',
      ZH: '内地',
      EA: '港台',
      US: '欧美',
      JP: '日本',
      KR: '韩国',
    }
    for (const [code, label] of Object.entries(expected)) {
      const response = await local.fetch(new Request(
        `http://localhost/api/music/mvs?area=${code}&type=ALL&order=new&page=1&limit=12`,
      ))
      expect(response.status).toBe(200)
      expect(queries.at(-1)).toMatchObject({ area: label, type: '', order: '最新' })
    }
  })

  it('answers an unfiltered podcast shelf with recommended shows', async () => {
    const calls: string[] = []
    const radio = {
      id: 'radio-1',
      name: 'A show',
      coverUrl: '',
      description: '',
      programCount: 1,
      subscriberCount: 0,
    }
    const { local } = discoveryApp({
      radioRecommend: async () => {
        calls.push('recommend')
        return [radio]
      },
      radioHot: async () => {
        calls.push('hot')
        return { items: [], total: 0, hasMore: false }
      },
    })

    const response = await local.fetch(new Request('http://localhost/api/music/podcasts?page=1&limit=12'))
    await expect(json(response)).resolves.toEqual({ items: [radio], total: 1, hasMore: false })
    expect(calls).toEqual(['recommend'])

    const filtered = await local.fetch(new Request('http://localhost/api/music/podcasts?cat=3&page=2&limit=12'))
    expect(filtered.status).toBe(200)
    expect(calls).toEqual(['recommend', 'hot'])
  })
})

describe('library routes', () => {
  it('stores cross-device playback state per account and rejects foreign tracks', async () => {
    const store = new MusicStore(env.DB, OWNER)
    const owned = await store.upsertTrack(track({ provider: 'upload', providerId: 'resume' }))
    await expect(json(await call('GET', '/api/music/library/playback-state'))).resolves.toEqual({ state: null })

    const saved = await call('PUT', '/api/music/library/playback-state', {
      body: { trackId: owned.id, positionMs: 12_345, durationMs: 180_000 },
    })
    expect(saved.status).toBe(200)
    const loaded = await call('GET', '/api/music/library/playback-state')
    await expect(json(loaded)).resolves.toMatchObject({
      state: { track: { id: owned.id, title: 'A Song' }, positionMs: 12_345, durationMs: 180_000 },
    })
    await expect(json(await call('GET', '/api/music/library/playback-state', { user: MEMBER }))).resolves.toEqual({ state: null })
    expect((await call('PUT', '/api/music/library/playback-state', {
      user: MEMBER,
      body: { trackId: owned.id, positionMs: 1, durationMs: 2 },
    })).status).toBe(404)
    const clamped = await call('PUT', '/api/music/library/playback-state', {
      body: { trackId: owned.id, positionMs: -1, durationMs: 180_000 },
    })
    expect(clamped.status).toBe(200)
    await expect(json(clamped)).resolves.toMatchObject({ state: { positionMs: 0 } })
  })

  it('stores podcast progress per account', async () => {
    const saved = await call('PUT', '/api/music/library/podcasts/episode-1/progress', { body: { positionMs: 12_000, durationMs: 60_000 } })
    expect(saved.status).toBe(200)
    const loaded = await call('GET', '/api/music/library/podcasts/episode-1/progress')
    await expect(json(loaded)).resolves.toMatchObject({ progress: { programId: 'episode-1', positionMs: 12_000, durationMs: 60_000 } })
    const foreign = await call('GET', '/api/music/library/podcasts/episode-1/progress', { user: MEMBER })
    await expect(json(foreign)).resolves.toEqual({ progress: null })
  })

  it('stores smart playlist rules and isolates them by account', async () => {
    const created = await call('POST', '/api/music/library/smart-playlists', {
      body: { name: 'Rain', rules: { query: 'rain', source: 'webdav', favoritesOnly: true, sort: 'duration' } },
    })
    expect(created.status).toBe(201)
    const playlist = await json<{ id: string }>(created)
    const listed = await call('GET', '/api/music/library/smart-playlists')
    await expect(json(listed)).resolves.toMatchObject({ items: [{ id: playlist.id, name: 'Rain', rules: { query: 'rain', source: 'webdav' } }] })
    const foreign = await call('GET', '/api/music/library/smart-playlists', { user: MEMBER })
    await expect(json(foreign)).resolves.toEqual({ items: [] })
    expect((await call('DELETE', `/api/music/library/smart-playlists/${playlist.id}`)).status).toBe(200)
  })

  it('merges owned duplicate tracks and rejects an empty duplicate list', async () => {
    const store = new MusicStore(env.DB, OWNER)
    const keeper = await store.upsertTrack(track({ provider: 'upload', providerId: 'keeper' }))
    const duplicate = await store.upsertTrack(track({ provider: 'upload', providerId: 'duplicate' }))
    const merged = await call('POST', '/api/music/library/tracks/merge', {
      body: { keeperId: keeper.id, duplicateIds: [duplicate.id] },
    })
    expect(merged.status).toBe(200)
    await expect(json(merged)).resolves.toEqual({ removed: [duplicate.id] })
    expect(await store.getTrack(duplicate.id)).toBeNull()

    const invalid = await call('POST', '/api/music/library/tracks/merge', {
      body: { keeperId: keeper.id, duplicateIds: [] },
    })
    expect(invalid.status).toBe(400)
  })

  it('keeps one account out of another account playlist', async () => {
    const created = await call('POST', '/api/music/library/playlists', {
      user: OWNER,
      body: { name: 'Mine' },
    })
    expect(created.status).toBe(201)
    const playlist = await json<{ id: string }>(created)

    const items = await call('GET', `/api/music/library/playlists/${playlist.id}/items`, { user: MEMBER })
    expect(items.status).toBe(404)

    const patch = await call('PATCH', `/api/music/library/playlists/${playlist.id}`, {
      user: MEMBER,
      body: { name: 'Theirs' },
    })
    expect(patch.status).toBe(404)

    const remove = await call('DELETE', `/api/music/library/playlists/${playlist.id}`, { user: MEMBER })
    expect(remove.status).toBe(404)

    const mine = await call('GET', `/api/music/library/playlists/${playlist.id}/items`, { user: OWNER })
    expect(mine.status).toBe(200)
    await expect(json(mine)).resolves.toEqual({ items: [], total: 0, hasMore: false })
  })

  it('refuses a favourite removal that names another account track', async () => {
    const added = await call('POST', '/api/music/library/favorites', {
      user: OWNER,
      body: { track: track() },
    })
    expect(added.status).toBe(200)
    const { trackId } = await json<{ trackId: string }>(added)

    const other = await call('DELETE', `/api/music/library/favorites/${trackId}`, { user: MEMBER })
    expect(other.status).toBe(404)

    const favorites = await call('GET', '/api/music/library/favorites', { user: OWNER })
    expect(favorites.status).toBe(200)
    await expect(json(favorites)).resolves.toMatchObject({ items: [{ id: trackId }] })
  })
})

describe('local lyric matching', () => {
  function onlineSong(id: string, title: string, artists: string[]) {
    return {
      id,
      name: title,
      ar: artists.map((name) => ({ id: name, name })),
      al: { id: 'album-1', name: 'Album', picUrl: '' },
      dt: 180_000,
      h: { br: 320_000, size: 1_000, extension: 'mp3' },
    }
  }

  function providerFetch(songs: ReturnType<typeof onlineSong>[], lyric = '[00:01.00]Hello') {
    env.MUSIC_UPSTREAM_API = 'https://music.example/api'
    const requests: URL[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = new URL(String(input))
      // Multi-source lyric candidate matching probes Kuwo/Migu concurrently and tolerates their failures via Promise.allSettled.
      if (url.origin === 'https://music.example') requests.push(url)
      if (url.pathname === '/api/cloudsearch') {
        return Response.json({ code: 200, result: { songs, songCount: songs.length } })
      }
      if (url.pathname === '/api/lyric/new') {
        return Response.json({
          code: 200,
          lrc: { lyric },
          tlyric: { lyric: lyric ? '[00:01.00]Ni hao' : '' },
          yrc: { lyric: '' },
        })
      }
      throw new Error(`Unexpected provider request: ${url.pathname}`)
    }))
    return requests
  }

  it('ranks candidates, caches the applied lyric under the local key, and returns the lyric response shape', async () => {
    const store = new MusicStore(env.DB, OWNER)
    const local = await store.upsertTrack(track({
      id: 'local-1',
      provider: 'upload',
      providerId: 'upload-file-1',
      title: '  Ａ　Song ',
      artists: [{ id: '', name: ' Artist  One ' }, { id: '', name: 'Second Artist' }],
    }))
    const requests = providerFetch([
      onlineSong('wrong-artist', 'A Song', ['Someone Else']),
      onlineSong('matched', 'A   Song', ['SECOND ARTIST', 'ARTIST ONE']),
    ])

    const candidates = await call('GET', `/api/music/library/lyrics/${local.id}/candidates`)
    expect(candidates.status).toBe(200)
    const ranked = await json<{ items: { providerId: string, score: number }[] }>(candidates)
    expect(ranked.items[0]?.providerId).toBe('matched')
    expect(requests.map((url) => url.pathname)).toEqual(['/api/cloudsearch'])
    expect(requests[0]?.searchParams.get('keywords')).toContain('Ａ　Song')
    expect(requests[0]?.searchParams.get('limit')).toBe('20')

    const response = await call('POST', `/api/music/library/lyrics/${local.id}/apply`, {
      body: { provider: 'netease', providerId: 'matched' },
    })
    expect(response.status).toBe(200)
    await expect(json(response)).resolves.toEqual({
      lrc: '[00:01.00]Hello',
      tlyric: '[00:01.00]Ni hao',
      yrc: '',
      source: 'netease',
      fetchedAt: expect.any(Number),
    })
    expect(requests.map((url) => url.pathname)).toEqual(['/api/cloudsearch', '/api/lyric/new'])
    expect(requests[1]?.searchParams.get('id')).toBe('matched')
    await expect(store.getLyric('upload:upload-file-1')).resolves.toMatchObject({
      trackKey: 'upload:upload-file-1',
      source: 'netease',
      lrc: '[00:01.00]Hello',
    })
    await expect(store.getLyric('netease:matched')).resolves.toBeNull()

    const cached = await call('GET', `/api/music/library/lyrics/${local.id}`)
    expect(cached.status).toBe(200)
    await expect(json(cached)).resolves.toMatchObject({ lrc: '[00:01.00]Hello', source: 'netease' })
    expect(requests).toHaveLength(2)
  })

  it('lists ranked candidates without fetching lyrics until the user applies one', async () => {
    const store = new MusicStore(env.DB, OWNER)
    const local = await store.upsertTrack(track({
      provider: 'webdav',
      providerId: 'target:song.mp3',
      title: 'A Song',
      artists: [{ id: '', name: 'Artist One' }],
    }))
    const requests = providerFetch([
      onlineSong('wrong-artist', 'A Song', ['Someone Else']),
      onlineSong('partial-artist', 'A Song', ['Artist One', 'Someone Else']),
      onlineSong('wrong-title', 'A Song (Live)', ['Artist One']),
    ])

    const response = await call('GET', `/api/music/library/lyrics/${local.id}/candidates`)
    expect(response.status).toBe(200)
    const body = await json<{ items: { providerId: string, score: number }[] }>(response)
    expect(body.items).toHaveLength(3)
    expect(body.items.map((item) => item.providerId)).toContain('partial-artist')
    expect(requests.map((url) => url.pathname)).toEqual(['/api/cloudsearch'])
    await expect(store.getLyric('webdav:target:song.mp3')).resolves.toBeNull()
  })

  it('rejects online, MV and podcast tracks before calling the provider', async () => {
    const store = new MusicStore(env.DB, OWNER)
    const samples = [
      await store.upsertTrack(track({ id: 'online-1', provider: 'netease', providerId: '42' })),
      await store.upsertTrack(track({ id: 'mv-1', provider: 'upload', providerId: 'mv-file', kind: 'mv' })),
      await store.upsertTrack(track({ id: 'podcast-1', provider: 'alist', providerId: 'mount:episode.mp3', kind: 'podcast' })),
    ]
    const fetchSpy = vi.fn(async () => { throw new Error('provider must not be called') })
    vi.stubGlobal('fetch', fetchSpy)
    env.MUSIC_UPSTREAM_API = 'https://music.example/api'

    for (const sample of samples) {
      const response = await call('GET', `/api/music/library/lyrics/${sample.id}/candidates`)
      expect(response.status).toBe(409)
      await expect(json(response)).resolves.toMatchObject({ error: { code: 'music_lyric_match_unsupported' } })
    }
    expect(fetchSpy).not.toHaveBeenCalled()
  })

  it('falls back to the title as the candidate query when no artist is known', async () => {
    const store = new MusicStore(env.DB, OWNER)
    const local = await store.upsertTrack(track({
      provider: 'alist',
      providerId: 'mount:song.mp3',
      title: 'A Song',
      artists: [],
    }))
    const requests = providerFetch([onlineSong('matched', 'A Song', ['Someone Else'])])

    const response = await call('GET', `/api/music/library/lyrics/${local.id}/candidates`)
    expect(response.status).toBe(200)
    await expect(json(response)).resolves.toMatchObject({ items: [expect.objectContaining({ providerId: 'matched' })] })
    expect(requests.map((url) => url.pathname)).toEqual(['/api/cloudsearch'])
    await expect(store.getLyric('alist:mount:song.mp3')).resolves.toBeNull()
  })

  it('honors disabled lyric caching while still returning the matched lyric', async () => {
    const store = new MusicStore(env.DB, OWNER)
    await store.saveSettings({ ...DEFAULT_MUSIC_SETTINGS, cacheLyrics: false })
    const local = await store.upsertTrack(track({
      provider: 'upload',
      providerId: 'uncached-file',
      title: 'A Song',
      artists: [{ id: '', name: 'Artist One' }],
    }))
    providerFetch([onlineSong('matched', 'A Song', ['Artist One'])])

    const candidates = await call('GET', `/api/music/library/lyrics/${local.id}/candidates`)
    expect(candidates.status).toBe(200)
    const response = await call('POST', `/api/music/library/lyrics/${local.id}/apply`, {
      body: { provider: 'netease', providerId: 'matched' },
    })
    expect(response.status).toBe(200)
    await expect(json(response)).resolves.toMatchObject({ lrc: '[00:01.00]Hello' })
    await expect(store.getLyric('upload:uncached-file')).resolves.toBeNull()
  })

  it('does not cache an empty lyric from an otherwise exact match', async () => {
    const store = new MusicStore(env.DB, OWNER)
    const local = await store.upsertTrack(track({
      provider: 'upload',
      providerId: 'empty-file',
      title: 'A Song',
      artists: [{ id: '', name: 'Artist One' }],
    }))
    providerFetch([onlineSong('matched', 'A Song', ['Artist One'])], '')

    const candidates = await call('GET', `/api/music/library/lyrics/${local.id}/candidates`)
    expect(candidates.status).toBe(200)
    const response = await call('POST', `/api/music/library/lyrics/${local.id}/apply`, {
      body: { provider: 'netease', providerId: 'matched' },
    })
    expect(response.status).toBe(404)
    await expect(json(response)).resolves.toMatchObject({ error: { code: 'music_lyrics_unavailable' } })
    await expect(store.getLyric('upload:empty-file')).resolves.toBeNull()
  })
})

describe('account routes', () => {
  it('disconnects without echoing the stored cookie', async () => {
    const store = new MusicStore(env.DB, OWNER)
    await store.saveAccount({
      accountId: '42',
      nickname: 'Listener',
      avatarUrl: 'https://example.com/avatar.png',
      cookieCiphertext: 'sealed-cookie-value',
      status: 'connected',
    })

    const response = await call('DELETE', '/api/music/account/netease')
    expect(response.status).toBe(200)
    const text = await response.text()
    expect(text).not.toContain('sealed-cookie-value')
    expect(text).not.toContain('cookie')
    await expect(store.getAccount('netease')).resolves.toBeNull()
  })
})

describe('settings and owner-only sources', () => {
  it('normalises settings and pins the server quota', async () => {
    const response = await call('PUT', '/api/music/settings', {
      body: {
        settings: {
          quality: 'not-a-quality',
          downloadConcurrency: 99,
          sourcePriority: ['custom', 'custom', 'nonsense'],
          storageQuotaBytes: 1,
        },
      },
    })
    expect(response.status).toBe(200)
    const { settings } = await json<{ settings: Record<string, unknown> }>(response)
    expect(settings).toMatchObject({
      quality: DEFAULT_MUSIC_SETTINGS.quality,
      downloadConcurrency: 5,
      sourcePriority: ['custom'],
      storageQuotaBytes: MUSIC_LIMITS.quotaBytes,
    })
  })

  it('rejects non-owner attempts to save a non-HTTPS resolver URL via general settings (HTTPS enforced at resolver fetch)', async () => {
    const response = await call('PUT', '/api/music/settings', {
      body: { settings: { customResolverUrl: 'http://resolver.example/api' } },
    })
    expect(response.status).toBe(403)
  })

  it('does not let a member set the resolver through the general settings route (403, settings unchanged)', async () => {
    const response = await call('PUT', '/api/music/settings', {
      user: MEMBER,
      role: 'member',
      body: {
        settings: {
          quality: 'hires',
          customResolverEnabled: true,
          customResolverUrl: 'https://member.example/api',
          customResolverResponsePath: 'data.url',
        },
      },
    })
    expect(response.status).toBe(403)
    const { settings } = await json<{ settings: Record<string, unknown> }>(await call('GET', '/api/music/settings', { user: MEMBER, role: 'member' }))
    expect(settings).toMatchObject({
      customResolverEnabled: DEFAULT_MUSIC_SETTINGS.customResolverEnabled,
      customResolverUrl: DEFAULT_MUSIC_SETTINGS.customResolverUrl,
      customResolverResponsePath: DEFAULT_MUSIC_SETTINGS.customResolverResponsePath,
    })
    const normalPrefSave = await call('PUT', '/api/music/settings', { user: MEMBER, role: 'member', body: { settings: { quality: 'hires' } } })
    expect(normalPrefSave.status).toBe(200)
    expect((await json<{ settings: Record<string, unknown> }>(normalPrefSave)).settings.quality).toBe('hires')
  })

  it('limits sources to the owner and stores only coordinates', async () => {
    const memberRead = await call('GET', '/api/music/settings/sources', { user: MEMBER, role: 'member' })
    expect(memberRead.status).toBe(403)

    const ownerRead = await call('GET', '/api/music/settings/sources', { role: 'owner' })
    expect(ownerRead.status).toBe(200)
    await expect(json(ownerRead)).resolves.toMatchObject({
      sources: { enabled: false, url: '', method: 'GET', params: {}, qualityMap: {} },
    })

    const write = await call('PUT', '/api/music/settings/sources', {
      role: 'owner',
      body: {
        enabled: true,
        url: 'https://resolver.example/api',
        method: 'POST',
        params: { id: '{id}' },
        responsePath: 'data.url',
      },
    })
    expect(write.status).toBe(200)
    await expect(json(write)).resolves.toMatchObject({
      sources: {
        enabled: true,
        url: 'https://resolver.example/api',
        method: 'POST',
        params: { id: '{id}' },
        responsePath: 'data.url',
      },
    })

    const memberWrite = await call('PUT', '/api/music/settings/sources', {
      user: MEMBER,
      role: 'member',
      body: { url: 'https://other.example/api' },
    })
    expect(memberWrite.status).toBe(403)

    const settings = await call('GET', '/api/music/settings', { role: 'owner' })
    await expect(json(settings)).resolves.toMatchObject({
      settings: {
        customResolverEnabled: true,
        customResolverUrl: 'https://resolver.example/api',
        customResolverResponsePath: 'data.url',
      },
    })
  })
})
