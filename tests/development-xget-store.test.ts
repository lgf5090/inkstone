// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  DEVELOPMENT_XGET_CACHE_CATEGORY_SCHEMA_STATEMENTS,
  DEVELOPMENT_XGET_CACHE_SCHEMA_STATEMENTS,
  DEVELOPMENT_XGET_SCHEMA_STATEMENTS,
} from '../src/worker/development/xget/schema'
import {
  invalidateXgetSettingsCache,
  readXgetOverrides,
  readXgetSettingsRow,
  writeXgetOverrides,
  writeXgetTokenHash,
} from '../src/worker/development/xget/settings'
import {
  readStatsSummary,
  recordCacheStat,
  recordProxyStat,
  flushXgetStats,
} from '../src/worker/development/xget/stats'
import { makeD1 } from './doubles/d1-sqlite'

const DAY_MS = 86_400_000

function makeStore(): D1Database {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_XGET_SCHEMA_STATEMENTS) sqlite.exec(statement)
  for (const statement of DEVELOPMENT_XGET_CACHE_SCHEMA_STATEMENTS) sqlite.exec(statement)
  for (const statement of DEVELOPMENT_XGET_CACHE_CATEGORY_SCHEMA_STATEMENTS) sqlite.exec(statement)
  return makeD1(sqlite)
}

function utcDay(timestamp = Date.now()): string {
  return new Date(timestamp).toISOString().slice(0, 10)
}

function freezeClock(): void {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-28T12:00:00.000Z'))
}

async function insertStat(
  db: D1Database,
  day: string,
  platform: string,
  ok: number,
  count: number,
): Promise<void> {
  await db
    .prepare('INSERT INTO development_xget_stats (day, platform, ok, count) VALUES (?1, ?2, ?3, ?4)')
    .bind(day, platform, ok, count)
    .run()
}

