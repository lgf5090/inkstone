import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { JSON_BODY_LIMITS, readJson } from '../../lib/request'
import { requireMemoUser } from '../../memos/auth'
import { runMemoBatch, type MemoBatchInput } from '../../memos/batch'

export const memoBatchRoutes = new Hono<AppBindings>()

memoBatchRoutes.use('*', requireMemoUser)

memoBatchRoutes.post('/', async (c) => {
  const body = await readJson<MemoBatchInput>(c, JSON_BODY_LIMITS.small)
  return c.json(await runMemoBatch(c.env.DB, c.get('userId'), body))
})
