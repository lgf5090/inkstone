// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NAV_SCHEMA_STATEMENTS } from '../src/worker/nav/schema'
import { navPublicApiRoutes, navTokenRoutes } from '../src/worker/nav/api-tokens'
import { navDataRoutes } from '../src/worker/nav/routes'
import { navCollectionRoutes } from '../src/worker/nav/collections'
import { navArchiveRoutes } from '../src/worker/nav/archive-routes'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { NAV_LIMITS } from '../src/shared/nav/model'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'token-user'
let sqlite: DatabaseSync
let env: Env
const app = new Hono<AppBindings>()
app.onError((error, context) => errorResponse(context, error))
app.use('*', async (c, next) => {
  const userId = c.req.header('x-test-user')
  if (userId) {
    c.set('userId', userId)
    c.set('user', { id: userId, username: userId, login: userId, name: userId, avatarUrl: '', role: 'member', createdAt: 0, settingsRaw: '{}' })
  }
  await next()
})
app.route('/api/nav', navDataRoutes)
app.route('/api/nav', navTokenRoutes)
app.route('/api/nav', navCollectionRoutes)
app.route('/api/nav', navArchiveRoutes)
app.route('/api/public/nav', navPublicApiRoutes)

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of NAV_SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  sqlite.exec('CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, last_fail_at INTEGER NOT NULL, locked_until INTEGER)')
  env = testBindings(makeD1(sqlite))
})
afterEach(() => sqlite.close())

