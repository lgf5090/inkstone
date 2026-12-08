import { Hono, type Context } from 'hono'
import { z } from 'zod'
import {
  AgentChatSchema,
  AiChatSchema,
  ConnectionFlagsSchema,
  ConnectionOrderSchema,
  ConnectionUnlockSchema,
  CreateConnectionSchema,
  D1DatabasesSchema,
  DatabaseIdSchema,
  DatabaseSettingsSchema,
  ExportCreateSchema,
  HistoryQuerySchema,
  QueryBatchSchema,
  QuerySchema,
  SavedQueryCreateSchema,
  SavedQueryUpdateSchema,
  TestConnectionSchema,
  TransactionSchema,
  UpdateConnectionSchema,
} from '@shared/development/database/schemas'
import {
  D1_NATIVE_IMPORT_MAX_BYTES,
  MAX_AI_MESSAGE_CHARS,
  MAX_AI_MESSAGES,
  MAX_CONNECTIONS,
  MAX_EXPORT_BYTES,
  MAX_HISTORY_SQL_LENGTH,
  MAX_QUERY_BYTES,
  MAX_SAVED_QUERIES,
  MAX_SAVED_SQL_LENGTH,
  MAX_SQL_LENGTH,
  type TursoPlatformAccessInput,
} from '@shared/development/database/types'
import { maskSqlForHistory, splitSqlStatements } from '@shared/development/database/sql-utils'
import { utf8ByteLength } from '@shared/text-utils'
import type { AppBindings } from '../env'
import { newId } from '../lib/id'
import { isValidId } from '../lib/id'
import { ApiError, errorLogContext } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson, requestClientIp } from '../lib/request'
import { acquireAttemptLease, acquireAttemptSlot, assertAttemptBudget, consumeAttemptBudget, consumeCallerBudget, releaseAttemptKey, ThrottleError } from '../lib/throttle'
import { requireAuth } from '../middleware/auth'
import { D1_REQUEST_TIMEOUT_MS, executeD1Query, listD1DatabasePage, listD1Databases } from '../development/database/d1'
import {
  createD1Database,
  deleteD1Database,
  getD1TimeTravelInfo,
  pollD1SqlImport,
  requestD1Export,
  restoreD1Bookmark,
  startD1SqlImport,
} from '../development/database/platform'
import { databaseAiStatus, streamDatabaseAgent, streamDatabaseAi, streamResponse } from '../development/database/ai'
import {
  assertTursoUrl,
  decodeTursoConnectionSecret,
  encodeTursoConnectionSecret,
  executeTursoQuery,
} from '../development/database/turso'
import {
  createTursoDatabase,
  createTursoDatabaseToken,
  createTursoPlatformToken,
  deleteTursoDatabase,
  getTursoPlatformOverview,
  listTursoPlatformTokens,
  revokeTursoPlatformToken,
  TursoPlatformError,
} from '../development/database/turso-platform'
import {
  executeBatch,
  executeQuery,
  executeTransaction,
  failureFromError,
  failureToApiError,
  QueryFailure,
  assertWritePolicy,
  resolveQueryTarget,
} from '../development/database/query'
import type { QueryTarget } from '../development/database/query'
import {
  clearHistory,
  countConnections,
  countSavedQueries,
  deleteConnection,
  deleteExport,
  deleteSavedQuery,
  findConnection,
  findExport,
  findMissingConnectionIds,
  findSavedQuery,
  getSettings,
  insertConnection,
  insertExport,
  insertSavedQuery,
  listConnections,
  listHistory,
  listSavedQueries,
  listExports,
  recordHistory,
  saveConnectionGuard,
  saveSettings,
  toConnectionView,
  updateConnection,
  updateConnectionFlags,
  updateConnectionOrder,
  updateSavedQuery,
} from '../development/database/store'
import type { ConnectionPatch, ConnectionRecord, ExportRecord } from '../development/database/store'
import { openConnectionSecret, sealConnectionSecret } from '../development/database/credentials'
import {
  assertExportSize,
  cleanupExpiredExports,
  deleteExportObject,
  deleteExportObjectBestEffort,
  EXPORT_CONTENT_TYPES,
  exportContentDisposition,
  exportFileView,
  putExport,
  readExportObject,
} from '../development/database/r2'

export const developmentDatabaseRoutes = new Hono<AppBindings>()

developmentDatabaseRoutes.use('*', requireAuth)

const CONNECTION_BODY_LIMIT = 64 * 1024
const QUERY_BODY_LIMIT = MAX_SQL_LENGTH * 2 + 64 * 1024
const BATCH_BODY_LIMIT = MAX_QUERY_BYTES
const SAVED_QUERY_BODY_LIMIT = MAX_SAVED_SQL_LENGTH * 2 + 64 * 1024
const EXPORT_BODY_LIMIT = MAX_EXPORT_BYTES * 2
const SETTINGS_BODY_LIMIT = JSON_BODY_LIMITS.small
const MAX_JSON_ESCAPED_BYTES_PER_CHAR = 6
const AI_BODY_LIMIT = MAX_AI_MESSAGE_CHARS * MAX_JSON_ESCAPED_BYTES_PER_CHAR * 3 + JSON_BODY_LIMITS.small
const AGENT_BODY_LIMIT = MAX_AI_MESSAGES * MAX_AI_MESSAGE_CHARS * MAX_JSON_ESCAPED_BYTES_PER_CHAR + JSON_BODY_LIMITS.small
const D1_IMPORT_BODY_LIMIT = D1_NATIVE_IMPORT_MAX_BYTES * 2 + 64 * 1024
const TURSO_PLATFORM_BODY_LIMIT = 16 * 1024

const MINUTE_MS = 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1_000
const MAX_CONCURRENT_QUERIES = 2
// A Worker killed mid-query never reaches its finally block. Queries time out at 30 s, so a 90 s
// lease is long enough for a slow-but-alive request and short enough that a leaked slot does not
// lock the user out for ten minutes.
const QUERY_SLOT_TTL_MS = 90 * 1000
const ACCOUNT_LOCK_TTL_MS = 2 * MINUTE_MS
const MAX_EXPORT_FILES = 20
const MAX_EXPORT_TOTAL_BYTES = 64 * 1024 * 1024
const MAX_EXPORT_UPLOADS_PER_DAY = 20
const WORK_BUDGETS = {
  query: { maxAttempts: 120, windowMs: MINUTE_MS },
  'query-batch': { maxAttempts: 30, windowMs: MINUTE_MS },
  'query-transaction': { maxAttempts: 20, windowMs: MINUTE_MS },
  ai: { maxAttempts: 12, windowMs: MINUTE_MS },
  agent: { maxAttempts: 8, windowMs: MINUTE_MS },
  connections: { maxAttempts: 60, windowMs: MINUTE_MS },
  'connections-test': { maxAttempts: 20, windowMs: MINUTE_MS },
  'd1-platform': { maxAttempts: 30, windowMs: MINUTE_MS },
  'd1-transfer': { maxAttempts: 90, windowMs: MINUTE_MS },
  'turso-platform': { maxAttempts: 30, windowMs: MINUTE_MS },
  exports: { maxAttempts: 60, windowMs: MINUTE_MS },
} as const

