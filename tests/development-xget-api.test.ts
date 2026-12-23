// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { hashToken } from '../src/worker/lib/session-store'
import { clearRateLimit } from '../src/worker/lib/rate-limit'
import { requireClientHeader } from '../src/worker/middleware/auth'
import {
  DEVELOPMENT_XGET_AUDIT_SCHEMA_STATEMENTS,
  DEVELOPMENT_XGET_CACHE_CATEGORY_SCHEMA_STATEMENTS,
  DEVELOPMENT_XGET_CACHE_SCHEMA_STATEMENTS,
  DEVELOPMENT_XGET_SCHEMA_STATEMENTS,
} from '../src/worker/development/xget/schema'
import {
  developmentXgetRoutes,
  handleXgetRootDockerRequest,
} from '../src/worker/routes/development-xget'
import { flushXgetStats } from '../src/worker/development/xget/stats'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testDurableObjectNamespace } from './doubles/bindings'

const OWNER = 'owner-user'
const MEMBER = 'member-user'

let sqlite: DatabaseSync
let db: D1Database
let env: Env
let app: Hono<AppBindings>

function buildApp(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((error, c) => errorResponse(c, error))
  instance.use('*', async (c, next) => {
    const user = c.req.header('x-test-user')
    if (user) {
      const role = user === OWNER ? 'owner' : 'member'
      c.set('userId', user)
      c.set('user', {
        id: user,
        username: user,
        login: user,
        name: user,
        avatarUrl: '',
        role,
        createdAt: 0,
        settingsRaw: '{}',
      })
    }
    await next()
  })
  instance.route('/api/development/xget', developmentXgetRoutes)
  return instance
}

function buildRootDockerApp(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((error, c) => errorResponse(c, error))
  instance.all('/v2', handleXgetRootDockerRequest)
  instance.all('/v2/*', handleXgetRootDockerRequest)
  return instance
}

describe('Xget root Docker registry entry', () => {
  it('answers the version probe and maps repository paths to Docker Hub', async () => {
    await call('PUT', '/settings', { body: { allow_anonymous: true } })
    const fetched: string[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        fetched.push(input instanceof Request ? input.url : String(input))
        return new Response('{"schemaVersion":2}', {
          status: 200,
          headers: { 'Content-Type': 'application/vnd.docker.distribution.manifest.v2+json' },
        })
      }),
    )
    const root = buildRootDockerApp()
    const probe = await root.fetch(
      new Request('https://inkstone.test/v2/', { headers: { 'x-test-user': OWNER } }),
      env,
    )
    expect(probe.status).toBe(200)
    expect(probe.headers.get('docker-distribution-api-version')).toBe('registry/2.0')

    const manifest = await root.fetch(
      new Request('https://inkstone.test/v2/library/nginx/manifests/latest', {
        headers: { 'x-test-user': OWNER },
      }),
      env,
    )
    expect(manifest.status).toBe(200)
    expect(fetched).toContain('https://registry-1.docker.io/v2/library/nginx/manifests/latest')
    await flushXgetStats(env.DB)
    const stat = sqlite
      .prepare('SELECT platform, ok, count FROM development_xget_stats ORDER BY platform')
      .all() as { platform: string; ok: number; count: number }[]
    expect(stat.find((row) => row.platform === 'cr-docker')).toMatchObject({ ok: 1, count: 2 })
  })
})

interface CallOptions {
  user?: string | null
  body?: unknown
  headers?: Record<string, string>
  executionCtx?: ExecutionContext
}

async function call(method: string, path: string, options: CallOptions = {}): Promise<Response> {
  const headers: Record<string, string> = { ...options.headers }
  if (options.user !== null) headers['x-test-user'] = options.user ?? OWNER
  let body: string | undefined
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  return await app.fetch(
    new Request(`https://inkstone.test${path.startsWith('/api/') ? path : `/api/development/xget${path}`}`, {
      method,
      headers,
      body,
    }),
    env,
    options.executionCtx,
  )
}

async function readJson<T>(response: Response): Promise<T> {
  return (await response.json()) as T
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_XGET_SCHEMA_STATEMENTS) sqlite.exec(statement)
  for (const statement of DEVELOPMENT_XGET_CACHE_SCHEMA_STATEMENTS) sqlite.exec(statement)
  for (const statement of DEVELOPMENT_XGET_CACHE_CATEGORY_SCHEMA_STATEMENTS) sqlite.exec(statement)
  for (const statement of DEVELOPMENT_XGET_AUDIT_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
  env = testBindings(db)
  app = buildApp()
  clearRateLimit()
})

afterEach(() => {
  vi.unstubAllGlobals()
  sqlite.close()
})

