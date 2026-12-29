import { afterEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { spendCrossIsolateBudget } from '../src/worker/lib/cross-isolate-limiter'
import { DurableObjectLimiter } from '../src/worker/durable/shared-limiter'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { providerFetch } from '../src/worker/music/providers/http'
import { musicProviderFor } from '../src/worker/music/providers/account'
import { createMusicDiscoveryRoutes } from '../src/worker/routes/music-discovery'
import type { MusicProvider } from '../src/worker/music/providers/types'
import { testBindings, testD1, testDurableObjectNamespace } from './doubles/bindings'

vi.mock('../src/worker/lib/host-guard', () => ({ resolvePublicHost: vi.fn(async () => 'ok') }))

function fakeLimiterState(): DurableObjectState {
  const values = new Map<string, unknown>()
  return {
    storage: {
      async get(key: string) { return values.get(key) },
      async put(key: string, value: unknown) { values.set(key, value) },
      async transaction<T>(run: (tx: { get: <V>(key: string) => Promise<V | undefined>; put: (key: string, value: unknown) => Promise<void> }) => Promise<T>): Promise<T> {
        return await run({
          get: async <V>(key: string) => values.get(key) as V | undefined,
          put: async (key: string, value: unknown) => { values.set(key, value) },
        })
      },
    },
    async blockConcurrencyWhile<T>(run: () => Promise<T>): Promise<T> { return await run() },
  } as unknown as DurableObjectState
}

function sharedLimiterNamespace(): DurableObjectNamespace {
  const state = fakeLimiterState()
  return testDurableObjectNamespace(async (request) => {
    const limiter = new DurableObjectLimiter(state, {} as Env)
    return await limiter.fetch(request)
  })
}

describe('P1-35 provider request budgets across sources and isolates', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })
  it('keeps local sliding-window isolation per (userId, source) in http.ts logical calls', async () => {
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const limit = 120
    const sources = ['qq', 'kuwo', 'migu'] as const
    for (const source of sources) {
      const userId = `u-http-${source}`
      for (let i = 0; i < limit; i++) {
        const res = await providerFetch('https://api.example.com/query', { budgetContext: { userId, source } })
        expect(res.status).toBe(200)
      }
      const fetchesBeforeRejected = fetchMock.mock.calls.length
      expect(fetchesBeforeRejected).toBeGreaterThanOrEqual(limit * (sources.indexOf(source) + 1))
      await expect(providerFetch('https://api.example.com/query', { budgetContext: { userId, source } }))
        .rejects.toMatchObject({ status: 429 })
      expect(fetchMock).toHaveBeenCalledTimes(fetchesBeforeRejected)
      // Another user with the same source is not blocked.
      await expect(providerFetch('https://api.example.com/query', { budgetContext: { userId: `${userId}-other`, source } }))
        .resolves.toBeTruthy()
    }
  })

  it('automatically budgets non-Netease providers built by musicProviderFor per (user, source)', async () => {
    const fetchMock = vi.fn(async () => new Response('{"code":200,"data":{}}', { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const userId = `u-factory-${Date.now()}`
    const kuwoA = await musicProviderFor(testBindings(testD1()), userId, { source: 'kuwo' })

    let throttled = false
    for (let i = 0; i < 150; i++) {
      try {
        await kuwoA.suggest('hello')
      } catch (error) {
        if ((error as { status?: number }).status === 429) throttled = true
        else throw error
      }
      if (throttled) break
    }
    expect(throttled).toBe(true)
    const fetchesAtLimit = fetchMock.mock.calls.length

    // After the local budget is exhausted, another logical read fails without calling upstream fetch.
    await expect(kuwoA.suggest('hello')).rejects.toMatchObject({ status: 429 })
    expect(fetchMock.mock.calls.length).toBe(fetchesAtLimit)

    // A different user on the same source has its own budget.
    const kuwoB = await musicProviderFor(testBindings(testD1()), `${userId}-b`, { source: 'kuwo' })
    await kuwoB.suggest('hello').catch(() => null)
    expect(fetchMock.mock.calls.length).toBeGreaterThan(fetchesAtLimit)
  })

  it('enforces cross-isolate shared DO budget on providerFetch when limiter binding is present', async () => {
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const namespace = sharedLimiterNamespace()
    const env = testBindings(testD1(), { MUSIC_SHARE_LIMITER: namespace })
    const userId = `u-cross-http-${Date.now()}`

    // Simulate other isolates filling the shared bucket directly on the DO (no local Map touched).
    for (let i = 0; i < 120; i++) {
      await spendCrossIsolateBudget(env, `music:provider-read:kuwo:${userId}`, 120, 'Too many music requests. Try again in a minute.')
    }
    await expect(providerFetch('https://api.example.com/q', { budgetContext: { userId, source: 'kuwo', env } }))
      .rejects.toMatchObject({ status: 429 })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('applies cross-isolate budget inside discovery guarded before calling provider search', async () => {
    const namespace = sharedLimiterNamespace()
    const userId = 'u-guarded-user'
    const search = vi.fn(async () => ({
      type: 'song' as const, tracks: [], artists: [], albums: [], playlists: [], users: [], mvs: [], radios: [], total: 0, hasMore: false,
    }))
    const provider = { id: 'kuwo', search } as unknown as MusicProvider

    const buildApp = (id: string) => {
      const app = new Hono<AppBindings>()
      app.onError((error, c) => errorResponse(c, error))
      app.use('*', async (c, next) => { c.set('userId', id); await next() })
      app.route('/', createMusicDiscoveryRoutes({
        provider: async () => provider,
        translate: (error: unknown) => error,
      }))
      return app
    }
    const envA = testBindings(testD1(), { MUSIC_SHARE_LIMITER: namespace })
    const envB = testBindings(testD1(), { MUSIC_SHARE_LIMITER: namespace })

    // Fill the shared DO bucket from another isolate; this fresh route's local Map is empty.
    for (let i = 0; i < 120; i++) {
      await spendCrossIsolateBudget(envA, `music:discovery:${userId}:kuwo`, 120, 'Too many music requests. Try again in a minute.')
    }

    const resB = await buildApp(userId).fetch(new Request('http://localhost/search?q=hello&source=kuwo'), envB)
    expect(resB.status).toBe(429)
    expect(search).not.toHaveBeenCalled()

    // Under-limit user on the same isolate still succeeds.
    const resOk = await buildApp('other-user').fetch(new Request('http://localhost/search?q=hello&source=kuwo'), envB)
    expect(resOk.status).toBe(200)
    expect(search).toHaveBeenCalledTimes(1)
  })

  it('keeps a 429 thrown inside provider http.ts budget as HTTP 429 through musicRoutes translation', async () => {
    const { musicRoutes } = await import('../src/worker/routes/music')
    const namespace = sharedLimiterNamespace()
    const userId = 'u-inner-429'
    const env = testBindings(testD1(), { MUSIC_SHARE_LIMITER: namespace, MUSIC_ENABLE_KUWO: '1' })
    // Fill only the upstream HTTP budget bucket on the shared DO; the discovery route bucket stays empty.
    for (let i = 0; i < 120; i++) {
      await spendCrossIsolateBudget(env, `music:provider-read:kuwo:${userId}`, 120, 'Too many music requests. Try again in a minute.')
    }
    const upstreamFetch = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', upstreamFetch)

    const app = new Hono<AppBindings>()
    app.onError((error, c) => errorResponse(c, error))
    app.use('/api/music/*', async (c, next) => { c.set('userId', userId); await next() })
    app.route('/api/music', musicRoutes)

    const res = await app.fetch(new Request('http://localhost/api/music/search?q=hello&source=kuwo'), env)
    expect(res.status).toBe(429)
    expect(upstreamFetch).not.toHaveBeenCalled()
  })
})

