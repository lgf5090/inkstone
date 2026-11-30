import type { Env } from '../env'
import { DurableObjectLimiter, type SharedMeterResult } from './shared-limiter'

const ENDPOINT = 'https://github-limit.internal/meter'

export type GithubMeterResult = SharedMeterResult

async function shardFor(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 20)
}

export class GithubLimiter extends DurableObjectLimiter {}

export async function meterGithubAcrossIsolates(
  env: Env,
  key: string,
  limit: number,
  windowMs: number,
): Promise<GithubMeterResult | null> {
  if (!env.GITHUB_LIMITER) return null
  const stub = env.GITHUB_LIMITER.get(env.GITHUB_LIMITER.idFromName(`github-budget:${await shardFor(key)}`))
  const response = await stub.fetch(ENDPOINT, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(env.DO_AUTH_KEY ? { 'X-Inkstone-Internal': env.DO_AUTH_KEY } : {}),
    },
    body: JSON.stringify({ key, limit, windowMs }),
    signal: AbortSignal.timeout(2_000),
  })
  if (response.status === 204) return { allowed: true, retryAfter: 0 }
  if (response.status === 429) {
    const body = await response.json().catch(() => null) as { retryAfter?: unknown } | null
    const retryAfter = Number(body?.retryAfter)
    return { allowed: false, retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 1 }
  }
  throw new Error(`GitHub limiter answered with status ${response.status}`)
}
