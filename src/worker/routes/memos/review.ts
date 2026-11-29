import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { clampInt } from '../../lib/request'
import { requireMemoUser } from '../../memos/auth'
import { getMemoReview, getRelatedMemos } from '../../memos/review'

export const memoReviewRoutes = new Hono<AppBindings>()

memoReviewRoutes.use('*', requireMemoUser)

memoReviewRoutes.get('/', async (c) => {
  const mode = c.req.query('mode') ?? 'daily'
  if (mode !== 'daily' && mode !== 'random') throw ApiError.badRequest('mode must be daily or random')
  return c.json(await getMemoReview(c.env.DB, c.get('userId'), {
    mode,
    limit: clampInt(c.req.query('limit'), 1, 100, 20),
    tz: c.req.query('tz') || undefined,
  }))
})

memoReviewRoutes.get('/related/:id', async (c) => {
  return c.json(await getRelatedMemos(
    c.env.DB,
    c.get('userId'),
    c.req.param('id'),
    clampInt(c.req.query('limit'), 1, 100, 20),
  ))
})
