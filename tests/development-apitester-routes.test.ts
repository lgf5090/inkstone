// @vitest-environment node
// Behavioural coverage for `src/worker/routes/development-api-tester.ts` — the HTTP layer the
// api-tester state and history writes go through.
//
// The vault here is the real `CredentialVault` against a stubbed `DurableObjectState`, not a double
// that accepts anything: the limits that once refused a large workspace lived in the vault and in the
// shared crypto wrapper around it, so a permissive double would have let the same regression back in.
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS,
  DEVELOPMENT_APITESTER_WS_SESSION_SCHEMA_STATEMENTS,
} from '../src/worker/development/api-tester/schema'
import { CredentialVault } from '../src/worker/durable/credential-vault'
import { errorResponse } from '../src/worker/lib/errors'
import { defaultRequest } from '../src/shared/development/api-tester/state'
import { newApiTesterId } from '../src/shared/development/api-tester/ids'
import {
  API_TESTER_STATE_VERSION,
  HISTORY_BULK_RATE_LIMIT,
  HISTORY_ENTRY_MAX_BYTES,
  MAX_KV_VALUE_CHARS,
  MAX_NODES,
  STATE_GZIP_MAX_BYTES,
  STATE_READ_RATE_LIMIT,
  WORKSPACE_WRITE_RATE_LIMIT,
} from '../src/shared/development/api-tester/limits'
import type { ApiTesterStateData, Workspace } from '../src/shared/development/api-tester/types'
import type { AppBindings, Env } from '../src/worker/env'
import { developmentApiTesterRoutes } from '../src/worker/routes/development-api-tester'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testDurableObjectNamespace } from './doubles/bindings'

const USER = 'user-routes-a'
const OTHER_USER = 'user-routes-b'

const mocks = vi.hoisted(() => ({ userId: '' }))

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', mocks.userId)
    await next()
  },
}))

const vaultStorage = new Map<string, unknown>()

function vaultState(): DurableObjectState {
  return {
    storage: {
      async get(key: string) {
        return vaultStorage.get(key)
      },
      async put(key: string, value: unknown) {
        vaultStorage.set(key, value)
      },
    },
    async blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T> {
      return await fn()
    },
  } as unknown as DurableObjectState
}

let sqlite: DatabaseSync
let db: D1Database
let env: Env
let app: Hono<AppBindings>

function buildApp(): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((error, c) => errorResponse(c, error))
  instance.route('/api/development/api-tester', developmentApiTesterRoutes)
  return instance
}

async function call(method: string, path: string, body?: unknown): Promise<Response> {
  const headers: Record<string, string> = {}
  let payload: string | undefined
  if (body !== undefined) {
    headers['content-type'] = 'application/json'
    payload = JSON.stringify(body)
  }
  const pending: Promise<unknown>[] = []
  const executionCtx = {
    waitUntil: (promise: Promise<unknown>) => { pending.push(promise) },
    passThroughOnException: () => {},
    props: {},
  } as unknown as ExecutionContext
  const response = await app.fetch(
    new Request(`http://localhost/api/development/api-tester${path}`, { method, headers, body: payload }),
    env,
    executionCtx,
  )
  await Promise.allSettled(pending)
  return response
}

async function workspacesOf(): Promise<Workspace[]> {
  const response = await call('GET', '/workspaces')
  expect(response.status).toBe(200)
  return (await response.json()) as Workspace[]
}

/**
 * Base64 that gzip cannot shrink, so a size ceiling is reached by the payload rather than by how
 * repetitive the fixture happens to be. Each call needs its own `seed`: identical bodies across nodes
 * would let gzip's window collapse the whole state back to a few kilobytes.
 */
function incompressible(length: number, seed = 0x2f6e2b1): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
  let state = seed >>> 0
  let out = ''
  for (let index = 0; index < length; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    out += alphabet[(state >>> 26) % alphabet.length]
  }
  return out
}

