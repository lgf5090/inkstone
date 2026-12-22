// @vitest-environment node
// The quota panel contract: unconfigured deployments still answer 200, seven Pacific days are always
// present, and the shared-unit and independent-search buckets match the gate's reservations.
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import type { ExecutionContext } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  YOUTUBE_QUOTA_COSTS,
  YOUTUBE_SEARCH_DAILY_LIMIT,
  type YouTubeQuotaData,
} from '../src/shared/youtube/model'
import type { AppBindings, Env } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { youtubeQuotaRoutes } from '../src/worker/youtube/routes-quota'
import { YOUTUBE_SCHEMA_STATEMENTS } from '../src/worker/youtube/schema'
import {
  YOUTUBE_QUOTA_SEARCH_BUDGET_ROW,
  YOUTUBE_QUOTA_UNITS_BUDGET_ROW,
  youtubeQuotaDate,
} from '../src/worker/youtube/upstream'
import { testBindings } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

const app = new Hono<AppBindings>()
app.onError((error, c) => errorResponse(c, error))
app.use('*', async (c, next) => {
  c.set('userId', 'u1')
  await next()
})
app.route('/api/youtube/quota', youtubeQuotaRoutes)

const ctx: ExecutionContext = {
  waitUntil() {},
  passThroughOnException() {},
  props: {},
}

let sqlite: DatabaseSync
let db: D1Database

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-05-11T06:30:00.000Z'))
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(YOUTUBE_SCHEMA_STATEMENTS.join(';'))
  db = makeD1(sqlite)
})

afterEach(() => {
  vi.useRealTimers()
})

function envWith(overrides: Partial<Env> = {}): Env {
  return testBindings(db, overrides)
}

async function get(env: Env): Promise<Response> {
  return await app.request('/api/youtube/quota', { method: 'GET' }, env, ctx)
}

async function read(response: Response): Promise<YouTubeQuotaData> {
  return await response.json() as YouTubeQuotaData
}

function quotaDate(offsetDays = 0): string {
  const base = Date.parse('2026-05-10T00:00:00.000Z')
  return new Date(base - offsetDays * 86_400_000).toISOString().slice(0, 10)
}

async function seedUsage(date: string, endpoint: string, units: number, count: number): Promise<void> {
  await db.prepare(
    'INSERT INTO youtube_quota_usage (date, endpoint, units, count) VALUES (?, ?, ?, ?)',
  )
    .bind(date, endpoint, units, count)
    .run()
}

describe('youtube quota route', () => {
  it('answers 200 with configured false and a zero-filled week when no key is set', async () => {
    const response = await get(envWith())
    expect(response.status).toBe(200)
    const body = await read(response)

    expect(body.configured).toBe(false)
    expect(body.limit).toBe(10_000)
    expect(body.today.date).toBe(quotaDate())
    expect(body.today.total).toBe(0)
    expect(body.today.remaining).toBe(10_000)
    expect(body.today.search).toEqual({ used: 0, remaining: YOUTUBE_SEARCH_DAILY_LIMIT, limit: YOUTUBE_SEARCH_DAILY_LIMIT })
    expect(body.today.breakdown).toEqual([])
    expect(body.quotaCosts).toEqual({ ...YOUTUBE_QUOTA_COSTS })
    expect(body.quotaCosts.search).toBe(100)

    expect(body.history).toHaveLength(7)
    expect(body.history.map((day) => day.date)).toEqual([
      quotaDate(6),
      quotaDate(5),
      quotaDate(4),
      quotaDate(3),
      quotaDate(2),
      quotaDate(1),
      quotaDate(0),
    ])
    expect(body.history.every((day) => day.units === 0 && day.count === 0)).toBe(true)
    expect(body.weekBreakdown).toEqual([])
  })

  it('aggregates search and shared endpoint units together and sums the Pacific week', async () => {
    await seedUsage(quotaDate(0), 'search', 100, 1)
    await seedUsage(quotaDate(0), 'videos', 3, 3)
    await seedUsage(quotaDate(1), 'search', 100, 1)
    await seedUsage(quotaDate(1), 'videos', 5, 5)
    await seedUsage(quotaDate(8), 'videos', 999, 9)
    await seedUsage(quotaDate(0), '__budget__', 777, 0)

    const response = await get(envWith({
      YOUTUBE_API_KEY: 'test-key',
      YOUTUBE_DAILY_QUOTA: '500',
    }))
    expect(response.status).toBe(200)
    const body = await read(response)

    expect(body.configured).toBe(true)
    expect(body.limit).toBe(500)
    expect(body.today.total).toBe(103)
    expect(body.today.remaining).toBe(397)
    expect(body.today.search).toEqual({ used: 1, remaining: 4, limit: 5 })
    expect(body.today.breakdown).toEqual([
      { endpoint: 'search', units: 100, count: 1, cost: 100 },
      { endpoint: 'videos', units: 3, count: 3, cost: 1 },
    ])

    expect(body.history).toHaveLength(7)
    expect(body.history[6]).toEqual({ date: quotaDate(0), units: 103, count: 4 })
    expect(body.history[5]).toEqual({ date: quotaDate(1), units: 105, count: 6 })
    expect(body.history[0]).toEqual({ date: quotaDate(6), units: 0, count: 0 })
    expect(body.history.reduce((sum, day) => sum + day.units, 0)).toBe(208)

    expect(body.weekBreakdown).toEqual([
      { endpoint: 'search', units: 200, count: 2, cost: 100 },
      { endpoint: 'videos', units: 8, count: 8, cost: 1 },
    ])
  })

  it('reports budget rows so in-flight reservations match the gate balance', async () => {
    await seedUsage(quotaDate(0), 'videos', 3, 3)
    await seedUsage(quotaDate(0), 'search', 100, 1)
    await seedUsage(quotaDate(0), YOUTUBE_QUOTA_UNITS_BUDGET_ROW, 10, 0)
    await seedUsage(quotaDate(0), YOUTUBE_QUOTA_SEARCH_BUDGET_ROW, 4, 0)

    const body = await read(await get(envWith({ YOUTUBE_DAILY_QUOTA: '500' })))
    expect(body.today.total).toBe(10)
    expect(body.today.remaining).toBe(490)
    expect(body.today.search).toEqual({ used: 4, remaining: 1, limit: 5 })
    expect(body.history[6]?.units).toBe(10)
  })

  it('derives the search ceiling from a smaller custom daily quota', async () => {
    const body = await read(await get(envWith({ YOUTUBE_DAILY_QUOTA: '2000' })))
    expect(body.limit).toBe(2000)
    expect(body.today.search).toEqual({ used: 0, remaining: 20, limit: 20 })
  })

  it.each([
    ['2026-01-01T07:59:59.999Z', '2025-12-31'],
    ['2026-01-01T08:00:00.000Z', '2026-01-01'],
    ['2026-03-08T07:59:59.999Z', '2026-03-07'],
    ['2026-03-08T08:00:00.000Z', '2026-03-08'],
    ['2026-11-01T06:59:59.999Z', '2026-10-31'],
    ['2026-11-01T07:00:00.000Z', '2026-11-01'],
  ])('files %s under Pacific quota date %s', (instant, expected) => {
    expect(youtubeQuotaDate(Date.parse(instant))).toBe(expected)
  })

  it('keeps configured false for a whitespace-only key', async () => {
    const response = await get(envWith({ YOUTUBE_API_KEY: '   ' }))
    expect(response.status).toBe(200)
    const body = await read(response)
    expect(body.configured).toBe(false)
  })
})
