// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import type { AppBindings } from '../src/worker/env'
import { clearRateLimit } from '../src/worker/lib/rate-limit'
import { cloudflareRateLimit } from '../src/worker/routes/cloudflare/rate-limit'
import { makeCloudflareBed } from './cloudflare-fixtures'

const mocks = vi.hoisted(() => ({ userId: 'u'.repeat(26) }))

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', mocks.userId)
    await next()
  },
}))

beforeEach(() => clearRateLimit())
afterEach(() => clearRateLimit())

function buildApp(): Hono<AppBindings> {
  const app = new Hono<AppBindings>()
  app.use('*', async (c, next) => {
    const user = c.req.header('x-test-user')
    if (user) c.set('userId', user)
    await next()
  })
  app.use('/expensive/*', cloudflareRateLimit('expensive', 2))
  app.get('/expensive/hit', (c) => c.json({ ok: true }))
  app.get('/cheap/hit', (c) => c.json({ ok: true }))
  return app
}

describe('cloudflareRateLimit', () => {
  it('answers 429 with Retry-After once a reader spends the minute budget, without touching other routes', async () => {
    const app = buildApp()
    expect((await app.request('/expensive/hit', { headers: { 'x-test-user': 'user-a' } })).status).toBe(200)
    expect((await app.request('/expensive/hit', { headers: { 'x-test-user': 'user-a' } })).status).toBe(200)
    const blocked = await app.request('/expensive/hit', { headers: { 'x-test-user': 'user-a' } })
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThanOrEqual(1)
    expect(await blocked.json()).toMatchObject({ error: { code: 'too_many_attempts' } })

    expect((await app.request('/expensive/hit', { headers: { 'x-test-user': 'user-b' } })).status).toBe(200)
    expect((await app.request('/cheap/hit', { headers: { 'x-test-user': 'user-a' } })).status).toBe(200)
  })

  it('limits the account batch test endpoint per reader on the mounted router', async () => {
    const bed = await makeCloudflareBed()
    let last: Response | null = null
    for (let attempt = 0; attempt < 11; attempt += 1) {
      last = await bed.app.request('/api/cloudflare/accounts/test-batch', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      }, bed.env)
      if (attempt < 10) expect(last.status).not.toBe(429)
    }
    expect(last?.status).toBe(429)
    expect(last?.headers.get('retry-after')).toBeTruthy()
  })
})