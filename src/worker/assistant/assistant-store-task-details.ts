/**
 * A task's steps and its time ledger: the checklist under a task and the clock hung off it.
 *
 * The containers (lists and tags) live in `assistant-store-task-taxonomy.ts`. This half extends that
 * mixin, so `AssistantStore` still gets one class carrying every task method it had before the split.
 */
import { MAX_DAY_TRACKED_MS, MAX_STEPS_PER_TASK, MAX_STEP_TEXT_CHARS, type TaskStep, type TodoTimeEntry } from '@shared/todos/model'
import { localDate } from '@shared/assistant-time'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { splitByLocalDay } from '@shared/todos/day-split'
import { toTimeEntry, todoTaskIsLive, type TodoTimeEntryRow } from '../todos/schema'
import { entrySourceOrTimer } from './assistant-store-constants'
import { Query, TASK_LIVE_PREDICATE } from './assistant-store-core'
import { insertionPosition, toTaskStep } from './assistant-store-task-rows'
import type { TaskStepRow } from './assistant-store-task-rows'
import { AssistantStoreTaskTaxonomy } from './assistant-store-task-taxonomy'

export abstract class AssistantStoreTaskDetails extends AssistantStoreTaskTaxonomy {

  // ------------------------------------------------------------------- steps

  async listSteps(taskId: string): Promise<TaskStep[]> {
    const rows = await this.rows<TaskStepRow>(
      `SELECT * FROM todos_steps WHERE user_id = ?1 AND task_id = ?2 ORDER BY position ASC, created_at ASC`,
      this.userId, taskId,
    )
    return rows.map(toTaskStep)
  }

  /**
   * One task's steps in one statement, at positions 0..n-1.
   *
   * `cleanStepTexts` has already trimmed, dropped empties and applied the ceiling, so the rows are
   * exactly the ones `addStep` would have written one at a time.
   */
  stepInsertStatement(taskId: string, texts: readonly string[], at: number, guardTaskId?: string): D1PreparedStatement {
    const rows = JSON.stringify(texts.map((text, position) => ({ id: newId(), text, position })))
    return this.db.prepare(
      `INSERT INTO todos_steps (id, user_id, task_id, text, done, position, created_at)
       SELECT json_extract(j.value, '$.id'), ?1, ?2, json_extract(j.value, '$.text'), 0,
              json_extract(j.value, '$.position'), ?4
         FROM json_each(?3) AS j
        ${guardTaskId ? 'WHERE EXISTS (SELECT 1 FROM todos_tasks WHERE user_id = ?1 AND id = ?5)' : ''}`,
    ).bind(this.userId, taskId, rows, at, ...(guardTaskId ? [guardTaskId] : []))
  }

  /** Appends a step. Returns null when the task already holds the maximum, rather than growing forever. */
  async addStep(taskId: string, text: string): Promise<TaskStep | null> {
    const clean = text.trim().slice(0, MAX_STEP_TEXT_CHARS)
    if (!clean) return null
    const count = await this.one<{ n: number }>(
      `SELECT COUNT(*) AS n FROM todos_steps WHERE user_id = ?1 AND task_id = ?2`,
      this.userId, taskId,
    )
    if ((count?.n ?? 0) >= MAX_STEPS_PER_TASK) return null
    const id = newId()
    const at = Date.now()
    const insert = this.db.prepare(
      `INSERT INTO todos_steps (id, user_id, task_id, text, done, position, created_at)
       SELECT ?2, ?1, ?3, ?4, 0,
              (SELECT COALESCE(MAX(position), -1) + 1 FROM todos_steps WHERE user_id = ?1 AND task_id = ?3), ?5
        WHERE (SELECT COUNT(*) FROM todos_steps WHERE user_id = ?1 AND task_id = ?3) < ?6`,
    ).bind(this.userId, id, taskId, clean, at, MAX_STEPS_PER_TASK)
    const touch = this.db.prepare(
      `UPDATE todos_tasks SET updated_at = ?2, rev = rev + 1
        WHERE user_id = ?1 AND id = ?3
          AND EXISTS (SELECT 1 FROM todos_steps WHERE user_id = ?1 AND id = ?4)`,
    ).bind(this.userId, at, taskId, id)
    const results = await this.db.batch([insert, touch])
    if (!Number(results[0]?.meta?.changes ?? 0)) return null
    const row = await this.one<TaskStepRow>(`SELECT * FROM todos_steps WHERE user_id = ?1 AND id = ?2`, this.userId, id)
    return row ? toTaskStep(row) : null
  }

