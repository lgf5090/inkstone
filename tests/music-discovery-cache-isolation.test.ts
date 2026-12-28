// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings } from '../src/worker/env'
import { musicRoutes } from '../src/worker/routes/music'
import { MusicStore } from '../src/worker/music/store'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

const upstream = vi.hoisted(() => ({ calls: [] as Array<{ path: string; cookie: string }> }))

vi.mock('../src/worker/music/providers/netease/request', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/music/providers/netease/request')>()
  return {
    ...actual,
    requestNetease: vi.fn(async (path: string, _crypto: unknown, _body: unknown, options?: { cookie?: string }) => {
      const cookie = options?.cookie ?? ''
      upstream.calls.push({ path, cookie })
      const uin = cookie.match(/(?:^|;\s*)MUSIC_U=([^;]+)/)?.[1] ?? 'anon'
      return {
        ok: true,
        status: 200,
        body: { code: 200, list: [{ id: 'chart-' + uin, name: 'Chart for ' + uin, coverImgUrl: '', trackCount: 7 }] },
        cookie: '',
        error: '',
      }
    }),
  }
})

vi.mock('../src/worker/lib/crypto', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/worker/lib/crypto')>()
  return {
    ...actual,
    encryptMusicCookie: async (_env: unknown, _uid: string, plain: string) => 'ct:' + plain,
    decryptMusicCookie: async (_env: unknown, _uid: string, token: string) => (token.startsWith('ct:') ? token.slice(3) : token),
  }
})

const USER_A = 'user-cache-a'
const USER_B = 'user-cache-b'

interface CacheRecord { body: string; status: number; type: string }

function createFakeCaches(store: Map<string, CacheRecord>) {
  return {
    default: {
      match: vi.fn(async (req: Request | string) => {
        const url = typeof req === 'string' ? req : req.url
        const hit = store.get(url)
        return hit ? new Response(hit.body, { status: hit.status, headers: { 'content-type': hit.type } }) : undefined
      }),
      put: vi.fn(async (req: Request | string, response: Response) => {
        const url = typeof req === 'string' ? req : req.url
        store.set(url, { body: await response.clone().text(), status: response.status, type: response.headers.get('content-type') ?? 'application/json' })
      }),
    },
  }
}

describe('music discovery cachedGuarded cross-layer cache isolation', () => {
  let sqlite: DatabaseSync
  let db: ReturnType<typeof makeD1>
  let env: AppBindings['Bindings']
  let app: Hono<AppBindings>
  let cacheEntries: Map<string, CacheRecord>
  let fakeCaches: ReturnType<typeof createFakeCaches>

  const request = (userId: string, path: string, init: RequestInit = {}) => app.fetch(
    new Request('http://localhost' + path, { ...init, headers: { 'content-type': 'application/json', 'x-test-user': userId, ...(init.headers ?? {}) } }),
    env,
  )

  beforeEach(async () => {
    sqlite = new DatabaseSync(':memory:')
    for (const sql of SCHEMA_STATEMENTS) sqlite.exec(sql)
    db = makeD1(sqlite)
    env = testBindings(db, { MUSIC_ENABLE_QQ: '1' })
    upstream.calls.length = 0
    cacheEntries = new Map()
    fakeCaches = createFakeCaches(cacheEntries)
    vi.stubGlobal('caches', fakeCaches)
    await new MusicStore(db, USER_A).saveAccount({ provider: 'netease', accountId: 'acc-a', nickname: 'A', avatarUrl: '', cookieCiphertext: 'ct:MUSIC_U=ua1', status: 'connected' })
    await new MusicStore(db, USER_B).saveAccount({ provider: 'netease', accountId: 'acc-b', nickname: 'B', avatarUrl: '', cookieCiphertext: 'ct:MUSIC_U=ub1', status: 'connected' })
    app = new Hono<AppBindings>()
    app.onError((err, c) => errorResponse(c, err))
    app.use('/api/music/*', async (c, next) => {
      const userId = c.req.header('x-test-user') ?? USER_A
      c.set('userId', userId)
      c.set('user', { id: userId, username: userId, login: userId, name: userId, avatarUrl: '', role: 'owner', createdAt: 0, settingsRaw: '{}' } as unknown as AppBindings['Variables']['user'])
      await next()
    })
    app.route('/api/music', musicRoutes)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    sqlite.close()
  })

  it('isolates cached responses by userId, URL source/search key, and platform Cookie context changes', async () => {
    // 1. Same user and URL hits cache; a different user never receives user A's cached chart.
    const a1 = await request(USER_A, '/api/music/toplists')
    expect(a1.status).toBe(200)
    expect(await (async (r: Response) => ((await r.json()) as { items: Array<{ name: string }> }).items[0]!.name)(a1)).toBe('Chart for ua1')
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(upstream.calls).toHaveLength(1)

    const a2 = await request(USER_A, '/api/music/toplists')
    expect(await (async (r: Response) => ((await r.json()) as { items: Array<{ name: string }> }).items[0]!.name)(a2)).toBe('Chart for ua1')
    expect(upstream.calls).toHaveLength(1)
    expect(fakeCaches.default.put).toHaveBeenCalledTimes(1)

    const b1 = await request(USER_B, '/api/music/toplists')
    expect(await (async (r: Response) => ((await r.json()) as { items: Array<{ name: string }> }).items[0]!.name)(b1)).toBe('Chart for ub1')
    expect(upstream.calls).toHaveLength(2)
    const b2 = await request(USER_B, '/api/music/toplists')
    expect(await (async (r: Response) => ((await r.json()) as { items: Array<{ name: string }> }).items[0]!.name)(b2)).toBe('Chart for ub1')
    expect(upstream.calls).toHaveLength(2)

    const keys = [...cacheEntries.keys()]
    expect(keys.length).toBe(2)
    expect(keys.some((key) => key.includes(encodeURIComponent(USER_A)))).toBe(true)
    expect(keys.some((key) => key.includes(encodeURIComponent(USER_B)))).toBe(true)

    // 2. Explicit source query changes the cache URL and does not overwrite the bare-path entry.
    const explicitSource = await request(USER_A, '/api/music/toplists?source=netease')
    expect(explicitSource.status).toBe(200)
    expect(await (async (r: Response) => ((await r.json()) as { items: Array<{ name: string }> }).items[0]!.name)(explicitSource)).toBe('Chart for ua1')
    await new Promise((resolve) => setTimeout(resolve, 15))
    expect(cacheEntries.size).toBe(3)
    expect([...cacheEntries.keys()].some((key) => key.includes('source=netease'))).toBe(true)

    // 3. Saving a new QQ cookie via HTTP changes the session segment for ALL platform cookies (Batch G),
    // so the cached discovery entry is not served across a platform account context change.
    await new Promise((resolve) => setTimeout(resolve, 20))
    const cookiePut = await request(USER_A, '/api/music/accounts/qq/cookie', {
      method: 'PUT',
      body: JSON.stringify({ cookie: 'uin=123456789; qqmusic_key=qq-secret' }),
    })
    expect(cookiePut.status).toBe(200)

    const afterCookieChange = await request(USER_A, '/api/music/toplists')
    expect(await (async (r: Response) => ((await r.json()) as { items: Array<{ name: string }> }).items[0]!.name)(afterCookieChange)).toBe('Chart for ua1')
    // Upstream was called again because the QQ cookie updatedAt joined the session key.
    expect(upstream.calls.length).toBe(4)
    expect(cacheEntries.size).toBe(4)
  })
})
