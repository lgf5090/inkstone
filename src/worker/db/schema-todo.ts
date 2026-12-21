/** Todo day column and task reminder migration helpers. */
import { isValidTimeZone } from '@shared/time-zone'
import { localDate } from '@shared/assistant-time'
import { storedObject } from '../lib/json'
import { SCHEMA_BATCH_STATEMENTS, chunkStatements, hasColumn } from './schema-statements'
/**
 * How many rows one day-column update carries.
 *
 * The backfill used to prepare one `UPDATE` per row. A few hundred rows made that a few hundred D1
 * statements inside the first request, and a shelf of ten thousand held the boot for minutes — the
 * app appeared down because every API request waits for this. One statement per hundred rows writes
 * the same values in a handful of statements; the row count is the batch, not the statement.
 */
export const DAY_BACKFILL_ROWS_PER_STATEMENT = 100

/**
 * Files every task that predates the day columns under its account's calendar day.
 *
 * `created_on` / `completed_on` (versions 131 and 132) hold the day the reader wrote or finished a
 * task, because a day derived at query time drifts across DST and files work under the wrong date.
 * Rows that existed before the columns did have no day, so this one-shot repair computes one from
 * `created_at` / `completed_at` in the account's stored zone — the same `chat_settings` value every
 * due date and every "today" is already read in — falling back to UTC when the row or the zone is
 * missing or unrecognised. `isValidTimeZone` is the check rather than a hand-written parser.
 *
 * Two properties make it safe to run on every boot:
 *  - it only fills columns that are NULL (`COALESCE`), so a reader who changes zones later never has
 *    yesterday's task re-filed, and a second boot has nothing left to do;
 *  - every day is computed before the first write, and the filled counts are compared with what was
 *    missing afterwards. A row that cannot be dated, or a write that did not land, stops the boot
 *    with the reason instead of leaving a table whose statistics would silently undercount.
 */
export async function migrateTodoDayColumns(db: D1Database): Promise<void> {
  const before = await todoDayCounts(db)
  if (!before.createdMissing && !before.completedMissing) return

  const { results: accounts } = await db.prepare(
    `SELECT DISTINCT user_id FROM todos_tasks
      WHERE created_on IS NULL OR (completed_on IS NULL AND completed_at IS NOT NULL)`,
  ).all<{ user_id: string }>()

  // Computed first, written afterwards: a row whose timestamp is not a date has to stop the boot
  // before any account's days have landed, or the table would be half filled.
  const updates: D1PreparedStatement[] = []
  for (const account of accounts ?? []) {
    const zone = await accountTimeZone(db, account.user_id)
    const { results: rows } = await db.prepare(
      `SELECT id, created_at, completed_at FROM todos_tasks
        WHERE user_id = ?1 AND (created_on IS NULL OR (completed_on IS NULL AND completed_at IS NOT NULL))`,
    ).bind(account.user_id).all<{ id: string; created_at: number; completed_at: number | null }>()
    const filed: { id: string; createdOn: string; completedOn: string | null }[] = []
    for (const row of rows ?? []) {
      let createdOn: string
      let completedOn: string | null
      try {
        createdOn = todoDayColumn(row.created_at, zone)
        completedOn = row.completed_at === null ? null : todoDayColumn(row.completed_at, zone)
      } catch (cause) {
        throw new Error(
          `The task day columns could not be filled: task ${row.id} of account ${account.user_id} ` +
          `has a timestamp that is not a date (${String(row.created_at)} / ${String(row.completed_at)}). ` +
          'No day was written, and the boot stops here rather than leaving a half-filled table.',
          { cause },
        )
      }
      filed.push({ id: row.id, createdOn, completedOn })
    }
    for (const chunk of chunkStatements(filed, DAY_BACKFILL_ROWS_PER_STATEMENT)) {
      // `COALESCE` keeps the values a previous boot already wrote, and the `WHERE` guard keeps this
      // statement's rows to the ones the count above found missing. The chunk travels as one bound
      // JSON document rather than a parameter per value: a hundred rows carry two hundred values,
      // past D1's bound-parameter ceiling, and the document also keeps every id out of the SQL text.
      const entries = chunk.map((row) => ({ id: row.id, created: row.createdOn, completed: row.completedOn }))
      updates.push(db.prepare(
        `UPDATE todos_tasks
            SET created_on = COALESCE(created_on, (
                  SELECT json_extract(entry.value, '$.created') FROM json_each(?2) AS entry
                   WHERE json_extract(entry.value, '$.id') = todos_tasks.id)),
                completed_on = COALESCE(completed_on, (
                  SELECT json_extract(entry.value, '$.completed') FROM json_each(?2) AS entry
                   WHERE json_extract(entry.value, '$.id') = todos_tasks.id))
          WHERE user_id = ?1
            AND id IN (SELECT json_extract(entry.value, '$.id') FROM json_each(?2) AS entry)
            AND (created_on IS NULL OR (completed_on IS NULL AND completed_at IS NOT NULL))`,
      ).bind(account.user_id, JSON.stringify(entries)))
    }
  }

  for (const group of chunkStatements(updates, SCHEMA_BATCH_STATEMENTS)) await db.batch(group)

  const after = await todoDayCounts(db)
  const createdFilled = after.createdFilled - before.createdFilled
  const completedFilled = after.completedFilled - before.completedFilled
  if (createdFilled !== before.createdMissing || completedFilled !== before.completedMissing) {
    throw new Error(
      `The task day columns could not be filled: ${createdFilled} of ${before.createdMissing} created ` +
      `days and ${completedFilled} of ${before.completedMissing} completed days landed. The columns are ` +
      'left as they are, and the boot stops here rather than serving statistics that would undercount.',
    )
  }
  console.warn(
    `[inkstone] Schema repair: filed ${createdFilled} created and ${completedFilled} completed task day(s)`,
  )
}

