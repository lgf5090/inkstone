// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, afterEach, describe, expect, it } from 'vitest'
import type { AppBindings, Env } from '../src/worker/env'
import { DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS } from '../src/worker/development/api-tester/schema'
import { mockPublicRoutes } from '../src/worker/development/api-tester/mock'
import {
  createMockRoute,
  deleteMockRoute,
  ensureMockToken,
  listMockWorkspace,
  updateMockRoute,
} from '../src/worker/development/api-tester/mock-store'
import { createWorkspace, deleteWorkspace, ensureDefaultWorkspace } from '../src/worker/development/api-tester/store'
import { errorResponse } from '../src/worker/lib/errors'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'user-owner'
const OTHER = 'user-other'
const LOGIN_ATTEMPTS_SCHEMA = `CREATE TABLE IF NOT EXISTS login_attempts (
  key TEXT PRIMARY KEY,
  fails INTEGER NOT NULL DEFAULT 0,
  last_fail_at INTEGER NOT NULL,
  locked_until INTEGER
)`

let sqlite: DatabaseSync
let env: Env
const app = new Hono<AppBindings>()
app.route('/', mockPublicRoutes)
app.onError((err, c) => errorResponse(c, err))

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_APITESTER_SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite.exec(LOGIN_ATTEMPTS_SCHEMA)
  env = testBindings(makeD1(sqlite))
})

afterEach(() => {
  sqlite.close()
})

const baseInput = {
  workspaceId: '',
  name: 'Get user',
  method: 'GET' as const,
  path: '/users/:id',
  status: 201,
  delayMs: 0,
  headers: [{ key: 'X-User-Id', value: '{{id}}' }],
  body: '{"id":"{{mock:int}}","user":"{{params.id}}","q":"{{query.q}}","name":"{{mock:name}}"}',
  enabled: true,
}

async function setup() {
  const workspaces = await ensureDefaultWorkspace(env.DB, USER)
  const workspaceId = workspaces[0]!.id
  const { token } = await listMockWorkspace(env.DB, workspaceId)
  return { workspaceId, token }
}

function call(path: string, init?: RequestInit): Promise<Response> {
  return Promise.resolve(app.request(path, init ?? {}, env))
}

describe('mock store', () => {
  it('creates, lists, updates and deletes routes within a workspace', async () => {
    const { workspaceId } = await setup()
    const created = await createMockRoute(env.DB, { ...baseInput, workspaceId })
    expect(created).toHaveLength(1)
    expect(created[0]).toMatchObject({ name: 'Get user', method: 'GET', path: '/users/:id', enabled: true })

    const updated = await updateMockRoute(env.DB, workspaceId, created[0]!.id, { ...baseInput, workspaceId: undefined as never, name: 'Renamed', enabled: false })
    expect(updated[0]).toMatchObject({ name: 'Renamed', enabled: false })
    const removed = await deleteMockRoute(env.DB, workspaceId, created[0]!.id)
    expect(removed).toEqual([])
  })

  it('issues a stable token and cascades mock rows with the workspace', async () => {
    const { workspaceId, token } = await setup()
    expect(await ensureMockToken(env.DB, workspaceId)).toBe(token)
    await createMockRoute(env.DB, { ...baseInput, workspaceId })
    await createWorkspace(env.DB, USER, { name: 'Second' })
    const remaining = await deleteWorkspace(env.DB, USER, workspaceId)
    const rows = sqlite.prepare('SELECT COUNT(*) AS n FROM development_apitester_mocks WHERE workspace_id = ?').get(workspaceId) as { n: number }
    const tokens = sqlite.prepare('SELECT COUNT(*) AS n FROM development_apitester_mock_tokens WHERE workspace_id = ?').get(workspaceId) as { n: number }
    expect(rows.n).toBe(0)
    expect(tokens.n).toBe(0)
    expect(remaining).toHaveLength(1)
  })
})

describe('public mock routes', () => {
  it('serves method + path matches with status, headers and rendered templates', async () => {
    const { workspaceId, token } = await setup()
    await createMockRoute(env.DB, { ...baseInput, workspaceId })
    const response = await call(`/mock/${workspaceId}/${token}/users/42?q=hello`)
    expect(response.status).toBe(201)
    expect(response.headers.get('x-user-id')).toBe('42')
    expect(response.headers.get('access-control-allow-origin')).toBe('*')
    expect(response.headers.get('content-type')).toContain('application/json')
    const body = (await response.json()) as Record<string, string>
    expect(body.user).toBe('42')
    expect(body.q).toBe('hello')
    expect(body.id).toMatch(/^\d+$/)
    expect(body.name.length).toBeGreaterThan(0)
  })

  it('returns 404 for wrong tokens, methods, disabled routes and unknown paths', async () => {
    const { workspaceId, token } = await setup()
    await createMockRoute(env.DB, { ...baseInput, workspaceId })
    expect((await call(`/mock/${workspaceId}/wrong/users/42`)).status).toBe(404)
    expect((await call(`/mock/${workspaceId}/${token}/users/42`, { method: 'POST' })).status).toBe(404)
    expect((await call(`/mock/${workspaceId}/${token}/orders`)).status).toBe(404)

    const routes = await listMockRoutesByToken(workspaceId)
    await updateMockRoute(env.DB, workspaceId, routes[0]!.id, { ...baseInput, workspaceId: undefined as never, enabled: false })
    expect((await call(`/mock/${workspaceId}/${token}/users/42`)).status).toBe(404)
  })

  it('prefers an exact method over ANY and supports HEAD and CORS preflight', async () => {
    const { workspaceId, token } = await setup()
    await createMockRoute(env.DB, { ...baseInput, workspaceId, method: 'ANY', name: 'Any', body: 'any', path: '/items' })
    await createMockRoute(env.DB, { ...baseInput, workspaceId, method: 'GET', name: 'Get', body: 'get', path: '/items' })
    const get = await call(`/mock/${workspaceId}/${token}/items`)
    expect(await get.text()).toBe('get')
    const post = await call(`/mock/${workspaceId}/${token}/items`, { method: 'POST' })
    expect(await post.text()).toBe('any')
    const head = await call(`/mock/${workspaceId}/${token}/items`, { method: 'HEAD' })
    expect(head.status).toBe(201)
    expect(await head.text()).toBe('')
    const options = await call(`/mock/${workspaceId}/${token}/items`, { method: 'OPTIONS', headers: { 'access-control-request-method': 'POST' } })
    expect(options.status).toBe(204)
  })

  it('does not expose routes owned by another account', async () => {
    const { workspaceId, token } = await setup()
    const other = await ensureDefaultWorkspace(env.DB, OTHER)
    await createMockRoute(env.DB, { ...baseInput, workspaceId, path: '/users/:id' })
    expect(other[0]!.id).not.toBe(workspaceId)
    expect((await call(`/mock/${other[0]!.id}/${token}/users/1`)).status).toBe(404)
  })
})

async function listMockRoutesByToken(workspaceId: string) {
  return (await listMockWorkspace(env.DB, workspaceId)).routes
}