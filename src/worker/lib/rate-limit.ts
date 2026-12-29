import { ApiError } from './errors'

/** Per-isolate ceiling on tracked callers; expired windows are pruned and the oldest key is evicted. */
const BUCKET_CAP = 512
const WINDOW_MS = 60_000

const ensuredRateLimitDbs = new WeakSet<object>()

export async function ensureRateLimitTable(db: D1Database): Promise<void> {
  if (ensuredRateLimitDbs.has(db)) return
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS webssh_rate_limits (
      key TEXT PRIMARY KEY,
      window_start INTEGER NOT NULL,
      count INTEGER NOT NULL
    )`,
  ).run()
  ensuredRateLimitDbs.add(db)
}

/**
 * Durable fixed-window minute budget stored in D1 so every isolate and PoP shares one counter.
 *
 * The table is also created by a migration; the lazy `IF NOT EXISTS` keeps route tests and freshly
 * bound databases working before the migration ledger catches up.
 */
export async function consumeD1MinuteBudget(
  db: D1Database,
  scope: string,
  caller: string,
  limit: number,
  message: string,
  now = Date.now(),
): Promise<void> {
  await ensureRateLimitTable(db)
  const windowStart = Math.floor(now / WINDOW_MS)
  const row = await db.prepare(
    `INSERT INTO webssh_rate_limits (key, window_start, count)
     VALUES (?1, ?2, 1)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN webssh_rate_limits.window_start = ?2
         THEN webssh_rate_limits.count + 1 ELSE 1 END,
       window_start = ?2
     RETURNING count`,
  )
    .bind(`${scope}:${caller}`, windowStart)
    .first<{ count: number }>()
  if ((row?.count ?? 0) > limit) {
    throw new ApiError(429, 'too_many_attempts', message)
  }
}

export interface MinuteBudgetOptions {
  now?: () => number
  windowMs?: number
}

/**
 * Builds a per-caller sliding-window budget held in the isolate's memory.
 *
 * This is a brake on a runaway client, not a quota: it lives and dies with the isolate and every
 * deployment sees its own. A caller gets `limit` accepted spends in any trailing `windowMs` (default
 * one minute), so requests never double their burst at a wall-clock minute boundary. Pass `now` to
 * drive the budget from a deterministic clock in tests.
 */
export function createMinuteBudget(
  limit: number,
  message: string,
  options: MinuteBudgetOptions = {},
): (userId: string) => void {
  const clock = options.now ?? (() => Date.now())
  const windowMs = options.windowMs ?? WINDOW_MS
  const buckets = new Map<string, number[]>()
  return (userId: string): void => {
    const now = clock()
    const cutoff = now - windowMs
    const recent = (buckets.get(userId) ?? []).filter((at) => at > cutoff)
    if (recent.length >= limit) {
      const oldest = recent[0] ?? now
      const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000))
      buckets.set(userId, recent)
      throw new ApiError(429, 'too_many_attempts', message, undefined, retryAfterSec)
    }
    recent.push(now)
    buckets.set(userId, recent)
    if (buckets.size >= BUCKET_CAP) {
      for (const [key, timestamps] of buckets) {
        const newest = timestamps[timestamps.length - 1]
        if (newest === undefined || newest <= cutoff) buckets.delete(key)
      }
      if (buckets.size >= BUCKET_CAP) {
        const oldestKey = buckets.keys().next().value
        if (oldestKey !== undefined) buckets.delete(oldestKey)
      }
    }
  }
}

interface FixedBucket {
  start: number
  count: number
}

const fixedBuckets = new Map<string, FixedBucket>()
const MAX_FIXED_BUCKETS = 5000

export interface RateLimitResult {
  ok: boolean
  retryAfterSec: number
  firstBlock: boolean
}

export function checkRateLimit(
  key: string,
  max: number,
  windowMs: number,
  now = Date.now(),
): RateLimitResult {
  if (fixedBuckets.size >= MAX_FIXED_BUCKETS) {
    for (const [bucketKey, bucket] of fixedBuckets) {
      if (now - bucket.start >= windowMs) fixedBuckets.delete(bucketKey)
    }
    if (fixedBuckets.size >= MAX_FIXED_BUCKETS) {
      const oldest = fixedBuckets.keys().next().value
      if (oldest !== undefined) fixedBuckets.delete(oldest)
    }
  }
  const current = fixedBuckets.get(key)
  if (!current || now - current.start >= windowMs) {
    fixedBuckets.set(key, { start: now, count: 1 })
    return { ok: true, retryAfterSec: 0, firstBlock: false }
  }
  current.count += 1
  if (current.count > max) {
    return {
      ok: false,
      retryAfterSec: Math.max(1, Math.ceil((current.start + windowMs - now) / 1000)),
      firstBlock: current.count === max + 1,
    }
  }
  return { ok: true, retryAfterSec: 0, firstBlock: false }
}

export function clearRateLimit(): void {
  fixedBuckets.clear()
}