async function seedStats(db: D1Database): Promise<{ twoDaysAgo: string; tenDaysAgo: string }> {
  await recordProxyStat(db, 'gh', 200)
  await recordProxyStat(db, 'gh', 302)
  await recordProxyStat(db, 'npm', 404)
  await recordProxyStat(db, null, 500)
  const twoDaysAgo = utcDay(Date.now() - 2 * DAY_MS)
  const tenDaysAgo = utcDay(Date.now() - 10 * DAY_MS)
  await insertStat(db, twoDaysAgo, 'gh', 1, 1)
  await insertStat(db, twoDaysAgo, 'cr-docker', 1, 4)
  await insertStat(db, twoDaysAgo, 'mystery', 1, 5)
  await insertStat(db, twoDaysAgo, 'npm', 0, 2)
  await insertStat(db, tenDaysAgo, 'gh', 1, 4)
  return { twoDaysAgo, tenDaysAgo }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('the xget settings store', () => {
  it('reads empty defaults when no row exists', async () => {
    const db = makeStore()
    expect(await readXgetSettingsRow(db)).toEqual({ overrides: {}, tokenHash: '', updatedAt: 0 })
    expect(await readXgetOverrides(db)).toEqual({})
  })

  it('round-trips overrides in a single row and records the write time', async () => {
    const db = makeStore()
    const overrides = {
      TIMEOUT_SECONDS: 45,
      RETRY_DELAY_MS: 0,
      SECURITY: {
        ALLOWED_METHODS: ['GET', 'POST'],
        ALLOWED_ORIGINS: ["https://example.com/'; DROP TABLE development_xget_settings; --"],
      },
    }
    await writeXgetOverrides(db, overrides, 111)
    expect(await readXgetOverrides(db)).toEqual(overrides)
    const row = await db
      .prepare('SELECT updated_at FROM development_xget_settings WHERE id = 1')
      .first<{ updated_at: number }>()
    expect(row?.updated_at).toBe(111)
    const count = await db
      .prepare('SELECT COUNT(*) AS count FROM development_xget_settings')
      .first<{ count: number }>()
    expect(count?.count).toBe(1)
  })

  it('preserves the untouched column and the single row on upserts', async () => {
    const db = makeStore()
    const hash = 'a'.repeat(64)
    await writeXgetTokenHash(db, hash, 100)
    await writeXgetOverrides(db, { TIMEOUT_SECONDS: 5 }, 200)
    expect(await readXgetSettingsRow(db)).toEqual({
      overrides: { TIMEOUT_SECONDS: 5 },
      tokenHash: hash,
      updatedAt: 200,
    })
    await writeXgetTokenHash(db, '', 300)
    expect(await readXgetSettingsRow(db)).toEqual({
      overrides: { TIMEOUT_SECONDS: 5 },
      tokenHash: '',
      updatedAt: 300,
    })
    const row = await db
      .prepare('SELECT updated_at FROM development_xget_settings WHERE id = 1')
      .first<{ updated_at: number }>()
    expect(row?.updated_at).toBe(300)
    const count = await db
      .prepare('SELECT COUNT(*) AS count FROM development_xget_settings')
      .first<{ count: number }>()
    expect(count?.count).toBe(1)
  })

  it('falls back to empty overrides when config_json is not a JSON object', async () => {
    const db = makeStore()
    const hash = 'b'.repeat(64)
    await db
      .prepare(
        `INSERT INTO development_xget_settings (id, config_json, proxy_token_hash, updated_at)
         VALUES (1, ?1, ?2, ?3)`,
      )
      .bind('{not json', hash, 7)
      .run()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await readXgetSettingsRow(db)).toEqual({ overrides: {}, tokenHash: hash, updatedAt: 7 })
    expect(warn).toHaveBeenCalledTimes(1)
    await db
      .prepare('UPDATE development_xget_settings SET config_json = ?1 WHERE id = 1')
      .bind('"text"')
      .run()
    invalidateXgetSettingsCache(db)
    expect(await readXgetSettingsRow(db)).toEqual({ overrides: {}, tokenHash: hash, updatedAt: 7 })
    expect(warn).toHaveBeenCalledTimes(2)
  })

  it('refreshes the token hash after one second while keeping the five-second settings cache', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-23T12:00:00.000Z'))
    const db = makeStore()
    const hash = 'c'.repeat(64)
    await writeXgetTokenHash(db, hash, 1)
    await writeXgetOverrides(db, { TIMEOUT_SECONDS: 5 }, 2)
    expect(await readXgetSettingsRow(db)).toEqual({
      overrides: { TIMEOUT_SECONDS: 5 },
      tokenHash: hash,
      updatedAt: 2,
    })

    // Simulate another isolate changing the row without this isolate's invalidation hook.
    await db
      .prepare(
        'UPDATE development_xget_settings SET config_json = ?1, proxy_token_hash = ?2 WHERE id = 1',
      )
      .bind(JSON.stringify({ TIMEOUT_SECONDS: 9 }), '')
      .run()

    vi.advanceTimersByTime(1_001)
    expect(await readXgetSettingsRow(db)).toEqual({
      overrides: { TIMEOUT_SECONDS: 5 },
      tokenHash: '',
      updatedAt: 2,
    })
    vi.advanceTimersByTime(4_000)
    expect(await readXgetSettingsRow(db)).toEqual({
      overrides: { TIMEOUT_SECONDS: 9 },
      tokenHash: '',
      updatedAt: 2,
    })
  })

  it('rejects token hashes that are not empty or 64 lowercase hex characters', async () => {
    const db = makeStore()
    const invalid = ['abc', 'A'.repeat(64), 'a'.repeat(63), 'a'.repeat(65), 'g'.repeat(64), `${'a'.repeat(63)} `]
    for (const tokenHash of invalid) {
      await expect(writeXgetTokenHash(db, tokenHash, 1)).rejects.toThrow(Error)
    }
    expect(await readXgetSettingsRow(db)).toEqual({ overrides: {}, tokenHash: '', updatedAt: 0 })
    const valid = '0123456789abcdef'.repeat(4)
    await writeXgetTokenHash(db, valid, 2)
    expect((await readXgetSettingsRow(db)).tokenHash).toBe(valid)
    await writeXgetTokenHash(db, '', 3)
    expect((await readXgetSettingsRow(db)).tokenHash).toBe('')
  })
})