function stateWith(nodeCount: number): ApiTesterStateData {
  const nodes = Array.from({ length: nodeCount }, (_, index) => ({
    id: newApiTesterId(),
    type: 'request' as const,
    kind: 'rest' as const,
    name: `Request ${index}`,
    parentId: null,
    order: index,
    tags: [],
    description: 'A saved request with a body and a script.',
    preScript: 'pm.environment.set("token", pm.response.json().access_token);',
    tests: 'pm.test("status is 200", function () { pm.response.to.have.status(200); });',
    updatedAt: 1_700_000_000_000,
    request: {
      ...defaultRequest(),
      method: 'POST' as const,
      url: `https://api.example.com/v1/resources/${index}?page=1&limit=50`,
      bodyType: 'json' as const,
      body: JSON.stringify({ name: `item ${index}`, values: [1, 2, 3, 4, 5], nested: { a: 'b', c: 'd' } }),
      headers: [
        { id: newApiTesterId(), key: 'Authorization', value: `Bearer token-${index}`, enabled: true },
        { id: newApiTesterId(), key: 'User-Agent', value: 'Inkstone/0.8', enabled: true },
      ],
      params: [
        { id: newApiTesterId(), key: 'page', value: '1', enabled: true },
        { id: newApiTesterId(), key: 'limit', value: '50', enabled: true },
      ],
    },
  }))
  return {
    version: 1,
    nodes,
    environments: [],
    globalVariables: [],
    collectionVariables: [],
    tags: [],
    cookies: [],
    settings: {
      followRedirects: true,
      autoPrettify: true,
      timeoutMs: 30_000,
      splitDirection: 'vertical',
      sidebarCollapsed: false,
    },
    activeEnvId: null,
  }
}

beforeEach(() => {
  vaultStorage.clear()
  mocks.userId = USER
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS) sqlite.exec(statement)
  for (const statement of DEVELOPMENT_APITESTER_WS_SESSION_SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite.exec(`CREATE TABLE login_attempts (
    key TEXT PRIMARY KEY,
    fails INTEGER NOT NULL DEFAULT 0,
    last_fail_at INTEGER NOT NULL,
    locked_until INTEGER
  )`)
  db = makeD1(sqlite)
  const vault = new CredentialVault(vaultState())
  env = testBindings(db, {
    CREDENTIAL_VAULT: testDurableObjectNamespace((request) => vault.fetch(request)),
  })
  app = buildApp()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
})

afterEach(() => {
  sqlite.close()
  vi.restoreAllMocks()
})

describe('PUT /state and GET /state', () => {
  it('creates the default workspace on first read', async () => {
    const workspaces = await workspacesOf()
    expect(workspaces).toHaveLength(1)
    expect(workspaces[0]?.id).toMatch(/^[0-9a-hjkmnp-tv-z]{26}$/)
  })

  it('round-trips a small workspace', async () => {
    const [workspace] = await workspacesOf()
    const data = stateWith(3)
    const saved = await call('PUT', '/state', { workspaceId: workspace!.id, rev: 0, data })
    expect(saved.status).toBe(200)
    expect(await saved.json()).toEqual({ rev: 1 })

    const read = await call('GET', `/state?workspaceId=${workspace!.id}`)
    expect(read.status).toBe(200)
    const payload = (await read.json()) as { data: ApiTesterStateData; rev: number }
    expect(payload.rev).toBe(1)
    expect(payload.data.nodes).toHaveLength(3)
    expect(payload.data.nodes[0]?.request?.url).toBe(data.nodes[0]?.request?.url)
  })

  it('round-trips a workspace whose ciphertext is wider than the shared 24 KiB guard', async () => {
    const [workspace] = await workspacesOf()
    const data = stateWith(400)
    const saved = await call('PUT', '/state', { workspaceId: workspace!.id, rev: 0, data })
    expect(saved.status).toBe(200)

    const row = sqlite
      .prepare('SELECT data FROM development_apitester_state WHERE user_id = ? AND workspace_id = ?')
      .get(USER, workspace!.id) as { data: string } | undefined
    // The regression: the shared encrypt guard refused anything past 24 KiB, so this assertion is the
    // one that fails if the scope-aware cap is removed again.
    expect(row!.data.length).toBeGreaterThan(24 * 1024)

    const read = await call('GET', `/state?workspaceId=${workspace!.id}`)
    expect(read.status).toBe(200)
    const payload = (await read.json()) as { data: ApiTesterStateData }
    expect(payload.data.nodes).toHaveLength(400)
    expect(payload.data.nodes[399]?.request?.body).toBe(data.nodes[399]?.request?.body)
  })

  it('refuses a second writer with a stale revision', async () => {
    const [workspace] = await workspacesOf()
    await call('PUT', '/state', { workspaceId: workspace!.id, rev: 0, data: stateWith(1) })
    const stale = await call('PUT', '/state', { workspaceId: workspace!.id, rev: 0, data: stateWith(2) })
    expect(stale.status).toBe(409)
    expect((await stale.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'apitester_state_conflict' },
    })
  })

  it('refuses to overwrite a state a newer client wrote', async () => {
    const [workspace] = await workspacesOf()
    const data = { ...stateWith(1), version: API_TESTER_STATE_VERSION + 1 }
    const saved = await call('PUT', '/state', { workspaceId: workspace!.id, rev: 0, data })
    expect(saved.status).toBe(409)
    expect((await saved.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'apitester_state_version_unsupported' },
    })
  })

  it('answers 404 for a workspace that belongs to another user', async () => {
    const [workspace] = await workspacesOf()
    mocks.userId = OTHER_USER
    const read = await call('GET', `/state?workspaceId=${workspace!.id}`)
    expect(read.status).toBe(404)
  })

  it('answers 400 when workspaceId is missing', async () => {
    const read = await call('GET', '/state')
    expect(read.status).toBe(400)
  })

  it('refuses a state that compresses past the documented ceiling', async () => {
    const [workspace] = await workspacesOf()
    const data = stateWith(400)
    // Repetitive bodies gzip away; the ceiling is only reachable with content gzip cannot shrink.
    data.nodes.forEach((node, index) => {
      node.request!.body = incompressible(MAX_KV_VALUE_CHARS, 0x2f6e2b1 + index)
    })
    const saved = await call('PUT', '/state', { workspaceId: workspace!.id, rev: 0, data })
    expect(saved.status).toBe(413)
    expect((await saved.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'apitester_state_too_large' },
    })
  })

  it('refuses a request body past the transport ceiling before it reaches the vault', async () => {
    const [workspace] = await workspacesOf()
    const data = stateWith(MAX_NODES)
    data.nodes.forEach((node, index) => {
      node.request!.body = incompressible(MAX_KV_VALUE_CHARS, 0x2f6e2b1 + index)
    })
    const saved = await call('PUT', '/state', { workspaceId: workspace!.id, rev: 0, data })
    expect(saved.status).toBe(413)
    expect((await saved.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'payload_too_large' },
    })
  })
})

