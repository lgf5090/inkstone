import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { isValidId } from '../../lib/id'
import { JSON_BODY_LIMITS, readJson } from '../../lib/request'
import { requireMemoUser } from '../../memos/auth'
import { MemosStore } from '../../memos/store'
import { dispatchMemoWebhookEvent } from '../../memos/webhooks'
import { runMemoBatch, type MemoBatchInput } from '../../memos/batch'

export const memoBatchRoutes = new Hono<AppBindings>()

memoBatchRoutes.use('*', requireMemoUser)

memoBatchRoutes.post('/', async (c) => {
  const body = await readJson<MemoBatchInput>(c, JSON_BODY_LIMITS.small)
  const userId = c.get('userId')
  const store = new MemosStore(c.env.DB, userId)
  const ids = Array.isArray(body.ids)
    ? [...new Set(body.ids.filter((id): id is string => typeof id === 'string' && isValidId(id)))]
    : []
  const before = await Promise.all(ids.map((id) => store.get(id)))
  const result = await runMemoBatch(c.env.DB, userId, body)
  const origin = new URL(c.req.url).origin
  if (body.action === 'trash') {
    for (const memo of before) {
      if (!memo) continue
      const delivery = dispatchMemoWebhookEvent(c.env, userId, 'memos.memo.deleted', memo, origin)
      try { c.executionCtx.waitUntil(delivery) } catch (error) { console.warn('[inkstone] Memo batch webhook has no execution context', error); void delivery }
    }
  } else {
    for (const id of ids) {
      const memo = await store.get(id)
      if (!memo) continue
      const delivery = dispatchMemoWebhookEvent(c.env, userId, 'memos.memo.updated', memo, origin)
      try { c.executionCtx.waitUntil(delivery) } catch (error) { console.warn('[inkstone] Memo batch webhook has no execution context', error); void delivery }
    }
  }
  return c.json(result)
})