  async updateStep(taskId: string, stepId: string, patch: { text?: string; done?: boolean }): Promise<TaskStep | null> {
    const fields: (readonly [string, unknown])[] = []
    if (patch.text !== undefined) fields.push(['text', patch.text.trim().slice(0, MAX_STEP_TEXT_CHARS)])
    if (patch.done !== undefined) fields.push(['done', patch.done ? 1 : 0])
    if (!fields.length) return null
    const at = Date.now()
    const update = this.db.prepare(
      `UPDATE todos_steps SET ${fields.map(([column], index) => `${column} = ?${index + 3}`).join(', ')}
        WHERE user_id = ?1 AND task_id = ?2 AND id = ?${fields.length + 3}`,
    ).bind(this.userId, taskId, ...fields.map(([, value]) => value), stepId)
    const touch = this.db.prepare(
      `UPDATE todos_tasks SET updated_at = ?2, rev = rev + 1
        WHERE user_id = ?1 AND id = ?3
          AND EXISTS (SELECT 1 FROM todos_steps WHERE user_id = ?1 AND task_id = ?3 AND id = ?4)`,
    ).bind(this.userId, at, taskId, stepId)
    const results = await this.db.batch([update, touch])
    if (!Number(results[0]?.meta?.changes ?? 0)) return null
    const row = await this.one<TaskStepRow>(
      `SELECT * FROM todos_steps WHERE user_id = ?1 AND task_id = ?2 AND id = ?3`,
      this.userId, taskId, stepId,
    )
    return row ? toTaskStep(row) : null
  }

  /**
   * Moves one step in its task's order.
   *
   * The caller names either the sibling the step should sit before (`null` for the end) or the
   * zero-based index it should land on; both are resolved against the rows as they stand, so a move
   * that already matches the order writes nothing. The order itself is fractional: the moved row
   * takes the midpoint between its new neighbours, and only when that gap is exhausted are the
   * siblings renumbered to whole thousands — the same scheme folders use, and the reason a reorder
   * does not rewrite every row on every press.
   *
   * Returns null when the step is not this account's: another account's id is a 404, not a 403.
   */
  async moveStep(
    taskId: string,
    stepId: string,
    placement: { beforeStepId: string | null } | { position: number },
  ): Promise<TaskStep | null> {
    const rows = await this.rows<TaskStepRow>(
      `SELECT * FROM todos_steps WHERE user_id = ?1 AND task_id = ?2 ORDER BY position ASC, created_at ASC, id ASC`,
      this.userId, taskId,
    )
    const movingAt = rows.findIndex((row) => row.id === stepId)
    if (movingAt < 0) return null
    const siblings = rows.filter((row) => row.id !== stepId)
    let index: number
    if ('beforeStepId' in placement) {
      index = placement.beforeStepId === null
        ? siblings.length
        : siblings.findIndex((row) => row.id === placement.beforeStepId)
      if (index < 0) throw ApiError.badRequest('That step is not on this task.')
    } else {
      // An index past the end is the end: the caller asked for the last place, not for an error.
      index = Math.min(Math.max(placement.position, 0), siblings.length)
    }
    if (index === movingAt) return toTaskStep(rows[movingAt]!)

    let position = insertionPosition(siblings[index - 1]?.position, siblings[index]?.position)
    if (position === null) {
      // The neighbours sit on the same value, or too close for another midpoint. Renumbering to
      // whole thousands keeps the order the reader is looking at and opens a gap again.
      for (let at = 0; at < siblings.length; at++) {
        const sibling = siblings[at]!
        const next = (at + 1) * 1000
        if (sibling.position === next) continue
        const changes = await this.write(
          `UPDATE todos_steps SET position = ?2 WHERE user_id = ?1 AND task_id = ?3 AND id = ?4`,
          next, taskId, sibling.id,
        )
        if (!changes) throw ApiError.conflict('The step order changed. Try again.')
        sibling.position = next
      }
      position = insertionPosition(siblings[index - 1]?.position, siblings[index]?.position)
      if (position === null) throw ApiError.conflict('The step order changed. Try again.')
    }

    const changes = await this.write(
      `UPDATE todos_steps SET position = ?2 WHERE user_id = ?1 AND task_id = ?3 AND id = ?4`,
      position, taskId, stepId,
    )
    if (!changes) return null
    await this.touchTaskStatement(taskId, Date.now()).run()
    const row = await this.one<TaskStepRow>(
      `SELECT * FROM todos_steps WHERE user_id = ?1 AND task_id = ?2 AND id = ?3`,
      this.userId, taskId, stepId,
    )
    return row ? toTaskStep(row) : null
  }

