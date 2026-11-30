import type { Env } from '../../env'
import { ApiError } from '../../lib/errors'
import { createMinuteBudget } from '../../lib/rate-limit'
import { meterGithubAcrossIsolates, type GithubMeterResult } from '../../durable/github-limiter'

export interface GithubBudget {
  spend: (env: Env, userId: string) => Promise<void>
}

export function createGithubBudget(limit: number, name: string, message: string): GithubBudget {
  const isolate = createMinuteBudget(limit, message)
  return {
    async spend(env: Env, userId: string): Promise<void> {
      if (!env.GITHUB_LIMITER) {
        isolate(userId)
        return
      }
      let shared: GithubMeterResult | null
      try {
        shared = await meterGithubAcrossIsolates(env, `${name}:${userId}`, limit, 60_000)
      } catch (error) {
        console.warn('[inkstone] GitHub shared limiter failed:', error)
        throw new ApiError(503, 'storage_unavailable', 'GitHub request limiting is temporarily unavailable')
      }
      if (!shared) {
        isolate(userId)
        return
      }
      if (!shared.allowed) {
        throw new ApiError(429, 'too_many_attempts', message, {
          retryAfterSeconds: shared.retryAfter,
        })
      }
    },
  }
}
