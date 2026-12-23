import { type Context } from 'hono'

import { AgentChatSchema, AiChatSchema, DatabaseIdSchema, DatabasePreferencesSchema, DatabaseSettingsSchema, ExportCreateSchema, HistoryQuerySchema, QueryBatchSchema, QuerySchema, SavedQueryCreateSchema, SavedQueryUpdateSchema, ScheduledTaskCreateSchema, ScheduledTaskUpdateSchema, TransactionSchema } from '@shared/development/database/schemas'
import { D1_NATIVE_IMPORT_MAX_BYTES, MAX_SAVED_QUERIES, MAX_SCHEDULED_TASKS } from '@shared/development/database/types'
import { nextCronTime } from '@shared/development/database/cron'
import { splitSqlStatements } from '@shared/development/database/sql-utils'
import { utf8ByteLength } from '@shared/text-utils'
import type { AppBindings } from '../env'
import { newId } from '../lib/id'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { listD1DatabasePage } from '../development/database/d1'
import { createD1Database, deleteD1Database, getD1TimeTravelInfo, pollD1SqlImport, requestD1Export, restoreD1Bookmark, startD1SqlImport } from '../development/database/platform'
import { databaseAiStatus, streamDatabaseAgent, streamDatabaseAi, streamResponse } from '../development/database/ai'
import { assertTursoUrl, encodeTursoConnectionSecret } from '../development/database/turso'
import { createTursoDatabase, createTursoDatabaseToken, createTursoPlatformToken, deleteTursoDatabase, getTursoPlatformOverview, listTursoPlatformTokens, revokeTursoPlatformToken } from '../development/database/turso-platform'
import { executeBatch, executeQuery, executeTransaction, failureFromError, failureToApiError, QueryFailure } from '../development/database/query'

import { clearHistory, countSavedQueries, deleteExport, deleteSavedQuery, findExport, findSavedQuery, getSettings, insertExport, insertSavedQuery, listHistory, listSavedQueries, listExports, saveSettings, toConnectionView, updateConnection, updateSavedQuery } from '../development/database/store'
import { getDatabasePreferences, saveDatabasePreferences } from '../development/database/store-preferences'
import { countScheduledTasks, deleteScheduledTask, findScheduledTask, insertScheduledTask, listScheduledTasks, updateScheduledTask } from '../development/database/store-tasks'
import { runScheduledDatabaseTask, validateScheduledTaskSql } from '../development/database/tasks'

import { sealConnectionSecret } from '../development/database/credentials'
import { assertExportSize, cleanupExpiredExports, clearExports, deleteExportObject, deleteExportObjectBestEffort, EXPORT_CONTENT_TYPES, exportContentDisposition, exportFileView, putExport, readExportObject } from '../development/database/r2'
import { AGENT_BODY_LIMIT, AI_BODY_LIMIT, BATCH_BODY_LIMIT, CONNECTION_BODY_LIMIT, D1_IMPORT_BODY_LIMIT, EXPORT_BODY_LIMIT, MAX_EXPORT_FILES, PREFERENCES_BODY_LIMIT, QUERY_BODY_LIMIT, SAVED_QUERY_BODY_LIMIT, SETTINGS_BODY_LIMIT, TURSO_PLATFORM_BODY_LIMIT, acquireAccountLock, assertExportStorageQuota, enforceDailyExportBudget, enforceWorkBudget, parseBody, pathId, queryFailure, queueQueryHistory, recordQueryRun, requireConnection, userIdOf, withQuerySlot } from './development-database-support'
import { developmentDatabaseRoutes } from './development-database-router'
import { McpRequestSchema, handleDatabaseMcp } from '../development/database/mcp'
import { registerDevelopmentDatabaseConnectionRoutes } from './development-database-connection-routes'
import { D1DatabasePageSchema, D1CreateDatabaseSchema, D1DeleteDatabaseSchema, D1TimeTravelSchema, D1RestoreSchema, D1ExportSchema, D1ImportSchema, D1ImportPollSchema, requireD1Target, d1TargetRequest, assertD1Destructive, throwD1PlatformError } from './development-database-d1-routes-support'
import { TursoPlatformAccessSchema, TursoCreateDatabaseSchema, TursoDeleteDatabaseSchema, TursoDatabaseTokenSchema, TursoPlatformTokenCreateSchema, TursoPlatformTokenRevokeSchema, TursoPlatformCredentialsSchema, TursoConnectionCredentialsSchema, requireTursoConnection, openTursoConnectionBundle, tursoPlatformJson, runTursoPlatform } from './development-database-turso-routes-support'

export { developmentDatabaseRoutes }

developmentDatabaseRoutes.use('*', requireAuth)
registerDevelopmentDatabaseConnectionRoutes()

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

developmentDatabaseRoutes.post('/mcp', async (c) => {
  await enforceWorkBudget(c, 'query')
  const body = await parseBody(c, McpRequestSchema, QUERY_BODY_LIMIT)
  const allowed = (c.env as unknown as { DATABASE_MCP_ALLOWED_CONNECTIONS?: string }).DATABASE_MCP_ALLOWED_CONNECTIONS
  const response = await handleDatabaseMcp(c.env, c.env.DB, userIdOf(c), body, allowed)
  if (response === null) return c.body(null, 202)
  return c.json(response)
})

developmentDatabaseRoutes.get('/preferences', async (c) => {
  const preferences = await getDatabasePreferences(c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: preferences })
})