  async deleteStep(taskId: string, stepId: string): Promise<boolean> {
    const at = Date.now()
    const touch = this.db.prepare(
      `UPDATE todos_tasks SET updated_at = ?2, rev = rev + 1
        WHERE user_id = ?1 AND id = ?3
          AND EXISTS (SELECT 1 FROM todos_steps WHERE user_id = ?1 AND task_id = ?3 AND id = ?4)`,
    ).bind(this.userId, at, taskId, stepId)
    const remove = this.db.prepare(
      `DELETE FROM todos_steps WHERE user_id = ?1 AND task_id = ?2 AND id = ?3`,
    ).bind(this.userId, taskId, stepId)
    const results = await this.db.batch([touch, remove])
    return Number(results[1]?.meta?.changes ?? 0) > 0
  }

  // ------------------------------------------------------------- time ledger

  /**
   * The account's one running row, if it has one.
   *
   * `ux_todos_time_open` makes "at most one" a database fact, so this read is never ambiguous: a row
   * is the timer, and no rows means nothing is running.
   */
  async openTimeEntryRow(): Promise<TodoTimeEntryRow | null> {
    return await this.one<TodoTimeEntryRow>(
      `SELECT id, task_id, start_at, end_at, day, source, created_at, updated_at
         FROM todos_time_entries WHERE user_id = ?1 AND end_at IS NULL`,
      this.userId,
    )
  }

  timeEntryByIdRow(entryId: string): Promise<TodoTimeEntryRow | null> {
    return this.one<TodoTimeEntryRow>(
      `SELECT id, task_id, start_at, end_at, day, source, created_at, updated_at
         FROM todos_time_entries WHERE user_id = ?1 AND id = ?2`,
      this.userId, entryId,
    )
  }

  /**
   * One ledger row, as the writing methods hand it back after the batch landed.
   *
   * The row is built from what was written rather than re-read: a batch is a transaction, so the
   * values above are exactly the values below, and a second round trip per gesture buys nothing.
   */
  insertTimeEntryStatement(input: {
    id: string, taskId: string, startAt: number, endAt: number | null, day: string, source: string,
  }, at: number): D1PreparedStatement {
    return this.db.prepare(
      `INSERT INTO todos_time_entries (user_id, id, task_id, start_at, end_at, day, source, created_at, updated_at)
       VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?8)`,
    ).bind(this.userId, input.id, input.taskId, input.startAt, input.endAt, input.day, input.source, at)
  }

