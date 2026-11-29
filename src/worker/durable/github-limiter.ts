import type { Env } from '../env'
import { evaluateInternalGuard } from '../lib/internal-auth'

const MAX_KEY_LENGTH = 256
const MAX_WINDOW_MS = 5 * 60_000
const MAX_LIMIT = 10_000
const ENDPOINT = 'https://github-limit.internal/meter'

interface Bucket {
  count: number
  resetAt: number
}

export interface GithubMeterRequest {
  key?: unknown
  limit?: unknown
  windowMs?: unknown
}

export interface GithubMeterResult {
  allowed: boolean
  retryAfter: number
}

function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(maximum, Math.max(minimum, Math.trunc(parsed)))
}

async function shardFor(key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key))
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('').slice(0, 20)
}

export class GithubLimiter implements DurableObject {
  constructor(private readonly state: DurableObjectState, private readonly env: Env) {}

  async fetch(request: Request): Promise<Response> {
    const guard = evaluateInternalGuard(this.env, request)
    if (guard === 'denied') return new Response('Unauthorized', { status: 401 })
    if (guard === 'misconfigured') return new Response('DO_AUTH_KEY is set but empty', { status: 500 })
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/meter') {
      return new Response('Unknown path', { status: 404 })
    }

    let body: GithubMeterRequest
    try {
      body = await request.json() as GithubMeterRequest
    } catch {
      return new Response('Invalid meter body', { status: 400 })
    }
    const key = typeof body.key === 'string' ? body.key.trim() : ''
    if (!key || key.length > MAX_KEY_LENGTH) return new Response('Invalid meter key', { status: 400 })
    const limit = boundedInteger(body.limit, 120, 1, MAX_LIMIT)
    const windowMs = boundedInteger(body.windowMs, 60_000, 1_000, MAX_WINDOW_MS)

    const result = await this.state.storage.transaction(async (tx) => {
      const now = Date.now()
      const stored = await tx.get<Bucket>(key)
      const bucket = stored && stored.resetAt > now
        ? stored
        : { count: 0, resetAt: now + windowMs }
      bucket.count += 1
      await tx.put(key, bucket)
      return {
        allowed: bucket.count <= limit,
        retryAfter: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
      }
    })
    if (result.allowed) return new Response(null, { status: 204 })
    return Response.json(result, { status: 429, headers: { 'Retry-After': String(result.retryAfter) } })
  }
}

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