describe('history routes', () => {
  it('round-trips an entry whose ciphertext is wider than the shared 24 KiB guard', async () => {
    const [workspace] = await workspacesOf()
    const entry = {
      id: newApiTesterId(),
      ts: 1_700_000_000_000,
      data: {
        url: 'https://api.example.com/v1/resources',
        body: incompressible(Math.floor(HISTORY_ENTRY_MAX_BYTES * 0.9)),
      },
    }
    const appended = await call('POST', '/history', { workspaceId: workspace!.id, entry })
    expect(appended.status).toBe(200)

    const row = sqlite
      .prepare('SELECT data FROM development_apitester_history WHERE user_id = ? AND id = ?')
      .get(USER, entry.id) as { data: string } | undefined
    expect(row!.data.length).toBeGreaterThan(24 * 1024)

    const read = await call('GET', `/history?workspaceId=${workspace!.id}`)
    expect(read.status).toBe(200)
    const history = (await read.json()) as Array<{ url: string; body: string }>
    expect(history).toHaveLength(1)
    expect(history[0]?.url).toBe(entry.data.url)
    expect(history[0]?.body).toBe(entry.data.body)
  })

  it('deletes one history entry without touching its sibling', async () => {
    const [workspace] = await workspacesOf()
    const firstId = newApiTesterId()
    const secondId = newApiTesterId()
    const first = { id: firstId, ts: 1, data: { id: firstId, url: 'https://a.example.com' } }
    const second = { id: secondId, ts: 2, data: { id: secondId, url: 'https://b.example.com' } }
    await call('POST', '/history', { workspaceId: workspace!.id, entry: first })
    await call('POST', '/history', { workspaceId: workspace!.id, entry: second })

    const removed = await call('DELETE', `/history/${first.id}?workspaceId=${workspace!.id}`)
    expect(removed.status).toBe(200)
    const remaining = (await (await call('GET', `/history?workspaceId=${workspace!.id}`)).json()) as Array<{ id: string }>
    expect(remaining.map((entry) => entry.id)).toEqual([second.id])
    expect((await call('DELETE', `/history/${first.id}?workspaceId=${workspace!.id}`)).status).toBe(404)
  })

  it('pins a history entry and caps pinned entries at twenty', async () => {
    const [workspace] = await workspacesOf()
    const entry = { id: newApiTesterId(), ts: 1, data: { id: '', url: 'https://a.example.com' } }
    entry.data.id = entry.id
    await call('POST', '/history', { workspaceId: workspace!.id, entry })

    const pinned = await call('PUT', `/history/${entry.id}/pin`, { workspaceId: workspace!.id, pinned: true })
    expect(pinned.status).toBe(200)
    const history = (await (await call('GET', `/history?workspaceId=${workspace!.id}`)).json()) as Array<{ id: string; pinned?: boolean }>
    expect(history.find((item) => item.id === entry.id)?.pinned).toBe(true)

    const extraIds = Array.from({ length: 20 }, () => newApiTesterId())
    for (const [index, id] of extraIds.entries()) {
      sqlite
        .prepare(
          'INSERT INTO development_apitester_history (id, user_id, workspace_id, data, ts, pinned) VALUES (?, ?, ?, ?, ?, 1)',
        )
        .run(id, USER, workspace!.id, 'cipher', 10 + index)
    }
    const other = { id: newApiTesterId(), ts: 2, data: { id: '', url: 'https://b.example.com' } }
    other.data.id = other.id
    await call('POST', '/history', { workspaceId: workspace!.id, entry: other })
    const rejected = await call('PUT', `/history/${other.id}/pin`, { workspaceId: workspace!.id, pinned: true })
    expect(rejected.status).toBe(400)
    expect((await rejected.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'apitester_history_pin_limit' },
    })

    const missing = await call('PUT', `/history/${newApiTesterId()}/pin`, { workspaceId: workspace!.id, pinned: true })
    expect(missing.status).toBe(404)
  })

  it('clears the history of one workspace only', async () => {
    const [first] = await workspacesOf()
    const created = await call('POST', '/workspaces', { name: 'Staging' })
    expect(created.status).toBe(200)
    const second = ((await created.json()) as { workspace: Workspace }).workspace
    const entry = { id: newApiTesterId(), ts: 1, data: { url: 'https://a.example.com' } }
    await call('POST', '/history', { workspaceId: first!.id, entry })
    await call('POST', '/history', { workspaceId: second.id, entry: { ...entry, id: newApiTesterId() } })

    expect((await call('DELETE', `/history?workspaceId=${first!.id}`)).status).toBe(200)
    const remaining = (await (await call('GET', `/history?workspaceId=${second.id}`)).json()) as unknown[]
    expect(remaining).toHaveLength(1)
  })
})