  /**
   * Move the task's clock — and its revision — on, because the ledger hangs off it and sync reads it.
   *
   * The task delta's cursor is `updated_at` (the plan's §4.5 channel ①): a ledger write that left the
   * task row untouched would be invisible to every other device forever, because nothing else about
   * the task changed. Same reason `snoozeTask` bumps the row before queueing a reminder. The live
   * predicate keeps a trashed task's stamp from being restamped by a timer gesture.
   */
  touchTaskStatement(taskId: string, at: number): D1PreparedStatement {
    return this.db.prepare(
      `UPDATE todos_tasks SET updated_at = ?2, rev = rev + 1
        WHERE user_id = ?1 AND id = ?3 AND ${TASK_LIVE_PREDICATE}`,
    ).bind(this.userId, at, taskId)
  }

  /**
   * Close one running row into one row per account day, as statements and as the rows they write.
   *
   * The first segment reuses the open row's id — the client that has been holding it through the
   * timer keeps a row that still exists — and any later segment is a fresh row filed under its own
   * day. The original row survives exactly as the split plan in §8 R1-1 decided: the night shift is
   * filed against the days the work happened on, not the day it began.
   */
  closeEntryWrite(
    open: TodoTimeEntryRow,
    endAt: number,
    timeZone: string,
    at: number,
  ): { entries: TodoTimeEntry[], statements: D1PreparedStatement[] } {
    const segments = splitByLocalDay(open.start_at, endAt, timeZone)
    const statements: D1PreparedStatement[] = []
    const entries: TodoTimeEntry[] = []
    segments.forEach((segment, index) => {
      if (index === 0) {
        statements.push(this.db.prepare(
          `UPDATE todos_time_entries
              SET end_at = ?3, day = ?4, updated_at = ?5
            WHERE user_id = ?1 AND id = ?2`,
        ).bind(this.userId, open.id, segment.endAt, segment.day, at))
        entries.push({
          id: open.id, taskId: open.task_id, startAt: segment.startAt, endAt: segment.endAt,
          day: segment.day, source: entrySourceOrTimer(open.source), createdAt: open.created_at, updatedAt: at,
        })
        return
      }
      const id = newId()
      statements.push(this.insertTimeEntryStatement({
        id, taskId: open.task_id, startAt: segment.startAt, endAt: segment.endAt,
        day: segment.day, source: open.source,
      }, at))
      entries.push({
        id, taskId: open.task_id, startAt: segment.startAt, endAt: segment.endAt,
        day: segment.day, source: entrySourceOrTimer(open.source), createdAt: at, updatedAt: at,
      })
    })
    return { entries, statements }
  }

  /**
   * Start the account's one running timer on this task.
   *
   * Three answers, none of them an error: the task's own row is already running → return it (a
   * retried start, or an offline replay, must not mint a second interval); another task is running
   * → stop it and start this one, "no parallel timers" being the server's rule rather than the
   * client's politeness; nothing is running → start. The close and the open land in one batch in
   * that order, because for the instant between two separate batches the unique index would reject
   * the open row while the old one still held the slot.
   *
   * The `day` is the account's own calendar day of the start instant, computed here — a client never
   * names a day. A unique-index conflict at the end means another start raced this one; the answer
   * is the row that won, not a 500, and the conflict is judged by re-reading (the database message
   * names the index's columns but not its WHERE clause, so parsing it is not an option).
   */
  async openTimeEntry(taskId: string, startAt: number): Promise<TodoTimeEntry | null> {
    if (!(await todoTaskIsLive(this.db, this.userId, taskId))) return null
    const timeZone = (await this.getSettings()).timezone
    const at = Date.now()
    const open = await this.openTimeEntryRow()
    if (open && open.task_id === taskId) return toTimeEntry(open)
    const statements: D1PreparedStatement[] = []
    if (open) {
      // The old timer ends where the new one begins; a start back-dated before the old one started
      // still cannot make it run backwards, so the close lands at the open instant at the earliest.
      const closed = this.closeEntryWrite(open, Math.max(open.start_at, startAt), timeZone, at)
      statements.push(...closed.statements, this.touchTaskStatement(open.task_id, at))
    }
    const id = newId()
    const day = localDate(startAt, timeZone)
    statements.push(
      this.insertTimeEntryStatement({ id, taskId, startAt, endAt: null, day, source: 'timer' }, at),
      this.touchTaskStatement(taskId, at),
    )
    try {
      await this.db.batch(statements)
    } catch (error) {
      const raced = await this.openTimeEntryRow()
      if (raced) return toTimeEntry(raced)
      throw error
    }
    return { id, taskId, startAt, endAt: null, day, source: 'timer', createdAt: at, updatedAt: at }
  }