/** The day counts the backfill compares before and after its writes: what is missing and what is filled. */
export async function todoDayCounts(db: D1Database): Promise<{
  createdMissing: number
  createdFilled: number
  completedMissing: number
  completedFilled: number
}> {
  const row = await db.prepare(
    `SELECT
       COALESCE(SUM(CASE WHEN created_on IS NULL THEN 1 ELSE 0 END), 0) AS created_missing,
       COALESCE(SUM(CASE WHEN created_on IS NOT NULL THEN 1 ELSE 0 END), 0) AS created_filled,
       COALESCE(SUM(CASE WHEN completed_on IS NULL AND completed_at IS NOT NULL THEN 1 ELSE 0 END), 0) AS completed_missing,
       COALESCE(SUM(CASE WHEN completed_on IS NOT NULL THEN 1 ELSE 0 END), 0) AS completed_filled
     FROM todos_tasks`,
  ).first<{
    created_missing: number
    created_filled: number
    completed_missing: number
    completed_filled: number
  }>()
  return {
    createdMissing: Number(row?.created_missing ?? 0),
    createdFilled: Number(row?.created_filled ?? 0),
    completedMissing: Number(row?.completed_missing ?? 0),
    completedFilled: Number(row?.completed_filled ?? 0),
  }
}

/**
 * Moves the old single reminder into `todos_reminders`.
 *
 * `todos_tasks.remind_at` / `reminded_at` held one instant and its delivery fact. The table is now the
 * only place a reminder lives, so a database that predates it has to hand its rows over exactly once:
 * each `remind_at` becomes a row, and a non-null `reminded_at` becomes its `fired_at` — a reminder the
 * reader was already told about must not be announced a second time by a deployment upgrade.
 *
 * Four properties make it safe to run on every boot:
 *  - it starts by asking whether the table still has the column at all. Migration 155 drops the pair
 *    behind this repair, and a database that has been through it holds nothing to move and no column for
 *    the statements below to name;
 *  - it only looks at rows whose `remind_at` is not null, and the same batch clears that column, so a
 *    converged database pays one count and nothing else;
 *  - the insert and the clear are one `db.batch`, which D1 runs as a transaction: a failure (a locked
 *    table, a trigger, a restored backup with a conflicting id) leaves the old columns exactly as they
 *    were, so no reminder is lost and the next boot tries again;
 *  - the counts the batch answers with are compared with what was asked for. A mismatch stops the boot
 *    with the numbers instead of serving a database whose reminders quietly differ from its tasks.
 *
 * The ids are `lower(hex(randomblob(13)))`: 26 hex characters, which is exactly the shape `isValidId`
 * accepts and the alphabet `newId()` draws from — minted in SQL because the rows are copied in one
 * statement rather than read into memory and written back one at a time.
 */
