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
  loadSpaceRootRows,
  patchSpace,
  type MemoSpaceDeleteMode,
  type MemoSpaceFields,
} from '../../memos/spaces'
import { hydrateMemos } from '../../memos/store/hydrate'
import type { MemoWebhookEvent } from '../../memos/webhooks'
import { scheduleMemoWebhookEvents } from './webhook-dispatch'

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
  const spaceId = c.req.param('id')
  const now = Math.floor(Date.now() / 1000)
  const rootRows = await loadSpaceRootRows(c.env.DB, userId, spaceId)
  const before = await hydrateMemos(c.env.DB, userId, rootRows)
  const result = await deleteSpace(c.env.DB, userId, spaceId, mode, now)
  if (!result.deleted) throw ApiError.notFound('Space not found')
  if (result.attachmentObjects.length) scheduleMemoObjectCleanup(c, result.attachmentObjects)
  const origin = new URL(c.req.url).origin
  const events: MemoWebhookEvent[] = before.map((memo) => mode === 'delete'
    ? { activityType: 'memos.memo.deleted', memo }
    : { activityType: 'memos.memo.updated', memo: { ...memo, spaceId: null, updatedAt: Math.max(now, memo.updatedAt + 1) } })
  scheduleMemoWebhookEvents(c, userId, events, origin)
  return c.json({ ok: true })
})