type WorkBudgetKind = keyof typeof WORK_BUDGETS

function userIdOf(c: Context<AppBindings>): string {
  return c.get('userId')
}

function enforceWorkBudget(c: Context<AppBindings>, kind: WorkBudgetKind): Promise<void> {
  return consumeCallerBudget(
    c.env.DB,
    `development-database-${kind}`,
    userIdOf(c),
    requestClientIp(c),
    WORK_BUDGETS[kind],
    'Too many development database requests',
  )
}

async function releaseDatabaseLock(c: Context<AppBindings>, key: string, operation: string): Promise<void> {
  try {
    await releaseAttemptKey(c.env.DB, key)
  } catch (error) {
    // The lock has a short TTL, so a failed release must not replace the query/export result. The stale
    // row is reclaimed by the next acquisition once that TTL passes.
    console.warn(`[inkstone] Releasing a development database ${operation} lock failed:`, errorLogContext(error))
  }
}

async function acquireQuerySlot(c: Context<AppBindings>): Promise<string> {
  const userId = userIdOf(c)
  const prefix = `development-database-query-active:${userId}:`
  const key = `${prefix}${newId()}`
  await assertAttemptBudget(async () => {
    const acquired = await acquireAttemptSlot(c.env.DB, {
      key,
      prefix,
      limit: MAX_CONCURRENT_QUERIES,
      ttlMs: QUERY_SLOT_TTL_MS,
    })
    if (!acquired) throw new ThrottleError(1_000)
  }, 'Too many concurrent development database queries')
  return key
}

async function withQuerySlot<T>(c: Context<AppBindings>, run: () => Promise<T>): Promise<T> {
  const key = await acquireQuerySlot(c)
  try {
    return await run()
  } finally {
    await releaseDatabaseLock(c, key, 'query slot')
  }
}

async function acquireAccountLock(
  c: Context<AppBindings>,
  key: string,
  operation: string,
): Promise<() => Promise<void>> {
  await assertAttemptBudget(async () => {
    const acquired = await acquireAttemptLease(c.env.DB, { key, ttlMs: ACCOUNT_LOCK_TTL_MS })
    if (!acquired) throw new ThrottleError(1_000)
  }, `Another development database ${operation} is already being prepared`)
  return () => releaseDatabaseLock(c, key, operation)
}

function enforceDailyExportBudget(c: Context<AppBindings>): Promise<void> {
  return assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [{
    key: `development-database-exports-daily:${userIdOf(c)}`,
    maxAttempts: MAX_EXPORT_UPLOADS_PER_DAY,
    windowMs: DAY_MS,
  }]), 'The daily development database export upload limit has been reached')
}

function assertExportStorageQuota(records: readonly ExportRecord[], incomingSize: number): void {
  if (records.length >= MAX_EXPORT_FILES) {
    throw new ApiError(429, 'quota_exceeded', `Exports are limited to ${MAX_EXPORT_FILES} files per account`, { retryAfter: 60 })
  }
  const retainedBytes = records.reduce((total, record) => total + record.size, 0)
  if (retainedBytes + incomingSize > MAX_EXPORT_TOTAL_BYTES) {
    throw new ApiError(429, 'quota_exceeded', `Exports are limited to ${MAX_EXPORT_TOTAL_BYTES / (1024 * 1024)} MB in total`, { retryAfter: 60 })
  }
}

async function parseBody<T>(
  c: Context<AppBindings>,
  schema: z.ZodType<T>,
  limit: number,
): Promise<T> {
  const raw = await readJson<unknown>(c, limit)
  const result = schema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    const path = issue?.path.join('.') || 'body'
    throw ApiError.badRequest(`${path}: ${issue?.message ?? 'Invalid value'}`)
  }
  return result.data
}

function pathId(c: Context<AppBindings>): string {
  const id = c.req.param('id')
  if (!isValidId(id)) throw ApiError.badRequest('Invalid id')
  return id
}

async function requireConnection(
  c: Context<AppBindings>,
  id: string,
): Promise<ConnectionRecord> {
  const connection = await findConnection(c.env.DB, userIdOf(c), id)
  if (!connection) throw ApiError.notFound('Database connection not found')
  return connection
}

async function recordQueryRun(
  c: Context<AppBindings>,
  connectionId: string,
  sql: string,
  durationMs: number,
  error: string | null,
): Promise<void> {
  const userId = userIdOf(c)
  try {
    const settings = await getSettings(c.env.DB, userId)
    const now = Date.now()
    await recordHistory(
      c.env.DB,
      userId,
      {
        id: newId(),
        connectionId,
        query: maskSqlForHistory(sql).slice(0, MAX_HISTORY_SQL_LENGTH),
        executedAt: now,
        durationMs,
        error,
      },
      settings.historyLimit,
      now,
    )
  } catch (cause) {
    console.warn('[inkstone] Recording development database history failed:', errorLogContext(cause))
  }
}

/**
 * History is auxiliary: in a real Worker it runs after the response via waitUntil, while tests and
 * other contexts without an ExecutionContext still await it so the next request sees the row.
 */
async function queueQueryHistory(
  c: Context<AppBindings>,
  connectionId: string,
  sql: string,
  durationMs: number,
  error: string | null,
): Promise<void> {
  const task = recordQueryRun(c, connectionId, sql, durationMs, error)
  try {
    c.executionCtx.waitUntil(task)
  } catch {
    await task
  }
}

function queryFailure(error: unknown): never {
  if (error instanceof QueryFailure) throw failureToApiError(error)
  if (error instanceof ApiError) throw error
  throw failureToApiError(failureFromError(error))
}

developmentDatabaseRoutes.get('/health', (c) => c.json({ ok: true, data: { ready: true } }))

developmentDatabaseRoutes.get('/connections', async (c) => {
  const connections = await listConnections(c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: connections.map(toConnectionView) })
})

developmentDatabaseRoutes.post('/connections', async (c) => {
  await enforceWorkBudget(c, 'connections')
  const userId = userIdOf(c)
  const body = await parseBody(c, CreateConnectionSchema, CONNECTION_BODY_LIMIT)
  let tursoUrl = ''
  if (body.type === 'turso') {
    try {
      tursoUrl = assertTursoUrl(body.tursoUrl)
    } catch (error) {
      throw ApiError.badRequest(error instanceof Error ? error.message : 'The Turso URL is not valid')
    }
  }
  const release = await acquireAccountLock(c, `development-database-connection-lock:${userId}`, 'connection')
  try {
    if ((await countConnections(c.env.DB, userId)) >= MAX_CONNECTIONS) {
      throw new ApiError(400, 'database_connection_limit', `Connections are limited to ${MAX_CONNECTIONS} per account`)
    }
    const secret = body.secret.trim()
    if (!secret) throw ApiError.badRequest('The credential cannot be blank')
    const id = newId()
    const secretCiphertext = await sealConnectionSecret(c.env, id, secret)
    const now = Date.now()
    await insertConnection(c.env.DB, userId, {
      id,
      name: body.name,
      type: body.type,
      d1AccountId: body.type === 'd1' ? body.d1AccountId : '',
      d1DatabaseId: body.type === 'd1' ? body.d1DatabaseId : '',
      d1DatabaseName: body.type === 'd1' ? (body.d1DatabaseName ?? '') : '',
      tursoUrl,
      secretCiphertext,
      createdAt: now,
      updatedAt: now,
    })
    const connection = await requireConnection(c, id)
    return c.json({ ok: true, data: toConnectionView(connection) })
  } finally {
    await release()
  }
})

