import type { Context, Next } from 'hono'
import type { AppBindings } from '../env'
import { acquireLease, type LeaseRelease } from '../lib/lease'
import { ApiError } from '../lib/errors'

const NAV_WRITE_LEASE_MS = 2 * 60_000
const LEASE_BUSY_MESSAGE = 'Another navigation change is still running'
const LEASE_RETRY_DELAYS_MS = [50, 100, 200, 400]

export function navWriteLeaseKey(userId: string): string {
  return `nav-write:${userId}`
}

export function acquireNavWriteLease(
  db: D1Database,
  userId: string,
  message = LEASE_BUSY_MESSAGE,
  ttlMs = NAV_WRITE_LEASE_MS,
): Promise<LeaseRelease> {
  return acquireLease(db, navWriteLeaseKey(userId), ttlMs, message, 'nav_lease_busy')
}

export async function withNavWriteLeaseForUser<T>(db: D1Database, userId: string, task: () => Promise<T>): Promise<T> {
  const release = await acquireNavWriteLease(db, userId)
  try {
    return await task()
  } finally {
    await release()
  }
}

/** Reads never contend for the write lease; only mutations are serialised per account. */
export async function withNavWriteLease(c: Context<AppBindings>, next: Next): Promise<void> {
  const userId = c.get('userId') ?? c.get('user')?.id
  if (!userId) return next()
  if (c.req.method === 'GET' || c.req.method === 'HEAD') return next()
  let release: LeaseRelease | undefined
  for (let attempt = 0; release === undefined; attempt += 1) {
    try {
      release = await acquireNavWriteLease(c.env.DB, userId)
    } catch (error) {
      const busy = error instanceof ApiError && error.code === 'nav_lease_busy'
      if (!busy || attempt >= LEASE_RETRY_DELAYS_MS.length) throw error
      await new Promise((resolve) => setTimeout(resolve, LEASE_RETRY_DELAYS_MS[attempt]))
    }
  }
  try {
    await next()
  } finally {
    await release()
  }
}