// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Env } from '../src/worker/env'
import { GithubLimiter } from '../src/worker/durable/github-limiter'
import { createGithubBudget } from '../src/worker/development/github/rate-limit'
import { testDurableObjectNamespace } from './doubles/bindings'
import { testGithubLimiter } from './doubles/github-limiter'

function envWith(namespace: DurableObjectNamespace): Env {
  return { GITHUB_LIMITER: namespace } as Env
}

afterEach(() => vi.restoreAllMocks())

describe('GitHub cross-isolate budget', () => {
  it('counts per caller across the shared object and reports the retry delay', async () => {
    const budget = createGithubBudget(2, 'contract', 'Too many requests.')
    const env = envWith(testGithubLimiter())
    await budget.spend(env, 'caller-a')
    await budget.spend(env, 'caller-a')
    await expect(budget.spend(env, 'caller-a')).rejects.toMatchObject({
      status: 429,
      code: 'too_many_attempts',
      details: { retryAfterSeconds: expect.any(Number) },
    })
    await budget.spend(env, 'caller-b')
  })

  it('keeps separate budgets for separate resource names', async () => {
    const env = envWith(testGithubLimiter())
    const search = createGithubBudget(1, 'search-contract', 'search')
    const write = createGithubBudget(1, 'write-contract', 'write')
    await search.spend(env, 'caller-c')
    await expect(search.spend(env, 'caller-c')).rejects.toMatchObject({ status: 429 })
    await write.spend(env, 'caller-c')
  })

  it('falls back to the isolate budget when no object is bound', async () => {
    const budget = createGithubBudget(2, 'fallback-contract', 'Too many requests.')
    const env = {} as Env
    await budget.spend(env, 'isolate-only-a')
    await budget.spend(env, 'isolate-only-a')
    await expect(budget.spend(env, 'isolate-only-a')).rejects.toMatchObject({ status: 429 })
  })

  it('fails closed when a bound object answers unexpectedly', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const broken = testDurableObjectNamespace(() => new Response('nope', { status: 500 }))
    const budget = createGithubBudget(2, 'broken-contract', 'Too many requests.')
    const env = envWith(broken)
    await expect(budget.spend(env, 'isolate-only-b')).rejects.toMatchObject({ status: 503, code: 'storage_unavailable' })
  })

  it('stores each key independently without rewriting a shared bucket map', async () => {
    const values = new Map<string, unknown>()
    const state = {
      storage: {
        transaction: async <T>(work: (tx: { get: <V>(key: string) => Promise<V | undefined>; put: (key: string, value: unknown) => Promise<void> }) => Promise<T>) => work({
          get: async <V>(key: string) => values.get(key) as V | undefined,
          put: async (key: string, value: unknown) => { values.set(key, value) },
        }),
      },
    } as unknown as DurableObjectState
    const limiter = new GithubLimiter(state, {} as Env)
    const spend = (key: string) => limiter.fetch(new Request('https://github-limit.internal/meter', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ key, limit: 2, windowMs: 60_000 }),
    }))
    expect((await spend('search:user-a')).status).toBe(204)
    expect((await spend('search:user-a')).status).toBe(204)
    expect((await spend('search:user-a')).status).toBe(429)
    expect((await spend('search:user-b')).status).toBe(204)
    expect(values.size).toBe(2)
  })
})
