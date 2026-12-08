// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEVELOPMENT_DATABASE_SCHEMA_STATEMENTS } from '../src/worker/development/database/schema'
import { CredentialVault } from '../src/worker/durable/credential-vault'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { developmentDatabaseRoutes } from '../src/worker/routes/development-database'
import type { DatabaseConnectionView } from '../src/shared/development/database/types'
import { makeD1 } from './doubles/d1-sqlite'
import { createLoginAttemptsTable } from './doubles/login-attempts'
import { testBindings, testDurableObjectNamespace } from './doubles/bindings'

const USER_A = '0123456789abcdefghjkmnpqrs'
const USER_B = '0123456789abcdefghjkmnpqrt'
const ACCOUNT_ID = 'acct-1'
const DATABASE_ID = 'db-1'
const TOKEN = 'd1-route-token-9876'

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

async function call(
  method: string,
  path: string,
  options: { user?: string | null; body?: unknown } = {},
): Promise<Response> {
  const headers: Record<string, string> = { ...(options.user === null ? {} : { 'x-test-user': options.user ?? USER_A }) }
  let body: string | undefined
  if (options.body !== undefined) {
    headers['content-type'] = 'application/json'
    body = JSON.stringify(options.body)
  }
  return await app.fetch(new Request(`http://localhost/api/development/database${path}`, { method, headers, body }), env)
}

async function bodyOf<T>(response: Response): Promise<Envelope<T>> {
  return JSON.parse(await response.text()) as Envelope<T>
}

function jsonResponse(body: unknown, status = 200): Response {
  return Response.json(body, { status })
}

async function createConnection(): Promise<DatabaseConnectionView> {
  const response = await call('POST', '/connections', {
    body: {
      name: 'Primary',
      type: 'd1',
      d1AccountId: ACCOUNT_ID,
      d1DatabaseId: DATABASE_ID,
      d1DatabaseName: 'main',
      secret: TOKEN,
    },
  })
  expect(response.status).toBe(200)
  return (await bodyOf<DatabaseConnectionView>(response)).data!
}

function seedAttempt(key: string): void {
  sqlite.prepare(
    'INSERT INTO login_attempts (key, fails, last_fail_at, locked_until) VALUES (?, ?, ?, ?)',
  ).run(key, 10_000, Date.now(), null)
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
})

afterEach(() => {
  sqlite.close()
  vi.unstubAllGlobals()
})

