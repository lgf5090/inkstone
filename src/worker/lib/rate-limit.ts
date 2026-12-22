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

/**
 * Builds a per-caller, per-minute budget held in the isolate's memory.
 *
 * This is a brake on a runaway client, not a quota: it lives and dies with the isolate and every
 * deployment sees its own. Each caller gets `limit` spends per wall-clock minute; the next spend over
 * the limit answers `429` with `message`.
 */
export function createMinuteBudget(limit: number, message: string): (userId: string) => void {
  const buckets = new Map<string, { window: number; used: number }>()
  return (userId: string): void => {
    const windowStart = Math.floor(Date.now() / WINDOW_MS)
    const current = buckets.get(userId)
    if (!current || current.window !== windowStart) {
      if (buckets.size >= BUCKET_CAP) {
        for (const [key, bucket] of buckets) {
          if (bucket.window !== windowStart) buckets.delete(key)
        }
        if (buckets.size >= BUCKET_CAP) {
          const oldest = buckets.keys().next().value
          if (oldest !== undefined) buckets.delete(oldest)
        }
      }
      buckets.set(userId, { window: windowStart, used: 1 })
      return
    }
    current.used += 1
    if (current.used > limit) {
      throw new ApiError(429, 'too_many_attempts', message)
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