  /**
   * Stop this task's running timer, split at the account's midnight if it crossed one.
   *
   * Null when nothing is running on this task — the gesture that did not happen. An interval that
   * ends before it started is refused out loud rather than clamped: a client whose clock was rebuilt
   * mid-run has to be told, because silently filing zero hours hides the mistake it needs to fix.
   * A stopped timer is never refused for its length: it is what actually elapsed, and a refusal
   * would leave the account's one open slot held forever with no way out.
   */
  async closeTimeEntry(taskId: string, endAt: number): Promise<TodoTimeEntry[] | null> {
    const open = await this.openTimeEntryRow()
    if (!open || open.task_id !== taskId) return null
    if (endAt < open.start_at) {
      throw ApiError.badRequest('A timer cannot stop before it started.')
    }
    const timeZone = (await this.getSettings()).timezone
    const at = Date.now()
    const closed = this.closeEntryWrite(open, endAt, timeZone, at)
    await this.db.batch([...closed.statements, this.touchTaskStatement(taskId, at)])
    return closed.entries
  }

  /**
   * Back-fill one hand-entered span, source `manual` and split at the account's midnights it touches.
   *
   * The daily ceiling is checked here because it is a fact of the rows, not of the request: an
   * affected day that already holds its full 24 hours is refused with a reason rather than trimmed
   * (iron rule 2 — a silent clamp is how a duplicated submit hides). The per-entry ceiling is the
   * route's, being a property of what the caller sent.
   */
  async addManualTime(taskId: string, startAt: number, endAt: number): Promise<TodoTimeEntry[] | null> {
    if (!(await todoTaskIsLive(this.db, this.userId, taskId))) return null
    if (endAt <= startAt) throw ApiError.badRequest('A time entry must end after it starts.')
    const timeZone = (await this.getSettings()).timezone
    const at = Date.now()
    const segments = splitByLocalDay(startAt, endAt, timeZone)
    await this.assertDayBudget(segments)
    const statements: D1PreparedStatement[] = []
    const entries: TodoTimeEntry[] = []
    for (const segment of segments) {
      const id = newId()
      statements.push(this.insertTimeEntryStatement({
        id, taskId, startAt: segment.startAt, endAt: segment.endAt, day: segment.day, source: 'manual',
      }, at))
      entries.push({
        id, taskId, startAt: segment.startAt, endAt: segment.endAt, day: segment.day,
        source: 'manual', createdAt: at, updatedAt: at,
      })
    }
    await this.db.batch([...statements, this.touchTaskStatement(taskId, at)])
    return entries
  }

  /** Delete one ledger row — the back-space key of a back-filled span, or a timer nobody wants kept. */
  async removeTimeEntry(entryId: string): Promise<TodoTimeEntry | null> {
    const row = await this.timeEntryByIdRow(entryId)
    if (!row) return null
    const at = Date.now()
    await this.db.batch([
      this.db.prepare(`DELETE FROM todos_time_entries WHERE user_id = ?1 AND id = ?2`)
        .bind(this.userId, entryId),
      this.touchTaskStatement(row.task_id, at),
    ])
    return toTimeEntry(row)
  }

