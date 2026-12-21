/** 开发数据库路由的常量、预算、锁与请求解析辅助。 */
import { type Context } from 'hono'
import { z } from 'zod'
import { ConnectionFlagsSchema, ConnectionOrderSchema, ConnectionUnlockSchema, CreateConnectionSchema, D1DatabasesSchema, TestConnectionSchema, UpdateConnectionSchema } from '@shared/development/database/schemas'
import { D1_NATIVE_IMPORT_MAX_BYTES, MAX_AI_MESSAGE_CHARS, MAX_AI_MESSAGES, MAX_CONNECTIONS, MAX_EXPORT_BYTES, MAX_HISTORY_SQL_LENGTH, MAX_QUERY_BYTES, MAX_SAVED_SQL_LENGTH, MAX_SQL_LENGTH } from '@shared/development/database/types'
import { maskSqlForHistory } from '@shared/development/database/sql-utils'
import type { AppBindings } from '../env'
import { newId } from '../lib/id'
import { isValidId } from '../lib/id'
import { ApiError, errorLogContext } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson, requestClientIp } from '../lib/request'
import { acquireAttemptLease, acquireAttemptSlot, assertAttemptBudget, consumeAttemptBudget, consumeCallerBudget, releaseAttemptKey, ThrottleError } from '../lib/throttle'
import { D1_REQUEST_TIMEOUT_MS, executeD1Query, listD1Databases } from '../development/database/d1'
import { assertTursoUrl, executeTursoQuery } from '../development/database/turso'
import { failureFromError, failureToApiError, QueryFailure } from '../development/database/query'
import { countConnections, deleteConnection, findConnection, findMissingConnectionIds, getSettings, insertConnection, listConnections, recordHistory, saveConnectionGuard, toConnectionView, updateConnection, updateConnectionFlags, updateConnectionOrder } from '../development/database/store'
import type { ConnectionPatch, ConnectionRecord, ExportRecord } from '../development/database/store'
import { openConnectionSecret, sealConnectionSecret } from '../development/database/credentials'
import { developmentDatabaseRoutes } from './development-database'
export const CONNECTION_BODY_LIMIT = 64 * 1024

export const QUERY_BODY_LIMIT = MAX_SQL_LENGTH * 2 + 64 * 1024

export const BATCH_BODY_LIMIT = MAX_QUERY_BYTES

export const SAVED_QUERY_BODY_LIMIT = MAX_SAVED_SQL_LENGTH * 2 + 64 * 1024

export const EXPORT_BODY_LIMIT = MAX_EXPORT_BYTES * 2

export const SETTINGS_BODY_LIMIT = JSON_BODY_LIMITS.small

export const MAX_JSON_ESCAPED_BYTES_PER_CHAR = 6

export const AI_BODY_LIMIT = MAX_AI_MESSAGE_CHARS * MAX_JSON_ESCAPED_BYTES_PER_CHAR * 3 + JSON_BODY_LIMITS.small

export const AGENT_BODY_LIMIT = MAX_AI_MESSAGES * MAX_AI_MESSAGE_CHARS * MAX_JSON_ESCAPED_BYTES_PER_CHAR + JSON_BODY_LIMITS.small

export const D1_IMPORT_BODY_LIMIT = D1_NATIVE_IMPORT_MAX_BYTES * 2 + 64 * 1024

export const TURSO_PLATFORM_BODY_LIMIT = 16 * 1024

export const MINUTE_MS = 60 * 1000

export const DAY_MS = 24 * 60 * 60 * 1_000

export const MAX_CONCURRENT_QUERIES = 2

// A Worker killed mid-query never reaches its finally block. Queries time out at 30 s, so a 90 s
// lease is long enough for a slow-but-alive request and short enough that a leaked slot does not
// lock the user out for ten minutes.
export const QUERY_SLOT_TTL_MS = 90 * 1000

export const ACCOUNT_LOCK_TTL_MS = 2 * MINUTE_MS

export const MAX_EXPORT_FILES = 20

export const MAX_EXPORT_TOTAL_BYTES = 64 * 1024 * 1024

export const MAX_EXPORT_UPLOADS_PER_DAY = 20

export const WORK_BUDGETS = {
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

export type WorkBudgetKind = keyof typeof WORK_BUDGETS

export function userIdOf(c: Context<AppBindings>): string {
  return c.get('userId')
}

export function enforceWorkBudget(c: Context<AppBindings>, kind: WorkBudgetKind): Promise<void> {
  return consumeCallerBudget(
    c.env.DB,
    `development-database-${kind}`,
    userIdOf(c),
    requestClientIp(c),
    WORK_BUDGETS[kind],
    'Too many development database requests',
  )
}

export async function releaseDatabaseLock(c: Context<AppBindings>, key: string, operation: string): Promise<void> {
  try {
    await releaseAttemptKey(c.env.DB, key)
  } catch (error) {
    // The lock has a short TTL, so a failed release must not replace the query/export result. The stale
    // row is reclaimed by the next acquisition once that TTL passes.
    console.warn(`[inkstone] Releasing a development database ${operation} lock failed:`, errorLogContext(error))
  }
}

export async function acquireQuerySlot(c: Context<AppBindings>): Promise<string> {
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

export async function withQuerySlot<T>(c: Context<AppBindings>, run: () => Promise<T>): Promise<T> {
  const key = await acquireQuerySlot(c)
  try {
    return await run()
  } finally {
    await releaseDatabaseLock(c, key, 'query slot')
  }
}

export async function acquireAccountLock(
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

export function enforceDailyExportBudget(c: Context<AppBindings>): Promise<void> {
  return assertAttemptBudget(() => consumeAttemptBudget(c.env.DB, [{
    key: `development-database-exports-daily:${userIdOf(c)}`,
    maxAttempts: MAX_EXPORT_UPLOADS_PER_DAY,
    windowMs: DAY_MS,
  }]), 'The daily development database export upload limit has been reached')
}

export function assertExportStorageQuota(records: readonly ExportRecord[], incomingSize: number): void {
  if (records.length >= MAX_EXPORT_FILES) {
    throw new ApiError(429, 'quota_exceeded', `Exports are limited to ${MAX_EXPORT_FILES} files per account`, { retryAfter: 60 })
  }
  const retainedBytes = records.reduce((total, record) => total + record.size, 0)
  if (retainedBytes + incomingSize > MAX_EXPORT_TOTAL_BYTES) {
    throw new ApiError(429, 'quota_exceeded', `Exports are limited to ${MAX_EXPORT_TOTAL_BYTES / (1024 * 1024)} MB in total`, { retryAfter: 60 })
  }
}

export async function parseBody<T>(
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

export function pathId(c: Context<AppBindings>): string {
  const id = c.req.param('id')
  if (!isValidId(id)) throw ApiError.badRequest('Invalid id')
  return id
}

export async function requireConnection(
  c: Context<AppBindings>,
  id: string,
): Promise<ConnectionRecord> {
  const connection = await findConnection(c.env.DB, userIdOf(c), id)
  if (!connection) throw ApiError.notFound('Database connection not found')
  return connection
}

export async function recordQueryRun(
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
export async function queueQueryHistory(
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

export function queryFailure(error: unknown): never {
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
