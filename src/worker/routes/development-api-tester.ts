import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  MockRouteInputSchema,
  MockRouteUpdateSchema,
  CreateWorkspaceSchema,
  HistoryAppendSchema,
  HistoryPinSchema,
  StatePutSchema,
  UpdateWorkspaceSchema,
  WorkspaceIdQuerySchema,
  HISTORY_JSON_LIMIT,
  STATE_JSON_LIMIT,
} from '@shared/development/api-tester/schemas'
import {
  API_TESTER_STATE_VERSION,
  HISTORY_BULK_RATE_LIMIT,
  HISTORY_RATE_LIMIT,
  STATE_RATE_LIMIT,
  STATE_READ_RATE_LIMIT,
  WORKSPACE_WRITE_RATE_LIMIT,
} from '@shared/development/api-tester/limits'
import type {
  ApiTesterStateData,
  ApiTesterStateResponse,
  HistoryEntry,
} from '@shared/development/api-tester/types'
import { fileIdsOfState } from '@shared/development/api-tester/state'
import type { AppBindings } from '../env'
import { ApiError, errorLogContext } from '../lib/errors'
import { readJson } from '../lib/request'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import { requireAuth } from '../middleware/auth'
import { sealHistory, sealState, openState, openHistory } from '../development/api-tester/crypto'
import { relayRoutes } from '../development/api-tester/relay'
import { oauthRoutes } from '../development/api-tester/oauth'
import { wsRoutes } from '../development/api-tester/ws'
import { deleteOwnedFiles, fileRoutes } from '../development/api-tester/files'
import {
  createMockRoute,
  deleteMockRoute,
  listMockWorkspace,
  updateMockRoute,
} from '../development/api-tester/mock-store'
import {
  assertWorkspace,
  clearHistory,
  createWorkspace,
  deleteHistoryEntry,
  deleteWorkspace,
  ensureDefaultWorkspace,
  getStateRow,
  insertHistory,
  listHistoryRows,
  saveState,
  setHistoryPinned,
  updateWorkspace,
} from '../development/api-tester/store'

export const developmentApiTesterRoutes = new Hono<AppBindings>()

developmentApiTesterRoutes.use('*', requireAuth)
developmentApiTesterRoutes.route('/', relayRoutes)
developmentApiTesterRoutes.route('/', oauthRoutes)
developmentApiTesterRoutes.route('/', wsRoutes)
developmentApiTesterRoutes.route('/', fileRoutes)

function userIdOf(c: Context<AppBindings>): string {
  return c.get('userId')
}

async function parseBody<T>(c: Context<AppBindings>, schema: z.ZodType<T>, limit: number): Promise<T> {
  const raw = await readJson<unknown>(c, limit)
  const result = schema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    const path = issue?.path.join('.') || 'body'
    throw ApiError.badRequest(`${path}: ${issue?.message ?? 'Invalid value'}`)
  }
  return result.data
}

function workspaceIdOf(c: Context<AppBindings>): string {
  const parsed = WorkspaceIdQuerySchema.safeParse({ workspaceId: c.req.query('workspaceId') })
  if (!parsed.success) throw ApiError.badRequest('workspaceId is required')
  return parsed.data.workspaceId
}

developmentApiTesterRoutes.get('/workspaces', async (c) => {
  return c.json(await ensureDefaultWorkspace(c.env.DB, userIdOf(c)))
})

developmentApiTesterRoutes.post('/workspaces', async (c) => {
  const userId = userIdOf(c)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-workspaces:${userId}`, ...WORKSPACE_WRITE_RATE_LIMIT }]),
    'Too many workspace changes',
  )
  const input = await parseBody(c, CreateWorkspaceSchema, 4 * 1024)
  return c.json(await createWorkspace(c.env.DB, userId, input))
})

developmentApiTesterRoutes.put('/workspaces/:id', async (c) => {
  const userId = userIdOf(c)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-workspaces:${userId}`, ...WORKSPACE_WRITE_RATE_LIMIT }]),
    'Too many workspace changes',
  )
  const input = await parseBody(c, UpdateWorkspaceSchema, 4 * 1024)
  return c.json(await updateWorkspace(c.env.DB, userId, c.req.param('id'), input))
})

