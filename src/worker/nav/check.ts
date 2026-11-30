import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { NavCheckSchema } from '@shared/nav/validation'
import { checkOne } from './link-check'

export const navCheckRoutes = new Hono<AppBindings>()
navCheckRoutes.use('*', requireAuth)

const CHECK_COST_PER_URL = 12

navCheckRoutes.post('/', async (c) => {
  const owner = c.get('userId') ?? c.get('user')?.id
  if (!owner) throw ApiError.unauthenticated()
  const raw: unknown = await c.req.json().catch(() => null)
  const parsed = NavCheckSchema.safeParse(raw)
  if (!parsed.success) throw ApiError.badRequest('urls must be an array of at most 10 addresses')
  if (parsed.data.urls.length) {
    await assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [
      { key: `nav-check:${owner}`, maxAttempts: 6000, windowMs: 60_000, amount: parsed.data.urls.length * CHECK_COST_PER_URL },
    ]))
  }
  const results = await Promise.allSettled(parsed.data.urls.map((url) => checkOne(url)))
  return c.json({
    results: results.map((result, index) => result.status === 'fulfilled'
      ? result.value
      : {
        url: parsed.data.urls[index]!,
        status: null,
        ok: false,
        level: 'broken' as const,
        durationMs: 0,
        errorCode: 'network' as const,
      }),
  })
})
