import type { Env } from '../env'
import { DurableObjectLimiter, meterAcrossIsolates, type SharedMeterResult } from './shared-limiter'

export class GithubLimiter extends DurableObjectLimiter {}

export function meterGithubAcrossIsolates(
  env: Env,
  key: string,
  limit: number,
  windowMs: number,
): Promise<SharedMeterResult | null> {
  return meterAcrossIsolates(
    env,
    env.GITHUB_LIMITER,
    'github-budget',
    'https://github-limit.internal/meter',
    key,
    limit,
    windowMs,
  )
}
