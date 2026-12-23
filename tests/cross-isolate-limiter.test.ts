// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { Env } from '../src/worker/env'
import { enforceCrossIsolateBudget, spendCrossIsolateBudget } from '../src/worker/lib/cross-isolate-limiter'
import { DurableObjectLimiter } from '../src/worker/durable/shared-limiter'
import { ApiError } from '../src/worker/lib/errors'
import { testBindings, testD1, testDurableObjectNamespace } from './doubles/bindings'

function fakeState(): DurableObjectState {
  const values = new Map<string, unknown>()
  return {
    storage: {
      async get(key: string) { return values.get(key) },
      async put(key: string, value: unknown) { values.set(key, value) },
      async transaction<T>(run: (tx: { get: <V>(key: string) => Promise<V | undefined>; put: (key: string, value: unknown) => Promise<void> }) => Promise<T>): Promise<T> {
        return await run({
          get: async <V>(key: string) => values.get(key) as V | undefined,
          put: async (key: string, value: unknown) => { values.set(key, value) },
        })
      },
    },
    async blockConcurrencyWhile<T>(run: () => Promise<T>): Promise<T> { return await run() },
  } as unknown as DurableObjectState
}

function limiterNamespace(counter: { calls: number; bodies: unknown[] }): DurableObjectNamespace {
  // One state for every shard: the limiter's storage buckets are keyed by the meter key, so
  // requests for the same key meet the same counter whatever shard name routes them here.
  const state = fakeState()
  return testDurableObjectNamespace(async (request) => {
    counter.calls += 1
    counter.bodies.push(await request.clone().json())
    const limiter = new DurableObjectLimiter(state, {} as Env)
    return await limiter.fetch(request)
  })
}

describe('cross-isolate limiter', () => {
  it('counts one key across isolates and refuses over the limit with a retry window', async () => {
    const counter = { calls: 0, bodies: [] as unknown[] }
    const env = testBindings(testD1(), { MUSIC_SHARE_LIMITER: limiterNamespace(counter) })

    await expect(enforceCrossIsolateBudget(env, 'music:test:u1', 2, 60_000)).resolves.toEqual({ allowed: true, retryAfter: 0 })
    await expect(enforceCrossIsolateBudget(env, 'music:test:u1', 2, 60_000)).resolves.toEqual({ allowed: true, retryAfter: 0 })
    const refused = await enforceCrossIsolateBudget(env, 'music:test:u1', 2, 60_000)
    expect(refused?.allowed).toBe(false)
    expect(refused?.retryAfter).toBeGreaterThan(0)
    // Another key is a different bucket.
    await expect(enforceCrossIsolateBudget(env, 'music:test:u2', 2, 60_000)).resolves.toEqual({ allowed: true, retryAfter: 0 })
    expect(counter.calls).toBe(4)
    expect(counter.bodies[0]).toEqual({ key: 'music:test:u1', limit: 2, windowMs: 60_000 })

    const error = await spendCrossIsolateBudget(env, 'music:test:u1', 2, 'Slow down').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(ApiError)
    expect(error).toMatchObject({ status: 429, code: 'too_many_attempts', message: 'Slow down' })
    expect((error as ApiError).details).toMatchObject({ retryAfter: refused?.retryAfter })
  })

  it('stores only hashed bucket keys and removes expired buckets on alarm', async () => {
    const values = new Map<string, unknown>()
    let alarmAt: number | null = null
    const state = {
      storage: {
        async get(key: string) { return values.get(key) },
        async put(key: string, value: unknown) { values.set(key, value) },
        async delete(keys: string[]) {
          for (const key of keys) values.delete(key)
        },
        async list(options?: { prefix?: string }) {
          const prefix = options?.prefix ?? ''
          return new Map([...values.entries()].filter(([key]) => key.startsWith(prefix)))
        },
        async getAlarm() { return alarmAt },
        async setAlarm(when: number) { alarmAt = when },
        async transaction<T>(run: (tx: { get: <V>(key: string) => Promise<V | undefined>; put: (key: string, value: unknown) => Promise<void> }) => Promise<T>): Promise<T> {
          return await run({
            get: async <V>(key: string) => values.get(key) as V | undefined,
            put: async (key: string, value: unknown) => { values.set(key, value) },
          })
        },
      },
      async blockConcurrencyWhile<T>(run: () => Promise<T>): Promise<T> { return await run() },
    } as unknown as DurableObjectState
    const limiter = new DurableObjectLimiter(state, {} as Env)
    const request = new Request('https://limiter.internal/meter', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key: 'ip:203.0.113.9', limit: 2, windowMs: 60_000 }),
    })

    expect((await limiter.fetch(request)).status).toBe(204)
    const keys = [...values.keys()]
    expect(keys).toHaveLength(1)
    expect(keys[0]).toMatch(/^bucket:[a-f0-9]{64}$/)
    expect(keys[0]).not.toContain('203.0.113.9')
    expect(alarmAt).not.toBeNull()

    values.set(keys[0], { count: 1, resetAt: Date.now() - 1_000 })
    values.set('bucket:malformed', { count: 'nope' })
    await limiter.alarm()

    expect(values.size).toBe(0)
    expect(alarmAt).not.toBeNull()
  })

  it('answers null without a binding or with a failing limiter so callers fall back to isolate budgets', async () => {
    const missing = testBindings(testD1())
    await expect(enforceCrossIsolateBudget(missing, 'music:test:u1', 2, 60_000)).resolves.toBeNull()
    await expect(spendCrossIsolateBudget(missing, 'music:test:u1', 2, 'Slow down')).resolves.toBeUndefined()

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const broken = testBindings(testD1(), {
        MUSIC_SHARE_LIMITER: testDurableObjectNamespace(async () => {
          throw new Error('limiter offline')
        }),
      })
      await expect(enforceCrossIsolateBudget(broken, 'music:test:u1', 2, 60_000)).resolves.toBeNull()
      await expect(spendCrossIsolateBudget(broken, 'music:test:u1', 2, 'Slow down')).resolves.toBeUndefined()
    } finally {
      warn.mockRestore()
    }
  })
})