describe('D1 platform route security and contracts', () => {
  it('requires authentication and tenant ownership for the paginated database list', async () => {
    const unauthenticated = await call('POST', '/d1/database-page', {
      user: null,
      body: { accountId: ACCOUNT_ID, apiToken: TOKEN, page: 2, perPage: 20 },
    })
    expect(unauthenticated.status).toBe(401)

    const created = await createConnection()
    const fetchMock = vi.fn(async () => jsonResponse({
      success: true,
      result: [{ uuid: DATABASE_ID, name: 'main' }],
      result_info: { page: 2, per_page: 20, total_count: 21 },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const otherUser = await call('POST', '/d1/database-page', {
      user: USER_B,
      body: { connectionId: created.id },
    })
    expect(otherUser.status).toBe(404)
    expect(fetchMock).not.toHaveBeenCalled()

    const response = await call('POST', '/d1/database-page', {
      body: { connectionId: created.id, page: 2, perPage: 20, name: 'ma' },
    })
    expect(response.status).toBe(200)
    expect((await bodyOf(response)).data).toEqual({
      databases: [{ uuid: DATABASE_ID, name: 'main' }],
      pagination: { page: 2, perPage: 20, totalCount: 21, totalPages: 2 },
    })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/acct-1/d1/database?per_page=20&page=2&name=ma')
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
    expect(init.redirect).toBe('manual')
  })

  it('creates a database and requires explicit confirmation before deleting one', async () => {
    const created = await createConnection()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({ success: true, result: { uuid: 'db-new', name: 'new-db' } }))
      .mockResolvedValueOnce(jsonResponse({ success: true, result: {} }))
    vi.stubGlobal('fetch', fetchMock)

    const create = await call('POST', '/d1/databases/create', {
      body: { connectionId: created.id, name: 'new-db' },
    })
    expect(create.status).toBe(200)
    expect((await bodyOf(create)).data).toEqual({ uuid: 'db-new', name: 'new-db' })

    const unconfirmed = await call('POST', '/d1/databases/delete', {
      body: { connectionId: created.id, databaseId: 'db-new' },
    })
    expect(unconfirmed.status).toBe(400)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    const confirmed = await call('POST', '/d1/databases/delete', {
      body: { connectionId: created.id, databaseId: 'db-new', confirmDelete: true },
    })
    expect(confirmed.status).toBe(200)
    const [url, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/acct-1/d1/database/db-new')
    expect(init.method).toBe('DELETE')
  })

  it('requires destructive confirmation and honors read-only guards for Time Travel restore', async () => {
    const created = await createConnection()
    const fetchMock = vi.fn(async () => jsonResponse({
      success: true,
      result: { bookmark: 'restored-bookmark', previous_bookmark: 'undo-bookmark' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const unconfirmed = await call('POST', '/d1/time-travel/restore', {
      body: { connectionId: created.id, bookmark: 'target-bookmark' },
    })
    expect(unconfirmed.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()

    await call('PATCH', `/connections/${created.id}/flags`, { body: { readOnly: true } })
    const blocked = await call('POST', '/d1/time-travel/restore', {
      body: { connectionId: created.id, bookmark: 'target-bookmark', confirmDestructive: true },
    })
    expect(blocked.status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()

    await call('POST', `/connections/${created.id}/unlock`, { body: { minutes: 1 } })
    const restored = await call('POST', '/d1/time-travel/restore', {
      body: { connectionId: created.id, bookmark: 'target-bookmark', confirmDestructive: true },
    })
    expect(restored.status).toBe(200)
    expect((await bodyOf(restored)).data).toEqual({
      bookmark: 'restored-bookmark',
      previousBookmark: 'undo-bookmark',
    })
    const [url] = fetchMock.mock.calls[0] as unknown as [string]
    expect(url).toContain('/time_travel/restore?bookmark=target-bookmark')
  })

  it('returns an explicit unsupported reason for alpha Time Travel without calling the bookmark endpoint', async () => {
    const created = await createConnection()
    const fetchMock = vi.fn(async () => jsonResponse({
      success: true,
      result: { uuid: DATABASE_ID, version: 'alpha' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const response = await call('POST', '/d1/time-travel', { body: { connectionId: created.id } })
    expect(response.status).toBe(200)
    const data = (await bodyOf<{ supported: boolean; reason?: string; retention: unknown }>(response)).data!
    expect(data.supported).toBe(false)
    expect(data.reason).toMatch(/alpha|production/i)
    expect(data.retention).toEqual({ freeDays: 7, paidDays: 30 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('allows an authenticated ad hoc create without persisting the token', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({
      success: true,
      result: { uuid: 'db-new', name: 'new-db' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const response = await call('POST', '/d1/databases/create', {
      body: { accountId: ACCOUNT_ID, apiToken: 'adhoc-token', name: 'new-db' },
    })
    expect(response.status).toBe(200)
    expect((await bodyOf(response)).data).toEqual({ uuid: 'db-new', name: 'new-db' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe('https://api.cloudflare.com/client/v4/accounts/acct-1/d1/database')
    expect((init.headers as Record<string, string>).Authorization).toBe('Bearer adhoc-token')
    expect(await sqlite.prepare('SELECT COUNT(*) AS count FROM development_database_connections').get()).toEqual({ count: 0 })
  })

  it('rejects an unconfirmed native import before opening the credential or calling Cloudflare', async () => {
    const created = await createConnection()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const response = await call('POST', '/d1/import', {
      body: { connectionId: created.id, sql: 'DELETE FROM items' },
    })
    expect(response.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('redacts the saved token from upstream platform errors', async () => {
    const created = await createConnection()
    vi.stubGlobal('fetch', vi.fn(async () => jsonResponse({
      success: false,
      errors: [{ message: `Credential ${TOKEN} was rejected` }],
    }, 403)))

    const response = await call('POST', '/d1/time-travel', { body: { connectionId: created.id } })
    expect(response.status).toBe(403)
    const text = await response.text()
    expect(text).not.toContain(TOKEN)
    expect(text).toContain('[redacted]')
  })

  it('reports invalid upstream JSON instead of a generic rejection', async () => {
    const created = await createConnection()
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not-json', { status: 200 })))

    const response = await call('POST', '/query', { body: { connectionId: created.id, sql: 'select 1' } })
    expect(response.status).toBe(502)
    const failure = (await bodyOf(response)).error
    expect(failure?.message).toBe('The query failed')
    expect(JSON.stringify(failure?.details)).toMatch(/invalid JSON/i)
  })

  it('passes export bookmarks and import SQL through authenticated transfer routes', async () => {
    const created = await createConnection()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        result: { status: 'pending', at_bookmark: 'export-job', messages: [] },
      }))
      .mockResolvedValueOnce(jsonResponse({
        success: true,
        result: {
          status: 'complete',
          messages: [],
          result: { final_bookmark: 'after-import', num_queries: 1 },
        },
      }))
    vi.stubGlobal('fetch', fetchMock)

    const exported = await call('POST', '/d1/export', {
      body: { connectionId: created.id, currentBookmark: 'export-job' },
    })
    expect(exported.status).toBe(200)
    expect((await bodyOf(exported)).data).toMatchObject({ status: 'pending', currentBookmark: 'export-job' })

    const imported = await call('POST', '/d1/import', {
      body: { connectionId: created.id, sql: 'CREATE TABLE t (id INTEGER);', confirmImport: true },
    })
    expect(imported.status).toBe(200)
    expect((await bodyOf(imported)).data).toMatchObject({ status: 'complete', finalBookmark: 'after-import' })
    const [, init] = fetchMock.mock.calls[1] as unknown as [string, RequestInit]
    expect((init.headers as Record<string, string>).Authorization).toBe(`Bearer ${TOKEN}`)
    expect(JSON.parse(String(init.body))).toMatchObject({ action: 'init' })
    expect(String(init.body)).not.toContain('CREATE TABLE t')
  })

  it.each([
    ['d1-platform', '/d1/database-page', { connectionId: '0123456789abcdefghjkmnpqrs' }],
    ['d1-platform', '/d1/databases/create', { connectionId: '0123456789abcdefghjkmnpqrs', name: 'new-db' }],
    ['d1-platform', '/d1/databases/delete', { connectionId: '0123456789abcdefghjkmnpqrs', databaseId: DATABASE_ID, confirmDelete: true }],
    ['d1-platform', '/d1/time-travel', { connectionId: '0123456789abcdefghjkmnpqrs' }],
    ['d1-platform', '/d1/time-travel/restore', { connectionId: '0123456789abcdefghjkmnpqrs', bookmark: 'bookmark', confirmDestructive: true }],
    ['d1-transfer', '/d1/export', { connectionId: '0123456789abcdefghjkmnpqrs' }],
    ['d1-transfer', '/d1/import', { connectionId: '0123456789abcdefghjkmnpqrs', sql: 'SELECT 1', confirmImport: true }],
    ['d1-transfer', '/d1/import/poll', { connectionId: '0123456789abcdefghjkmnpqrs', currentBookmark: 'job' }],
  ])('enforces the %s budget before upstream work for %s', async (kind, path, body) => {
    seedAttempt(`development-database-${kind}:user:${USER_A}`)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const response = await call('POST', path, { body })
    expect(response.status).toBe(429)
    expect((await bodyOf(response)).error?.code).toBe('too_many_attempts')
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
