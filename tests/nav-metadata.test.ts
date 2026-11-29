// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NAV_SCHEMA_STATEMENTS } from '../src/worker/nav/schema'
import { navMetadataRoutes, parseNavMetadata } from '../src/worker/nav/metadata'
import { errorResponse } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const fetchMock = vi.hoisted(() => vi.fn())
vi.mock('../src/worker/nav/safe-fetch', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/worker/nav/safe-fetch')>(),
  guardedFetch: fetchMock,
}))

let sqlite: DatabaseSync
let env: Env
const app = new Hono<AppBindings>()
app.onError((error, context) => errorResponse(context, error))
app.use('*', async (c, next) => {
  c.set('userId', 'user-1')
  c.set('user', { id: 'user-1', username: 'user-1', login: 'user-1', name: 'User', avatarUrl: '', role: 'member', createdAt: 0, settingsRaw: '{}' })
  await next()
})
app.route('/api/nav', navMetadataRoutes)

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of NAV_SCHEMA_STATEMENTS) sqlite.exec(statement)
  sqlite.exec('CREATE TABLE IF NOT EXISTS app_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  sqlite.exec('CREATE TABLE IF NOT EXISTS login_attempts (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, last_fail_at INTEGER NOT NULL, locked_until INTEGER)')
  env = testBindings(makeD1(sqlite))
  fetchMock.mockReset()
})

afterEach(() => sqlite.close())

describe('navigation metadata', () => {
  it('prefers Open Graph metadata and resolves the HTML icon', () => {
    const parsed = parseNavMetadata(`<html><head><title>Fallback</title><meta name="description" content="normal"><meta property="og:title" content="OG title"><meta property="og:description" content="OG description"><link rel="shortcut icon" href="/favicon.ico"></head></html>`, 'https://example.com/path')
    expect(parsed).toEqual({ title: 'OG title', description: 'OG description', icon: 'https://example.com/favicon.ico' })
  })

  it('fetches bounded HTML through the guarded transport', async () => {
    fetchMock.mockResolvedValue({
      error: null,
      response: new Response('<title>Example</title><meta name="description" content="A page">', { headers: { 'content-type': 'text/html; charset=utf-8' } }),
    })
    const response = await app.fetch(new Request('http://localhost/api/nav/metadata', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'https://example.com/' }) }), env)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ title: 'Example', description: 'A page', icon: null })
    expect(fetchMock).toHaveBeenCalledWith('https://example.com/', expect.objectContaining({ maxRedirects: 3 }))
  })

  it('rejects unsupported URL schemes before fetching', async () => {
    const response = await app.fetch(new Request('http://localhost/api/nav/metadata', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ url: 'javascript:alert(1)' }) }), env)
    expect(response.status).toBe(400)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