  /**
   * The ledger rows, newest interval first: one task's history, or a day window.
   *
   * No task predicate on the task-scoped read, on purpose: the rows of a trashed task are history the
   * trash does not own, exactly as the task events' rows stay until the purge takes them.
   */
  async listTimeEntries(filter: { taskId?: string, from?: string, to?: string } = {}): Promise<TodoTimeEntry[]> {
    const q = new Query(this.userId)
    if (filter.taskId) q.eq('task_id', filter.taskId)
    if (filter.from) q.raw(`day >= ${q.add(filter.from)}`)
    if (filter.to) q.raw(`day <= ${q.add(filter.to)}`)
    const rows = await this.rows<TodoTimeEntryRow>(
      `SELECT id, task_id, start_at, end_at, day, source, created_at, updated_at
         FROM todos_time_entries WHERE ${q.where} ORDER BY start_at DESC, id DESC`,
      ...q.binds,
    )
    return rows.map(toTimeEntry)
  }

  /** What one task has spent, in milliseconds: closed rows only — the running one is not yet a fact. */
  async taskTimeSpent(taskId: string): Promise<number> {
    const row = await this.one<{ ms: number | null }>(
      `SELECT SUM(end_at - start_at) AS ms FROM todos_time_entries
        WHERE user_id = ?1 AND task_id = ?2 AND end_at IS NOT NULL`,
      this.userId, taskId,
    )
    return Number(row?.ms ?? 0)
  }

  /** One account's closed intervals, bucketed by the day they were filed on — one grouped read. */
  async timeByDay(from: string, to: string): Promise<{ day: string, ms: number }[]> {
    const rows = await this.rows<{ day: string, ms: number | null }>(
      `SELECT day, SUM(end_at - start_at) AS ms FROM todos_time_entries
        WHERE user_id = ?1 AND end_at IS NOT NULL AND day >= ?2 AND day <= ?3
        GROUP BY day ORDER BY day ASC`,
      this.userId, from, to,
    )
    return rows.map((row) => ({ day: row.day, ms: Number(row.ms ?? 0) }))
  }

  /** The same window bucketed by task, biggest spender first — for a worklog's task grouping. */
  async timeByTask(from: string, to: string): Promise<{ taskId: string, ms: number }[]> {
    const rows = await this.rows<{ task_id: string, ms: number | null }>(
      `SELECT task_id, SUM(end_at - start_at) AS ms FROM todos_time_entries
        WHERE user_id = ?1 AND end_at IS NOT NULL AND day >= ?2 AND day <= ?3
        GROUP BY task_id ORDER BY ms DESC, task_id ASC`,
      this.userId, from, to,
    )
    return rows.map((row) => ({ taskId: row.task_id, ms: Number(row.ms ?? 0) }))
  }

  /**
   * Refuse a write that would push any affected account day past its 24 hours.
   *
   * One grouped read over exactly the days the new segments touch — not a query per segment, and not
   * a clamp: a day that is full is the caller's answer, said out loud with the limit in it.
   */
  async assertDayBudget(segments: readonly { day: string, startAt: number, endAt: number }[]): Promise<void> {
    const days = [...new Set(segments.map((segment) => segment.day))]
    if (!days.length) return
    const q = new Query(this.userId)
    q.inList('day', days)
    const rows = await this.rows<{ day: string, ms: number | null }>(
      `SELECT day, SUM(end_at - start_at) AS ms FROM todos_time_entries
        WHERE ${q.where} AND end_at IS NOT NULL GROUP BY day`,
      ...q.binds,
    )
    const existing = new Map(rows.map((row) => [row.day, Number(row.ms ?? 0)]))
    for (const day of days) {
      const added = segments
        .filter((segment) => segment.day === day)
        .reduce((total, segment) => total + (segment.endAt - segment.startAt), 0)
      if ((existing.get(day) ?? 0) + added > MAX_DAY_TRACKED_MS) {
        throw ApiError.badRequest(
          `A single day can hold at most 24 hours of tracked time, and ${day} is already full.`,
        )
      }
    }
  }
}
