import type { Env } from '../../env'
import { ApiError } from '../../lib/errors'
import { nextCronTime } from '@shared/development/database/cron'
import { isWriteSql, splitSqlStatements } from '@shared/development/database/sql-utils'
import type { ScheduledDatabaseTask } from '@shared/development/database/types'
import { executeQuery } from './query'
import { findConnection } from './store'
import {
  claimScheduledTaskRun,
  listDueScheduledTasks,
  recordScheduledTaskRun,
} from './store-tasks'

const MAX_DUE_TASKS_PER_TICK = 20
const ERROR_DETAIL_MAX_CHARS = 500

function nextRunFor(schedule: string, after: number): number | null {
  try {
    return nextCronTime(schedule, after)
  } catch (error) {
    console.warn('[inkstone] Development database scheduled task has an invalid cron expression:', error)
    return null
  }
}

export function validateScheduledTaskSql(sql: string, allowWrite: boolean): string {
  const statements = splitSqlStatements(sql)
  if (statements.length === 0) throw ApiError.badRequest('Scheduled task SQL cannot be empty')
  if (statements.length > 1) throw ApiError.badRequest('Scheduled tasks must contain exactly one SQL statement')
  const statement = statements[0]!
  if (isWriteSql(statement) && !allowWrite) {
    throw ApiError.badRequest('Scheduled task writes require allowWrite')
  }
  return statement
}

function errorDetail(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error)
  return raw.replace(/\s+/g, ' ').trim().slice(0, ERROR_DETAIL_MAX_CHARS) || 'Scheduled task failed'
}

export async function runScheduledDatabaseTask(
  env: Env,
  userId: string,
  task: ScheduledDatabaseTask,
  now: number,
): Promise<ScheduledDatabaseTask | null> {
  const startedAt = Date.now()
  let status: 'success' | 'error' = 'success'
  let lastError: string | null = null
  try {
    const statement = validateScheduledTaskSql(task.sql, task.allowWrite)
    const connection = await findConnection(env.DB, userId, task.connectionId)
    if (!connection) throw ApiError.notFound('Database connection not found')
    if (isWriteSql(statement) && (connection.production || connection.readOnly)) {
      throw ApiError.forbidden('Scheduled tasks cannot write to production or read-only connections')
    }
    await executeQuery(env, env.DB, userId, task.connectionId, statement, [], { confirmProduction: false })
  } catch (error) {
    status = 'error'
    lastError = errorDetail(error)
  }
  const durationMs = Math.max(0, Date.now() - startedAt)
  const nextRunAt = task.enabled ? nextRunFor(task.schedule, now) : null
  return await recordScheduledTaskRun(env.DB, userId, task.id, {
    lastRunAt: Date.now(),
    lastStatus: status,
    lastError,
    lastDurationMs: durationMs,
    nextRunAt,
  })
}

export async function runDueDatabaseTasks(env: Env, now: number): Promise<{ ran: number; failed: number }> {
  const due = await listDueScheduledTasks(env.DB, now, MAX_DUE_TASKS_PER_TICK)
  let ran = 0
  let failed = 0
  for (const entry of due) {
    const claimedNextRunAt = nextRunFor(entry.task.schedule, now) ?? now + 60_000
    const claimed = await claimScheduledTaskRun(env.DB, entry.userId, entry.task.id, entry.task.nextRunAt, claimedNextRunAt)
    if (!claimed) continue
    const result = await runScheduledDatabaseTask(env, entry.userId, entry.task, now)
    ran += 1
    if (!result || result.lastStatus === 'error') failed += 1
  }
  return { ran, failed }
}