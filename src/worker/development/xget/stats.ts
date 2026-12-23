import { XGET_PLATFORMS } from '@shared/development/xget/catalog'
import { XGET_CATEGORIES } from '@shared/development/xget/types'
import type {
  XgetCacheStatus,
  XgetCategory,
  XgetStatsCategoryTrend,
  XgetStatsSummary,
} from '@shared/development/xget/types'

const DAY_MS = 86_400_000
const FLUSH_INTERVAL_MS = 5_000
const FLUSH_THRESHOLD = 40

type BackgroundScheduler = (task: Promise<unknown>) => void
type CacheCategory = XgetCategory | 'unknown'

/** A stats export is assembled from pages of this size, so a long history is never held whole. */
export const XGET_STATS_EXPORT_PAGE_SIZE = 1000

const PLATFORM_CATEGORY = new Map(
  XGET_PLATFORMS.map((platform) => [platform.key, platform.category as CacheCategory]),
)

export function xgetPlatformCategory(platform: string | null): CacheCategory {
  return platform === null ? 'unknown' : (PLATFORM_CATEGORY.get(platform) ?? 'unknown')
}

interface PendingProxyRow {
  day: string
  platform: string
  ok: number
  count: number
}

interface PendingCacheRow {
  day: string
  category: string
  status: XgetCacheStatus
  count: number
}

interface PendingStats {
  proxy: Map<string, PendingProxyRow>
  cache: Map<string, PendingCacheRow>
  lastFlushAt: number
  flushing: Promise<void> | null
}

const pendingByDb = new WeakMap<D1Database, PendingStats>()

function pendingStats(db: D1Database): PendingStats {
  let state = pendingByDb.get(db)
  if (!state) {
    state = { proxy: new Map(), cache: new Map(), lastFlushAt: Date.now(), flushing: null }
    pendingByDb.set(db, state)
  }
  return state
}

function addProxyRow(state: PendingStats, platform: string | null, status: number): void {
  const day = utcDay()
  const key = platform ?? 'unknown'
  const ok = status >= 200 && status < 400 ? 1 : 0
  const mapKey = `${day}\u0000${key}\u0000${ok}`
  const existing = state.proxy.get(mapKey)
  if (existing) {
    existing.count += 1
  } else {
    state.proxy.set(mapKey, { day, platform: key, ok, count: 1 })
  }
}

function addCacheRow(
  state: PendingStats,
  status: XgetCacheStatus,
  category: CacheCategory,
): void {
  const day = utcDay()
  const mapKey = `${day}\u0000${category}\u0000${status}`
  const existing = state.cache.get(mapKey)
  if (existing) {
    existing.count += 1
  } else {
    state.cache.set(mapKey, { day, category, status, count: 1 })
  }
}

function mergeBack(state: PendingStats, proxy: PendingProxyRow[], cache: PendingCacheRow[]): void {
  for (const row of proxy) {
    const mapKey = `${row.day}\u0000${row.platform}\u0000${row.ok}`
    const existing = state.proxy.get(mapKey)
    if (existing) existing.count += row.count
    else state.proxy.set(mapKey, { ...row })
  }
  for (const row of cache) {
    const mapKey = `${row.day}\u0000${row.category}\u0000${row.status}`
    const existing = state.cache.get(mapKey)
    if (existing) existing.count += row.count
    else state.cache.set(mapKey, { ...row })
  }
}

/**
 * Flush this isolate's buffered counters as one D1 batch. A proxy hit no longer waits on two D1
 * writes: counters accumulate in memory and leave in batches, and a failed flush is re-queued so the
 * next attempt can succeed instead of silently dropping the sample.
 */
export async function flushXgetStats(db: D1Database): Promise<void> {
  const state = pendingByDb.get(db)
  if (!state) return
  if (state.flushing) await state.flushing
  if (state.proxy.size === 0 && state.cache.size === 0) return

  const proxyRows = [...state.proxy.values()]
  const cacheRows = [...state.cache.values()]
  state.proxy.clear()
  state.cache.clear()
  state.lastFlushAt = Date.now()

  const task = (async () => {
    try {
      const statements: D1PreparedStatement[] = []
      for (const row of proxyRows) {
        statements.push(
          db
            .prepare(
              `INSERT INTO development_xget_stats (day, platform, ok, count)
               VALUES (?1, ?2, ?3, ?4)
               ON CONFLICT(day, platform, ok) DO UPDATE SET count = count + excluded.count`,
            )
            .bind(row.day, row.platform, row.ok, row.count),
        )
      }
      for (const row of cacheRows) {
        statements.push(
          db
            .prepare(
              `INSERT INTO development_xget_cache_category_stats (day, category, status, count)
               VALUES (?1, ?2, ?3, ?4)
               ON CONFLICT(day, category, status) DO UPDATE SET count = count + excluded.count`,
            )
            .bind(row.day, row.category, row.status, row.count),
        )
      }
      if (statements.length > 0) await db.batch(statements)
    } catch (error) {
      mergeBack(state, proxyRows, cacheRows)
      console.warn('[inkstone] xget stats flush failed', error)
    }
  })()
  state.flushing = task
  try {
    await task
  } finally {
    if (state.flushing === task) state.flushing = null
  }
}

