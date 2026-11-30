// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NAV_SCHEMA_STATEMENTS } from '../src/worker/nav/schema'
import { navDataRoutes } from '../src/worker/nav/routes'
import { navArchiveRoutes } from '../src/worker/nav/archive-routes'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const fetchMock = vi.hoisted(() => vi.fn())
const readMock = vi.hoisted(() => vi.fn())
vi.mock('../src/worker/nav/safe-fetch', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/worker/nav/safe-fetch')>(),
  guardedFetch: fetchMock,
  readGuardedBytes: readMock,
}))

const USER = 'archive-user'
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
app.route('/api/nav', navArchiveRoutes)

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of NAV_SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  sqlite.exec('CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, last_fail_at INTEGER NOT NULL, locked_until INTEGER)')
  env = testBindings(makeD1(sqlite), { FILES: testR2Bucket() })
  fetchMock.mockReset().mockResolvedValue({ error: null, response: new Response('', { headers: { 'content-type': 'text/html' } }) })
  readMock.mockReset().mockResolvedValue(new TextEncoder().encode('<html><head><title>Saved title</title><script>evil()</script></head><body><article><h1>Heading</h1><p>Readable archive body with uniqueword.</p></article></body></html>'))
})
afterEach(() => sqlite.close())

function manage(path: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return Promise.resolve(app.fetch(new Request(`http://localhost/api/nav${path}`, { method, headers: { 'x-test-user': USER, 'content-type': 'application/json', ...headers }, body: body === undefined ? undefined : JSON.stringify(body) }), env))
}

describe('navigation page archives', () => {
  it('stores readable text, makes it searchable and persists highlights', async () => {
    const category = (await (await manage('/categories', 'POST', { name: 'Reading', icon: 'book' })).json() as { category: { id: string } }).category
    const link = (await (await manage('/links', 'POST', { title: 'Article', url: 'https://example.com/article', categoryId: category.id })).json() as { link: { id: string } }).link
    const captured = await manage('/archive', 'POST', { linkId: link.id })
    expect(captured.status).toBe(200)
    const archive = (await captured.json() as { archive: { title: string; text: string } }).archive
    expect(archive.title).toBe('Saved title')
    expect(archive.text).toContain('Readable archive body with uniqueword.')
    expect(archive.text).not.toContain('evil()')

    const search = await manage('/search?q=uniqueword')
    expect((await search.json() as { links: Array<{ id: string }> }).links[0]?.id).toBe(link.id)
    const highlight = await manage('/highlights', 'POST', { linkId: link.id, quote: 'Readable archive body', note: 'Important' })
    const saved = (await highlight.json() as { highlight: { id: string } }).highlight
    const reader = await manage(`/archive/${link.id}`)
    expect((await reader.json() as { archive: { highlights: Array<{ note: string }> } }).archive.highlights[0]?.note).toBe('Important')
    expect((await manage(`/highlights/${saved.id}`, 'DELETE')).status).toBe(200)
  })

  it('does not archive a link inside a locked category without its token', async () => {
    const category = (await (await manage('/categories', 'POST', { name: 'Locked', icon: 'lock', passwordMode: 'custom', password: '12345678' })).json() as { category: { id: string } }).category
    const headers = (await (await manage(`/categories/${category.id}/unlock`, 'POST', { password: '12345678' })).json() as { token: string })
    const link = (await (await manage('/links', 'POST', { title: 'Hidden', url: 'https://hidden.example/', categoryId: category.id }, { 'x-nav-unlocks': headers.token })).json() as { link: { id: string } }).link
    expect((await manage('/archive', 'POST', { linkId: link.id })).status).toBe(404)
  })
})
