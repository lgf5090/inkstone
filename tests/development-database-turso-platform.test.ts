// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import { CredentialVault } from '../src/worker/durable/credential-vault'
import { errorResponse } from '../src/worker/lib/errors'
import { DEVELOPMENT_DATABASE_SCHEMA_STATEMENTS } from '../src/worker/development/database/schema'
import { developmentDatabaseRoutes } from '../src/worker/routes/development-database'
import {
  createTursoDatabase,
  createTursoDatabaseToken,
  createTursoPlatformToken,
  deleteTursoDatabase,
  getTursoPlatformOverview,
  listTursoDatabases,
  listTursoPlatformTokens,
  revokeTursoPlatformToken,
} from '../src/worker/development/database/turso-platform'
import { makeD1 } from './doubles/d1-sqlite'
import { createLoginAttemptsTable } from './doubles/login-attempts'
import { testBindings, testDurableObjectNamespace } from './doubles/bindings'

const libsql = vi.hoisted(() => ({ createClient: vi.fn() }))
vi.mock('@libsql/client/web', () => ({ createClient: libsql.createClient }))

const USER_A = '0123456789abcdefghjkmnpqrs'
const USER_B = '0123456789abcdefghjkmnpqrt'
const PLATFORM_TOKEN = 'platform-token-secret'
const DATABASE_TOKEN = 'database-token-secret'

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

function database(name = 'main') {
  return {
    Name: name,
    DbId: `${name}-id`,
    Hostname: `${name}-acme.turso.io`,
    group: 'default',
    primaryRegion: 'aws-us-east-1',
    delete_protection: false,
    block_reads: false,
    block_writes: false,
    parent: null,
  }
}

function platformFetch(): ReturnType<typeof vi.fn> {
  return vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    const method = init?.method ?? 'GET'
    const body = init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {}
    if (url.pathname.endsWith('/databases') && method === 'GET') {
      return jsonResponse({ databases: [database()] })
    }
    if (url.pathname.endsWith('/databases') && method === 'POST') {
      return jsonResponse({ database: database(String(body.name)) })
    }
    if (url.pathname.endsWith('/databases/main') && method === 'DELETE') {
      return jsonResponse({ database: 'main' })
    }
    if (url.pathname.endsWith('/plans')) {
      return jsonResponse({ plans: [{ name: 'scaler', quotas: { databases: 10 } }] })
    }
    if (url.pathname.endsWith('/subscription')) {
      return jsonResponse({ subscription: { plan: 'scaler' } })
    }
    if (url.pathname.endsWith('/api-tokens') && method === 'GET') {
      return jsonResponse({ tokens: [{
        id: 'token-id',
        name: 'studio',
        organization: 'acme',
        scopes: ['read'],
        created_at: '2026-11-01',
        token: 'must-not-be-returned',
        jwt: 'must-not-be-returned-either',
      }] })
    }
    if (url.pathname.includes('/auth/api-tokens/') && method === 'POST') {
      return jsonResponse({ id: 'new-token-id', name: 'new-studio', token: 'new-platform-token-secret' })
    }
    if (url.pathname.endsWith('/api-tokens/token-id') && method === 'DELETE') {
      return jsonResponse({ token: 'token-id' })
    }
    if (url.pathname.endsWith('/auth/tokens') && method === 'POST') {
      return jsonResponse({ jwt: 'new-database-token-secret' })
    }
    return jsonResponse({ error: `Unexpected mocked Turso request: ${method} ${url.href}` }, 500)
  })
}

