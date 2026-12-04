import { XGET_PLATFORMS } from '@shared/development/xget/catalog'
import { XGET_CATEGORIES } from '@shared/development/xget/types'
import type {
  XgetCacheStatus,
  XgetCategory,
  XgetStatsCategoryTrend,
  XgetStatsSummary,
} from '@shared/development/xget/types'

const DAY_MS = 86_400_000

/** A stats export is assembled from pages of this size, so a long history is never held whole. */
export const XGET_STATS_EXPORT_PAGE_SIZE = 1000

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

// Category membership is static catalog data, never a request value, so the platform keys are quoted
// into the statement instead of spending a large share of D1's bound-parameter budget on them. The
// quote guard keeps the interpolation honest if a key ever grows one, and an empty category would
// match nothing rather than produce invalid SQL.
const CATEGORY_PLATFORM_KEYS = Object.fromEntries(
  XGET_CATEGORIES.map((category) => {
    const keys = XGET_PLATFORMS
      .filter((platform) => platform.category === category)
      .map((platform) => `'${platform.key.replace(/'/g, "''")}'`)
      .join(', ')
    return [category, keys || 'NULL']
  }),
) as Record<XgetCategory, string>

const CATEGORY_SUM_COLUMNS = XGET_CATEGORIES.map(
  (category) =>
    `SUM(CASE WHEN platform IN (${CATEGORY_PLATFORM_KEYS[category]}) THEN count ELSE 0 END) AS ${category}`,
).join(', ')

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

interface StatsFilter {
  since: string | null
  where: string
  params: string[]
}

function statsFilter(days: number | null, category: XgetCategory | null): StatsFilter {
  const since = days !== null ? utcDay(Date.now() - (days - 1) * DAY_MS) : null
  const clauses: string[] = []
  const params: string[] = []
  if (since !== null) {
    params.push(since)
    clauses.push(`day >= ?${params.length}`)
  }
  if (category !== null) clauses.push(`platform IN (${CATEGORY_PLATFORM_KEYS[category]})`)
  return { since, where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params }
}

export async function readStatsRows(
  db: D1Database,
  days: number | null,
  category: XgetCategory | null = null,
  page: { limit: number; offset: number } = { limit: XGET_STATS_EXPORT_PAGE_SIZE, offset: 0 },
): Promise<XgetStatsRow[]> {
  const { where, params } = statsFilter(days, category)
  const clause = where ? ` ${where}` : ''
  const rows = (
    await db
      .prepare(
        `SELECT day, platform, ok, count FROM development_xget_stats${clause} ORDER BY day ASC, platform ASC, ok ASC LIMIT ?${params.length + 1} OFFSET ?${params.length + 2}`,
      )
      .bind(...params, page.limit, page.offset)
      .all<XgetStatsRow>()
  ).results
  return rows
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
  const filter = statsFilter(days, category)
  const cacheFilter = category === null ? filter : statsFilter(days, null)

  // Four grouped reads in one batch: SQLite sums every figure, the batch shares one snapshot, and a
  // decade of daily rows never crosses the wire. Reading the rows and adding them up in this isolate
  // is what made `all` a full scan whose cost grew with every day the proxy had ever run.
  const [platformResult, trendResult, categoryResult, cacheResult] = await db.batch([
    db
      .prepare(
        `SELECT platform, SUM(count) AS count, SUM(CASE WHEN ok = 1 THEN count ELSE 0 END) AS ok FROM development_xget_stats ${filter.where} GROUP BY platform`,
      )
      .bind(...filter.params),
    db
      .prepare(
        `SELECT day, SUM(count) AS count, SUM(CASE WHEN ok = 1 THEN count ELSE 0 END) AS ok FROM development_xget_stats ${filter.where} GROUP BY day ORDER BY day ASC`,
      )
      .bind(...filter.params),
    db
      .prepare(
        `SELECT day, ${CATEGORY_SUM_COLUMNS} FROM development_xget_stats ${filter.where} GROUP BY day ORDER BY day ASC`,
      )
      .bind(...filter.params),
    db
      .prepare(
        `SELECT status, SUM(count) AS count FROM development_xget_cache_stats ${cacheFilter.where} GROUP BY status`,
      )
      .bind(...cacheFilter.params),
  ])

  const platformRows = (platformResult?.results ?? []) as unknown as {
    platform: string
    count: number
    ok: number
  }[]
  let total = 0
  let ok = 0
  const platforms = platformRows
    .map((row) => {
      const count = Number(row.count)
      const successful = Number(row.ok)
      total += count
      ok += successful
      return { platform: row.platform, count, ok: successful, pct: 0 }
    })
    .sort((left, right) => right.count - left.count || left.platform.localeCompare(right.platform))
    .map((row) => ({
      ...row,
      pct: total ? Math.round((row.count / total) * 1000) / 10 : 0,
    }))

  const trendRows = (trendResult?.results ?? []) as unknown as {
    day: string
    count: number
    ok: number
  }[]
  const dayCounts = new Map(
    trendRows.map((row) => [row.day, { count: Number(row.count), ok: Number(row.ok) }]),
  )

  const categoryRows = (categoryResult?.results ?? []) as unknown as (Record<XgetCategory, number> & {
    day: string
  })[]
  const categoryByDay = new Map<string, Record<XgetCategory, number>>()
  let hasCategoryData = false
  for (const row of categoryRows) {
    const counts = emptyCategoryCounts()
    for (const entry of XGET_CATEGORIES) {
      const value = Number(row[entry])
      counts[entry] = value
      if (value > 0) hasCategoryData = true
    }
    categoryByDay.set(row.day, counts)
  }

  const firstDay = trendRows[0]?.day
  const lastDay = trendRows.at(-1)?.day
  const trendDays =
    days !== null
      ? trendRows.length > 0
        ? buildDayRange(filter.since!, today)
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

  const cacheRows = (cacheResult?.results ?? []) as unknown as { status: string; count: number }[]
  const cacheCount = (status: XgetCacheStatus): number =>
    cacheRows
      .filter((row) => row.status === status)
      .reduce((sum, row) => sum + Number(row.count), 0)
  const hits = cacheCount('HIT')
  const misses = cacheCount('MISS')
  const bypasses = cacheCount('BYPASS')
  const lookups = hits + misses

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