describe('Xget settings API', () => {
  it('returns defaults and lets the owner save a bounded config', async () => {
    const initial = await call('GET', '/settings')
    expect(initial.status).toBe(200)
    const initialBody = await readJson<{ data: { platform_count: number; config: { timeout_seconds: number; allow_anonymous: boolean; rate_limit_per_minute: number; proxy_access_mode: string }; can_manage: boolean } }>(initial)
    expect(initialBody.data.platform_count).toBe(84)
    expect(initialBody.data.config.timeout_seconds).toBe(30)
    expect(initialBody.data.config.allow_anonymous).toBe(false)
    expect(initialBody.data.config.rate_limit_per_minute).toBe(600)
    expect(initialBody.data.config.proxy_access_mode).toBe('members')
    expect(initialBody.data.can_manage).toBe(true)

    const saved = await call('PUT', '/settings', {
      body: {
        timeout_seconds: 5,
        max_retries: 2,
        retry_delay_ms: 250,
        cache_duration: 120,
        rate_limit_per_minute: 90,
        allowed_methods: ['get', 'post', 'get'],
        allowed_origins: ['https://Example.com', 'javascript:alert(1)', '*'],
        max_path_length: 4096,
      },
    })
    expect(saved.status).toBe(200)
    const savedBody = await readJson<{ data: { config: Record<string, unknown> } }>(saved)
    expect(savedBody.data.config.timeout_seconds).toBe(5)
    expect(savedBody.data.config.rate_limit_per_minute).toBe(90)
    expect(savedBody.data.config.allowed_methods).toEqual(['GET', 'POST'])
    expect(savedBody.data.config.allowed_origins).toEqual(['*'])
    expect(savedBody.data.config.max_path_length).toBe(4096)

    const reread = await readJson<{ data: { config: { timeout_seconds: number } } }>(await call('GET', '/settings'))
    expect(reread.data.config.timeout_seconds).toBe(5)
  })

  it('rejects a member write and malformed bodies', async () => {
    const member = await call('PUT', '/settings', { user: MEMBER, body: { timeout_seconds: 5 } })
    expect(member.status).toBe(403)
    expect((await readJson<{ error: { code: string } }>(member)).error.code).toBe('xget_owner_only')

    const wrongType = await call('PUT', '/settings', { body: { timeout_seconds: 'five' } })
    expect(wrongType.status).toBe(400)
    expect((await readJson<{ error: { code: string } }>(wrongType)).error.code).toBe('xget_invalid_settings')

    expect((await call('PUT', '/settings', { body: { timeout_seconds: 0 } })).status).toBe(400)
    expect((await call('PUT', '/settings', { body: { timeout_seconds: 121 } })).status).toBe(400)
    expect((await call('PUT', '/settings', { body: { timeout_seconds: 1.5 } })).status).toBe(400)

    const malformedMethods = await call('PUT', '/settings', { body: { allowed_methods: 'GET' } })
    expect(malformedMethods.status).toBe(400)
    const unsupported = await call('PUT', '/settings', { body: { allowed_methods: ['TRACE'] } })
    expect(unsupported.status).toBe(400)
    expect((await readJson<{ error: { code: string } }>(unsupported)).error.code).toBe(
      'xget_unsupported_method',
    )
    const emptyMethods = await call('PUT', '/settings', { body: { allowed_methods: [] } })
    expect(emptyMethods.status).toBe(400)
    expect((await readJson<{ error: { code: string } }>(emptyMethods)).error.code).toBe(
      'xget_methods_required',
    )
  })

  it('rejects an invalid origin instead of widening the allow list', async () => {
    const rejected = await call('PUT', '/settings', { body: { allowed_origins: ['not-a-url'] } })
    expect(rejected.status).toBe(400)
    expect((await readJson<{ error: { code: string } }>(rejected)).error.code).toBe(
      'xget_invalid_origin',
    )
    const unchanged = await readJson<{ data: { config: { allowed_origins: string[] } } }>(
      await call('GET', '/settings'),
    )
    expect(unchanged.data.config.allowed_origins).toEqual(['*'])

    const cleared = await call('PUT', '/settings', { body: { allowed_origins: [] } })
    expect(cleared.status).toBe(200)
    const clearedBody = await readJson<{ data: { config: { allowed_origins: string[] } } }>(cleared)
    expect(clearedBody.data.config.allowed_origins).toEqual([])
  })

  it('stores only a token hash, reports ON/OFF and clears it with an empty value', async () => {
    const set = await call('PUT', '/settings/token', { body: { token: 'secret-token-0123456789abcdef' } })
    expect(set.status).toBe(200)
    expect((await readJson<{ data: { has_proxy_token: boolean } }>(set)).data.has_proxy_token).toBe(true)

    const row = sqlite.prepare('SELECT proxy_token_hash FROM development_xget_settings WHERE id = 1').get() as {
      proxy_token_hash: string
    }
    expect(row.proxy_token_hash).toBe(await hashToken('secret-token-0123456789abcdef'))
    expect(row.proxy_token_hash).not.toContain('secret-token-0123456789abcdef')

    const read = await readJson<{ data: { has_proxy_token: boolean } }>(await call('GET', '/settings'))
    expect(read.data.has_proxy_token).toBe(true)

    const clear = await call('PUT', '/settings/token', { body: { token: '' } })
    expect((await readJson<{ data: { has_proxy_token: boolean } }>(clear)).data.has_proxy_token).toBe(false)
  })

  it('validates token length and character set', async () => {
    const short = await call('PUT', '/settings/token', { body: { token: 'short' } })
    expect(short.status).toBe(400)
    expect((await readJson<{ error: { code: string } }>(short)).error.code).toBe('xget_token_length')
    const charset = await call('PUT', '/settings/token', { body: { token: 'has space 0123456789abcdef' } })
    expect(charset.status).toBe(400)
    expect((await readJson<{ error: { code: string } }>(charset)).error.code).toBe('xget_token_charset')
  })

  it('resolves a proxy path for the self-test and rejects a path without a slash', async () => {
    const ok = await call('POST', '/settings/test', { body: { path: '/gh/microsoft/vscode' } })
    expect(ok.status).toBe(200)
    const body = await readJson<{ data: { platform: string; target_url: string } }>(ok)
    expect(body.data.platform).toBe('gh')
    expect(body.data.target_url).toBe('https://github.com/microsoft/vscode')

    const bad = await call('POST', '/settings/test', { body: { path: 'gh/microsoft' } })
    expect(bad.status).toBe(400)
    expect((await readJson<{ error: { code: string } }>(bad)).error.code).toBe('xget_path_prefix')
  })

  it('rejects a stale settings save with a conflict', async () => {
    const initial = await readJson<{ data: { config_version: number } }>(
      await call('GET', '/settings'),
    )
    const version = initial.data.config_version
    const saved = await call('PUT', '/settings', {
      body: { timeout_seconds: 42, expected_updated_at: version },
    })
    expect(saved.status).toBe(200)
    const stale = await call('PUT', '/settings', {
      body: { timeout_seconds: 43, expected_updated_at: version },
    })
    expect(stale.status).toBe(409)
    expect((await readJson<{ error: { code: string } }>(stale)).error.code).toBe('xget_settings_conflict')
  })

  it('tests proxy connectivity through the engine and compares the typed token', async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}', { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const none = await readJson<{
      data: { token_configured: boolean; token_matched: boolean; gate_accepted: boolean; probe: unknown }
    }>(await call('POST', '/settings/token/test', { body: {} }))
    expect(none.data).toEqual({
      token_configured: false,
      token_matched: false,
      gate_accepted: false,
      probe: null,
    })

    await call('PUT', '/settings/token', { body: { token: 'secret-token-0123456789abcdef' } })

    const empty = await readJson<{
      data: { token_configured: boolean; token_matched: boolean; gate_accepted: boolean; probe: unknown }
    }>(await call('POST', '/settings/token/test', { body: {} }))
    expect(empty.data).toEqual({
      token_configured: true,
      token_matched: false,
      gate_accepted: false,
      probe: null,
    })
    expect(fetchMock).not.toHaveBeenCalled()

    const matched = await readJson<{
      data: {
        token_configured: boolean
        token_matched: boolean
        gate_accepted: boolean
        probe: { ok: boolean; status: number; latency_ms: number }
      }
    }>(await call('POST', '/settings/token/test', { body: { token: 'secret-token-0123456789abcdef' } }))
    expect(matched.data.token_configured).toBe(true)
    expect(matched.data.token_matched).toBe(true)
    expect(matched.data.gate_accepted).toBe(true)
    expect(matched.data.probe.ok).toBe(true)
    expect(matched.data.probe.status).toBe(200)
    const probeCalls = fetchMock.mock.calls.length
    expect(probeCalls).toBeGreaterThanOrEqual(1)
    expect(
      fetchMock.mock.calls.some(([input]) => String(input).includes('registry.npmjs.org/-/ping')),
    ).toBe(true)

    const wrong = await readJson<{
      data: { token_matched: boolean; gate_accepted: boolean; probe: unknown }
    }>(
      await call('POST', '/settings/token/test', { body: { token: 'another-token-0123456789abcd' } }),
    )
    expect(wrong.data.token_matched).toBe(false)
    expect(wrong.data.gate_accepted).toBe(false)
    expect(wrong.data.probe).toBeNull()
    expect(fetchMock.mock.calls.length).toBe(probeCalls)
  })

  it('probes a resolved target through the engine for owners only', async () => {
    const fetchMock = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) => new Response('{}', { status: 200 }),
    )
    vi.stubGlobal('fetch', fetchMock)

    const denied = await call('POST', '/settings/probe', {
      user: MEMBER,
      body: { path: '/gh/microsoft/vscode' },
    })
    expect(denied.status).toBe(403)

    const result = await call('POST', '/settings/probe', { body: { path: '/gh/microsoft/vscode' } })
    expect(result.status).toBe(200)
    const body = await readJson<{
      data: { platform: string; target_url: string; ok: boolean; status: number; latency_ms: number; cache: unknown }
    }>(result)
    expect(body.data.platform).toBe('gh')
    expect(body.data.target_url).toBe('https://github.com/microsoft/vscode')
    expect(body.data.ok).toBe(true)
    expect(body.data.status).toBe(200)
    expect(body.data.latency_ms).toBeGreaterThanOrEqual(0)
    expect(fetchMock).toHaveBeenCalled()
    expect(fetchMock.mock.calls.some(([input]) => String(input).startsWith('https://github.com/microsoft/vscode'))).toBe(true)
  })

  it('lets the owner read audit entries and rejects members', async () => {
    await call('PUT', '/settings/token', { body: { token: 'xget-token-0123456789abcdef012345' } })
    const owner = await call('GET', '/settings/audit?limit=10')
    expect(owner.status).toBe(200)
    const page = await readJson<{ data: { entries: { action: string }[]; total: number } }>(owner)
    expect(page.data.total).toBeGreaterThanOrEqual(1)
    expect(page.data.entries[0]?.action).toBe('token.set')

    expect((await call('GET', '/settings/audit', { user: MEMBER })).status).toBe(403)
    expect((await call('GET', '/settings/audit?limit=0')).status).toBe(400)
    expect((await call('GET', '/settings/audit?action=Bad Action')).status).toBe(400)
  })

  it('exports and imports engine settings without ever including the token', async () => {
    await call('PUT', '/settings/token', { body: { token: 'xget-token-0123456789abcdef012345' } })
    const exported = await call('GET', '/settings/export')
    expect(exported.status).toBe(200)
    const exportText = await exported.text()
    expect(exportText).not.toContain('xget-token-0123456789abcdef012345')
    expect(exportText).not.toContain('proxy_token')
    const exportBody = JSON.parse(exportText) as { data: { version: number; config: { timeout_seconds: number } } }
    expect(exportBody.data.version).toBe(1)
    expect(exportBody.data.config.timeout_seconds).toBe(30)

    const imported = await call('POST', '/settings/import', {
      body: { version: 1, config: { ...exportBody.data.config, timeout_seconds: 42 } },
    })
    expect(imported.status).toBe(200)
    const after = await call('GET', '/settings')
    const afterBody = await readJson<{ data: { has_proxy_token: boolean; config: { timeout_seconds: number } } }>(after)
    expect(afterBody.data.config.timeout_seconds).toBe(42)
    expect(afterBody.data.has_proxy_token).toBe(true)

    expect((await call('GET', '/settings/export', { user: MEMBER })).status).toBe(403)
    expect((await call('POST', '/settings/import', { body: { version: 2, config: {} } })).status).toBe(400)
    const audit = await call('GET', '/settings/audit?limit=10')
    const auditBody = await readJson<{ data: { entries: { action: string }[] } }>(audit)
    expect(auditBody.data.entries.some((entry) => entry.action === 'settings.import')).toBe(true)
  })

  it('exposes an authenticated platform catalog for CLI and CI generation', async () => {
    const response = await call('GET', '/catalog')
    expect(response.status).toBe(200)
    const body = await readJson<{ data: { base_url: string; platforms: { key: string; prefix: string }[] } }>(response)
    expect(body.data.base_url).toContain('/api/development/xget')
    expect(body.data.platforms).toHaveLength(84)
    expect(body.data.platforms.find((entry) => entry.key === 'gh')?.prefix).toBe('gh')
    expect((await call('GET', '/catalog', { user: null })).status).toBe(401)
  })

  it('advances the cache generation on purge and audits it', async () => {
    const initial = await call('GET', '/settings')
    const initialBody = await readJson<{ data: { config: { cache_generation: number } } }>(initial)
    expect(initialBody.data.config.cache_generation).toBe(0)

    const purged = await call('POST', '/settings/cache/purge')
    expect(purged.status).toBe(200)
    const purgedBody = await readJson<{ data: { cache_generation: number } }>(purged)
    expect(purgedBody.data.cache_generation).toBe(1)

    const again = await call('POST', '/settings/cache/purge')
    const againBody = await readJson<{ data: { cache_generation: number } }>(again)
    expect(againBody.data.cache_generation).toBe(2)
    expect((await call('POST', '/settings/cache/purge', { user: MEMBER })).status).toBe(403)

    const audit = await call('GET', '/settings/audit?limit=10')
    const auditBody = await readJson<{ data: { entries: { action: string }[] } }>(audit)
    expect(auditBody.data.entries.some((entry) => entry.action === 'cache.purge')).toBe(true)
  })

  it('requires a session for management endpoints', async () => {
    expect((await call('GET', '/settings', { user: null })).status).toBe(401)
    expect((await call('GET', '/stats/summary', { user: null })).status).toBe(401)
  })
})