developmentDatabaseRoutes.post('/connections/test', async (c) => {
  await enforceWorkBudget(c, 'connections-test')
  const body = await parseBody(c, TestConnectionSchema, CONNECTION_BODY_LIMIT)
  const started = Date.now()
  if (body.type === 'd1') {
    let accountId = body.d1AccountId ?? ''
    let databaseId = body.d1DatabaseId ?? ''
    let apiToken = body.secret ?? ''
    if (body.connectionId) {
      const connection = await requireConnection(c, body.connectionId)
      if (connection.type !== 'd1') throw ApiError.badRequest('The saved connection is not a D1 connection')
      accountId ||= connection.d1AccountId
      databaseId ||= connection.d1DatabaseId
      if (!apiToken) apiToken = await openConnectionSecret(c.env, connection.id, connection.secretCiphertext)
    }
    try {
      // Connection tests are user-initiated and must not hang until the Worker is killed.
      await executeD1Query({ accountId, databaseId, apiToken, sql: 'SELECT 1', signal: AbortSignal.timeout(D1_REQUEST_TIMEOUT_MS) })
      return c.json({ ok: true, data: { ok: true, latencyMs: Date.now() - started } })
    } catch (error) {
      queryFailure(failureFromError(error, [apiToken]))
    }
  }
  let url = body.tursoUrl ?? ''
  let token = body.secret ?? ''
  if (body.connectionId) {
    const connection = await requireConnection(c, body.connectionId)
    if (connection.type !== 'turso') throw ApiError.badRequest('The saved connection is not a Turso connection')
    url ||= connection.tursoUrl
    if (!token) token = await openConnectionSecret(c.env, connection.id, connection.secretCiphertext)
  }
  try {
    assertTursoUrl(url)
    await executeTursoQuery({ url, token, sql: 'SELECT 1', signal: AbortSignal.timeout(D1_REQUEST_TIMEOUT_MS) })
    return c.json({ ok: true, data: { ok: true, latencyMs: Date.now() - started } })
  } catch (error) {
    queryFailure(failureFromError(error, [token]))
  }
})

developmentDatabaseRoutes.patch('/connections/:id', async (c) => {
  await enforceWorkBudget(c, 'connections')
  const id = pathId(c)
  const body = await parseBody(c, UpdateConnectionSchema, CONNECTION_BODY_LIMIT)
  const existing = await requireConnection(c, id)
  const patch: ConnectionPatch = {}
  if (body.name !== undefined) patch.name = body.name
  if (existing.type === 'd1') {
    if (body.d1AccountId !== undefined) patch.d1AccountId = body.d1AccountId
    if (body.d1DatabaseId !== undefined) patch.d1DatabaseId = body.d1DatabaseId
    if (body.d1DatabaseName !== undefined) patch.d1DatabaseName = body.d1DatabaseName
  } else {
    if (body.tursoUrl !== undefined) {
      try {
        assertTursoUrl(body.tursoUrl)
      } catch (error) {
        throw ApiError.badRequest(error instanceof Error ? error.message : 'The Turso URL is not valid')
      }
      patch.tursoUrl = body.tursoUrl
    }
  }
  if (body.secret !== undefined) {
    if (body.secret === '') {
      patch.secretCiphertext = ''
    } else {
      const secret = body.secret.trim()
      if (!secret) throw ApiError.badRequest('The credential cannot be blank')
      patch.secretCiphertext = await sealConnectionSecret(c.env, existing.id, secret)
    }
  }
  if (Object.keys(patch).length > 0) {
    await updateConnection(c.env.DB, userIdOf(c), id, patch, Date.now())
  }
  const connection = await requireConnection(c, id)
  return c.json({ ok: true, data: toConnectionView(connection) })
})

developmentDatabaseRoutes.delete('/connections/:id', async (c) => {
  await enforceWorkBudget(c, 'connections')
  const id = pathId(c)
  const deleted = await deleteConnection(c.env.DB, userIdOf(c), id)
  if (!deleted) throw ApiError.notFound('Database connection not found')
  return c.json({ ok: true, data: { deleted: true } })
})

developmentDatabaseRoutes.put('/connections/order', async (c) => {
  await enforceWorkBudget(c, 'connections')
  const userId = userIdOf(c)
  const body = await parseBody(c, ConnectionOrderSchema, CONNECTION_BODY_LIMIT)
  if (new Set(body.ids).size !== body.ids.length) {
    throw ApiError.badRequest('Connection ids must be unique')
  }
  const missing = await findMissingConnectionIds(c.env.DB, userId, body.ids)
  if (missing.length > 0) {
    throw ApiError.badRequest('Some connections do not exist', { missing })
  }
  await updateConnectionOrder(c.env.DB, userId, body.ids)
  return c.json({ ok: true, data: { updated: true } })
})

developmentDatabaseRoutes.patch('/connections/:id/flags', async (c) => {
  await enforceWorkBudget(c, 'connections')
  const id = pathId(c)
  const body = await parseBody(c, ConnectionFlagsSchema, CONNECTION_BODY_LIMIT)
  await requireConnection(c, id)
  if (body.isFavorite !== undefined || body.isPinned !== undefined) {
    await updateConnectionFlags(c.env.DB, userIdOf(c), id, {
      ...(body.isFavorite !== undefined ? { isFavorite: body.isFavorite } : {}),
      ...(body.isPinned !== undefined ? { isPinned: body.isPinned } : {}),
    }, Date.now())
  }
  if (body.readOnly !== undefined || body.production !== undefined) {
    await saveConnectionGuard(
      c.env.DB,
      userIdOf(c),
      id,
      {
        ...(body.readOnly !== undefined ? { readOnly: body.readOnly } : {}),
        ...(body.production !== undefined ? { production: body.production } : {}),
        ...(body.readOnly === true ? { unlockedUntil: 0 } : {}),
      },
      Date.now(),
    )
  }
  const connection = await requireConnection(c, id)
  return c.json({ ok: true, data: toConnectionView(connection) })
})

developmentDatabaseRoutes.post('/connections/:id/unlock', async (c) => {
  await enforceWorkBudget(c, 'connections')
  const id = pathId(c)
  const body = await parseBody(c, ConnectionUnlockSchema, CONNECTION_BODY_LIMIT)
  await requireConnection(c, id)
  const minutes = body.minutes
  await saveConnectionGuard(
    c.env.DB,
    userIdOf(c),
    id,
    { unlockedUntil: minutes > 0 ? Date.now() + minutes * 60_000 : 0 },
    Date.now(),
  )
  const connection = await requireConnection(c, id)
  return c.json({ ok: true, data: toConnectionView(connection) })
})

