// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { NAV_SCHEMA_STATEMENTS } from '../src/worker/nav/schema'
import { navDataRoutes, navSettingsRoutes } from '../src/worker/nav/routes'
import { navCollectionRoutes, navPublicCollectionRoutes } from '../src/worker/nav/collections'
import { navArchiveRoutes } from '../src/worker/nav/archive-routes'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'collection-user'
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
app.route('/api/nav/settings', navSettingsRoutes)
app.route('/api/nav', navDataRoutes)
app.route('/api/nav', navCollectionRoutes)
app.route('/api/nav', navArchiveRoutes)
app.route('/nav-collections', navPublicCollectionRoutes)

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of NAV_SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  sqlite.exec('CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, last_fail_at INTEGER NOT NULL, locked_until INTEGER)')
  env = testBindings(makeD1(sqlite))
})
afterEach(() => sqlite.close())

function manage(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(app.fetch(new Request(`http://localhost/api/nav${path}`, { method, headers: { 'x-test-user': USER, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), env))
}
function publicPage(path: string): Promise<Response> {
  return Promise.resolve(app.fetch(new Request(`http://localhost${path}`), env))
}

describe('public navigation collections', () => {
  it('keeps settings writes usable when sibling navigation routers are mounted', async () => {
    const saved = await manage('/settings/display', 'PUT', { navTitle: 'Mounted settings' })
    expect(saved.status).toBe(200)
    const settings = await manage('/settings')
    expect(settings.status).toBe(200)
    expect((await settings.json() as { display: { navTitle: string } }).display.navTitle).toBe('Mounted settings')
  })

  it('publishes an escaped read-only page and RSS feed only while enabled', async () => {
    const category = (await (await manage('/categories', 'POST', { name: 'Public', icon: 'folder' })).json() as { category: { id: string } }).category
    await manage('/links', 'POST', { title: '<script>alert(1)</script>', url: 'https://example.com/?a=1&b=2', description: 'A & B', categoryId: category.id })
    const created = await manage('/collections', 'POST', { slug: 'my-links', title: 'My <Links>', description: 'Read & share', categoryId: category.id, enabled: true })
    expect(created.status).toBe(201)

    const page = await publicPage('/nav-collections/my-links')
    expect(page.status).toBe(200)
    const html = await page.text()
    expect(html).toContain('My &lt;Links&gt;')
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;')
    expect(html).not.toContain('<script>')
    expect(html).toContain('https://example.com/?a=1&amp;b=2')

    const rss = await publicPage('/nav-collections/my-links/rss.xml')
    expect(rss.headers.get('content-type')).toContain('application/rss+xml')
    expect(await rss.text()).toContain('My &lt;Links&gt;')

    const collection = (await created.json() as { collection: { id: string } }).collection
    await manage(`/collections/${collection.id}`, 'PUT', { slug: 'my-links', title: 'My <Links>', description: 'Read & share', categoryId: category.id, enabled: false })
    expect((await publicPage('/nav-collections/my-links')).status).toBe(404)
  })

  it('refuses to publish a locked category without its unlock token', async () => {
    const category = (await (await manage('/categories', 'POST', { name: 'Locked', icon: 'lock', passwordMode: 'custom', password: '12345678' })).json() as { category: { id: string } }).category
    const body = { slug: 'locked-links', title: 'Locked', description: '', categoryId: category.id, enabled: true }
    expect((await manage('/collections', 'POST', body)).status).toBe(404)
    const unlock = await manage(`/categories/${category.id}/unlock`, 'POST', { password: '12345678' })
    const { token } = await unlock.json() as { token: string }
    expect((await manage('/collections', 'POST', body, { 'x-nav-unlocks': token })).status).toBe(201)
    expect((await publicPage('/nav-collections/locked-links')).status).toBe(404)
  })
})