describe('Xget proxy API', () => {
  it('proxies an anonymous request once the owner enables it, records one stat and keeps the engine headers', async () => {
    await call('PUT', '/settings', { body: { allow_anonymous: true } })
    const fetchMock = vi.fn(async () =>
      new Response('hello', {
        status: 200,
        headers: { 'Content-Type': 'text/plain', 'Cache-Control': 'public, max-age=60' },
      }),
    )
    vi.stubGlobal('fetch', fetchMock)
    const response = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', {
      user: null,
      headers: { 'x-xget-token': '' },
    })
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('hello')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const stat = sqlite
      .prepare('SELECT platform, ok, count FROM development_xget_stats')
      .get() as { platform: string; ok: number; count: number }
    expect(stat.platform).toBe('gh')
    expect(stat.ok).toBe(1)
    expect(stat.count).toBe(1)
  })

  it('enforces the stored token for anonymous clients but lets a signed-in session through', async () => {
    await call('PUT', '/settings/token', { body: { token: 'xget-token-0123456789abcdef012345' } })
    const missing = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', {
      user: null,
      headers: { Origin: 'https://app.example' },
    })
    expect(missing.status).toBe(401)
    expect(missing.headers.get('access-control-allow-origin')).toBe('*')
    expect(missing.headers.get('x-frame-options')).toBe('DENY')
    expect(missing.headers.get('cache-control')).toBe('private, no-store')
    const deniedBody = await readJson<{ success?: boolean; error: { code: string } }>(missing)
    expect(deniedBody.error.code).toBe('UNAUTHORIZED')
    expect(deniedBody.success).toBeUndefined()
    const deniedAudit = sqlite
      .prepare("SELECT action, detail FROM development_xget_audit WHERE action = 'proxy.denied'")
      .get() as { action: string; detail: string } | undefined
    expect(deniedAudit?.detail).toBe('invalid-token')

    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const withQuery = await call(
      'GET',
      '/api/development/xget/gh/owner/repo/archive/main.zip?access_token=xget-token-0123456789abcdef012345',
      { user: null },
    )
    expect(withQuery.status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()
    const withHeader = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', {
      user: null,
      headers: { 'x-xget-token': 'xget-token-0123456789abcdef012345' },
    })
    expect(withHeader.status).toBe(200)
    const withSession = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', {
      user: OWNER,
    })
    expect(withSession.status).toBe(200)
  })

  it('records one denial audit row per actor per minute', async () => {
    await call('PUT', '/settings/token', { body: { token: 'xget-token-0123456789abcdef012345' } })
    const path = '/api/development/xget/gh/owner/repo/archive/main.zip'
    expect((await call('GET', path, { user: null })).status).toBe(401)
    expect((await call('GET', path, { user: null })).status).toBe(401)
    const row = sqlite
      .prepare("SELECT COUNT(*) AS total FROM development_xget_audit WHERE action = 'proxy.denied'")
      .get() as { total: number }
    expect(row.total).toBe(1)
  })

  it('lets a valid CORS preflight through the token gate', async () => {
    await call('PUT', '/settings/token', { body: { token: 'xget-token-0123456789abcdef012345' } })
    const preflight = await call('OPTIONS', '/api/development/xget/ip/openai/v1/models', {
      user: null,
      headers: {
        origin: 'https://app.example',
        'access-control-request-method': 'POST',
        'access-control-request-headers': 'x-xget-token, content-type',
      },
    })
    expect(preflight.status).toBe(204)
    expect(preflight.headers.get('access-control-allow-origin')).toBe('*')
    expect(preflight.headers.get('access-control-allow-headers')).toContain('x-xget-token')

    const actual = await call('POST', '/api/development/xget/ip/openai/v1/models', {
      user: null,
      body: {},
    })
    expect(actual.status).toBe(401)
  })

  it('registers the stat write with waitUntil when an execution context exists', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })))
    vi.stubGlobal('caches', {
      default: { match: async () => undefined, put: async () => undefined },
    })
    const waitUntil = vi.fn()
    const executionCtx = {
      waitUntil,
      passThroughOnException: vi.fn(),
    } as unknown as ExecutionContext

    const response = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', {
      user: OWNER,
      executionCtx,
    })
    expect(response.status).toBe(200)
    expect(waitUntil).toHaveBeenCalledTimes(3)

    await Promise.all(waitUntil.mock.calls.map(([task]) => task))
    await flushXgetStats(env.DB)
    const stat = sqlite
      .prepare('SELECT platform, ok, count FROM development_xget_stats')
      .get() as { platform: string; ok: number; count: number }
    expect(stat.platform).toBe('gh')
    expect(stat.count).toBe(1)
    const cache = sqlite
      .prepare('SELECT status, count FROM development_xget_cache_category_stats')
      .get() as { status: string; count: number }
    expect(cache).toEqual({ status: 'MISS', count: 1 })
  })

  it('keeps anonymous access closed by default and lets the owner opt in', async () => {
    const fetchMock = vi.fn(async () => new Response('ok', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const closed = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', { user: null })
    expect(closed.status).toBe(401)

    const saved = await call('PUT', '/settings', { body: { allow_anonymous: true } })
    expect(saved.status).toBe(200)
    const savedBody = await readJson<{ data: { config: { allow_anonymous: boolean } } }>(saved)
    expect(savedBody.data.config.allow_anonymous).toBe(true)

    const open = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', { user: null })
    expect(open.status).toBe(200)

    const session = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', { user: OWNER })
    expect(session.status).toBe(200)
  })

  it('rate-limits anonymous clients and audits the first block', async () => {
    await call('PUT', '/settings', {
      body: { allow_anonymous: true, rate_limit_per_minute: 1 },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })))

    const first = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', {
      user: null,
      headers: { Origin: 'https://app.example' },
    })
    expect(first.status).toBe(200)

    const second = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', {
      user: null,
      headers: { Origin: 'https://app.example' },
    })
    expect(second.status).toBe(429)
    expect(second.headers.get('retry-after')).toBeTruthy()
    expect(second.headers.get('access-control-allow-origin')).toBe('*')
    expect(second.headers.get('content-security-policy')).toContain("default-src 'none'")
    expect(second.headers.get('cache-control')).toBe('private, no-store')
    const limitedBody = await readJson<{ success?: boolean; error: { code: string } }>(second)
    expect(limitedBody.error.code).toBe('xget_rate_limited')
    expect(limitedBody.success).toBeUndefined()

    const audit = sqlite
      .prepare("SELECT actor, detail FROM development_xget_audit WHERE action = 'proxy.rate_limited'")
      .get() as { actor: string; detail: string } | undefined
    expect(audit?.detail).toBe('gh')
    expect(audit?.actor).toMatch(/^ip:[a-f0-9]{16}$/)
    expect(audit?.actor).not.toContain('127.0.0.1')
  })

  it('short-circuits an already exhausted local budget without calling the Durable Object', async () => {
    await call('PUT', '/settings', {
      body: { allow_anonymous: true, rate_limit_per_minute: 1 },
    })
    const metered: string[] = []
    env.XGET_LIMITER = testDurableObjectNamespace(async (request) => {
      const body = await request.json() as { key: string }
      metered.push(body.key)
      return new Response(null, { status: 204 })
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })))

    const first = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', { user: null })
    expect(first.status).toBe(200)
    const second = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', { user: null })
    expect(second.status).toBe(429)
    expect(metered).toHaveLength(1)
    expect(metered[0]).toMatch(/^ip:[a-f0-9]{16}$/)
  })

  it('requires a token for signed-in members in strict access mode while the owner session stays exempt', async () => {
    const token = 'xget-token-0123456789abcdef012345'
    await call('PUT', '/settings/token', { body: { token } })
    const saved = await call('PUT', '/settings', { body: { proxy_access_mode: 'strict' } })
    expect(saved.status).toBe(200)
    const savedBody = await readJson<{ data: { config: { proxy_access_mode: string } } }>(saved)
    expect(savedBody.data.config.proxy_access_mode).toBe('strict')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })))
    const path = '/api/development/xget/gh/owner/repo/archive/main.zip'

    const memberWithoutToken = await call('GET', path, { user: MEMBER })
    expect(memberWithoutToken.status).toBe(401)
    const memberWithToken = await call('GET', path, {
      user: MEMBER,
      headers: { 'x-xget-token': token },
    })
    expect(memberWithToken.status).toBe(200)
    const ownerWithoutToken = await call('GET', path, { user: OWNER })
    expect(ownerWithoutToken.status).toBe(200)

    expect((await call('PUT', '/settings', { body: { proxy_access_mode: 'anything' } })).status).toBe(400)
  })

  it('shares the rate limit across isolate-local buckets', async () => {
    await call('PUT', '/settings', {
      body: { allow_anonymous: true, rate_limit_per_minute: 1 },
    })
    const counts = new Map<string, number>()
    env.XGET_LIMITER = testDurableObjectNamespace(async (request) => {
      const body = await request.json() as { key: string; limit: number }
      const count = (counts.get(body.key) ?? 0) + 1
      counts.set(body.key, count)
      if (count <= body.limit) return new Response(null, { status: 204 })
      return Response.json(
        { retryAfter: 60, firstBlock: count === body.limit + 1 },
        { status: 429, headers: { 'Retry-After': '60' } },
      )
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('ok', { status: 200 })))

    const first = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', { user: null })
    expect(first.status).toBe(200)

    clearRateLimit()
    const second = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', { user: null })
    expect(second.status).toBe(429)
    expect(second.headers.get('retry-after')).toBe('60')
    expect(counts.size).toBe(1)
    expect(
      sqlite.prepare("SELECT action FROM development_xget_audit WHERE action = 'proxy.rate_limited'").get(),
    ).toBeTruthy()
  })

  it('audits settings and token changes without storing the token', async () => {
    await call('PUT', '/settings', { body: { timeout_seconds: 12 } })
    await call('PUT', '/settings/token', { body: { token: 'xget-token-0123456789abcdef012345' } })
    await call('PUT', '/settings/token', { body: { token: '' } })

    const rows = sqlite
      .prepare('SELECT action, actor, detail FROM development_xget_audit ORDER BY id')
      .all() as { action: string; actor: string; detail: string }[]
    expect(rows.map((row) => row.action)).toEqual([
      'settings.update',
      'token.set',
      'token.clear',
    ])
    expect(rows.every((row) => row.actor === `user:${OWNER}`)).toBe(true)
    expect(JSON.stringify(rows)).not.toContain('xget-token-0123456789abcdef012345')
  })

  it('does not accept an Authorization bearer as the proxy token', async () => {
    await call('PUT', '/settings/token', { body: { token: 'xget-token-0123456789abcdef012345' } })
    const response = await call('GET', '/api/development/xget/gh/owner/repo/archive/main.zip', {
      user: null,
      headers: { authorization: 'Bearer xget-token-0123456789abcdef012345' },
    })
    expect(response.status).toBe(401)
  })

  it('never forwards the proxy token to the upstream and rejects query tokens', async () => {
    await call('PUT', '/settings/token', { body: { token: 'xget-token-0123456789abcdef012345' } })

    let outgoingUrl = ''
    let outgoingHeaders = new Headers()
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      outgoingUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      outgoingHeaders = new Headers(init?.headers as HeadersInit)
      return new Response('ok', { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const viaQuery = await call(
      'GET',
      '/api/development/xget/ip/openai/v1/models?access_token=xget-token-0123456789abcdef012345&keep=1',
      { user: null },
    )
    expect(viaQuery.status).toBe(401)
    expect(fetchMock).not.toHaveBeenCalled()

    const viaHeader = await call('GET', '/api/development/xget/ip/openai/v1/models', {
      user: null,
      headers: { 'x-xget-token': 'xget-token-0123456789abcdef012345' },
    })
    expect(viaHeader.status).toBe(200)
    expect(outgoingHeaders.get('x-xget-token')).toBeNull()

    const upstreamQuery = await call(
      'GET',
      '/api/development/xget/ip/openai/v1/models?access_token=upstream-key&keep=1',
      { user: null, headers: { 'x-xget-token': 'xget-token-0123456789abcdef012345' } },
    )
    expect(upstreamQuery.status).toBe(200)
    expect(outgoingUrl).toContain('access_token=upstream-key')
    expect(outgoingUrl).toContain('keep=1')
  })

  it('does not require the Inkstone client header for proxy POSTs but still requires it for management', async () => {
    const instance = new Hono<AppBindings>()
    instance.onError((error, c) => errorResponse(c, error))
    instance.use('/api/*', requireClientHeader)
    instance.post('/api/development/xget/gh/x', (c) => c.text('proxy'))
    instance.put('/api/development/xget/settings', (c) => c.text('settings'))
    const proxy = await instance.fetch(new Request('https://inkstone.test/api/development/xget/gh/x', { method: 'POST' }))
    expect(proxy.status).toBe(200)
    const settings = await instance.fetch(
      new Request('https://inkstone.test/api/development/xget/settings', { method: 'PUT' }),
    )
    expect(settings.status).toBe(403)
  })
})

