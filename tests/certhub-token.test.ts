// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { developmentCerthubRoutes } from '../src/worker/routes/development-certhub'
import { CERTHUB_LIMITS } from '../src/shared/development/certhub/limits'
import { ApiError } from '../src/worker/lib/errors'
import type { AppBindings, Env } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

const USER = '01m6x7pbeg5pc4vfgqt1vtzd00'
let sqlite: DatabaseSync
let env: Env
let app: Hono<AppBindings>

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
  app = new Hono<AppBindings>()
  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json({ error: { code: error.code, message: error.message, details: error.details } }, error.status as 400)
    }
    return c.json({ error: { code: 'internal', message: String(error) } }, 500)
  })
  app.use('*', async (c, next) => {
    c.set('userId', USER)
    c.set('sessionId', 'session-1')
    c.set('user', {
      id: USER, username: 'localdemo', login: 'localdemo@example.com', name: 'Local Demo',
      avatarUrl: '', role: 'owner', createdAt: 1, settingsRaw: '',
    })
    await next()
  })
  app.route('/api/development/certhub', developmentCerthubRoutes)
})

afterEach(() => sqlite.close())

function request(path: string, method: string, body?: Record<string, unknown>) {
  return app.request(`/api/development/certhub${path}`, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined,
  }, env)
}

async function createToken(body: Record<string, unknown>) {
  const response = await request('/tokens', 'POST', body)
  expect(response.status).toBe(201)
  const payload = await response.json() as { data: { token: string; item: { id: string; expiresAt: number | null } } }
  return payload.data
}

describe('API token lifecycle', () => {
  it('creates a read-only 30-day token with the requested scopes and expiry', async () => {
    const before = Date.now()
    const created = await createToken({ name: 'ci-read', scopes: ['read'], expiresAt: before + 30 * 24 * 60 * 60 * 1000 })
    const row = sqlite.prepare('SELECT scopes, expires_at FROM development_certhub_api_tokens WHERE id = ?').get(created.item.id) as { scopes: string; expires_at: number }
    expect(row.scopes).toBe('read')
    expect(row.expires_at).toBe(before + 30 * 24 * 60 * 60 * 1000)
    expect(created.token.startsWith('crt_')).toBe(true)
  })

  it('rejects token creation with a past expiry', async () => {
    const response = await request('/tokens', 'POST', { name: 'past', expiresAt: Date.now() - 1000 })
    expect(response.status).toBe(400)
  })

  it('refuses to rotate a revoked token and keeps it revoked', async () => {
    const created = await createToken({ name: 'legacy', scopes: ['read', 'issue'] })
    expect((await request(`/tokens/${created.item.id}`, 'DELETE')).status).toBe(200)
    const response = await request(`/tokens/${created.item.id}/rotate`, 'POST')
    expect(response.status).toBe(409)
    const rows = sqlite.prepare('SELECT revoked_at FROM development_certhub_api_tokens').all() as Array<{ revoked_at: number | null }>
    expect(rows).toHaveLength(1)
    expect(rows[0]!.revoked_at).not.toBeNull()
  })

  it('defaults a rotated token with no expiry to ninety days and keeps the old one usable on failure', async () => {
    const created = await createToken({ name: 'keep', scopes: ['read'] })
    sqlite.exec(`CREATE TRIGGER block_token_insert BEFORE INSERT ON development_certhub_api_tokens
      WHEN NEW.name = 'keep' BEGIN SELECT RAISE(ABORT, 'blocked'); END`)
    const failed = await request(`/tokens/${created.item.id}/rotate`, 'POST')
    expect(failed.status).toBe(500)
    const oldRow = sqlite.prepare('SELECT revoked_at FROM development_certhub_api_tokens WHERE id = ?').get(created.item.id) as { revoked_at: number | null }
    expect(oldRow.revoked_at).toBeNull()
    sqlite.exec('DROP TRIGGER block_token_insert')
    const before = Date.now()
    const rotated = await request(`/tokens/${created.item.id}/rotate`, 'POST')
    expect(rotated.status).toBe(200)
    const body = await rotated.json() as { data: { item: { expiresAt: number | null } } }
    expect(body.data.item.expiresAt).toBeGreaterThanOrEqual(before + CERTHUB_LIMITS.tokenDefaultTtlMs - 1000)
    expect(body.data.item.expiresAt).toBeLessThanOrEqual(Date.now() + CERTHUB_LIMITS.tokenDefaultTtlMs)
  })

  it('patches name, scopes and expiry, and refuses edits to revoked tokens', async () => {
    const created = await createToken({ name: 'edit-me', scopes: ['read', 'issue'] })
    const expiresAt = Date.now() + 10 * 24 * 60 * 60 * 1000
    const patched = await request(`/tokens/${created.item.id}`, 'PATCH', { name: 'renamed', scopes: ['read'], expiresAt })
    expect(patched.status).toBe(200)
    const row = sqlite.prepare('SELECT name, scopes, expires_at FROM development_certhub_api_tokens WHERE id = ?').get(created.item.id) as { name: string; scopes: string; expires_at: number | null }
    expect(row).toEqual({ name: 'renamed', scopes: 'read', expires_at: expiresAt })
    await request(`/tokens/${created.item.id}`, 'DELETE')
    expect((await request(`/tokens/${created.item.id}`, 'PATCH', { name: 'again' })).status).toBe(409)
  })
})