/**
 * Deployment-wide rate budgets backed by a Durable Object.
 *
 * Every isolate keeps its own in-memory minute budget as the cheap first brake, but one deployment
 * can run many isolates at once, so the same limit would otherwise multiply by the isolate count.
 * The shared limiter counts each spend in a Durable Object bucket keyed by the caller and scope,
 * and keys are sharded so a hot caller cannot serialize every other caller in the deployment. A
 * deployment without the limiter binding, or a limiter call that fails, answers `null` and the
 * caller keeps its isolate budget as the fallback.
 */
import type { Env } from '../env'
import { meterAcrossIsolates } from '../durable/shared-limiter'
import { sha256Hex } from './encoding'
import { ApiError } from './errors'

const LIMITER_SHARDS = 16
const LIMITER_ENDPOINT = 'https://rate-limit.internal/meter'
const MINUTE_MS = 60_000

export interface CrossIsolateBudget {
  allowed: boolean
  retryAfter: number
}

/** Spends one unit in the shared counter; `null` means no shared limiter answered. */
export async function enforceCrossIsolateBudget(
  env: Env,
  key: string,
  limit: number,
  windowMs: number,
): Promise<CrossIsolateBudget | null> {
  const digest = await sha256Hex(key)
  const shard = Number.parseInt(digest.slice(0, 8), 16) % LIMITER_SHARDS
  const result = await meterAcrossIsolates(
    env,
    env.MUSIC_SHARE_LIMITER,
    `rate-limit:${shard}`,
    LIMITER_ENDPOINT,
    key,
    limit,
    windowMs,
  )
  return result ? { allowed: result.allowed, retryAfter: result.retryAfter } : null
}

/** Spends one unit of a shared window; a refusal throws the same 429 shape as the local budget. */
export async function spendCrossIsolateBudget(
  env: Env,
  key: string,
  limit: number,
  message: string,
  windowMs = MINUTE_MS,
): Promise<void> {
  const result = await enforceCrossIsolateBudget(env, key, limit, windowMs)
  if (result && !result.allowed) {
    throw new ApiError(429, 'too_many_attempts', message, { retryAfter: result.retryAfter })
  }
}