export async function migrateTaskReminders(db: D1Database): Promise<void> {
  if (!await hasColumn(db, { table: 'todos_tasks', column: 'remind_at' })) return
  const legacy = await db.prepare(
    `SELECT COUNT(*) AS n FROM todos_tasks WHERE remind_at IS NOT NULL`,
  ).first<{ n: number | null }>()
  const expected = Number(legacy?.n ?? 0)
  if (!expected) return

  const results = await db.batch([
    db.prepare(
      `INSERT INTO todos_reminders (user_id, id, task_id, remind_at, fired_at, created_at)
       SELECT user_id, lower(hex(randomblob(13))), id, remind_at, reminded_at, created_at
         FROM todos_tasks WHERE remind_at IS NOT NULL`,
    ),
    db.prepare(
      `UPDATE todos_tasks SET remind_at = NULL, reminded_at = NULL WHERE remind_at IS NOT NULL`,
    ),
  ])
  const inserted = Number(results[0]?.meta?.changes ?? 0)
  const cleared = Number(results[1]?.meta?.changes ?? 0)
  if (inserted !== expected || cleared !== expected) {
    throw new Error(
      `The single task reminders could not be moved: ${inserted} of ${expected} rows reached ` +
      `todos_reminders and ${cleared} were cleared. The move is one transaction, so the old columns are ` +
      'either untouched or fully handed over; the boot stops here rather than serving reminders that ' +
      'disagree with their tasks.',
    )
  }
  console.warn(`[inkstone] Schema repair: moved ${inserted} single task reminder(s) into todos_reminders`)
}

/**
 * Seeds an older database's task history from the rows it already holds.
 *
 * `todos_task_events` records every status change from the day the table existed; a database that
 * predates it holds tasks with no history at all, and the cumulative flow would open on an empty
 * range. Two kinds of row can still be told from the task table alone, and both are filed here: a
 * `born` for every task (at `created_at`, under `created_on`) and a completion for every task that
 * is done now (at `completed_at`, under `completed_on`). The day columns already carry the
 * account's zone, so no row is dated a second time. What cannot be told is left alone: a task
 * that was started and reopened before this table existed moved through states nothing recorded,
 * so a completion's `from_status` is the documented approximation `'todo'`, and the flow's
 * `trackedSince` line marks where the real record begins. A birth is always filed as `'todo'` for
 * the same reason: a task born and finished long ago has no start event to replay, and filing its
 * birth under `done` would add it to the finished band a second time when the completion beside it
 * is replayed.
 *
 * Three properties make it safe to run on every boot, the ones `migrateTaskReminders` set:
 *  - each insert only fills the rows its `NOT EXISTS` guard says are missing, so a converged
 *    database pays two counts and nothing else, and a second boot has nothing left to write;
 *  - the two inserts are one `db.batch`, which D1 runs as a transaction: a failure (a locked
 *    table, a restored backup with a conflicting id) leaves the events exactly as they were, so no
 *    history is lost and the next boot tries again;
 *  - the rows the batch answers with are compared with what was missing. A mismatch stops the boot
 *    with the numbers instead of serving a flow that quietly disagrees with its tasks.
 *
 * The ids are `lower(hex(randomblob(13)))` for the reason the reminder move gives: 26 hex
 * characters, the shape `isValidId` accepts, minted in SQL because the rows are copied in one
 * statement rather than read into memory and written back one at a time.
 */