describe('mock routes', () => {
  const mockInput = (workspaceId: string) => ({
    workspaceId,
    name: 'Get user',
    method: 'GET' as const,
    path: '/users/:id',
    status: 200,
    delayMs: 0,
    headers: [{ key: 'X-Test', value: '1' }],
    body: '{"ok":true}',
    enabled: true,
  })

  it('creates, lists, updates and deletes mock routes', async () => {
    const [workspace] = await workspacesOf()
    const initial = await call('GET', `/mocks?workspaceId=${workspace!.id}`)
    expect(initial.status).toBe(200)
    const empty = (await initial.json()) as { token: string; routes: unknown[] }
    expect(empty.routes).toEqual([])
    expect(empty.token).toBeTruthy()

    const created = await call('POST', '/mocks', mockInput(workspace!.id))
    expect(created.status).toBe(200)
    const routes = (await created.json()) as Array<{ id: string; name: string; path: string }>
    expect(routes).toHaveLength(1)
    expect(routes[0]).toMatchObject({ name: 'Get user', path: '/users/:id' })

    const listed = (await (await call('GET', `/mocks?workspaceId=${workspace!.id}`)).json()) as { token: string; routes: unknown[] }
    expect(listed.token).toBe(empty.token)
    expect(listed.routes).toHaveLength(1)

    const update = {
      name: 'Renamed',
      method: 'GET' as const,
      path: '/users/:id',
      status: 200,
      delayMs: 0,
      headers: [{ key: 'X-Test', value: '1' }],
      body: '{"ok":true}',
      enabled: true,
    }
    const updated = await call('PUT', `/mocks/${routes[0]!.id}?workspaceId=${workspace!.id}`, update)
    expect(updated.status).toBe(200)
    expect(((await updated.json()) as Array<{ name: string }>)[0]?.name).toBe('Renamed')

    const removed = await call('DELETE', `/mocks/${routes[0]!.id}?workspaceId=${workspace!.id}`)
    expect(removed.status).toBe(200)
    expect(await removed.json()).toEqual([])
  })

  it('validates mock input and isolates workspaces by account', async () => {
    const [workspace] = await workspacesOf()
    const invalid = await call('POST', '/mocks', { ...mockInput(workspace!.id), path: 'users' })
    expect(invalid.status).toBe(400)

    mocks.userId = OTHER_USER
    expect((await call('GET', `/mocks?workspaceId=${workspace!.id}`)).status).toBe(404)
    expect((await call('POST', '/mocks', mockInput(workspace!.id))).status).toBe(404)
  })
})