developmentDatabaseRoutes.post('/d1/databases', async (c) => {
  await enforceWorkBudget(c, 'connections-test')
  const body = await parseBody(c, D1DatabasesSchema, CONNECTION_BODY_LIMIT)
  let accountId: string
  let apiToken: string
  if (body.connectionId) {
    const connection = await requireConnection(c, body.connectionId)
    if (connection.type !== 'd1') {
      throw ApiError.badRequest('The saved connection is not a D1 connection')
    }
    accountId = connection.d1AccountId
    apiToken = await openConnectionSecret(c.env, connection.id, connection.secretCiphertext)
  } else {
    accountId = body.accountId ?? ''
    apiToken = body.apiToken ?? ''
    if (!accountId || !apiToken) {
      throw ApiError.badRequest('Provide connectionId or accountId with apiToken')
    }
  }
  try {
    const databases = await listD1Databases({ accountId, apiToken })
    return c.json({ ok: true, data: { databases } })
  } catch (error) {
    queryFailure(failureFromError(error, [apiToken]))
  }
})

const D1DatabaseIdSchema = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9-]+$/, 'Invalid database id')
const D1BookmarkSchema = z.string().min(1).max(512).regex(/^[A-Za-z0-9_-]+$/, 'Invalid bookmark')
const D1DatabasePageSchema = z
  .object({
    accountId: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/).optional(),
    apiToken: z.string().min(1).max(4_096).optional(),
    connectionId: DatabaseIdSchema.optional(),
    page: z.number().int().min(1).max(10_000).default(1),
    perPage: z.number().int().min(10).max(100).default(20),
    name: z.string().trim().max(200).optional(),
  })
  .refine(
    (value) => Boolean(value.connectionId) || Boolean(value.accountId && value.apiToken),
    'Provide connectionId or accountId with apiToken',
  )
const D1CreateDatabaseSchema = z
  .object({
    connectionId: DatabaseIdSchema.optional(),
    accountId: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/).optional(),
    apiToken: z.string().min(1).max(4_096).optional(),
    name: z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, 'Invalid database name'),
  })
  .refine(
    (value) => Boolean(value.connectionId) || Boolean(value.accountId && value.apiToken),
    'Provide connectionId or accountId with apiToken',
  )
const D1DeleteDatabaseSchema = z.object({
  connectionId: DatabaseIdSchema,
  databaseId: D1DatabaseIdSchema,
  confirmDelete: z.literal(true),
})
const D1TimeTravelSchema = z.object({
  connectionId: DatabaseIdSchema,
  timestamp: z.string().datetime({ offset: true }).max(64)
    .refine((value) => Date.parse(value) <= Date.now(), 'Time Travel timestamp cannot be in the future')
    .refine((value) => Date.parse(value) >= Date.now() - 30 * DAY_MS, 'Time Travel timestamp is outside the 30 day retention window')
    .optional(),
})
const D1RestoreSchema = z.object({
  connectionId: DatabaseIdSchema,
  bookmark: D1BookmarkSchema,
  confirmDestructive: z.literal(true),
})
const D1ExportSchema = z.object({
  connectionId: DatabaseIdSchema,
  currentBookmark: D1BookmarkSchema.optional(),
})
const D1ImportSchema = z.object({
  connectionId: DatabaseIdSchema,
  sql: z.string().min(1).max(D1_NATIVE_IMPORT_MAX_BYTES),
  confirmImport: z.literal(true),
})
const D1ImportPollSchema = z.object({
  connectionId: DatabaseIdSchema,
  currentBookmark: D1BookmarkSchema,
})

async function requireD1Target(c: Context<AppBindings>, connectionId: string): Promise<QueryTarget> {
  const target = await resolveQueryTarget(c.env, c.env.DB, userIdOf(c), connectionId)
  if (target.connection.type !== 'd1') {
    throw ApiError.badRequest('The saved connection is not a D1 connection')
  }
  return target
}

function d1TargetRequest(c: Context<AppBindings>, target: QueryTarget) {
  return {
    accountId: target.connection.d1AccountId,
    apiToken: target.token,
    databaseId: target.connection.d1DatabaseId,
    signal: c.req.raw.signal,
  }
}

function assertD1Destructive(target: QueryTarget, confirmed: boolean): void {
  // Platform restore/import/delete have the same data-loss risk as an unqualified SQL DELETE. Each
  // request carries its own false-by-default confirmation field (confirmDelete/confirmDestructive/
  // confirmImport), and that field satisfies the production guard; read-only still requires the
  // existing timed unlock.
  assertWritePolicy(target.connection, [{ sql: 'DELETE FROM "__d1_platform_operation__"' }], {
    confirmProduction: confirmed,
  })
}

function throwD1PlatformError(error: unknown, target: QueryTarget): never {
  return queryFailure(failureFromError(error, [target.token, target.connection.secretCiphertext]))
}

developmentDatabaseRoutes.post('/d1/database-page', async (c) => {
  await enforceWorkBudget(c, 'd1-platform')
  const body = await parseBody(c, D1DatabasePageSchema, CONNECTION_BODY_LIMIT)
  let accountId: string
  let apiToken: string
  if (body.connectionId) {
    const target = await requireD1Target(c, body.connectionId)
    accountId = target.connection.d1AccountId
    apiToken = target.token
  } else {
    accountId = body.accountId!
    apiToken = body.apiToken!
  }
  try {
    const page = await listD1DatabasePage({
      accountId,
      apiToken,
      page: body.page,
      perPage: body.perPage,
      ...(body.name ? { name: body.name } : {}),
      signal: c.req.raw.signal,
    })
    return c.json({ ok: true, data: page })
  } catch (error) {
    queryFailure(failureFromError(error, [apiToken]))
  }
})

developmentDatabaseRoutes.post('/d1/databases/create', async (c) => {
  await enforceWorkBudget(c, 'd1-platform')
  const body = await parseBody(c, D1CreateDatabaseSchema, CONNECTION_BODY_LIMIT)
  let accountId: string
  let apiToken: string
  let ciphertext = ''
  if (body.connectionId) {
    const target = await requireD1Target(c, body.connectionId)
    accountId = target.connection.d1AccountId
    apiToken = target.token
    ciphertext = target.connection.secretCiphertext
  } else {
    accountId = body.accountId!
    apiToken = body.apiToken!
  }
  try {
    const database = await createD1Database({
      accountId,
      apiToken,
      name: body.name,
      signal: c.req.raw.signal,
    })
    return c.json({ ok: true, data: database })
  } catch (error) {
    queryFailure(failureFromError(error, [apiToken, ciphertext]))
  }
})

