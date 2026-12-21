import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { JSON_BODY_LIMITS, readJson } from '../../lib/request'
import { requireMemoUser } from '../../memos/auth'
import { rewriteMemoTagAcrossAccount, type MemoTagRewriteInput } from '../../memos/tag-governance'
import { scheduleMemoWebhookEvents } from './webhook-dispatch'

export const memoTagRoutes = new Hono<AppBindings>()

memoTagRoutes.use('*', requireMemoUser)

memoTagRoutes.post('/rewrite', async (c) => {
  const body = await readJson<MemoTagRewriteInput>(c, JSON_BODY_LIMITS.small)
  const userId = c.get('userId')
  const { result, events } = await rewriteMemoTagAcrossAccount(c.env.DB, userId, body)
  scheduleMemoWebhookEvents(c, userId, events, new URL(c.req.url).origin)
  return c.json(result)
})