developmentApiTesterRoutes.delete('/workspaces/:id', async (c) => {
  const userId = userIdOf(c)
  const workspaceId = c.req.param('id')
  await assertWorkspace(c.env.DB, userId, workspaceId)

  let fileIds: string[] = []
  const row = await getStateRow(c.env.DB, userId, workspaceId)
  if (row) {
    try {
      fileIds = fileIdsOfState(await openState<ApiTesterStateData>(c.env, workspaceId, row.data))
    } catch (error) {
      // A state that cannot be opened is still deletable; its objects will expire on their own.
      console.warn('[inkstone] API Tester workspace files could not be listed for deletion', errorLogContext(error))
    }
  }

  // The files go first: a failure after the workspace row is gone would leave objects nothing points
  // at, and the reader would never learn which ones. The cleanup itself runs after the response so a
  // large state does not hold the request open.
  c.executionCtx.waitUntil(deleteOwnedFiles(c.env, userId, fileIds))
  const workspaces = await deleteWorkspace(c.env.DB, userId, workspaceId)
  return c.json(workspaces)
})

developmentApiTesterRoutes.get('/state', async (c) => {
  const userId = userIdOf(c)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-state-read:${userId}`, ...STATE_READ_RATE_LIMIT }]),
    'Too many workspace loads',
  )
  const workspaceId = workspaceIdOf(c)
  await assertWorkspace(c.env.DB, userId, workspaceId)
  const row = await getStateRow(c.env.DB, userId, workspaceId)
  if (!row) throw ApiError.notFound('This workspace has not been saved yet')
  const data = await openState<ApiTesterStateData>(c.env, workspaceId, row.data)
  const response: ApiTesterStateResponse = { data, rev: row.rev, updatedAt: row.updated_at }
  return c.json(response)
})

developmentApiTesterRoutes.put('/state', async (c) => {
  const userId = userIdOf(c)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-state:${userId}`, ...STATE_RATE_LIMIT }]),
    'Too many workspace saves',
  )
  const input = await parseBody(c, StatePutSchema, STATE_JSON_LIMIT)
  // A newer client may have written fields this build does not understand; accepting the write would
  // silently drop them. Refusing is the only answer that keeps the newer copy intact.
  if (input.data.version > API_TESTER_STATE_VERSION) {
    throw new ApiError(
      409,
      'apitester_state_version_unsupported',
      'This workspace was saved by a newer client and cannot be overwritten',
    )
  }
  await assertWorkspace(c.env.DB, userId, input.workspaceId)
  const sealed = await sealState(c.env, input.workspaceId, input.data)
  const result = await saveState(c.env.DB, userId, input.workspaceId, sealed, input.rev)
  return c.json(result)
})

developmentApiTesterRoutes.get('/history', async (c) => {
  const userId = userIdOf(c)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-history-bulk:${userId}`, ...HISTORY_BULK_RATE_LIMIT }]),
    'Too many history reads',
  )
  const workspaceId = workspaceIdOf(c)
  await assertWorkspace(c.env.DB, userId, workspaceId)
  const rows = await listHistoryRows(c.env.DB, userId, workspaceId)
  const history: HistoryEntry[] = []
  // Decrypt in small batches: opening a hundred rows at once would burst the credential vault.
  for (let index = 0; index < rows.length; index += 10) {
    const batch = await Promise.all(
      rows.slice(index, index + 10).map((entry) => openHistory<HistoryEntry>(c.env, entry.id, entry.data)),
    )
    history.push(...batch.map((entry, offset) => ({ ...entry, pinned: Boolean(rows[index + offset]?.pinned) })))
  }
  return c.json(history)
})

developmentApiTesterRoutes.put('/history/:id/pin', async (c) => {
  const userId = userIdOf(c)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-history:${userId}`, ...HISTORY_RATE_LIMIT }]),
    'Too many history changes',
  )
  const input = await parseBody(c, HistoryPinSchema, 4 * 1024)
  await assertWorkspace(c.env.DB, userId, input.workspaceId)
  const result = await setHistoryPinned(
    c.env.DB,
    userId,
    input.workspaceId,
    c.req.param('id'),
    input.pinned,
  )
  if (result === 'not_found') throw ApiError.notFound('History entry not found')
  if (result === 'limit') {
    throw new ApiError(400, 'apitester_history_pin_limit', 'Too many pinned history entries')
  }
  return c.json({ ok: true })
})