developmentDatabaseRoutes.post('/d1/databases/delete', async (c) => {
  await enforceWorkBudget(c, 'd1-platform')
  const body = await parseBody(c, D1DeleteDatabaseSchema, CONNECTION_BODY_LIMIT)
  const target = await requireD1Target(c, body.connectionId)
  assertD1Destructive(target, body.confirmDelete)
  try {
    await deleteD1Database({
      accountId: target.connection.d1AccountId,
      apiToken: target.token,
      databaseId: body.databaseId,
      signal: c.req.raw.signal,
    })
    return c.json({ ok: true, data: { deleted: true } })
  } catch (error) {
    throwD1PlatformError(error, target)
  }
})

developmentDatabaseRoutes.post('/d1/time-travel', async (c) => {
  await enforceWorkBudget(c, 'd1-platform')
  const body = await parseBody(c, D1TimeTravelSchema, CONNECTION_BODY_LIMIT)
  const target = await requireD1Target(c, body.connectionId)
  try {
    const info = await getD1TimeTravelInfo({
      ...d1TargetRequest(c, target),
      ...(body.timestamp ? { timestamp: body.timestamp } : {}),
    })
    return c.json({ ok: true, data: info })
  } catch (error) {
    throwD1PlatformError(error, target)
  }
})

developmentDatabaseRoutes.post('/d1/time-travel/restore', async (c) => {
  await enforceWorkBudget(c, 'd1-platform')
  const body = await parseBody(c, D1RestoreSchema, CONNECTION_BODY_LIMIT)
  const target = await requireD1Target(c, body.connectionId)
  assertD1Destructive(target, body.confirmDestructive)
  try {
    const result = await restoreD1Bookmark({ ...d1TargetRequest(c, target), bookmark: body.bookmark })
    return c.json({ ok: true, data: result })
  } catch (error) {
    throwD1PlatformError(error, target)
  }
})

developmentDatabaseRoutes.post('/d1/export', async (c) => {
  await enforceWorkBudget(c, 'd1-transfer')
  const body = await parseBody(c, D1ExportSchema, CONNECTION_BODY_LIMIT)
  const target = await requireD1Target(c, body.connectionId)
  try {
    const result = await requestD1Export({
      ...d1TargetRequest(c, target),
      ...(body.currentBookmark ? { currentBookmark: body.currentBookmark } : {}),
    })
    return c.json({ ok: true, data: result })
  } catch (error) {
    throwD1PlatformError(error, target)
  }
})

developmentDatabaseRoutes.post('/d1/import', async (c) => {
  await enforceWorkBudget(c, 'd1-transfer')
  const body = await parseBody(c, D1ImportSchema, D1_IMPORT_BODY_LIMIT)
  if (utf8ByteLength(body.sql) > D1_NATIVE_IMPORT_MAX_BYTES) {
    throw ApiError.tooLarge(`Native D1 SQL imports are limited to ${D1_NATIVE_IMPORT_MAX_BYTES} bytes in Studio`)
  }
  const target = await requireD1Target(c, body.connectionId)
  assertD1Destructive(target, body.confirmImport)
  try {
    const result = await startD1SqlImport({ ...d1TargetRequest(c, target), sql: body.sql })
    return c.json({ ok: true, data: result })
  } catch (error) {
    throwD1PlatformError(error, target)
  }
})

developmentDatabaseRoutes.post('/d1/import/poll', async (c) => {
  await enforceWorkBudget(c, 'd1-transfer')
  const body = await parseBody(c, D1ImportPollSchema, CONNECTION_BODY_LIMIT)
  const target = await requireD1Target(c, body.connectionId)
  try {
    const result = await pollD1SqlImport({ ...d1TargetRequest(c, target), currentBookmark: body.currentBookmark })
    return c.json({ ok: true, data: result })
  } catch (error) {
    throwD1PlatformError(error, target)
  }
})

const TursoOrganizationSchema = z.string().trim().min(1).max(64).regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'Invalid Turso organization')
const TursoDatabaseNameSchema = z.string().trim().min(1).max(64).regex(/^[a-z0-9][a-z0-9-]*$/, 'Invalid Turso database name')
const TursoGroupSchema = z.string().trim().min(1).max(64).regex(/^[A-Za-z0-9_-]+$/, 'Invalid Turso group')
const TursoPlatformTokenSchema = z.string().trim().min(1).max(4_096).refine(
  (value) => !/[\u0000-\u001f\u007f]/.test(value),
  'Invalid Turso platform token',
)
const TursoPlatformAccessSchema = z.object({
  connectionId: DatabaseIdSchema.optional(),
  organization: TursoOrganizationSchema.optional(),
  platformToken: TursoPlatformTokenSchema.optional(),
  confirmProduction: z.boolean().optional(),
}).refine(
  (value) => Boolean(value.connectionId || (value.organization && value.platformToken)),
  'Provide connectionId or organization with platformToken',
)
const TursoCreateDatabaseSchema = TursoPlatformAccessSchema.extend({
  name: TursoDatabaseNameSchema,
  group: TursoGroupSchema,
  sourceDatabaseName: TursoDatabaseNameSchema.optional(),
  timestamp: z.string().trim().min(1).max(64).optional(),
}).refine((value) => !value.timestamp || Boolean(value.sourceDatabaseName), 'A recovery timestamp requires a source database')
const TursoDeleteDatabaseSchema = TursoPlatformAccessSchema.extend({
  name: TursoDatabaseNameSchema,
  confirmation: z.string().trim().min(1).max(64),
}).refine((value) => value.confirmation === value.name, 'Database name confirmation does not match')
const TursoDatabaseTokenSchema = TursoPlatformAccessSchema.extend({
  databaseName: TursoDatabaseNameSchema,
  authorization: z.enum(['full-access', 'read-only']).default('full-access'),
  expiration: z.string().trim().min(1).max(64).optional(),
})
const TursoPlatformTokenCreateSchema = TursoPlatformAccessSchema.extend({
  name: z.string().trim().min(1).max(100).regex(/^[A-Za-z0-9._-]+$/, 'Invalid token name'),
  group: TursoGroupSchema.optional(),
  scopes: z.array(z.enum([
    'read', 'db:create', 'db:delete', 'db:configure', 'db:mint-token', 'db:rotate-creds',
    'group:configure', 'group:mint-token', 'group:rotate-creds', 'group:create', 'group:delete',
    'org:read', 'read-only', 'full-access',
  ])).max(32).default([]),
})
const TursoPlatformTokenRevokeSchema = TursoPlatformAccessSchema.extend({
  tokenId: z.string().trim().min(1).max(128).regex(/^[A-Za-z0-9_-]+$/, 'Invalid token id'),
})
const TursoPlatformCredentialsSchema = z.object({
  connectionId: DatabaseIdSchema,
  organization: TursoOrganizationSchema,
  platformToken: TursoPlatformTokenSchema,
})
const TursoConnectionCredentialsSchema = z.object({
  name: z.string().trim().min(1).max(100).optional(),
  tursoUrl: z.string().trim().min(1).max(2_048).optional(),
  databaseToken: TursoPlatformTokenSchema,
})

