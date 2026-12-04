import { xgetCategoryOf } from '@shared/development/xget/catalog'
import type {
  XgetCacheStatus,
  XgetCategory,
  XgetStatsCategoryTrend,
  XgetStatsSummary,
} from '@shared/development/xget/types'

const DAY_MS = 86_400_000

function utcDay(timestamp = Date.now()): string {
  return new Date(timestamp).toISOString().slice(0, 10)
}

function emptyCategoryCounts(): Record<XgetCategory, number> {
  return { code: 0, package: 0, linux: 0, misc: 0, ai: 0, registry: 0 }
}

function buildDayRange(from: string, to: string): string[] {
  const start = Date.parse(`${from}T00:00:00.000Z`)
  const end = Date.parse(`${to}T00:00:00.000Z`)
  if (!Number.isFinite(start) || !Number.isFinite(end) || start > end) return []
  const days: string[] = []
  for (let cursor = start; cursor <= end; cursor += DAY_MS) {
    days.push(new Date(cursor).toISOString().slice(0, 10))
  }
  return days
}

export async function recordProxyStat(
  db: D1Database,
  platform: string | null,
  status: number,
): Promise<void> {
  try {
    const ok = status >= 200 && status < 400 ? 1 : 0
    await db
      .prepare(
        `INSERT INTO development_xget_stats (day, platform, ok, count)
         VALUES (?1, ?2, ?3, 1)
         ON CONFLICT(day, platform, ok) DO UPDATE SET count = count + 1`,
      )
      .bind(utcDay(), platform ?? 'unknown', ok)
      .run()
  } catch (error) {
    console.warn('[inkstone] xget recordProxyStat failed', error)
  }
}

export async function recordCacheStat(db: D1Database, status: XgetCacheStatus): Promise<void> {
  try {
    await db
      .prepare(
        `INSERT INTO development_xget_cache_stats (day, status, count)
         VALUES (?1, ?2, 1)
         ON CONFLICT(day, status) DO UPDATE SET count = count + 1`,
      )
      .bind(utcDay(), status)
      .run()
  } catch (error) {
    console.warn('[inkstone] xget recordCacheStat failed', error)
  }
}

export interface XgetStatsRow {
  day: string
  platform: string
  ok: number
  count: number
}

function statsWindow(days: number | null): {
  since: string | null
  dayFilter: string
  dayParams: string[]
} {
  const since = days ? utcDay(Date.now() - (days - 1) * DAY_MS) : null
  return {
    since,
    dayFilter: since === null ? '' : 'WHERE day >= ?1',
    dayParams: since === null ? [] : [since],
  }
}

function matchesCategory(platform: string, category: XgetCategory | null): boolean {
  return category === null || xgetCategoryOf(platform) === category
}

export async function readStatsRows(
  db: D1Database,
  days: number | null,
  category: XgetCategory | null = null,
): Promise<XgetStatsRow[]> {
  const { dayFilter, dayParams } = statsWindow(days)
  const rows = (
    await db
      .prepare(
        `SELECT day, platform, ok, count FROM development_xget_stats ${dayFilter} ORDER BY day ASC, platform ASC`,
      )
      .bind(...dayParams)
      .all<XgetStatsRow>()
  ).results
  return category === null
    ? rows
    : rows.filter((row) => matchesCategory(row.platform, category))
}

export async function clearXgetStats(db: D1Database): Promise<void> {
  await db.prepare('DELETE FROM development_xget_stats').run()
  await db.prepare('DELETE FROM development_xget_cache_stats').run()
}

export async function readStatsSummary(
  db: D1Database,
  days: number | null,
  category: XgetCategory | null = null,
): Promise<XgetStatsSummary> {
  const today = utcDay()
  const { since, dayFilter, dayParams } = statsWindow(days)

  // One grouped read answers every figure below. The previous five-query shape paid a D1 round
  // trip per aggregate and could observe the table at five different instants.
  const rows = (
    await db
      .prepare(
        `SELECT day, platform, ok, count FROM development_xget_stats ${dayFilter} ORDER BY day ASC`,
      )
      .bind(...dayParams)
      .all<{ day: string; platform: string; ok: number; count: number }>()
  ).results

  // The cache counters live in their own table, so the hit rate costs one more grouped read over a
  // table that holds at most three rows a day.
  const cacheRows = (
    await db
      .prepare(
        `SELECT status, SUM(count) AS count FROM development_xget_cache_stats ${dayFilter} GROUP BY status`,
      )
      .bind(...dayParams)
      .all<{ status: string; count: number }>()
  ).results
  const cacheCount = (status: XgetCacheStatus): number =>
    cacheRows
      .filter((row) => row.status === status)
      .reduce((sum, row) => sum + Number(row.count), 0)
  const hits = cacheCount('HIT')
  const misses = cacheCount('MISS')
  const bypasses = cacheCount('BYPASS')
  const lookups = hits + misses

  let total = 0
  let ok = 0
  const platformCounts = new Map<string, { count: number; ok: number }>()
  const dayCounts = new Map<string, { count: number; ok: number }>()
  const categoryByDay = new Map<string, Record<XgetCategory, number>>()
  let hasCategoryData = false

  for (const row of rows) {
    if (!matchesCategory(row.platform, category)) continue
    const count = Number(row.count)
    const successful = Number(row.ok) === 1
    total += count
    if (successful) ok += count

    const platform = platformCounts.get(row.platform) ?? { count: 0, ok: 0 }
    platform.count += count
    if (successful) platform.ok += count
    platformCounts.set(row.platform, platform)

    const day = dayCounts.get(row.day) ?? { count: 0, ok: 0 }
    day.count += count
    if (successful) day.ok += count
    dayCounts.set(row.day, day)

    const rowCategory = xgetCategoryOf(row.platform)
    if (rowCategory !== null) {
      hasCategoryData = true
      const counts = categoryByDay.get(row.day) ?? emptyCategoryCounts()
      counts[rowCategory] += count
      categoryByDay.set(row.day, counts)
    }
  }

  const firstDay = rows[0]?.day
  const lastDay = rows.at(-1)?.day
  const trendDays =
    days !== null
      ? rows.length > 0
        ? buildDayRange(since!, today)
        : []
      : firstDay && lastDay
        ? buildDayRange(firstDay, lastDay)
        : []
  const trend = trendDays.map((day) => ({
    day,
    count: dayCounts.get(day)?.count ?? 0,
    ok: dayCounts.get(day)?.ok ?? 0,
  }))
  const trendByCategory: XgetStatsCategoryTrend[] = hasCategoryData
    ? trendDays.map((day) => ({ day, ...(categoryByDay.get(day) ?? emptyCategoryCounts()) }))
    : []

  const platforms = [...platformCounts.entries()]
    .map(([platform, counts]) => ({
      platform,
      count: counts.count,
      ok: counts.ok,
      pct: total ? Math.round((counts.count / total) * 1000) / 10 : 0,
    }))
    .sort((left, right) => right.count - left.count)

  return {
    total,
    ok,
    okRate: total ? Math.round((ok / total) * 1000) / 10 : 0,
    today: dayCounts.get(today)?.count ?? 0,
    platformCount: platforms.length,
    platforms,
    trend,
    trendByCategory,
    cache: {
      hits,
      misses,
      bypasses,
      hitRate: lookups ? Math.round((hits / lookups) * 1000) / 10 : 0,
    },
  }
}
