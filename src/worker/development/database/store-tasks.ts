import type { ScheduledDatabaseTask } from '@shared/development/database/types'

interface TaskRow {
  id: string
  connection_id: string
  name: string
  sql: string
  schedule: string
  enabled: number
  allow_write: number
  last_run_at: number | null
  last_status: string | null
  last_error: string | null
  last_duration_ms: number | null
  next_run_at: number | null
  created_at: number
  updated_at: number
}

interface TaskUserRow extends TaskRow {
  user_id: string
}

export interface ScheduledTaskInput {
  id: string
  connectionId: string
  name: string
  sql: string
  schedule: string
  enabled: boolean
  allowWrite: boolean
  nextRunAt: number | null
  createdAt: number
  updatedAt: number
}

export interface ScheduledTaskPatch {
  connectionId?: string
  name?: string
  sql?: string
  schedule?: string
  enabled?: boolean
  allowWrite?: boolean
  nextRunAt?: number | null
}

export interface ScheduledTaskRunResult {
  lastRunAt: number
  lastStatus: 'success' | 'error'
  lastError: string | null
  lastDurationMs: number
  nextRunAt: number | null
}

const TASK_COLUMNS = `id, connection_id, name, sql, schedule, enabled, allow_write,
  last_run_at, last_status, last_error, last_duration_ms, next_run_at, created_at, updated_at`

function rowToTask(row: TaskRow): ScheduledDatabaseTask {
  return {
    id: row.id,
    connectionId: row.connection_id,
    name: row.name,
    sql: row.sql,
    schedule: row.schedule,
    enabled: row.enabled === 1,
    allowWrite: row.allow_write === 1,
    lastRunAt: row.last_run_at == null ? null : Number(row.last_run_at),
    lastStatus: row.last_status === 'success' || row.last_status === 'error' ? row.last_status : null,
    lastError: row.last_error,
    lastDurationMs: row.last_duration_ms == null ? null : Number(row.last_duration_ms),
    nextRunAt: row.next_run_at == null ? null : Number(row.next_run_at),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export async function listScheduledTasks(db: D1Database, userId: string): Promise<ScheduledDatabaseTask[]> {
  const result = await db
    .prepare(
      `SELECT ${TASK_COLUMNS}
         FROM development_database_scheduled_tasks
        WHERE user_id = ?1
        ORDER BY created_at DESC, id DESC`,
    )
    .bind(userId)
    .all<TaskRow>()
  return (result.results ?? []).map(rowToTask)
}

export async function countScheduledTasks(db: D1Database, userId: string): Promise<number> {
  const row = await db
    .prepare('SELECT COUNT(*) AS count FROM development_database_scheduled_tasks WHERE user_id = ?1')
    .bind(userId)
    .first<{ count: number }>()
  return row?.count ?? 0
}

export async function findScheduledTask(db: D1Database, userId: string, id: string): Promise<ScheduledDatabaseTask | null> {
  const row = await db
    .prepare(
      `SELECT ${TASK_COLUMNS}
         FROM development_database_scheduled_tasks
        WHERE user_id = ?1 AND id = ?2`,
    )
    .bind(userId, id)
    .first<TaskRow>()
  return row ? rowToTask(row) : null
}

export async function insertScheduledTask(db: D1Database, userId: string, input: ScheduledTaskInput): Promise<void> {
  await db
    .prepare(
      `INSERT INTO development_database_scheduled_tasks
         (user_id, id, connection_id, name, sql, schedule, enabled, allow_write, next_run_at, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
    )
    .bind(
      userId,
      input.id,
      input.connectionId,
      input.name,
      input.sql,
      input.schedule,
      input.enabled ? 1 : 0,
      input.allowWrite ? 1 : 0,
      input.nextRunAt,
      input.createdAt,
      input.updatedAt,
    )
    .run()
}

export async function updateScheduledTask(
  db: D1Database,
  userId: string,
  id: string,
  patch: ScheduledTaskPatch,
  updatedAt: number,
): Promise<ScheduledDatabaseTask | null> {
  const sets: string[] = []
  const values: unknown[] = []
  const add = (column: string, value: unknown): void => {
    values.push(value)
    sets.push(`${column} = ?${values.length}`)
  }
  if (patch.connectionId !== undefined) add('connection_id', patch.connectionId)
  if (patch.name !== undefined) add('name', patch.name)
  if (patch.sql !== undefined) add('sql', patch.sql)
  if (patch.schedule !== undefined) add('schedule', patch.schedule)
  if (patch.enabled !== undefined) add('enabled', patch.enabled ? 1 : 0)
  if (patch.allowWrite !== undefined) add('allow_write', patch.allowWrite ? 1 : 0)
  if (patch.nextRunAt !== undefined) add('next_run_at', patch.nextRunAt)
  if (sets.length > 0) {
    add('updated_at', updatedAt)
    values.push(userId, id)
    await db
      .prepare(
        `UPDATE development_database_scheduled_tasks
            SET ${sets.join(', ')}
          WHERE user_id = ?${values.length - 1} AND id = ?${values.length}`,
      )
      .bind(...values)
      .run()
  }
  return await findScheduledTask(db, userId, id)
}

export async function deleteScheduledTask(db: D1Database, userId: string, id: string): Promise<boolean> {
  const result = await db
    .prepare('DELETE FROM development_database_scheduled_tasks WHERE user_id = ?1 AND id = ?2')
    .bind(userId, id)
    .run()
  return (result.meta.changes ?? 0) > 0
}

export async function listDueScheduledTasks(
  db: D1Database,
  now: number,
  limit: number,
): Promise<Array<{ userId: string; task: ScheduledDatabaseTask }>> {
  const result = await db
    .prepare(
      `SELECT user_id, ${TASK_COLUMNS}
         FROM development_database_scheduled_tasks
        WHERE enabled = 1 AND (next_run_at IS NULL OR next_run_at <= ?1)
        ORDER BY COALESCE(next_run_at, 0) ASC, id ASC
        LIMIT ?2`,
    )
    .bind(now, limit)
    .all<TaskUserRow>()
  return (result.results ?? []).map((row) => ({ userId: row.user_id, task: rowToTask(row) }))
}

export async function claimScheduledTaskRun(
  db: D1Database,
  userId: string,
  id: string,
  previousNextRunAt: number | null,
  claimedNextRunAt: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE development_database_scheduled_tasks
          SET next_run_at = ?1
        WHERE user_id = ?2 AND id = ?3 AND enabled = 1
          AND (next_run_at IS ?4 OR (next_run_at IS NULL AND ?4 IS NULL))`,
    )
    .bind(claimedNextRunAt, userId, id, previousNextRunAt)
    .run()
  return (result.meta.changes ?? 0) > 0
}

export async function recordScheduledTaskRun(
  db: D1Database,
  userId: string,
  id: string,
  result: ScheduledTaskRunResult,
): Promise<ScheduledDatabaseTask | null> {
  await db
    .prepare(
      `UPDATE development_database_scheduled_tasks
          SET last_run_at = ?1,
              last_status = ?2,
              last_error = ?3,
              last_duration_ms = ?4,
              next_run_at = ?5,
              updated_at = ?1
        WHERE user_id = ?6 AND id = ?7`,
    )
    .bind(
      result.lastRunAt,
      result.lastStatus,
      result.lastError,
      result.lastDurationMs,
      result.nextRunAt,
      userId,
      id,
    )
    .run()
  return await findScheduledTask(db, userId, id)
}