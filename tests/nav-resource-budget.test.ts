// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AssistantStore } from '../src/worker/assistant/store'
import { streamUpstream } from '../src/worker/assistant/upstream'
import { errorResponse } from '../src/worker/lib/errors'
import { ApiError } from '../src/worker/lib/errors'
import { clearUnlockFailures, reserveUnlockAttempt, verifyCategoryPassword } from '../src/worker/nav/access'
import { navAiRoutes } from '../src/worker/nav/ai'
import { NAV_SCHEMA_STATEMENTS } from '../src/worker/nav/schema'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { AppBindings } from '../src/worker/env'
import * as password from '../src/worker/lib/password'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

vi.mock('../src/worker/assistant/upstream', () => ({
  streamUpstream: vi.fn(async function* () {
    yield { type: 'text', delta: JSON.stringify({ description: 'A useful site', categoryId: null }) }
  }),
}))

let sqlite: DatabaseSync
let env: ReturnType<typeof testBindings>

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  env = testBindings(makeD1(sqlite))
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.clearAllMocks()
  sqlite.close()
})

async function attemptUnlock(user: string, ip: string, sharedSecret = false, category = 'category-a'): Promise<boolean> {
  await reserveUnlockAttempt(env.DB, user, category, ip, sharedSecret)
  return verifyCategoryPassword({ password_hash: 'unused', use_default_password: sharedSecret ? 1 : 0 }, 'wrong', 'wrong')
}

describe('navigation password attempt reservation', () => {
  it.each([false, true])('allows at most five verifications among 20 concurrent wrong passwords (shared=%s)', async (sharedSecret) => {
    sqlite.exec('CREATE TABLE login_attempts (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, last_fail_at INTEGER NOT NULL, locked_until INTEGER)')
    const verify = vi.spyOn(password, 'verifyPassword').mockResolvedValue(false)

    const results = await Promise.allSettled(Array.from({ length: 20 }, () => attemptUnlock('user-a', '192.0.2.1', sharedSecret)))

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(5)
    const rejected = results.filter((result) => result.status === 'rejected')
    expect(rejected).toHaveLength(15)
    for (const result of rejected) {
      expect(result.status === 'rejected' && result.reason).toMatchObject({ status: 429, code: 'too_many_attempts' })
    }
    expect(verify).toHaveBeenCalledTimes(sharedSecret ? 0 : 5)
  })

  it('does not let user A category failures lock user B', async () => {
    sqlite.exec('CREATE TABLE login_attempts (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, last_fail_at INTEGER NOT NULL, locked_until INTEGER)')
    for (let attempt = 0; attempt < 5; attempt++) await attemptUnlock('user-a', '192.0.2.1')
    await expect(attemptUnlock('user-a', '192.0.2.1')).rejects.toMatchObject({ status: 429 })

    await expect(reserveUnlockAttempt(env.DB, 'user-b', 'category-a', '192.0.2.1')).resolves.toBeUndefined()
  })

  it.each([
    { user: 'user-b', ip: '192.0.2.1', category: 'category-fresh' },
    { user: 'user-a', ip: '192.0.2.2', category: 'category-fresh' },
  ])('isolates the default-password caller budget for $user at $ip', async ({ user, ip, category }) => {
    sqlite.exec('CREATE TABLE login_attempts (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, last_fail_at INTEGER NOT NULL, locked_until INTEGER)')
    for (let index = 0; index < 6; index++) {
      await attemptUnlock('user-a', '192.0.2.1', true, `category-${index}`)
    }

    await expect(reserveUnlockAttempt(env.DB, user, category, ip, true)).resolves.toBeUndefined()
  })

  it('clears only the category counter after a successful unlock', async () => {
    sqlite.exec('CREATE TABLE login_attempts (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, last_fail_at INTEGER NOT NULL, locked_until INTEGER)')
    await reserveUnlockAttempt(env.DB, 'user-a', 'category-a', '192.0.2.9')
    await reserveUnlockAttempt(env.DB, 'user-a', 'category-b', '192.0.2.9')

    await clearUnlockFailures(env.DB, 'user-a', 'category-a')

    expect(sqlite.prepare('SELECT key, fails FROM login_attempts ORDER BY key').all()).toEqual([
      { key: 'nav-unlock-ip:192.0.2.9', fails: 2 },
      { key: 'nav-unlock:user-a:category-b', fails: 1 },
    ])
  })

  it('does not let many default-password users share a lockout bucket', async () => {
    sqlite.exec('CREATE TABLE login_attempts (key TEXT PRIMARY KEY, fails INTEGER NOT NULL DEFAULT 0, last_fail_at INTEGER NOT NULL, locked_until INTEGER)')
    const results = await Promise.allSettled(Array.from({ length: 40 }, (_, index) =>
      reserveUnlockAttempt(env.DB, `user-${index}`, `category-${index}`, `192.0.2.${index + 1}`, true),
    ))
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(40)
  })
})

describe('navigation AI daily request budget', () => {
  it('reserves one request and rejects the second call with conflict before streaming', async () => {
    for (const statement of [...SCHEMA_STATEMENTS, ...NAV_SCHEMA_STATEMENTS]) sqlite.exec(statement)
    const user = '0123456789abcdefghjkmnpqrs'
    const store = new AssistantStore(env.DB, user, env)
    const provider = await store.createProvider({ label: 'Example', protocol: 'openai', baseUrl: 'https://api.example.com', apiKey: '' })
    await store.createModel({ providerId: provider.id, model: 'example-model', label: 'Example one' })
    const settings = await store.getSettings()
    await store.saveSettings({ ...settings, limits: { ...settings.limits, maxRequestsPerDay: 1 } })
    vi.spyOn(AssistantStore.prototype, 'listProviders').mockResolvedValue([{ ...provider, hasKey: true }])
    vi.spyOn(AssistantStore.prototype, 'vendorAccess').mockResolvedValue({
      protocol: 'openai', baseUrl: 'https://api.example.com', apiKey: 'test-key',
    })

    const app = new Hono<AppBindings>()
    app.onError((error, context) => errorResponse(context, error))
    app.use('*', async (context, next) => {
      context.set('userId', user)
      await next()
    })
    app.route('/api/nav', navAiRoutes)
    const request = () => app.fetch(new Request('http://localhost/api/nav/ai/suggest', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ title: 'Example', url: 'https://example.com/' }),
    }), env)

    const first = await request()
    expect(first.status, await first.clone().text()).toBe(200)
    const second = await request()
    expect(second.status).toBe(409)
    expect(await second.json()).toMatchObject({ error: { code: 'conflict' } })
    expect(streamUpstream).toHaveBeenCalledTimes(1)
    expect((await store.todayUsage()).requests).toBe(1)
  })
})
