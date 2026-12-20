/**
 * Per-reader request brakes for the Cloudflare module's expensive and amplifying endpoints.
 *
 * A signed-in session can otherwise drive browser rendering, streaming AI chat, template refreshes
 * and image proxying, the security/toolbox scans and the account batch test without any ceiling.
 * Every such call spends this Worker's CPU and subrequests, and often the reader's own Cloudflare
 * allowance. Buckets live in the isolate's memory beside the sign-in budget: this is a brake on a
 * runaway client, not an account quota, and each isolate keeps its own count.
 */
import type { MiddlewareHandler } from 'hono'
import type { AppBindings } from '../../env'
import { checkRateLimit } from '../../lib/rate-limit'

const WINDOW_MS = 60_000

export function cloudflareRateLimit(
  group: string,
  limitPerMinute: number,
): MiddlewareHandler<AppBindings> {
  return async (c, next) => {
    const userId = c.get('userId')
    if (!userId) {
      await next()
      return
    }
    const verdict = checkRateLimit(`cloudflare:${group}:${userId}`, limitPerMinute, WINDOW_MS)
    if (!verdict.ok) {
      c.header('Retry-After', String(verdict.retryAfterSec))
      return c.json({
        error: {
          code: 'too_many_attempts',
          message: `Too many requests in this group (limit ${limitPerMinute} per minute). Try again in ${verdict.retryAfterSec}s`,
        },
      }, 429)
    }
    await next()
  }
}