async function requireTursoConnection(c: Context<AppBindings>, id: string): Promise<ConnectionRecord> {
  const connection = await requireConnection(c, id)
  if (connection.type !== 'turso') throw ApiError.badRequest('The saved connection is not a Turso connection')
  return connection
}

async function openTursoConnectionBundle(
  c: Context<AppBindings>,
  connection: ConnectionRecord,
): Promise<ReturnType<typeof decodeTursoConnectionSecret>> {
  try {
    return decodeTursoConnectionSecret(await openConnectionSecret(c.env, connection.id, connection.secretCiphertext))
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw ApiError.badRequest('The stored Turso credential bundle is invalid')
  }
}

async function resolveTursoPlatformAccess(
  c: Context<AppBindings>,
  body: TursoPlatformAccessInput,
): Promise<{ organization: string; token: string; connection?: ConnectionRecord }> {
  let stored: ReturnType<typeof decodeTursoConnectionSecret> | undefined
  let connection: ConnectionRecord | undefined
  if (body.connectionId) {
    connection = await requireTursoConnection(c, body.connectionId)
    if (connection.secretCiphertext) stored = await openTursoConnectionBundle(c, connection)
  }
  const organization = body.organization?.trim() || stored?.organization
  const token = body.platformToken?.trim() || stored?.platformToken
  if (!organization || !token) {
    throw ApiError.badRequest('Turso Platform API requires a separate organization-scoped platform token; the database token cannot manage databases')
  }
  return { organization, token, ...(connection ? { connection } : {}) }
}

function tursoPlatformFailure(error: unknown, token: string): never {
  if (error instanceof ApiError) throw error
  const failure = failureFromError(error, [token])
  if (!(error instanceof TursoPlatformError)) queryFailure(failure)
  const upstreamStatus = error.status
  const status = upstreamStatus === 401 ? 403
    : upstreamStatus === 403 ? 403
      : upstreamStatus === 404 ? 404
        : upstreamStatus === 409 ? 409
          : upstreamStatus === 413 ? 413
            : upstreamStatus === 429 ? 429
              : upstreamStatus === 400 ? 400 : 502
  const code = status === 403 ? 'forbidden'
    : status === 404 ? 'not_found'
      : status === 409 ? 'conflict'
        : status === 413 ? 'payload_too_large'
          : status === 429 ? 'too_many_attempts'
            : status === 502 ? 'upstream_unavailable' : 'bad_request'
  throw new ApiError(status, code, failure.detail || failure.message, { kind: failure.kind })
}

function tursoPlatformJson<T>(c: Context<AppBindings>, data: T): Response {
  c.header('Cache-Control', 'no-store')
  return c.json({ ok: true, data })
}

async function runTursoPlatform<T>(
  c: Context<AppBindings>,
  body: TursoPlatformAccessInput,
  run: (access: { organization: string; token: string; signal?: AbortSignal }) => Promise<T>,
  options: { destructive?: boolean } = {},
): Promise<Response> {
  const access = await resolveTursoPlatformAccess(c, body)
  if (options.destructive && access.connection) {
    // The caller marks its own destructive confirmation; the server no longer assumes it.
    assertWritePolicy(access.connection, [{ sql: 'DELETE FROM "__turso_platform_operation__"' }], {
      confirmProduction: body.confirmProduction === true,
    })
  }
  try {
    return tursoPlatformJson(c, await run({ organization: access.organization, token: access.token, signal: c.req.raw.signal }))
  } catch (error) {
    tursoPlatformFailure(error, access.token)
  }
}

developmentDatabaseRoutes.put('/turso/platform/credentials', async (c) => {
  await enforceWorkBudget(c, 'connections')
  const body = await parseBody(c, TursoPlatformCredentialsSchema, TURSO_PLATFORM_BODY_LIMIT)
  const connection = await requireTursoConnection(c, body.connectionId)
  const stored = await openTursoConnectionBundle(c, connection)
  let secret: string
  try {
    secret = encodeTursoConnectionSecret({ ...stored, organization: body.organization, platformToken: body.platformToken })
  } catch (error) {
    throw ApiError.badRequest(error instanceof Error ? error.message : 'The Turso credentials could not be stored')
  }
  const secretCiphertext = await sealConnectionSecret(c.env, connection.id, secret)
  await updateConnection(c.env.DB, userIdOf(c), connection.id, { secretCiphertext }, Date.now())
  return tursoPlatformJson(c, { configured: true, organization: body.organization })
})

developmentDatabaseRoutes.patch('/turso/connections/:id/credentials', async (c) => {
  await enforceWorkBudget(c, 'connections')
  const id = pathId(c)
  const body = await parseBody(c, TursoConnectionCredentialsSchema, TURSO_PLATFORM_BODY_LIMIT)
  const connection = await requireTursoConnection(c, id)
  let tursoUrl = connection.tursoUrl
  if (body.tursoUrl !== undefined) {
    try {
      tursoUrl = assertTursoUrl(body.tursoUrl)
    } catch (error) {
      throw ApiError.badRequest(error instanceof Error ? error.message : 'The Turso URL is not valid')
    }
  }
  const stored = await openTursoConnectionBundle(c, connection)
  let secret: string
  try {
    secret = encodeTursoConnectionSecret({ ...stored, databaseToken: body.databaseToken })
  } catch (error) {
    throw ApiError.badRequest(error instanceof Error ? error.message : 'The Turso credentials could not be stored')
  }
  const secretCiphertext = await sealConnectionSecret(c.env, id, secret)
  await updateConnection(c.env.DB, userIdOf(c), id, {
    ...(body.name !== undefined ? { name: body.name } : {}),
    tursoUrl,
    secretCiphertext,
  }, Date.now())
  return tursoPlatformJson(c, toConnectionView(await requireConnection(c, id)))
})

developmentDatabaseRoutes.post('/turso/platform/databases', async (c) => {
  await enforceWorkBudget(c, 'turso-platform')
  const body = await parseBody(c, TursoPlatformAccessSchema, TURSO_PLATFORM_BODY_LIMIT)
  return runTursoPlatform(c, body, getTursoPlatformOverview)
})

developmentDatabaseRoutes.post('/turso/platform/databases/create', async (c) => {
  await enforceWorkBudget(c, 'turso-platform')
  const body = await parseBody(c, TursoCreateDatabaseSchema, TURSO_PLATFORM_BODY_LIMIT)
  if (body.timestamp && (!Number.isFinite(Date.parse(body.timestamp)) || Date.parse(body.timestamp) > Date.now())) {
    throw ApiError.badRequest('The recovery timestamp must be a valid time that is not in the future')
  }
  return runTursoPlatform(c, body, (access) => createTursoDatabase({
    ...access,
    name: body.name,
    group: body.group,
    ...(body.sourceDatabaseName ? { sourceDatabaseName: body.sourceDatabaseName } : {}),
    ...(body.timestamp ? { timestamp: new Date(body.timestamp).toISOString() } : {}),
  }))
})

