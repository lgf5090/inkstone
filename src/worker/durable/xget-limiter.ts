import type { Env } from '../env'
import { DurableObjectLimiter, meterAcrossIsolates, type SharedMeterResult } from './shared-limiter'

export class XgetLimiter extends DurableObjectLimiter {}

async function shardFor(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 20)
}

export async function meterXgetAcrossIsolates(
  env: Env,
  key: string,
  limit: number,
  windowMs: number,
): Promise<SharedMeterResult | null> {
  return meterAcrossIsolates(
    env,
    env.XGET_LIMITER,
    `xget-budget:${await shardFor(key)}`,
    'https://xget-limit.internal/meter',
    key,
    limit,
    windowMs,
  )
}
