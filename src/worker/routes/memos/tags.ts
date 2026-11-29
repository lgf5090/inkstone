import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { JSON_BODY_LIMITS, readJson } from '../../lib/request'
import { requireMemoUser } from '../../memos/auth'
import { rewriteMemoTagAcrossAccount, type MemoTagRewriteInput } from '../../memos/tag-governance'

export const memoTagRoutes = new Hono<AppBindings>()

memoTagRoutes.use('*', requireMemoUser)

memoTagRoutes.post('/rewrite', async (c) => {
  const body = await readJson<MemoTagRewriteInput>(c, JSON_BODY_LIMITS.small)
  return c.json(await rewriteMemoTagAcrossAccount(c.env.DB, c.get('userId'), body))
})