describe('Turso Platform API client', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('uses only the official host, bearer auth and manual redirects', async () => {
    const fetchMock = platformFetch()
    vi.stubGlobal('fetch', fetchMock)

    await listTursoDatabases({ organization: 'acme', token: PLATFORM_TOKEN })

    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.turso.tech/v1/organizations/acme/databases')
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${PLATFORM_TOKEN}`)
    expect(init.redirect).toBe('manual')
    expect(url).not.toContain(PLATFORM_TOKEN)
  })

  it('creates branches and PITR databases through the create-new-database contract', async () => {
    const fetchMock = platformFetch()
    vi.stubGlobal('fetch', fetchMock)

    const branch = await createTursoDatabase({
      organization: 'acme',
      token: PLATFORM_TOKEN,
      name: 'main-dev',
      group: 'default',
      sourceDatabaseName: 'main',
    })
    expect(branch.operation).toBe('branch')
    expect(branch.requiresNewDatabaseToken).toBe(true)
    expect(JSON.parse(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].body))).toEqual({
      name: 'main-dev',
      group: 'default',
      seed: { type: 'database', name: 'main' },
    })

    const restored = await createTursoDatabase({
      organization: 'acme',
      token: PLATFORM_TOKEN,
      name: 'main-restored',
      group: 'default',
      sourceDatabaseName: 'main',
      timestamp: '2026-11-20T10:00:00.000Z',
    })
    expect(restored.operation).toBe('pitr')
    expect(JSON.parse(String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[1].body))).toEqual({
      name: 'main-restored',
      group: 'default',
      seed: { type: 'database', name: 'main', timestamp: '2026-11-20T10:00:00.000Z' },
    })
    expect(fetchMock.mock.calls.every((call) => !String(call[0]).includes('main-restored?seed=main'))).toBe(true)
  })

  it('reports database quota, plan and retention without guessing an unknown limit', async () => {
    vi.stubGlobal('fetch', platformFetch())
    const overview = await getTursoPlatformOverview({ organization: 'acme', token: PLATFORM_TOKEN })
    expect(overview.quota).toEqual({ plan: 'scaler', used: 1, limit: 10, limitKnown: true })
    expect(overview.databases[0]).toMatchObject({ name: 'main', hostname: 'main-acme.turso.io', group: 'default' })
    expect(overview.retention.pitr).toContain('24 hours')
    expect(overview.retention.deletedDatabase).toContain('5 days')
    expect(overview.requiresNewDatabaseToken).toBe(true)
  })

  it('keeps database management available when a group token cannot read plan quotas', async () => {
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = new URL(input instanceof Request ? input.url : String(input))
      if (url.pathname.endsWith('/databases')) return jsonResponse({ databases: [database()] })
      if (url.pathname.endsWith('/subscription')) return jsonResponse({ error: 'org:read scope required' }, 403)
      throw new Error(`Unexpected request ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)

    const overview = await getTursoPlatformOverview({ organization: 'acme', token: PLATFORM_TOKEN })
    expect(overview.databases).toHaveLength(1)
    expect(overview.quota).toEqual({ plan: null, used: 1, limit: null, limitKnown: false })
    expect(overview.quotaWarning).toContain('org:read')
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('strips secrets from token metadata and supports create and revoke by official ids', async () => {
    const fetchMock = platformFetch()
    vi.stubGlobal('fetch', fetchMock)

    const listed = await listTursoPlatformTokens({ organization: 'acme', token: PLATFORM_TOKEN })
    expect(listed).toEqual([{
      id: 'token-id',
      name: 'studio',
      organization: 'acme',
      scopes: ['read'],
      createdAt: '2026-11-01',
    }])
    expect(JSON.stringify(listed)).not.toContain('must-not-be-returned')

    const created = await createTursoPlatformToken({
      organization: 'acme',
      token: PLATFORM_TOKEN,
      name: 'new-studio',
      scopes: ['read', 'db:create'],
    })
    expect(created.token).toBe('new-platform-token-secret')
    expect(created.tokenInfo.name).toBe('new-studio')
    const createUrl = new URL(String((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[0]))
    expect(createUrl.pathname).toBe('/v1/auth/api-tokens/new-studio')

    await revokeTursoPlatformToken({ organization: 'acme', token: PLATFORM_TOKEN, tokenId: 'token-id' })
    const revokeCall = fetchMock.mock.calls[2] as unknown as [string, RequestInit]
    expect(revokeCall[0]).toBe('https://api.turso.tech/v1/organizations/acme/api-tokens/token-id')
    expect(revokeCall[1].method).toBe('DELETE')
  })

  it('mints a database token and deletes only the named database', async () => {
    const fetchMock = platformFetch()
    vi.stubGlobal('fetch', fetchMock)
    expect(await createTursoDatabaseToken({
      organization: 'acme', token: PLATFORM_TOKEN, databaseName: 'main-dev', authorization: 'read-only',
    })).toEqual({ token: 'new-database-token-secret' })
    const tokenUrl = new URL(String((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[0]))
    expect(tokenUrl.pathname).toBe('/v1/organizations/acme/databases/main-dev/auth/tokens')
    expect(tokenUrl.searchParams.get('authorization')).toBe('read-only')

    await deleteTursoDatabase({ organization: 'acme', token: PLATFORM_TOKEN, databaseName: 'main' })
    expect((fetchMock.mock.calls[1] as unknown as [string, RequestInit])[0]).toBe(
      'https://api.turso.tech/v1/organizations/acme/databases/main',
    )
  })

  it('redacts credentials, rejects redirects and bounds upstream bodies', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({ error: `bad ${PLATFORM_TOKEN}` }, 403)))
    await expect(listTursoDatabases({ organization: 'acme', token: PLATFORM_TOKEN })).rejects.toMatchObject({
      status: 403,
      message: 'bad [redacted]',
    })

    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://evil.invalid' } })))
    await expect(listTursoDatabases({ organization: 'acme', token: PLATFORM_TOKEN })).rejects.toMatchObject({ status: 502 })

    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse('x'.repeat(1024 * 1024 + 1))))
    await expect(listTursoDatabases({ organization: 'acme', token: PLATFORM_TOKEN })).rejects.toMatchObject({ status: 413 })
  })
})

