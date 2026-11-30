import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../../lib/request'
import { requireMemoUser } from '../../memos/auth'
import { scheduleMemoObjectCleanup } from '../../memos/cleanup'
import {
  createSpace,
  deleteSpace,
  listSpaces,
  listSpaceRootMemoIds,
  patchSpace,
  type MemoSpaceDeleteMode,
  type MemoSpaceFields,
} from '../../memos/spaces'
import { MemosStore } from '../../memos/store'
import { dispatchMemoWebhookEvent } from '../../memos/webhooks'

function parseSpaceDeleteMode(value: string | undefined): MemoSpaceDeleteMode {
  if (value === undefined || value === '') return 'unfile'
  if (value === 'unfile' || value === 'delete') return value
  throw ApiError.badRequest('mode must be unfile or delete')
}

export const memoSpaceRoutes = new Hono<AppBindings>()

memoSpaceRoutes.use('*', requireMemoUser)

memoSpaceRoutes.get('/', async (c) => {
  const spaces = await listSpaces(c.env.DB, c.get('userId'))
  return c.json({ spaces })
})

memoSpaceRoutes.post('/', async (c) => {
  const body = await readJson<MemoSpaceFields>(c, JSON_BODY_LIMITS.small)
  const space = await createSpace(c.env.DB, c.get('userId'), body)
  return c.json(space, 201)
})

memoSpaceRoutes.patch('/:id', async (c) => {
  const body = await readJson<MemoSpaceFields>(c, JSON_BODY_LIMITS.small)
  const space = await patchSpace(c.env.DB, c.get('userId'), c.req.param('id'), body)
  if (!space) throw ApiError.notFound('Space not found')
  return c.json(space)
})

memoSpaceRoutes.delete('/:id', async (c) => {
  const mode = parseSpaceDeleteMode(c.req.query('mode'))
  const userId = c.get('userId')
  const store = new MemosStore(c.env.DB, userId)
  const memoIds = await listSpaceRootMemoIds(c.env.DB, userId, c.req.param('id'))
  const before = await Promise.all(memoIds.map((id) => store.get(id)))
  const result = await deleteSpace(c.env.DB, userId, c.req.param('id'), mode)
  if (!result.deleted) throw ApiError.notFound('Space not found')
  if (result.attachmentObjects.length) scheduleMemoObjectCleanup(c, result.attachmentObjects)
  const origin = new URL(c.req.url).origin
  for (const [index, memo] of before.entries()) {
    const current = mode === 'delete' ? memo : await store.get(memoIds[index]!)
    if (!current) continue
    const delivery = dispatchMemoWebhookEvent(
      c.env,
      userId,
      mode === 'delete' ? 'memos.memo.deleted' : 'memos.memo.updated',
      current,
      origin,
    )
    try { c.executionCtx.waitUntil(delivery) } catch (error) { console.warn('[inkstone] Memo space webhook has no execution context', error); void delivery }
  }
  return c.json({ ok: true })
})
