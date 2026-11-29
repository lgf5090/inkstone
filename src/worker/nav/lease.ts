import type { Context, Next } from 'hono'
import type { AppBindings } from '../env'
import { acquireLease } from '../lib/lease'
import { ApiError } from '../lib/errors'

const NAV_WRITE_LEASE_MS = 30 * 60_000

export function navWriteLeaseKey(userId: string): string {
  return `nav-write:${userId}`
}

export async function withNavWriteLeaseForUser<T>(db: D1Database, userId: string, task: () => Promise<T>): Promise<T> {
  const release = await acquireLease(
    db,
    navWriteLeaseKey(userId),
    NAV_WRITE_LEASE_MS,
    'Another navigation change is still running',
  )
  try {
    return await task()
  } finally {
    await release()
  }
}

export async function withNavWriteLease(c: Context<AppBindings>, next: Next): Promise<void> {
  const userId = c.get('userId') ?? c.get('user')?.id
  if (!userId) return next()
  for (let attempt = 0; ; attempt += 1) {
    try {
      await withNavWriteLeaseForUser(c.env.DB, userId, () => next())
      return
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 409 || error.message !== 'Another navigation change is still running' || attempt >= 4) throw error
      await new Promise((resolve) => setTimeout(resolve, 50 * 2 ** attempt))
    }
  }
}