interface Envelope<T> {
  ok?: boolean
  data?: T
  error?: { code: string; message: string; details?: Record<string, unknown> }
}

const vaultStorage = new Map<string, unknown>()
let sqlite: DatabaseSync
let env: Env
let app: Hono<AppBindings>

function vaultState(): DurableObjectState {
  return {
    storage: {
      async get(key: string) { return vaultStorage.get(key) },
      async put(key: string, value: unknown) { vaultStorage.set(key, value) },
    },
    async blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> { return await fn() },
  } as unknown as DurableObjectState
}

function buildApp(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((error, c) => errorResponse(c, error))
  instance.use('*', async (c, next) => {
    const user = c.req.header('x-test-user')
    if (user) c.set('userId', user)
    await next()
  })
  instance.route('/api/development/database', developmentDatabaseRoutes)
  return instance
}

async function call(method: string, path: string, body?: unknown, user: string | null = USER_A): Promise<Response> {
  const headers: Record<string, string> = {}
  if (user) headers['x-test-user'] = user
  if (body !== undefined) headers['content-type'] = 'application/json'
  return await app.fetch(new Request(`http://localhost/api/development/database${path}`, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env)
}

async function bodyOf<T>(response: Response): Promise<Envelope<T>> {
  return JSON.parse(await response.text()) as Envelope<T>
}

async function createTursoConnection(): Promise<{ id: string }> {
  const response = await call('POST', '/connections', {
    name: 'Primary', type: 'turso', tursoUrl: 'libsql://main-acme.turso.io', secret: DATABASE_TOKEN,
  })
  expect(response.status).toBe(200)
  return (await bodyOf<{ id: string }>(response)).data!
}

beforeEach(() => {
  vaultStorage.clear()
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_DATABASE_SCHEMA_STATEMENTS) sqlite.exec(statement)
  createLoginAttemptsTable(sqlite)
  env = testBindings(makeD1(sqlite), {
    CREDENTIAL_VAULT: testDurableObjectNamespace((request) => new CredentialVault(vaultState()).fetch(request)),
  })
  app = buildApp()
  libsql.createClient.mockReset()
  libsql.createClient.mockReturnValue({
    execute: vi.fn(async () => ({ columns: [], rows: [], rowsAffected: 0 })),
    batch: vi.fn(async () => []),
    close: vi.fn(),
  })
})

afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
})