function scheduleFlushIfDue(
  db: D1Database,
  state: PendingStats,
  waitUntil?: BackgroundScheduler,
): void {
  const pending = state.proxy.size + state.cache.size
  if (pending === 0) return
  const due = pending >= FLUSH_THRESHOLD || Date.now() - state.lastFlushAt >= FLUSH_INTERVAL_MS
  if (!due) return
  const task = flushXgetStats(db)
  if (waitUntil) waitUntil(task)
  else void task
}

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

export function recordProxyStat(
  db: D1Database,
  platform: string | null,
  status: number,
  waitUntil?: BackgroundScheduler,
): Promise<void> {
  try {
    const state = pendingStats(db)
    addProxyRow(state, platform, status)
    scheduleFlushIfDue(db, state, waitUntil)
  } catch (error) {
    console.warn('[inkstone] xget recordProxyStat failed', error)
  }
  return Promise.resolve()
}

export function recordCacheStat(
  db: D1Database,
  status: XgetCacheStatus,
  category: CacheCategory = 'unknown',
  waitUntil?: BackgroundScheduler,
): Promise<void> {
  try {
    const state = pendingStats(db)
    addCacheRow(state, status, category)
    scheduleFlushIfDue(db, state, waitUntil)
  } catch (error) {
    console.warn('[inkstone] xget recordCacheStat failed', error)
  }
  return Promise.resolve()
}

/** Queue both counters for a proxy call and flush at most once for the pair. */
export function recordProxyRequestStats(
  db: D1Database,
  platform: string | null,
  status: number,
  cacheStatus: XgetCacheStatus | null,
  waitUntil?: BackgroundScheduler,
): Promise<void> {
  try {
    const state = pendingStats(db)
    addProxyRow(state, platform, status)
    if (cacheStatus !== null) {
      addCacheRow(state, cacheStatus, xgetPlatformCategory(platform))
    }
    scheduleFlushIfDue(db, state, waitUntil)
  } catch (error) {
    console.warn('[inkstone] xget recordProxyRequestStats failed', error)
  }
  return Promise.resolve()
}

export interface XgetStatsRow {
  day: string
  platform: string
  ok: number
  count: number
}

export interface XgetStatsCursor {
  day: string
  platform: string
  ok: number
}

interface StatsFilter {
  since: string | null
  where: string
  params: (string | number)[]
}

function statsFilter(days: number | null, category: XgetCategory | null): StatsFilter {
  const since = days !== null ? utcDay(Date.now() - (days - 1) * DAY_MS) : null
  const clauses: string[] = []
  const params: (string | number)[] = []
  if (since !== null) {
    params.push(since)
    clauses.push(`day >= ?${params.length}`)
  }
  if (category !== null) clauses.push(`platform IN (${CATEGORY_PLATFORM_KEYS[category]})`)
  return { since, where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params }
}

function cacheStatsFilter(
  days: number | null,
  category: XgetCategory | null,
): { where: string; params: (string | number)[] } {
  const since = days !== null ? utcDay(Date.now() - (days - 1) * DAY_MS) : null
  const clauses: string[] = []
  const params: (string | number)[] = []
  if (since !== null) {
    params.push(since)
    clauses.push(`day >= ?${params.length}`)
  }
  if (category !== null) {
    params.push(category)
    clauses.push(`category = ?${params.length}`)
  }
  return { where: clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '', params }
}

export async function readStatsRows(
  db: D1Database,
  days: number | null,
  category: XgetCategory | null = null,
  page: { limit: number; after?: XgetStatsCursor } = { limit: XGET_STATS_EXPORT_PAGE_SIZE },
): Promise<XgetStatsRow[]> {
  await flushXgetStats(db)
  const { where, params } = statsFilter(days, category)
  const clauses: string[] = []
  if (where) clauses.push(where.replace(/^WHERE /, ''))
  if (page.after) {
    const { day, platform, ok } = page.after
    const base = params.length
    params.push(day, day, platform, day, platform, ok)
    clauses.push(
      `(day > ?${base + 1} OR (day = ?${base + 2} AND platform > ?${base + 3}) OR (day = ?${base + 4} AND platform = ?${base + 5} AND ok > ?${base + 6}))`,
    )
  }
  const clause = clauses.length > 0 ? ` WHERE ${clauses.join(' AND ')}` : ''
  const rows = (
    await db
      .prepare(
        `SELECT day, platform, ok, count FROM development_xget_stats${clause} ORDER BY day ASC, platform ASC, ok ASC LIMIT ?${params.length + 1}`,
      )
      .bind(...params, page.limit)
      .all<XgetStatsRow>()
  ).results
  return rows
}

export async function clearXgetStats(db: D1Database): Promise<void> {
  const state = pendingByDb.get(db)
  if (state) {
    state.proxy.clear()
    state.cache.clear()
  }
  await db.batch([
    db.prepare('DELETE FROM development_xget_stats'),
    db.prepare('DELETE FROM development_xget_cache_stats'),
    db.prepare('DELETE FROM development_xget_cache_category_stats'),
  ])
}

export async function readStatsSummary(
  db: D1Database,
  days: number | null,
  category: XgetCategory | null = null,
): Promise<XgetStatsSummary> {
  await flushXgetStats(db)
  const today = utcDay()
  const filter = statsFilter(days, category)
  const cacheFilter = cacheStatsFilter(days, category)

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
        `SELECT status, SUM(count) AS count FROM development_xget_cache_category_stats ${cacheFilter.where} GROUP BY status`,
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