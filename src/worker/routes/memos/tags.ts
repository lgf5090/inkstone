import { Hono } from 'hono'
import type { Memo } from '@shared/memos/types'
import type { AppBindings } from '../../env'
import { JSON_BODY_LIMITS, readJson } from '../../lib/request'
import { requireMemoUser } from '../../memos/auth'
import { MemosStore } from '../../memos/store'
import { dispatchMemoWebhookEvent } from '../../memos/webhooks'
import { rewriteMemoTagAcrossAccount, type MemoTagRewriteInput } from '../../memos/tag-governance'

export const memoTagRoutes = new Hono<AppBindings>()

memoTagRoutes.use('*', requireMemoUser)

memoTagRoutes.post('/rewrite', async (c) => {
  const body = await readJson<MemoTagRewriteInput>(c, JSON_BODY_LIMITS.small)
  const userId = c.get('userId')
  const store = new MemosStore(c.env.DB, userId)
  const before = new Map<string, Memo>()
  if (typeof body.from === 'string' && body.from) {
    const { results } = await c.env.DB.prepare(
      `SELECT i.id FROM memos_items i JOIN memos_tags t ON t.memo_id = i.id
        WHERE i.user_id = ?1 AND i.deleted_at IS NULL
          AND (t.tag = ?2 OR substr(t.tag, 1, length(?2) + 1) = ?2 || '/')`,
    ).bind(userId, body.from).all<{ id: string }>()
    for (const row of results) {
      const memo = await store.get(row.id)
      if (memo) before.set(row.id, memo)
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