developmentDatabaseRoutes.put('/preferences', async (c) => {
  await enforceWorkBudget(c, 'preferences')
  const body = await parseBody(c, DatabasePreferencesSchema, PREFERENCES_BODY_LIMIT)
  const preferences = await saveDatabasePreferences(c.env.DB, userIdOf(c), body.preferences, Date.now())
  return c.json({ ok: true, data: preferences })
})

developmentDatabaseRoutes.get('/tasks', async (c) => {
  const tasks = await listScheduledTasks(c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: tasks })
})

developmentDatabaseRoutes.post('/tasks', async (c) => {
  await enforceWorkBudget(c, 'tasks')
  const body = await parseBody(c, ScheduledTaskCreateSchema, SAVED_QUERY_BODY_LIMIT)
  await requireConnection(c, body.connectionId)
  const userId = userIdOf(c)
  if ((await countScheduledTasks(c.env.DB, userId)) >= MAX_SCHEDULED_TASKS) {
    throw ApiError.badRequest(`Scheduled tasks are limited to ${MAX_SCHEDULED_TASKS} per account`)
  }
  const sql = validateScheduledTaskSql(body.sql, body.allowWrite === true)
  const now = Date.now()
  const enabled = body.enabled !== false
  const id = newId()
  await insertScheduledTask(c.env.DB, userId, {
    id,
    connectionId: body.connectionId,
    name: body.name,
    sql,
    schedule: body.schedule,
    enabled,
    allowWrite: body.allowWrite === true,
    nextRunAt: enabled ? nextCronTime(body.schedule, now) : null,
    createdAt: now,
    updatedAt: now,
  })
  return c.json({ ok: true, data: await findScheduledTask(c.env.DB, userId, id) })
})

developmentDatabaseRoutes.patch('/tasks/:id', async (c) => {
  await enforceWorkBudget(c, 'tasks')
  const id = pathId(c)
  const body = await parseBody(c, ScheduledTaskUpdateSchema, SAVED_QUERY_BODY_LIMIT)
  const userId = userIdOf(c)
  const existing = await findScheduledTask(c.env.DB, userId, id)
  if (!existing) throw ApiError.notFound('Scheduled task not found')
  if (body.connectionId !== undefined) await requireConnection(c, body.connectionId)
  const allowWrite = body.allowWrite ?? existing.allowWrite
  const sql = body.sql === undefined ? existing.sql : body.sql
  validateScheduledTaskSql(sql, allowWrite)
  const enabled = body.enabled ?? existing.enabled
  const schedule = body.schedule ?? existing.schedule
  const scheduleChanged = schedule !== existing.schedule || enabled !== existing.enabled
  const nextRunAt = enabled
    ? scheduleChanged ? nextCronTime(schedule, Date.now()) : existing.nextRunAt
    : null
  const updated = await updateScheduledTask(c.env.DB, userId, id, {
    ...(body.connectionId !== undefined ? { connectionId: body.connectionId } : {}),
    ...(body.name !== undefined ? { name: body.name } : {}),
    ...(body.sql !== undefined ? { sql } : {}),
    ...(body.schedule !== undefined ? { schedule } : {}),
    ...(body.enabled !== undefined ? { enabled } : {}),
    ...(body.allowWrite !== undefined ? { allowWrite } : {}),
    ...(scheduleChanged ? { nextRunAt } : {}),
  }, Date.now())
  return c.json({ ok: true, data: updated })
})

developmentDatabaseRoutes.delete('/tasks/:id', async (c) => {
  await enforceWorkBudget(c, 'tasks')
  const id = pathId(c)
  const deleted = await deleteScheduledTask(c.env.DB, userIdOf(c), id)
  if (!deleted) throw ApiError.notFound('Scheduled task not found')
  return c.json({ ok: true, data: { deleted: true } })
})

developmentDatabaseRoutes.post('/tasks/:id/run', async (c) => {
  await enforceWorkBudget(c, 'tasks')
  const id = pathId(c)
  const userId = userIdOf(c)
  const task = await findScheduledTask(c.env.DB, userId, id)
  if (!task) throw ApiError.notFound('Scheduled task not found')
  const result = await runScheduledDatabaseTask(c.env, userId, task, Date.now())
  return c.json({ ok: true, data: result })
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
      if (body.recordHistory) await queueQueryHistory(c, body.connectionId, body.sql, Date.now() - startedAt, null, { rows: result.rows.length, bytes: utf8ByteLength(JSON.stringify(result.rows)) })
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
      if (body.recordHistory) await queueQueryHistory(c, body.connectionId, joined, Date.now() - startedAt, null, {
        rows: results.reduce((sum, result) => sum + result.rows.length, 0),
        bytes: results.reduce((sum, result) => sum + utf8ByteLength(JSON.stringify(result.rows)), 0),
      })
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
      if (body.recordHistory) await queueQueryHistory(c, body.connectionId, joined, Date.now() - startedAt, null, { rows: 0, bytes: 0 })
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

developmentDatabaseRoutes.delete('/exports', async (c) => {
  await enforceWorkBudget(c, 'exports')
  const deleted = await clearExports(c.env, c.env.DB, userIdOf(c))
  return c.json({ ok: true, data: { deleted } })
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
  const locale = c.req.header('Accept-Language')?.toLowerCase().startsWith('en') ? 'en-US' : 'zh-CN'
  return streamResponse(streamDatabaseAgent(c.env, userIdOf(c), body.messages, c.req.raw.signal, body.allowWrites === true, locale))
})