developmentDatabaseRoutes.post('/turso/platform/databases/delete', async (c) => {
  await enforceWorkBudget(c, 'turso-platform')
  const body = await parseBody(c, TursoDeleteDatabaseSchema, TURSO_PLATFORM_BODY_LIMIT)
  return runTursoPlatform(c, body, (access) => deleteTursoDatabase({ ...access, databaseName: body.name }), { destructive: true })
})

developmentDatabaseRoutes.post('/turso/platform/databases/token', async (c) => {
  await enforceWorkBudget(c, 'turso-platform')
  const body = await parseBody(c, TursoDatabaseTokenSchema, TURSO_PLATFORM_BODY_LIMIT)
  return runTursoPlatform(c, body, (access) => createTursoDatabaseToken({
    ...access,
    databaseName: body.databaseName,
    authorization: body.authorization,
    ...(body.expiration ? { expiration: body.expiration } : {}),
  }))
})

developmentDatabaseRoutes.post('/turso/platform/tokens', async (c) => {
  await enforceWorkBudget(c, 'turso-platform')
  const body = await parseBody(c, TursoPlatformAccessSchema, TURSO_PLATFORM_BODY_LIMIT)
  return runTursoPlatform(c, body, listTursoPlatformTokens)
})

developmentDatabaseRoutes.post('/turso/platform/tokens/create', async (c) => {
  await enforceWorkBudget(c, 'turso-platform')
  const body = await parseBody(c, TursoPlatformTokenCreateSchema, TURSO_PLATFORM_BODY_LIMIT)
  return runTursoPlatform(c, body, (access) => createTursoPlatformToken({
    ...access,
    name: body.name,
    ...(body.group ? { group: body.group } : {}),
    scopes: body.scopes,
  }))
})

developmentDatabaseRoutes.post('/turso/platform/tokens/revoke', async (c) => {
  await enforceWorkBudget(c, 'turso-platform')
  const body = await parseBody(c, TursoPlatformTokenRevokeSchema, TURSO_PLATFORM_BODY_LIMIT)
  return runTursoPlatform(c, body, (access) => revokeTursoPlatformToken({ ...access, tokenId: body.tokenId }), { destructive: true })
})

developmentDatabaseRoutes.post('/query', async (c) => {
  await enforceWorkBudget(c, 'query')
  const body = await parseBody(c, QuerySchema, QUERY_BODY_LIMIT)
  const statements = splitSqlStatements(body.sql)
  if (statements.length === 0) throw ApiError.badRequest('SQL cannot be empty')
  if (statements.length > 1) {
    throw ApiError.badRequest('Run one statement per query; use the batch endpoint for multiple statements')
  }
  return withQuerySlot(c, async () => {
    const startedAt = Date.now()
    try {
      const result = await executeQuery(
        c.env,
        c.env.DB,
        userIdOf(c),
        body.connectionId,
        body.sql,
        body.params ?? [],
        { confirmProduction: body.confirmProduction === true },
      )
      if (body.recordHistory) await queueQueryHistory(c, body.connectionId, body.sql, Date.now() - startedAt, null)
      return c.json({ ok: true, data: result })
    } catch (error) {
      if (error instanceof QueryFailure) {
        const detail = error.detail || error.message
        if (body.recordHistory) await queueQueryHistory(c, body.connectionId, body.sql, Date.now() - startedAt, detail)
        throw failureToApiError(error)
      }
      throw error
    }
  })
})

developmentDatabaseRoutes.post('/query/batch', async (c) => {
  await enforceWorkBudget(c, 'query-batch')
  const body = await parseBody(c, QueryBatchSchema, BATCH_BODY_LIMIT)
  for (const statement of body.statements) {
    const parts = splitSqlStatements(statement.sql)
    if (parts.length === 0) throw ApiError.badRequest('SQL cannot be empty')
    if (parts.length > 1) {
      throw ApiError.badRequest('Each batch statement must contain a single SQL statement')
    }
  }
  const joined = body.statements.map((statement) => statement.sql).join(';\n')
  return withQuerySlot(c, async () => {
    const startedAt = Date.now()
    try {
      const results = await executeBatch(
        c.env,
        c.env.DB,
        userIdOf(c),
        body.connectionId,
        body.statements,
        { confirmProduction: body.confirmProduction === true },
      )
      if (body.recordHistory) await queueQueryHistory(c, body.connectionId, joined, Date.now() - startedAt, null)
      return c.json({ ok: true, data: { results } })
    } catch (error) {
      if (body.recordHistory) {
        const detail = error instanceof QueryFailure ? (error.detail || error.message) : (error instanceof Error ? error.message : String(error))
        await recordQueryRun(c, body.connectionId, joined, Date.now() - startedAt, detail)
      }
      queryFailure(error)
    }
  })
})

developmentDatabaseRoutes.post('/query/transaction', async (c) => {
  await enforceWorkBudget(c, 'query-transaction')
  const body = await parseBody(c, TransactionSchema, BATCH_BODY_LIMIT)
  for (const statement of body.statements) {
    const parts = splitSqlStatements(statement.sql)
    if (parts.length === 0) throw ApiError.badRequest('SQL cannot be empty')
    if (parts.length > 1) {
      throw ApiError.badRequest('Each transaction statement must contain a single SQL statement')
    }
  }
  const joined = body.statements.map((statement) => statement.sql).join(';\n')
  return withQuerySlot(c, async () => {
    const startedAt = Date.now()
    try {
      const count = await executeTransaction(
        c.env,
        c.env.DB,
        userIdOf(c),
        body.connectionId,
        body.statements,
        { confirmProduction: body.confirmProduction === true },
      )
      if (body.recordHistory) await queueQueryHistory(c, body.connectionId, joined, Date.now() - startedAt, null)
      return c.json({ ok: true, data: { statements: count } })
    } catch (error) {
      if (body.recordHistory) {
        const detail = error instanceof QueryFailure
          ? (error.detail || error.message)
          : (error instanceof Error ? error.message : String(error))
        await recordQueryRun(c, body.connectionId, joined, Date.now() - startedAt, detail)
      }
      queryFailure(error)
    }
  })
})

developmentDatabaseRoutes.get('/saved-queries', async (c) => {
  const rawConnectionId = c.req.query('connectionId')
  let connectionId: string | undefined
  if (rawConnectionId !== undefined) {
    const parsed = DatabaseIdSchema.safeParse(rawConnectionId)
    if (!parsed.success) throw ApiError.badRequest('Invalid connectionId')
    await requireConnection(c, parsed.data)
    connectionId = parsed.data
  }
  const queries = await listSavedQueries(c.env.DB, userIdOf(c), connectionId)
  return c.json({ ok: true, data: queries })
})

