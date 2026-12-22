// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import type { Env } from '../src/worker/env'
import { loadRates, refreshRates } from '../src/worker/subscriptions/overview'
import { makeD1 } from './doubles/d1-sqlite'

const RATES_KEY = 'subscriptions:rates-v2'
const NOW = Date.parse('2026-12-23T04:00:00Z')

let sqlite: DatabaseSync
let env: Env

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = { DB: makeD1(sqlite) } as unknown as Env
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('loading exchange rates', () => {
  it('shares one feed request among concurrent readers', async () => {
    let calls = 0
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    vi.stubGlobal('fetch', async () => {
      calls++
      await gate
      return Response.json({ rates: { USD: 7 } })
    })
    const pending = Promise.all([loadRates(env, NOW), loadRates(env, NOW), loadRates(env, NOW)])
    release()
    const results = await pending
    expect(calls).toBe(1)
    expect(results.every((result) => result.source === 'feed' && result.table.USD === 1 / 7)).toBe(true)
  })

  it('reuses a valid cached table without calling the feed again', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls++
      return Response.json({ rates: { USD: 7 } })
    })
    const first = await loadRates(env, NOW)
    const second = await loadRates(env, NOW + 60_000)
    expect(calls).toBe(1)
    expect(first.source).toBe('feed')
    expect(second).toMatchObject({ source: 'feed', at: NOW })
  })

  it('caches a failed fetch for a while instead of hammering the feed', async () => {
    let calls = 0
    let failing = true
    vi.stubGlobal('fetch', async () => {
      calls++
      if (failing) throw new Error('feed down')
      return Response.json({ rates: { USD: 7 } })
    })
    const first = await loadRates(env, NOW)
    expect(first.source).toBe('approximate')
    const second = await loadRates(env, NOW + 60_000)
    expect(second.source).toBe('approximate')
    expect(calls).toBe(1)
    failing = false
    const third = await loadRates(env, NOW + 11 * 60_000)
    expect(third.source).toBe('feed')
    expect(calls).toBe(2)
  })

  it('treats a non-success response as a failure worth remembering', async () => {
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls++
      return new Response('nope', { status: 503 })
    })
    expect((await loadRates(env, NOW)).source).toBe('approximate')
    expect((await loadRates(env, NOW + 1_000)).source).toBe('approximate')
    expect(calls).toBe(1)
  })

  it('ignores a cached table whose shape is wrong and asks the feed again', async () => {
    sqlite.prepare('INSERT INTO app_meta (key, value) VALUES (?, ?)')
      .run(RATES_KEY, JSON.stringify({ at: NOW, rates: { USD: 'seven', CNY: 1 } }))
    let calls = 0
    vi.stubGlobal('fetch', async () => {
      calls++
      return Response.json({ rates: { USD: 7 } })
    })
    const result = await loadRates(env, NOW + 1_000)
    expect(calls).toBe(1)
    expect(result.source).toBe('feed')
    expect(result.table.USD).toBe(1 / 7)
  })

  it('lets an explicit refresh bypass a fresh failure cache', async () => {
    let calls = 0
    let failing = true
    vi.stubGlobal('fetch', async () => {
      calls++
      if (failing) throw new Error('feed down')
      return Response.json({ rates: { USD: 7 } })
    })
    expect((await loadRates(env, NOW)).source).toBe('approximate')
    failing = false
    const refreshed = await refreshRates(env, NOW + 1_000)
    expect(refreshed.source).toBe('feed')
    expect(calls).toBe(2)
  })
})