describe('the xget stats store', () => {
  it('returns an empty summary when nothing has been recorded', async () => {
    const db = makeStore()
    expect(await readStatsSummary(db, null)).toEqual({
      total: 0,
      ok: 0,
      okRate: 0,
      today: 0,
      platformCount: 0,
      platforms: [],
      trend: [],
      trendByCategory: [],
      cache: { hits: 0, misses: 0, bypasses: 0, hitRate: 0 },
    })
    const week = await readStatsSummary(db, 7)
    expect(week.trend).toEqual([])
    expect(week.trendByCategory).toEqual([])
  })

  it('reports the cache hit rate for the requested window', async () => {
    freezeClock()
    const db = makeStore()
    const tenDaysAgo = utcDay(Date.now() - 10 * DAY_MS)
    await recordCacheStat(db, 'HIT')
    await recordCacheStat(db, 'HIT')
    await recordCacheStat(db, 'HIT')
    await recordCacheStat(db, 'MISS')
    await recordCacheStat(db, 'BYPASS')
    await db
      .prepare(
        "INSERT INTO development_xget_cache_category_stats (day, category, status, count) VALUES (?1, 'unknown', ?2, ?3)",
      )
      .bind(tenDaysAgo, 'HIT', 9)
      .run()

    expect((await readStatsSummary(db, 7)).cache).toEqual({
      hits: 3,
      misses: 1,
      bypasses: 1,
      hitRate: 75,
    })
    expect((await readStatsSummary(db, null)).cache).toEqual({
      hits: 12,
      misses: 1,
      bypasses: 1,
      hitRate: 92.3,
    })
  })

  it('aggregates totals, platform shares, the daily trend and categories', async () => {
    freezeClock()
    const db = makeStore()
    const { twoDaysAgo, tenDaysAgo } = await seedStats(db)
    const today = utcDay()
    const summary = await readStatsSummary(db, null)
    const allDays = Array.from({ length: 11 }, (_, index) =>
      utcDay(Date.now() - (10 - index) * DAY_MS),
    )

    expect(summary.total).toBe(20)
    expect(summary.ok).toBe(16)
    expect(summary.okRate).toBe(80)
    expect(summary.today).toBe(4)
    expect(summary.platformCount).toBe(5)
    expect(summary.platforms).toEqual([
      { platform: 'gh', count: 7, ok: 7, pct: 35 },
      { platform: 'mystery', count: 5, ok: 5, pct: 25 },
      { platform: 'cr-docker', count: 4, ok: 4, pct: 20 },
      { platform: 'npm', count: 3, ok: 0, pct: 15 },
      { platform: 'unknown', count: 1, ok: 0, pct: 5 },
    ])
    expect(summary.trend.map((point) => point.day)).toEqual(allDays)
    expect(summary.trend.find((point) => point.day === tenDaysAgo)).toEqual({
      day: tenDaysAgo,
      count: 4,
      ok: 4,
    })
    expect(summary.trend.find((point) => point.day === twoDaysAgo)).toEqual({
      day: twoDaysAgo,
      count: 12,
      ok: 10,
    })
    expect(summary.trend.find((point) => point.day === today)).toEqual({
      day: today,
      count: 4,
      ok: 2,
    })
    expect(summary.trendByCategory.map((point) => point.day)).toEqual(allDays)
    expect(summary.trendByCategory.find((point) => point.day === twoDaysAgo)).toEqual({
      day: twoDaysAgo,
      code: 1,
      package: 2,
      linux: 0,
      misc: 0,
      ai: 0,
      registry: 4,
    })
    expect(summary.trendByCategory.find((point) => point.day === today)).toEqual({
      day: today,
      code: 2,
      package: 1,
      linux: 0,
      misc: 0,
      ai: 0,
      registry: 0,
    })
  })

  it('limits the summary to the requested number of days', async () => {
    freezeClock()
    const db = makeStore()
    const { twoDaysAgo, tenDaysAgo } = await seedStats(db)
    const today = utcDay()
    const week = await readStatsSummary(db, 7)
    const weekDays = Array.from({ length: 7 }, (_, index) =>
      utcDay(Date.now() - (6 - index) * DAY_MS),
    )

    expect(week.total).toBe(16)
    expect(week.ok).toBe(12)
    expect(week.okRate).toBe(75)
    expect(week.today).toBe(4)
    expect(week.platformCount).toBe(5)
    expect(week.platforms.find((row) => row.platform === 'gh')).toEqual({
      platform: 'gh',
      count: 3,
      ok: 3,
      pct: 18.8,
    })
    expect(week.platforms.find((row) => row.platform === 'npm')).toEqual({
      platform: 'npm',
      count: 3,
      ok: 0,
      pct: 18.8,
    })
    expect(week.trend.map((point) => point.day)).toEqual(weekDays)
    expect(week.trend.find((point) => point.day === twoDaysAgo)).toEqual({
      day: twoDaysAgo,
      count: 12,
      ok: 10,
    })
    expect(week.trend.find((point) => point.day === today)).toEqual({
      day: today,
      count: 4,
      ok: 2,
    })
    expect(week.trend.some((point) => point.day === tenDaysAgo)).toBe(false)
    expect(week.trendByCategory.map((point) => point.day)).toEqual(weekDays)
    expect(week.trendByCategory.find((point) => point.day === twoDaysAgo)).toEqual({
      day: twoDaysAgo,
      code: 1,
      package: 2,
      linux: 0,
      misc: 0,
      ai: 0,
      registry: 4,
    })

    const month = await readStatsSummary(db, 30)
    expect(month.total).toBe(20)
    expect(month.trend).toHaveLength(30)
    expect(month.trend[0]?.day).toBe(utcDay(Date.now() - 29 * DAY_MS))
    expect(month.trendByCategory[0]?.day).toBe(utcDay(Date.now() - 29 * DAY_MS))
  })

  it('binds platform names instead of interpolating SQL', async () => {
    const db = makeStore()
    const platform = "gh'); DROP TABLE development_xget_stats; --"
    await recordProxyStat(db, platform, 200)
    const summary = await readStatsSummary(db, null)
    expect(summary.total).toBe(1)
    expect(summary.platforms).toEqual([{ platform, count: 1, ok: 1, pct: 100 }])
  })

  it('never throws when the statistics write fails', async () => {
    const db = {
      prepare() {
        throw new Error('d1 down')
      },
    } as unknown as D1Database
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await expect(recordProxyStat(db, 'gh', 200)).resolves.toBeUndefined()
    await expect(flushXgetStats(db)).resolves.toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('keeps cache outcomes scoped to the selected category', async () => {
    freezeClock()
    const db = makeStore()
    await recordCacheStat(db, 'HIT', 'code')
    await recordCacheStat(db, 'MISS', 'package')
    await recordCacheStat(db, 'HIT', 'package')
    expect((await readStatsSummary(db, null, 'code')).cache).toEqual({
      hits: 1,
      misses: 0,
      bypasses: 0,
      hitRate: 100,
    })
    expect((await readStatsSummary(db, null, 'package')).cache).toEqual({
      hits: 1,
      misses: 1,
      bypasses: 0,
      hitRate: 50,
    })
    expect((await readStatsSummary(db, null, null)).cache).toEqual({
      hits: 2,
      misses: 1,
      bypasses: 0,
      hitRate: 66.7,
    })
  })

  it('reports a year of history without losing a day or a platform', async () => {
    freezeClock()
    const db = makeStore()
    const today = utcDay()
    for (let index = 0; index < 365; index += 1) {
      const day = utcDay(Date.now() - index * DAY_MS)
      await insertStat(db, day, 'gh', 1, 2)
      await insertStat(db, day, 'npm', 0, 1)
    }

    const summary = await readStatsSummary(db, null)
    expect(summary.total).toBe(1095)
    expect(summary.ok).toBe(730)
    expect(summary.today).toBe(3)
    expect(summary.trend).toHaveLength(365)
    expect(summary.trend[0]?.day).toBe(utcDay(Date.now() - 364 * DAY_MS))
    expect(summary.trend.at(-1)?.day).toBe(today)
    expect(summary.platforms).toEqual([
      { platform: 'gh', count: 730, ok: 730, pct: 66.7 },
      { platform: 'npm', count: 365, ok: 0, pct: 33.3 },
    ])
    expect(summary.trendByCategory.at(-1)).toEqual({
      day: today,
      code: 2,
      package: 1,
      linux: 0,
      misc: 0,
      ai: 0,
      registry: 0,
    })
  })

  it('sums the whole history in SQL instead of ferrying every row through the isolate', async () => {
    const store = makeStore()
    const statements: string[] = []
    const tracked = {
      prepare(sql: string) {
        statements.push(sql)
        return store.prepare(sql)
      },
      batch(batch: Parameters<D1Database['batch']>[0]) {
        return store.batch(batch)
      },
    } as unknown as D1Database

    await readStatsSummary(tracked, null)
    const statsReads = statements.filter((sql) => sql.includes('FROM development_xget_stats'))
    expect(statsReads).toHaveLength(3)
    for (const sql of statsReads) expect(sql).toContain('GROUP BY')
  })
})