developmentDatabaseRoutes.post('/saved-queries', async (c) => {
  const userId = userIdOf(c)
  const body = await parseBody(c, SavedQueryCreateSchema, SAVED_QUERY_BODY_LIMIT)
  await requireConnection(c, body.connectionId)
  const release = await acquireAccountLock(c, `development-database-saved-query-lock:${userId}`, 'saved query')
  try {
    if ((await countSavedQueries(c.env.DB, userId)) >= MAX_SAVED_QUERIES) {
      throw ApiError.badRequest(`Saved queries are limited to ${MAX_SAVED_QUERIES} per account`)
    }
    const id = newId()
    const now = Date.now()
    await insertSavedQuery(c.env.DB, userId, {
      id,
      connectionId: body.connectionId,
      name: body.name,
      sql: body.sql,
      namespace: body.namespace || 'default',
      createdAt: now,
      updatedAt: now,
    })
    const query = await findSavedQuery(c.env.DB, userId, id)
    if (!query) throw ApiError.notFound('Saved query not found')
    return c.json({ ok: true, data: query })
  } finally {
    await release()
  }
})

developmentDatabaseRoutes.patch('/saved-queries/:id', async (c) => {
  const id = pathId(c)
  const userId = userIdOf(c)
  const body = await parseBody(c, SavedQueryUpdateSchema, SAVED_QUERY_BODY_LIMIT)
  const existing = await findSavedQuery(c.env.DB, userId, id)
  if (!existing) throw ApiError.notFound('Saved query not found')
  const query = await updateSavedQuery(
    c.env.DB,
    userId,
    id,
    {
      name: body.name,
      sql: body.sql,
      namespace: body.namespace === undefined ? undefined : body.namespace || 'default',
    },
    Date.now(),
  )
  if (!query) throw ApiError.notFound('Saved query not found')
  return c.json({ ok: true, data: query })
})

developmentDatabaseRoutes.delete('/saved-queries/:id', async (c) => {
  const id = pathId(c)
  const deleted = await deleteSavedQuery(c.env.DB, userIdOf(c), id)
  if (!deleted) throw ApiError.notFound('Saved query not found')
  return c.json({ ok: true, data: { deleted: true } })
})

function parseHistoryQuery(c: Context<AppBindings>): { connectionId: string; limit?: number } {
  const rawLimit = c.req.query('limit')
  const parsed = HistoryQuerySchema.safeParse({
    connectionId: c.req.query('connectionId'),
    limit: rawLimit === undefined ? undefined : Number(rawLimit),
  })
  if (!parsed.success) throw ApiError.badRequest('connectionId is required and must be an id')
  return parsed.data
}

developmentDatabaseRoutes.get('/history', async (c) => {
  const { connectionId, limit } = parseHistoryQuery(c)
  await requireConnection(c, connectionId)
  const settings = await getSettings(c.env.DB, userIdOf(c))
  const effective = Math.min(limit ?? settings.historyLimit, settings.historyLimit)
  const history = await listHistory(c.env.DB, userIdOf(c), connectionId, effective)
  return c.json({ ok: true, data: history })
})

developmentDatabaseRoutes.delete('/history', async (c) => {
  const { connectionId } = parseHistoryQuery(c)
  await requireConnection(c, connectionId)
  await clearHistory(c.env.DB, userIdOf(c), connectionId)
  return c.json({ ok: true, data: { deleted: true } })
})

developmentDatabaseRoutes.get('/settings', async (c) => {
  const settings = await getSettings(c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: settings })
})

developmentDatabaseRoutes.put('/settings', async (c) => {
  const body = await parseBody(c, DatabaseSettingsSchema, SETTINGS_BODY_LIMIT)
  const settings = await saveSettings(c.env.DB, userIdOf(c), body.historyLimit, Date.now())
  return c.json({ ok: true, data: settings })
})

developmentDatabaseRoutes.post('/exports', async (c) => {
  await enforceWorkBudget(c, 'exports')
  const userId = userIdOf(c)
  const body = await parseBody(c, ExportCreateSchema, EXPORT_BODY_LIMIT)
  const size = utf8ByteLength(body.content)
  assertExportSize(size)
  await enforceDailyExportBudget(c)
  const release = await acquireAccountLock(c, `development-database-export-lock:${userId}`, 'export')
  try {
    await cleanupExpiredExports(c.env, c.env.DB, userId)
    const retained = await listExports(c.env.DB, userId, MAX_EXPORT_FILES)
    assertExportStorageQuota(retained, size)
    const id = newId()
    const createdAt = Date.now()
    const written = await putExport(c.env, {
      userId,
      id,
      format: body.format,
      content: body.content,
    })
    try {
      await insertExport(c.env.DB, userId, {
        id,
        filename: body.filename,
        format: body.format,
        r2Key: written.key,
        size: written.size,
        createdAt,
      })
    } catch (error) {
      await deleteExportObjectBestEffort(c.env, written.key)
      throw error
    }
    return c.json({
      ok: true,
      data: exportFileView(id, body.filename, body.format, written.size, createdAt),
    })
  } finally {
    await release()
  }
})

developmentDatabaseRoutes.get('/exports', async (c) => {
  await enforceWorkBudget(c, 'exports')
  const userId = userIdOf(c)
  await cleanupExpiredExports(c.env, c.env.DB, userId)
  const files = await listExports(c.env.DB, userId)
  return c.json({
    ok: true,
    data: files.map((record) => exportFileView(record.id, record.filename, record.format, record.size, record.createdAt)),
  })
})

developmentDatabaseRoutes.get('/exports/:id', async (c) => {
  await enforceWorkBudget(c, 'exports')
  const id = pathId(c)
  const record = await findExport(c.env.DB, userIdOf(c), id)
  if (!record) throw ApiError.notFound('Export not found')
  const object = await readExportObject(c.env, record.r2Key)
  return new Response(object.body, {
    status: 200,
    headers: {
      'Content-Type': EXPORT_CONTENT_TYPES[record.format],
      'Content-Length': String(object.size),
      'Content-Disposition': exportContentDisposition(record.filename),
      'Cache-Control': 'private, no-store',
    },
  })
})

developmentDatabaseRoutes.delete('/exports/:id', async (c) => {
  await enforceWorkBudget(c, 'exports')
  const id = pathId(c)
  const record = await findExport(c.env.DB, userIdOf(c), id)
  if (!record) throw ApiError.notFound('Export not found')
  await deleteExportObject(c.env, record.r2Key)
  const deleted = await deleteExport(c.env.DB, userIdOf(c), id)
  if (!deleted) throw ApiError.notFound('Export not found')
  return c.json({ ok: true, data: { deleted: true } })
})


developmentDatabaseRoutes.get('/ai/status', async (c) => {
  return c.json({ ok: true, data: await databaseAiStatus(c.env, userIdOf(c)) })
})

developmentDatabaseRoutes.post('/ai/chat', async (c) => {
  await enforceWorkBudget(c, 'ai')
  const body = await parseBody(c, AiChatSchema, AI_BODY_LIMIT)
  return streamResponse(streamDatabaseAi(c.env, userIdOf(c), body, c.req.raw.signal))
})

developmentDatabaseRoutes.post('/agent/chat', async (c) => {
  await enforceWorkBudget(c, 'agent')
  const body = await parseBody(c, AgentChatSchema, AGENT_BODY_LIMIT)
  return streamResponse(streamDatabaseAgent(c.env, userIdOf(c), body.messages, c.req.raw.signal, body.allowWrites === true))
})
