import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { JSON_BODY_LIMITS, readJson } from '../../lib/request'
import { requireMemoUser } from '../../memos/auth'
import { runMemoBatch, type MemoBatchInput } from '../../memos/batch'
import { scheduleMemoWebhookEvents } from './webhook-dispatch'

export const memoBatchRoutes = new Hono<AppBindings>()

memoBatchRoutes.use('*', requireMemoUser)

memoBatchRoutes.post('/', async (c) => {
  const body = await readJson<MemoBatchInput>(c, JSON_BODY_LIMITS.small)
  const userId = c.get('userId')
  const { result, events } = await runMemoBatch(c.env.DB, userId, body)
  scheduleMemoWebhookEvents(c, userId, events, new URL(c.req.url).origin)
  return c.json(result)
})