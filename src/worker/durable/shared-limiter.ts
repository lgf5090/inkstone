import type { Env } from '../env'
import { sha256Hex } from '../lib/encoding'
import { evaluateInternalGuard } from '../lib/internal-auth'

const BUCKET_PREFIX = 'bucket:'
const MAX_KEY_LENGTH = 256
const MAX_WINDOW_MS = 5 * 60_000
const MAX_LIMIT = 10_000

interface Bucket {
  count: number
  resetAt: number
}

async function bucketStorageKey(key: string): Promise<string> {
  // Raw keys can be client IPs or session identifiers; persist only a digest in Durable Object storage.
  return `${BUCKET_PREFIX}${await sha256Hex(key)}`
}

function isBucket(value: unknown): value is Bucket {
  if (!value || typeof value !== 'object') return false
  const record = value as Record<string, unknown>
  return typeof record.count === 'number' && typeof record.resetAt === 'number'
}

export interface SharedLimitRequest {
  key?: unknown
  limit?: unknown
  windowMs?: unknown
}

function boundedInteger(value: unknown, fallback: number, minimum: number, maximum: number): number {
  const parsed = Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(maximum, Math.max(minimum, Math.trunc(parsed)))
}

export interface SharedMeterResult {
  allowed: boolean
  retryAfter: number
  /** True on the request that crossed the limit, so callers can audit a block once. */
  firstBlock?: boolean
}

export async function meterAcrossIsolates(
  env: Env,
  namespace: DurableObjectNamespace | undefined,
  objectName: string,
  endpoint: string,
  key: string,
  limit: number,
  windowMs: number,
): Promise<SharedMeterResult | null> {
  if (!namespace) return null
  try {
    const stub = namespace.get(namespace.idFromName(objectName))
    const response = await stub.fetch(endpoint, {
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
      const body = await response.json().catch(() => null) as {
        retryAfter?: unknown
        firstBlock?: unknown
      } | null
      const retryAfter = Number(body?.retryAfter)
      return {
        allowed: false,
        retryAfter: Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : 1,
        firstBlock: body?.firstBlock === true,
      }
    }
    console.warn('[inkstone] Shared limiter answered', response.status, '; using the isolate budget')
    return null
  } catch (error) {
    console.warn('[inkstone] Shared limiter could not be reached; using the isolate budget:', error)
    return null
  }
}

export class DurableObjectLimiter implements DurableObject {
  constructor(protected readonly state: DurableObjectState, protected readonly env: Env) {}

  async fetch(request: Request): Promise<Response> {
    const guard = evaluateInternalGuard(this.env, request)
    if (guard === 'denied') return new Response('Unauthorized', { status: 401 })
    if (guard === 'misconfigured') return new Response('DO_AUTH_KEY is set but empty', { status: 500 })
    if (request.method !== 'POST' || new URL(request.url).pathname !== '/meter') {
      return new Response('Unknown path', { status: 404 })
    }

    let body: SharedLimitRequest
    try {
      body = await request.json() as SharedLimitRequest
    } catch {
      return new Response('Invalid meter body', { status: 400 })
    }
    const key = typeof body.key === 'string' ? body.key.trim() : ''
    if (!key || key.length > MAX_KEY_LENGTH) return new Response('Invalid meter key', { status: 400 })
    const limit = boundedInteger(body.limit, 120, 1, MAX_LIMIT)
    const windowMs = boundedInteger(body.windowMs, 60_000, 1_000, MAX_WINDOW_MS)
    const storageKey = await bucketStorageKey(key)

    const result = await this.state.storage.transaction(async (tx) => {
      const now = Date.now()
      const stored = await tx.get<Bucket>(storageKey)
      const current = isBucket(stored) && stored.resetAt > now
        ? stored
        : { count: 0, resetAt: now + windowMs }
      const previousCount = current.count
      current.count += 1
      await tx.put(storageKey, current)
      return {
        allowed: current.count <= limit,
        retryAfter: Math.max(1, Math.ceil((current.resetAt - now) / 1_000)),
        firstBlock: previousCount === limit,
        resetAt: current.resetAt,
      }
    })
    await this.scheduleAlarm(result.resetAt)

    if (result.allowed) return new Response(null, { status: 204 })
    return Response.json(
      {
        allowed: result.allowed,
        retryAfter: result.retryAfter,
        firstBlock: result.firstBlock,
      },
      {
        status: 429,
        headers: { 'Retry-After': String(result.retryAfter) },
      },
    )
  }

  private async scheduleAlarm(resetAt: number): Promise<void> {
    const storage = this.state.storage
    if (typeof storage.setAlarm !== 'function') return
    try {
      const existing =
        typeof storage.getAlarm === 'function' ? await storage.getAlarm() : null
      if (existing === null || existing > resetAt) await storage.setAlarm(resetAt)
    } catch (error) {
      // Alarm scheduling is best-effort cleanup; the bucket still expires lazily on read.
      console.warn(
        '[inkstone] Shared limiter could not schedule cleanup alarm:',
        error instanceof Error ? error.name : 'unknown error',
      )
    }
  }

  async alarm(): Promise<void> {
    const storage = this.state.storage
    const buckets = await storage.list<unknown>({ prefix: BUCKET_PREFIX })
    const now = Date.now()
    const expiring: string[] = []
    let nextAlarm: number | null = null
    for (const [key, value] of buckets) {
      if (!isBucket(value) || value.resetAt <= now) {
        expiring.push(key)
        continue
      }
      if (nextAlarm === null || value.resetAt < nextAlarm) nextAlarm = value.resetAt
    }
    if (expiring.length) await storage.delete(expiring)
    if (nextAlarm !== null) {
      await storage.setAlarm(nextAlarm)
    }
  }
}
