/** Development database route constants, budgets, locks, and request parsing helpers. */
import { type Context } from 'hono'
import { z } from 'zod'
import { D1_NATIVE_IMPORT_MAX_BYTES, MAX_AI_MESSAGE_CHARS, MAX_AI_MESSAGES, MAX_DATABASE_PREFERENCES_BYTES, MAX_EXPORT_BYTES, MAX_HISTORY_SQL_LENGTH, MAX_QUERY_BYTES, MAX_SAVED_SQL_LENGTH, MAX_SQL_LENGTH } from '@shared/development/database/types'
import { maskSqlForHistory } from '@shared/development/database/sql-utils'
import type { AppBindings } from '../env'
import { newId, isValidId } from '../lib/id'
import { ApiError, errorLogContext } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson, requestClientIp } from '../lib/request'
import { acquireAttemptLease, acquireAttemptSlot, assertAttemptBudget, consumeAttemptBudget, consumeCallerBudget, releaseAttemptKey, ThrottleError } from '../lib/throttle'
import { failureFromError, failureToApiError, QueryFailure } from '../development/database/query'
import { findConnection, getSettings, recordHistory } from '../development/database/store'
import type { ConnectionRecord, ExportRecord } from '../development/database/store'

export const CONNECTION_BODY_LIMIT = 64 * 1024

export const QUERY_BODY_LIMIT = MAX_SQL_LENGTH * 2 + 64 * 1024

export const BATCH_BODY_LIMIT = MAX_QUERY_BYTES

export const SAVED_QUERY_BODY_LIMIT = MAX_SAVED_SQL_LENGTH * 2 + 64 * 1024

export const EXPORT_BODY_LIMIT = MAX_EXPORT_BYTES * 2

export const SETTINGS_BODY_LIMIT = JSON_BODY_LIMITS.small

export const PREFERENCES_BODY_LIMIT = MAX_DATABASE_PREFERENCES_BYTES * 2 + 64 * 1024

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
  preferences: { maxAttempts: 120, windowMs: MINUTE_MS },
  tasks: { maxAttempts: 60, windowMs: MINUTE_MS },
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

export interface QueryHistoryMetrics {
  rows?: number | null
  bytes?: number | null
}

export async function recordQueryRun(
  c: Context<AppBindings>,
  connectionId: string,
  sql: string,
  durationMs: number,
  error: string | null,
  metrics?: QueryHistoryMetrics,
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
        rows: metrics?.rows ?? null,
        bytes: metrics?.bytes ?? null,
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
  metrics?: QueryHistoryMetrics,
): Promise<void> {
  const task = recordQueryRun(c, connectionId, sql, durationMs, error, metrics)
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
