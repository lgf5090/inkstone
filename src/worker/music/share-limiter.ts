/**
 * The cross-isolate brake for public playlist links.
 *
 * Public pages have no session to meter. The shared Durable Object stores one counter per key, and
 * public links are sharded so a hot playlist cannot serialize every other link in the deployment.
 */
import type { Env } from '../env'
import { sha256Hex } from '../lib/encoding'
import { DurableObjectLimiter, meterAcrossIsolates, type SharedMeterResult } from '../durable/shared-limiter'

export { meterAcrossIsolates, type SharedMeterResult } from '../durable/shared-limiter'

export class MusicShareLimiter extends DurableObjectLimiter {}

export async function meterPublicShareAcrossIsolates(
  env: Env,
  key: string,
  limit: number,
  windowMs: number,
): Promise<SharedMeterResult | null> {
  const digest = await sha256Hex(key)
  const shard = Number.parseInt(digest.slice(0, 8), 16) % 16
  return meterAcrossIsolates(
    env,
    env.MUSIC_SHARE_LIMITER,
    `public-share:${shard}`,
    'https://music-share-limit.internal/meter',
    key,
    limit,
    windowMs,
  )
}