export async function migrateTaskEvents(db: D1Database): Promise<void> {
  const gaps = await taskEventGaps(db)
  if (!gaps.born && !gaps.done) return

  const results = await db.batch([
    db.prepare(
      `INSERT INTO todos_task_events (id, user_id, task_id, at, on_day, kind, from_status, to_status)
       SELECT lower(hex(randomblob(13))), user_id, id, created_at, created_on, 'born', NULL, 'todo'
         FROM todos_tasks t
        WHERE NOT EXISTS (SELECT 1 FROM todos_task_events e WHERE e.task_id = t.id AND e.kind = 'born')`,
    ),
    db.prepare(
      `INSERT INTO todos_task_events (id, user_id, task_id, at, on_day, kind, from_status, to_status)
       SELECT lower(hex(randomblob(13))), user_id, id, completed_at, completed_on, 'status', 'todo', 'done'
         FROM todos_tasks t
        WHERE t.completed_at IS NOT NULL AND t.status = 'done'
          AND NOT EXISTS (SELECT 1 FROM todos_task_events e
                           WHERE e.task_id = t.id AND e.kind = 'status' AND e.at = t.completed_at
                             AND e.to_status = 'done')`,
    ),
  ])
  const bornFilled = Number(results[0]?.meta?.changes ?? 0)
  const doneFilled = Number(results[1]?.meta?.changes ?? 0)
  if (bornFilled !== gaps.born || doneFilled !== gaps.done) {
    throw new Error(
      `The task history could not be backfilled: ${bornFilled} of ${gaps.born} born event(s) and ` +
      `${doneFilled} of ${gaps.done} completion event(s) landed. The two inserts are one transaction, ` +
      'so the events are either untouched or fully written; the boot stops here rather than serving a ' +
      'cumulative flow that disagrees with its tasks.',
    )
  }
  console.warn(
    `[inkstone] Schema repair: backfilled ${bornFilled} born and ${doneFilled} completion task event(s)`,
  )
}

/** The rows the backfill still owes, counted under the same guards its two inserts carry. */
export async function taskEventGaps(db: D1Database): Promise<{ born: number; done: number }> {
  const row = await db.prepare(
    `SELECT
       (SELECT COUNT(*) FROM todos_tasks t
          WHERE NOT EXISTS (SELECT 1 FROM todos_task_events e WHERE e.task_id = t.id AND e.kind = 'born')) AS born,
       (SELECT COUNT(*) FROM todos_tasks t
          WHERE t.completed_at IS NOT NULL AND t.status = 'done'
            AND NOT EXISTS (SELECT 1 FROM todos_task_events e
                             WHERE e.task_id = t.id AND e.kind = 'status' AND e.at = t.completed_at
                               AND e.to_status = 'done')) AS done`,
  ).first<{ born: number | null; done: number | null }>()
  return { born: Number(row?.born ?? 0), done: Number(row?.done ?? 0) }
}

/** The account's scheduling zone: the one `getSettings()` reads, or UTC when absent or unrecognised. */
export async function accountTimeZone(db: D1Database, userId: string): Promise<string> {
  const row = await db.prepare(`SELECT config FROM chat_settings WHERE user_id = ?1`)
    .bind(userId).first<{ config: string }>()
  const stored = storedObject(row?.config ?? '{}').timezone
  return typeof stored === 'string' && isValidTimeZone(stored) ? stored : 'UTC'
}

/** A stored instant as the account's `YYYY-MM-DD`, refusing text or an out-of-range number. */
export function todoDayColumn(instant: number, zone: string): string {
  if (typeof instant !== 'number' || !Number.isFinite(instant) || Number.isNaN(new Date(instant).getTime())) {
    throw new TypeError(`${String(instant)} is not a millisecond timestamp`)
  }
  return localDate(instant, zone)
}

