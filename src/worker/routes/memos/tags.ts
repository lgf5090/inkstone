import { Hono } from 'hono'
import type { Memo } from '@shared/memos/types'
import type { AppBindings } from '../../env'
import { JSON_BODY_LIMITS, readJson } from '../../lib/request'
import { requireMemoUser } from '../../memos/auth'
import { MemosStore } from '../../memos/store'
import { dispatchMemoWebhookEvent } from '../../memos/webhooks'
import { listMemoIdsForTag, rewriteMemoTagAcrossAccount, type MemoTagRewriteInput } from '../../memos/tag-governance'

export const memoTagRoutes = new Hono<AppBindings>()

memoTagRoutes.use('*', requireMemoUser)

memoTagRoutes.post('/rewrite', async (c) => {
  const body = await readJson<MemoTagRewriteInput>(c, JSON_BODY_LIMITS.small)
  const userId = c.get('userId')
  const store = new MemosStore(c.env.DB, userId)
  const before = new Map<string, Memo>()
  if (typeof body.from === 'string' && body.from) {
    const memoIds = await listMemoIdsForTag(c.env.DB, userId, body.from)
    for (const id of memoIds) {
      const memo = await store.get(id)
      if (memo) before.set(id, memo)
    }
  }
  const result = await rewriteMemoTagAcrossAccount(c.env.DB, userId, body)
  const origin = new URL(c.req.url).origin
  for (const [id, memo] of before) {
    const current = body.action === 'delete' ? memo : await store.get(id)
    if (!current) continue
    const delivery = dispatchMemoWebhookEvent(
      c.env,
      userId,
      body.action === 'delete' ? 'memos.memo.deleted' : 'memos.memo.updated',
      current,
      origin,
    )
    try { c.executionCtx.waitUntil(delivery) } catch (error) { console.warn('[inkstone] Memo tag webhook has no execution context', error); void delivery }
  }
  return c.json(result)
})
