import { type Context } from 'hono'
import { z } from 'zod'
import { AgentChatSchema, AiChatSchema, DatabaseIdSchema, DatabaseSettingsSchema, ExportCreateSchema, HistoryQuerySchema, QueryBatchSchema, QuerySchema, SavedQueryCreateSchema, SavedQueryUpdateSchema, TransactionSchema } from '@shared/development/database/schemas'
import { D1_NATIVE_IMPORT_MAX_BYTES, MAX_SAVED_QUERIES, type TursoPlatformAccessInput } from '@shared/development/database/types'
import { splitSqlStatements } from '@shared/development/database/sql-utils'
import { utf8ByteLength } from '@shared/text-utils'
import type { AppBindings } from '../env'
import { newId } from '../lib/id'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { listD1DatabasePage } from '../development/database/d1'
import { createD1Database, deleteD1Database, getD1TimeTravelInfo, pollD1SqlImport, requestD1Export, restoreD1Bookmark, startD1SqlImport } from '../development/database/platform'
import { databaseAiStatus, streamDatabaseAgent, streamDatabaseAi, streamResponse } from '../development/database/ai'
import { assertTursoUrl, decodeTursoConnectionSecret, encodeTursoConnectionSecret } from '../development/database/turso'
import { createTursoDatabase, createTursoDatabaseToken, createTursoPlatformToken, deleteTursoDatabase, getTursoPlatformOverview, listTursoPlatformTokens, revokeTursoPlatformToken, TursoPlatformError } from '../development/database/turso-platform'
import { executeBatch, executeQuery, executeTransaction, failureFromError, failureToApiError, QueryFailure, assertWritePolicy, resolveQueryTarget } from '../development/database/query'
import type { QueryTarget } from '../development/database/query'
import { clearHistory, countSavedQueries, deleteExport, deleteSavedQuery, findExport, findSavedQuery, getSettings, insertExport, insertSavedQuery, listHistory, listSavedQueries, listExports, saveSettings, toConnectionView, updateConnection, updateSavedQuery } from '../development/database/store'
import type { ConnectionRecord } from '../development/database/store'
import { openConnectionSecret, sealConnectionSecret } from '../development/database/credentials'
import { assertExportSize, cleanupExpiredExports, deleteExportObject, deleteExportObjectBestEffort, EXPORT_CONTENT_TYPES, exportContentDisposition, exportFileView, putExport, readExportObject } from '../development/database/r2'
import { AGENT_BODY_LIMIT, AI_BODY_LIMIT, BATCH_BODY_LIMIT, CONNECTION_BODY_LIMIT, D1_IMPORT_BODY_LIMIT, DAY_MS, EXPORT_BODY_LIMIT, MAX_EXPORT_FILES, QUERY_BODY_LIMIT, SAVED_QUERY_BODY_LIMIT, SETTINGS_BODY_LIMIT, TURSO_PLATFORM_BODY_LIMIT, acquireAccountLock, assertExportStorageQuota, enforceDailyExportBudget, enforceWorkBudget, parseBody, pathId, queryFailure, queueQueryHistory, recordQueryRun, requireConnection, userIdOf, withQuerySlot } from './development-database-support'
import { developmentDatabaseRoutes } from './development-database-router'
import { registerDevelopmentDatabaseConnectionRoutes } from './development-database-connection-routes'

export { developmentDatabaseRoutes }

developmentDatabaseRoutes.use('*', requireAuth)
registerDevelopmentDatabaseConnectionRoutes()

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