function management(path: string, method = 'GET', body?: unknown): Promise<Response> {
  return Promise.resolve(app.fetch(new Request(`http://localhost/api/nav${path}`, { method, headers: { 'x-test-user': USER, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), env))
}
function publicApi(path: string, method = 'GET', body?: unknown, token?: string): Promise<Response> {
  return Promise.resolve(app.fetch(new Request(`http://localhost/api/public/nav${path}`, { method, headers: { authorization: `Bearer ${token ?? ''}`, 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) }), env))
}

describe('navigation REST API tokens', () => {
  it('scopes management middleware so sibling routers cannot nest tenant leases', () => {
    const broadMiddleware = [navTokenRoutes, navCollectionRoutes, navArchiveRoutes]
      .flatMap((router) => router.routes)
      .filter((route) => route.method === 'ALL' && route.path === '/*')
      .map((route) => ({ method: route.method, path: route.path }))
    expect(broadMiddleware).toEqual([])
  })

  it('issues a one-time token, stores only its hash and supports revocable link CRUD', async () => {
    const created = await management('/tokens', 'POST', { name: 'Automation', scope: 'read_write' })
    expect(created.status).toBe(201)
    const payload = await created.json() as { token: string; tokenInfo: { id: string; scope: string } }
    expect(payload.tokenInfo.scope).toBe('read_write')
    expect(payload.token).toHaveLength(43)
    const stored = sqlite.prepare('SELECT token_hash FROM nav_api_tokens').get() as { token_hash: string }
    expect(stored.token_hash).toHaveLength(64)
    expect(stored.token_hash).not.toBe(payload.token)

    const categoryResponse = await management('/categories', 'POST', { name: 'API category', icon: 'folder' })
    const category = (await categoryResponse.json() as { category: { id: string } }).category
    const create = await publicApi('/links', 'POST', { title: 'API link', url: 'https://api.example/', categoryId: category.id, tags: ['api'] }, payload.token)
    expect(create.status).toBe(201)
    const link = (await create.json() as { link: { id: string } }).link
    const list = await publicApi('/links?q=API', 'GET', undefined, payload.token)
    expect((await list.json() as { links: Array<{ id: string }> }).links[0]?.id).toBe(link.id)
    expect((await publicApi(`/links/${link.id}`, 'PATCH', { title: 'Renamed API link' }, payload.token)).status).toBe(200)
    expect((await publicApi(`/links/${link.id}`, 'DELETE', undefined, payload.token)).status).toBe(200)

    expect((await management(`/tokens/${payload.tokenInfo.id}`, 'DELETE')).status).toBe(200)
    expect((await publicApi('/links', 'GET', undefined, payload.token)).status).toBe(401)
  })

  it('throttles last_used_at writes to once a minute per token', async () => {
    const created = await management('/tokens', 'POST', { name: 'Throttled' })
    const { token, tokenInfo } = await created.json() as { token: string; tokenInfo: { id: string } }
    expect((await publicApi('/links', 'GET', undefined, token)).status).toBe(200)
    const first = sqlite.prepare('SELECT last_used_at FROM nav_api_tokens WHERE id = ?').get(tokenInfo.id) as { last_used_at: number | null }
    expect(first.last_used_at).not.toBeNull()
    expect((await publicApi('/links', 'GET', undefined, token)).status).toBe(200)
    const second = sqlite.prepare('SELECT last_used_at FROM nav_api_tokens WHERE id = ?').get(tokenInfo.id) as { last_used_at: number | null }
    expect(second.last_used_at).toBe(first.last_used_at)
    const stale = Date.now() - 120_000
    sqlite.prepare('UPDATE nav_api_tokens SET last_used_at = ? WHERE id = ?').run(stale, tokenInfo.id)
    expect((await publicApi('/links', 'GET', undefined, token)).status).toBe(200)
    const third = sqlite.prepare('SELECT last_used_at FROM nav_api_tokens WHERE id = ?').get(tokenInfo.id) as { last_used_at: number | null }
    expect(third.last_used_at!).toBeGreaterThan(stale)
  })

  it('rejects missing tokens and hides protected categories', async () => {
    expect((await publicApi('/links')).status).toBe(401)
    const created = await management('/tokens', 'POST', { name: 'Reader', scope: 'read_write' })
    const { token } = await created.json() as { token: string }
    const locked = await management('/categories', 'POST', { name: 'Locked', icon: 'lock', passwordMode: 'custom', password: '12345678' })
    const category = (await locked.json() as { category: { id: string } }).category
    const categories = await publicApi('/categories', 'GET', undefined, token)
    expect((await categories.json() as { categories: Array<{ id: string }> }).categories.map((item) => item.id)).toContain(category.id)
    expect((await publicApi('/links', 'POST', { title: 'Hidden', url: 'https://hidden.example/', categoryId: category.id }, token)).status).toBe(404)
  })

  it('enforces the bookmark quota through the public link API', async () => {
    const categoryResponse = await management('/categories', 'POST', { name: 'Full', icon: 'folder' })
    const category = (await categoryResponse.json() as { category: { id: string } }).category
    sqlite.prepare(`WITH RECURSIVE seq(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM seq WHERE n < ${NAV_LIMITS.importMaxLinks})
      INSERT INTO nav_links (id, user_id, title, url, icon, description, category_id, pinned, pinned_order, sort_order, created_at, updated_at)
      SELECT printf('quota-%021d', n), ?, 'Link ' || n, 'https://example.com/' || n, NULL, NULL, ?, 0, 0, n, 1, 1 FROM seq`).run(USER, category.id)
    const created = await management('/tokens', 'POST', { name: 'Writer', scope: 'read_write' })
    const { token } = await created.json() as { token: string }
    const response = await publicApi('/links', 'POST', { title: 'Overflow', url: 'https://overflow.example/', categoryId: category.id }, token)
    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ error: { code: 'nav_import_limit' } })
  })

  it('defaults tokens to read-only and rejects writes with 403', async () => {
    const categoryResponse = await management('/categories', 'POST', { name: 'Read only', icon: 'folder' })
    const category = (await categoryResponse.json() as { category: { id: string } }).category
    const created = await management('/tokens', 'POST', { name: 'Reader' })
    const { token, tokenInfo } = await created.json() as { token: string; tokenInfo: { scope: string; expiresAt: number | null } }
    expect(tokenInfo.scope).toBe('read')
    expect(tokenInfo.expiresAt).toBeNull()
    expect((await publicApi('/categories', 'GET', undefined, token)).status).toBe(200)
    const write = await publicApi('/links', 'POST', { title: 'Denied', url: 'https://denied.example/', categoryId: category.id }, token)
    expect(write.status).toBe(403)
    expect(await write.json()).toMatchObject({ error: { code: 'insufficient_scope' } })
  })

  it('rejects expired tokens with 401 and invalid expiry values with 400', async () => {
    expect((await management('/tokens', 'POST', { name: 'Bad scope', scope: 'admin' })).status).toBe(400)
    expect((await management('/tokens', 'POST', { name: 'Past', expiresAt: Date.now() - 1000 })).status).toBe(400)
    expect((await management('/tokens', 'POST', { name: 'Too far', expiresAt: Date.now() + 400 * 24 * 60 * 60 * 1000 })).status).toBe(400)
    const created = await management('/tokens', 'POST', { name: 'Expiring', expiresAt: Date.now() + 60_000 })
    const { token, tokenInfo } = await created.json() as { token: string; tokenInfo: { id: string; expiresAt: number | null } }
    expect(tokenInfo.expiresAt).not.toBeNull()
    expect((await publicApi('/links', 'GET', undefined, token)).status).toBe(200)
    sqlite.prepare('UPDATE nav_api_tokens SET expires_at = ? WHERE id = ?').run(Date.now() - 1, tokenInfo.id)
    const expired = await publicApi('/links', 'GET', undefined, token)
    expect(expired.status).toBe(401)
  })
})