describe('read route throttles', () => {
  /**
   * Locks a budget row the way a burst of calls would, so the route's own guard is what the request
   * meets. The limits themselves are not re-derived here — `fails` is irrelevant to a live lock and the
   * route only has to notice it.
   */
  function lockBudget(key: string, maxAttempts: number): void {
    const now = Date.now()
    sqlite
      .prepare('INSERT INTO login_attempts (key, fails, last_fail_at, locked_until) VALUES (?, ?, ?, ?)')
      .run(key, maxAttempts, now, now + 60_000)
  }

  it('throttles GET /state per user', async () => {
    const [workspace] = await workspacesOf()
    lockBudget(`apitester-state-read:${USER}`, STATE_READ_RATE_LIMIT.maxAttempts)

    const read = await call('GET', `/state?workspaceId=${workspace!.id}`)
    expect(read.status).toBe(429)
    expect((await read.json()) as { error: { code: string } }).toMatchObject({
      error: { code: 'too_many_attempts' },
    })
  })

  it('throttles GET /history per user', async () => {
    const [workspace] = await workspacesOf()
    lockBudget(`apitester-history-bulk:${USER}`, HISTORY_BULK_RATE_LIMIT.maxAttempts)

    const read = await call('GET', `/history?workspaceId=${workspace!.id}`)
    expect(read.status).toBe(429)
  })

  it('throttles DELETE /history through the same bulk budget', async () => {
    const [workspace] = await workspacesOf()
    lockBudget(`apitester-history-bulk:${USER}`, HISTORY_BULK_RATE_LIMIT.maxAttempts)

    const cleared = await call('DELETE', `/history?workspaceId=${workspace!.id}`)
    expect(cleared.status).toBe(429)
  })

  it('throttles POST /workspaces per user', async () => {
    await workspacesOf()
    lockBudget(`apitester-workspaces:${USER}`, WORKSPACE_WRITE_RATE_LIMIT.maxAttempts)

    const created = await call('POST', '/workspaces', { name: 'Burst' })
    expect(created.status).toBe(429)
  })

  it('throttles PUT /workspaces/:id through the same write budget', async () => {
    const [workspace] = await workspacesOf()
    lockBudget(`apitester-workspaces:${USER}`, WORKSPACE_WRITE_RATE_LIMIT.maxAttempts)

    const renamed = await call('PUT', `/workspaces/${workspace!.id}`, { name: 'Burst' })
    expect(renamed.status).toBe(429)
  })

  it('keeps the throttle per account', async () => {
    const [workspace] = await workspacesOf()
    lockBudget(`apitester-state-read:${USER}`, STATE_READ_RATE_LIMIT.maxAttempts)

    mocks.userId = OTHER_USER
    const read = await call('GET', `/state?workspaceId=${workspace!.id}`)
    expect(read.status).toBe(404)
  })
})

describe('workspace routes', () => {
  it('renames a workspace and refuses to delete the last one', async () => {
    const [workspace] = await workspacesOf()
    const renamed = await call('PUT', `/workspaces/${workspace!.id}`, { name: 'QA', color: 'red' })
    expect(renamed.status).toBe(200)
    expect(((await renamed.json()) as Workspace[])[0]).toMatchObject({ name: 'QA', color: 'red' })

    const refused = await call('DELETE', `/workspaces/${workspace!.id}`)
    expect(refused.status).toBe(400)
  })

  it('answers 404 for a workspace id this user does not own', async () => {
    const renamed = await call('PUT', '/workspaces/not-an-id', { name: 'QA' })
    expect(renamed.status).toBe(404)
  })
})