describe('Turso platform routes', () => {
  it('requires authentication, validates ad hoc credentials and enforces the platform budget', async () => {
    expect((await call('POST', '/turso/platform/databases', {}, null)).status).toBe(401)
    expect((await call('POST', '/turso/platform/databases', { organization: 'acme' }, USER_B)).status).toBe(400)

    sqlite.prepare(
      'INSERT INTO login_attempts (key, fails, last_fail_at, locked_until) VALUES (?, ?, ?, NULL)',
    ).run(`development-database-turso-platform:user:${USER_A}`, 10_000, Date.now())
    const fetchMock = platformFetch()
    vi.stubGlobal('fetch', fetchMock)
    const limited = await call('POST', '/turso/platform/databases', {
      organization: 'acme', platformToken: PLATFORM_TOKEN,
    })
    expect(limited.status).toBe(429)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('keeps the platform token in the vault, never returns it, and preserves tenant isolation', async () => {
    const connection = await createTursoConnection()
    const saved = await call('PUT', '/turso/platform/credentials', {
      connectionId: connection.id, organization: 'acme', platformToken: PLATFORM_TOKEN,
    })
    expect(saved.status).toBe(200)
    expect(await saved.text()).not.toContain(PLATFORM_TOKEN)
    expect(saved.headers.get('cache-control')).toContain('no-store')

    const row = sqlite.prepare(
      'SELECT secret_ciphertext FROM development_database_connections WHERE user_id = ? AND id = ?',
    ).get(USER_A, connection.id) as { secret_ciphertext: string }
    expect(row.secret_ciphertext).not.toContain(PLATFORM_TOKEN)
    expect(row.secret_ciphertext).not.toContain(DATABASE_TOKEN)

    const fetchMock = platformFetch()
    vi.stubGlobal('fetch', fetchMock)
    const overview = await call('POST', '/turso/platform/databases', { connectionId: connection.id })
    expect(overview.status).toBe(200)
    const overviewText = await overview.text()
    const overviewBody = JSON.parse(overviewText) as Envelope<{ quota: { used: number; limit: number } }>
    expect(overviewBody.data?.quota).toMatchObject({ used: 1, limit: 10 })
    expect(overviewText).not.toContain(PLATFORM_TOKEN)
    expect(fetchMock.mock.calls.every((call) => (
      (call[1] as RequestInit).headers as Record<string, string>
    ).Authorization === `Bearer ${PLATFORM_TOKEN}`)).toBe(true)

    expect((await call('POST', '/turso/platform/databases', { connectionId: connection.id }, USER_B)).status).toBe(404)
  })

  it('creates a new PITR database, requires confirmation for delete and mints a separate SQL token', async () => {
    const connection = await createTursoConnection()
    await call('PUT', '/turso/platform/credentials', {
      connectionId: connection.id, organization: 'acme', platformToken: PLATFORM_TOKEN,
    })
    const fetchMock = platformFetch()
    vi.stubGlobal('fetch', fetchMock)

    const created = await call('POST', '/turso/platform/databases/create', {
      connectionId: connection.id,
      name: 'main-restored',
      group: 'default',
      sourceDatabaseName: 'main',
      timestamp: '2026-11-20T10:00:00.000Z',
    })
    expect(created.status).toBe(200)
    expect((await bodyOf<{ operation: string; requiresNewDatabaseToken: boolean }>(created)).data).toMatchObject({
      operation: 'pitr', requiresNewDatabaseToken: true,
    })

    const unconfirmed = await call('POST', '/turso/platform/databases/delete', {
      connectionId: connection.id, name: 'main', confirmation: 'different',
    })
    expect(unconfirmed.status).toBe(400)
    const deleted = await call('POST', '/turso/platform/databases/delete', {
      connectionId: connection.id, name: 'main', confirmation: 'main',
    })
    expect(deleted.status).toBe(200)

    const token = await call('POST', '/turso/platform/databases/token', {
      connectionId: connection.id, databaseName: 'main-restored', authorization: 'read-only',
    })
    expect(token.status).toBe(200)
    expect(token.headers.get('cache-control')).toContain('no-store')
    expect((await bodyOf<{ token: string }>(token)).data?.token).toBe('new-database-token-secret')
  })

  it('returns token metadata only and stores a newly created platform token without displaying it again', async () => {
    const connection = await createTursoConnection()
    await call('PUT', '/turso/platform/credentials', {
      connectionId: connection.id, organization: 'acme', platformToken: PLATFORM_TOKEN,
    })
    const fetchMock = platformFetch()
    vi.stubGlobal('fetch', fetchMock)

    const listed = await call('POST', '/turso/platform/tokens', { connectionId: connection.id })
    expect(listed.status).toBe(200)
    expect(await listed.text()).not.toContain('must-not-be-returned')

    const created = await call('POST', '/turso/platform/tokens/create', {
      connectionId: connection.id, name: 'new-studio', scopes: ['read'],
    })
    expect(created.status).toBe(200)
    expect((await bodyOf<{ token: string }>(created)).data?.token).toBe('new-platform-token-secret')

    const revoked = await call('POST', '/turso/platform/tokens/revoke', {
      connectionId: connection.id, tokenId: 'token-id',
    })
    expect(revoked.status).toBe(200)
  })

  it('applies the existing read-only guard before deleting a Turso database', async () => {
    const connection = await createTursoConnection()
    await call('PUT', '/turso/platform/credentials', {
      connectionId: connection.id, organization: 'acme', platformToken: PLATFORM_TOKEN,
    })
    await call('PATCH', `/connections/${connection.id}/flags`, { readOnly: true })
    const fetchMock = platformFetch()
    vi.stubGlobal('fetch', fetchMock)

    const blocked = await call('POST', '/turso/platform/databases/delete', {
      connectionId: connection.id, name: 'main', confirmation: 'main',
    })
    expect(blocked.status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('requires the caller to confirm before a destructive platform action on production', async () => {
    const connection = await createTursoConnection()
    await call('PUT', '/turso/platform/credentials', {
      connectionId: connection.id, organization: 'acme', platformToken: PLATFORM_TOKEN,
    })
    await call('PATCH', `/connections/${connection.id}/flags`, { production: true })
    const fetchMock = platformFetch()
    vi.stubGlobal('fetch', fetchMock)

    const unconfirmed = await call('POST', '/turso/platform/databases/delete', {
      connectionId: connection.id, name: 'main', confirmation: 'main',
    })
    expect(unconfirmed.status).toBe(400)
    expect((await bodyOf(unconfirmed)).error?.code).toBe('database_production_confirm')
    expect(fetchMock).not.toHaveBeenCalled()

    const confirmed = await call('POST', '/turso/platform/databases/delete', {
      connectionId: connection.id, name: 'main', confirmation: 'main', confirmProduction: true,
    })
    expect(confirmed.status).toBe(200)
  })

  it('redacts the SQL token from libSQL failures even when the stored secret is a bundle', async () => {
    const connection = await createTursoConnection()
    await call('PUT', '/turso/platform/credentials', {
      connectionId: connection.id, organization: 'acme', platformToken: PLATFORM_TOKEN,
    })
    libsql.createClient.mockReturnValue({
      execute: vi.fn(async () => { throw new Error(`upstream rejected ${DATABASE_TOKEN}`) }),
      batch: vi.fn(async () => []),
      close: vi.fn(),
    })

    const response = await call('POST', '/connections/test', { type: 'turso', connectionId: connection.id })
    expect(response.status).toBe(400)
    const text = await response.text()
    expect(text).not.toContain(DATABASE_TOKEN)
    expect(text).toContain('[redacted]')
  })

  it('rotates the SQL token without discarding the saved platform credential', async () => {
    const connection = await createTursoConnection()
    await call('PUT', '/turso/platform/credentials', {
      connectionId: connection.id, organization: 'acme', platformToken: PLATFORM_TOKEN,
    })
    const rotated = await call('PATCH', `/turso/connections/${connection.id}/credentials`, {
      name: 'Rotated', tursoUrl: 'libsql://main-acme.turso.io', databaseToken: 'rotated-database-token',
    })
    expect(rotated.status).toBe(200)
    expect(await rotated.text()).not.toContain('rotated-database-token')

    const tested = await call('POST', '/connections/test', { type: 'turso', connectionId: connection.id })
    expect(tested.status).toBe(200)
    expect(libsql.createClient).toHaveBeenCalledWith(expect.objectContaining({ authToken: 'rotated-database-token' }))

    const fetchMock = platformFetch()
    vi.stubGlobal('fetch', fetchMock)
    expect((await call('POST', '/turso/platform/databases', { connectionId: connection.id })).status).toBe(200)
    expect((fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].headers).toMatchObject({
      Authorization: `Bearer ${PLATFORM_TOKEN}`,
    })
  })
})