developmentApiTesterRoutes.post('/history', async (c) => {
  const userId = userIdOf(c)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-history:${userId}`, ...HISTORY_RATE_LIMIT }]),
    'Too many history writes',
  )
  const input = await parseBody(c, HistoryAppendSchema, HISTORY_JSON_LIMIT)
  await assertWorkspace(c.env.DB, userId, input.workspaceId)
  const ciphertext = await sealHistory(c.env, input.entry.id, input.entry.data)
  await insertHistory(c.env.DB, userId, input.workspaceId, {
    id: input.entry.id,
    ts: input.entry.ts,
    ciphertext,
  })
  return c.json({ ok: true })
})

developmentApiTesterRoutes.delete('/history/:id', async (c) => {
  const userId = userIdOf(c)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-history:${userId}`, ...HISTORY_RATE_LIMIT }]),
    'Too many history changes',
  )
  const workspaceId = workspaceIdOf(c)
  await assertWorkspace(c.env.DB, userId, workspaceId)
  const removed = await deleteHistoryEntry(c.env.DB, userId, workspaceId, c.req.param('id'))
  if (!removed) throw ApiError.notFound('History entry not found')
  return c.json({ ok: true })
})

developmentApiTesterRoutes.delete('/history', async (c) => {
  const userId = userIdOf(c)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-history-bulk:${userId}`, ...HISTORY_BULK_RATE_LIMIT }]),
    'Too many history changes',
  )
  const workspaceId = workspaceIdOf(c)
  await assertWorkspace(c.env.DB, userId, workspaceId)
  await clearHistory(c.env.DB, userId, workspaceId)
  return c.json({ ok: true })
})

developmentApiTesterRoutes.get('/mocks', async (c) => {
  const workspaceId = workspaceIdOf(c)
  await assertWorkspace(c.env.DB, userIdOf(c), workspaceId)
  return c.json(await listMockWorkspace(c.env.DB, workspaceId))
})

developmentApiTesterRoutes.post('/mocks', async (c) => {
  const userId = userIdOf(c)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-workspaces:${userId}`, ...WORKSPACE_WRITE_RATE_LIMIT }]),
    'Too many mock changes',
  )
  const input = await parseBody(c, MockRouteInputSchema, 128 * 1024)
  await assertWorkspace(c.env.DB, userId, input.workspaceId)
  return c.json(await createMockRoute(c.env.DB, input))
})

developmentApiTesterRoutes.put('/mocks/:id', async (c) => {
  const userId = userIdOf(c)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-workspaces:${userId}`, ...WORKSPACE_WRITE_RATE_LIMIT }]),
    'Too many mock changes',
  )
  const workspaceId = workspaceIdOf(c)
  await assertWorkspace(c.env.DB, userId, workspaceId)
  const input = await parseBody(c, MockRouteUpdateSchema, 128 * 1024)
  return c.json(await updateMockRoute(c.env.DB, workspaceId, c.req.param('id'), input))
})

developmentApiTesterRoutes.delete('/mocks/:id', async (c) => {
  const userId = userIdOf(c)
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{ key: `apitester-workspaces:${userId}`, ...WORKSPACE_WRITE_RATE_LIMIT }]),
    'Too many mock changes',
  )
  const workspaceId = workspaceIdOf(c)
  await assertWorkspace(c.env.DB, userId, workspaceId)
  return c.json(await deleteMockRoute(c.env.DB, workspaceId, c.req.param('id')))
})