describe('Xget stats API', () => {
  it('returns an empty summary, then the aggregated counts', async () => {
    const empty = await readJson<{
      data: { total: number; platforms: unknown[]; cache: Record<string, number> }
    }>(await call('GET', '/stats/summary?days=7'))
    expect(empty.data.total).toBe(0)
    expect(empty.data.platforms).toEqual([])
    expect(empty.data.cache).toEqual({ hits: 0, misses: 0, bypasses: 0, hitRate: 0 })

    sqlite
      .prepare('INSERT INTO development_xget_stats (day, platform, ok, count) VALUES (?, ?, ?, ?)')
      .run(new Date().toISOString().slice(0, 10), 'gh', 1, 3)
    sqlite
      .prepare('INSERT INTO development_xget_stats (day, platform, ok, count) VALUES (?, ?, ?, ?)')
      .run(new Date().toISOString().slice(0, 10), 'gh', 0, 1)
    sqlite
      .prepare("INSERT INTO development_xget_cache_category_stats (day, category, status, count) VALUES (?, 'unknown', ?, ?)")
      .run(new Date().toISOString().slice(0, 10), 'HIT', 3)
    sqlite
      .prepare("INSERT INTO development_xget_cache_category_stats (day, category, status, count) VALUES (?, 'unknown', ?, ?)")
      .run(new Date().toISOString().slice(0, 10), 'MISS', 1)

    const summary = await readJson<{ data: { total: number; ok: number; platformCount: number; platforms: { platform: string; pct: number }[]; cache: Record<string, number> } }>(
      await call('GET', '/stats/summary?days=all'),
    )
    expect(summary.data.total).toBe(4)
    expect(summary.data.ok).toBe(3)
    expect(summary.data.platformCount).toBe(1)
    expect(summary.data.platforms[0]).toMatchObject({ platform: 'gh', pct: 100 })
    expect(summary.data.cache).toEqual({ hits: 3, misses: 1, bypasses: 0, hitRate: 75 })
  })

  it('records legacy /v2/cr Docker requests under the registry platform', async () => {
    await call('PUT', '/settings', { body: { allow_anonymous: true } })
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })))
    const response = await call(
      'GET',
      '/api/development/xget/v2/cr/docker/library/nginx/manifests/latest',
      { user: null },
    )
    expect(response.status).toBe(200)
    const stat = sqlite
      .prepare('SELECT platform, ok, count FROM development_xget_stats')
      .get() as { platform: string; ok: number; count: number }
    expect(stat.platform).toBe('cr-docker')
    expect(stat.count).toBe(1)
  })

  it('rejects an invalid range', async () => {
    const negative = await call('GET', '/stats/summary?days=-1')
    expect(negative.status).toBe(400)
    expect((await readJson<{ error: { code: string } }>(negative)).error.code).toBe(
      'xget_invalid_days',
    )
    expect((await call('GET', '/stats/summary?days=abc')).status).toBe(400)
  })

  it('filters by category, exports CSV and clears only for the owner', async () => {
    const today = new Date().toISOString().slice(0, 10)
    sqlite
      .prepare('INSERT INTO development_xget_stats (day, platform, ok, count) VALUES (?, ?, ?, ?)')
      .run(today, 'gh', 1, 2)
    sqlite
      .prepare('INSERT INTO development_xget_stats (day, platform, ok, count) VALUES (?, ?, ?, ?)')
      .run(today, 'npm', 1, 3)

    const invalid = await call('GET', '/stats/summary?days=7&category=nope')
    expect(invalid.status).toBe(400)

    const filtered = await readJson<{ data: { total: number; platforms: { platform: string }[] } }>(
      await call('GET', '/stats/summary?days=7&category=code'),
    )
    expect(filtered.data.total).toBe(2)
    expect(filtered.data.platforms.map((entry) => entry.platform)).toEqual(['gh'])

    const csv = await call('GET', '/stats/export?days=7&category=package')
    expect(csv.status).toBe(200)
    expect(csv.headers.get('content-type')).toContain('text/csv')
    expect(csv.headers.get('content-disposition')).toContain('attachment')
    const csvText = await csv.text()
    expect(csvText.split('\n')[0]).toBe('day,platform,ok,count')
    expect(csvText).toContain(`${today},npm,1,3`)
    expect(csvText).not.toContain(`${today},gh`)

    const denied = await call('DELETE', '/stats', { user: MEMBER })
    expect(denied.status).toBe(403)

    const cleared = await call('DELETE', '/stats')
    expect(cleared.status).toBe(200)
    expect(sqlite.prepare('SELECT COUNT(*) AS total FROM development_xget_stats').get()).toEqual({
      total: 0,
    })
    expect(
      sqlite.prepare("SELECT action FROM development_xget_audit WHERE action = 'stats.clear'").get(),
    ).toEqual({ action: 'stats.clear' })
  })

  it('streams an export past one page without dropping rows', async () => {
    const today = new Date().toISOString().slice(0, 10)
    const start = Date.parse(`${today}T00:00:00.000Z`)
    const rows = 1205
    const insert = sqlite.prepare(
      'INSERT INTO development_xget_stats (day, platform, ok, count) VALUES (?, ?, ?, ?)',
    )
    sqlite.exec('BEGIN')
    for (let index = 0; index < rows; index += 1) {
      insert.run(new Date(start - index * 86_400_000).toISOString().slice(0, 10), 'gh', 1, index + 1)
    }
    sqlite.exec('COMMIT')

    const response = await call('GET', '/stats/export?days=all')
    expect(response.status).toBe(200)
    const lines = (await response.text()).trimEnd().split('\n')
    expect(lines).toHaveLength(rows + 1)
    expect(lines[0]).toBe('day,platform,ok,count')
    const oldest = new Date(start - (rows - 1) * 86_400_000).toISOString().slice(0, 10)
    expect(lines[1]).toBe(`${oldest},gh,1,${rows}`)
    expect(lines.at(-1)).toBe(`${today},gh,1,1`)
  })
})
