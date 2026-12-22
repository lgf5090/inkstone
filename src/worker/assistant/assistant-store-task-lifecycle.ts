import { MAX_TASKS_PER_QUERY, TRASH_PAGE_SIZE, advanceRepeat, type TaskCounts, type TodoTask } from '@shared/todos/model'
import { SQL_TASK_DONE, isTaskDone, isTaskOpen, sqlTaskDone, sqlTaskOpen } from '@shared/todos/status'
import { localDate } from '@shared/assistant-time'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { Query, TASK_LIVE_PREDICATE, TASK_TRASHED_PREDICATE, TASK_VISIBLE_PREDICATE, containsPattern, taskVisible } from './assistant-store-core'
import { purgeTaskStatements } from './assistant-store-maintenance'
import { TASK_MANUAL_ORDER, TASK_POSITION_STEP, TASK_REMINDER_TIMES, TASK_SORT_ORDERS, TASK_TIME_ROLLUP, upcomingBoundary } from './assistant-store-task-contracts'
import { insertionPosition } from './assistant-store-task-rows'
import type { NewTask } from './assistant-store-task-contracts'
import type { TaskRow } from './assistant-store-task-rows'
import { AssistantStoreTaskQueries } from './assistant-store-task-queries'

export abstract class AssistantStoreTaskLifecycle extends AssistantStoreTaskQueries {
async moveTask(
    id: string,
    placement: { beforeId: string | null; listId?: string | null },
    expectedRev?: number,
  ): Promise<TodoTask | null> {
    const existing = await this.getTask(id)
    if (!existing) return null
    if (expectedRev !== undefined && existing.rev !== expectedRev) throw this.taskConflict(id, existing)
    const listId = placement.listId === undefined ? existing.listId : placement.listId
    // `IS` rather than `=` so an inbox move (null) is one shape with a list move, and the order is the
    // one a listing reads before any manual place exists.
    const siblings = await this.rows<{ id: string; position: number | null }>(
      `SELECT id, position FROM todos_tasks
        WHERE user_id = ?1 AND list_id IS ?2 AND id != ?3 AND ${TASK_LIVE_PREDICATE}
        ORDER BY ${TASK_MANUAL_ORDER}, ${TASK_SORT_ORDERS.due}`,
      this.userId, listId, id,
    )
    const index = placement.beforeId === null
      ? siblings.length
      : siblings.findIndex((row) => row.id === placement.beforeId)
    if (index < 0) throw ApiError.badRequest('The task to land before is not in that list.')

    if (siblings.some((row) => row.position === null)) await this.materializeTaskPositions(siblings)
    let position = insertionPosition(siblings[index - 1]?.position ?? undefined, siblings[index]?.position ?? undefined)
    if (position === null) {
      await this.materializeTaskPositions(siblings)
      position = insertionPosition(siblings[index - 1]?.position ?? undefined, siblings[index]?.position ?? undefined)
      if (position === null) throw ApiError.conflict('The task order changed. Try again.')
    }

    const changes = await this.updateTaskRow(id, [
      ['position', position],
      ['list_id', listId],
      ['updated_at', Date.now()],
    ], expectedRev)
    if (!changes) return await this.missingOrConflict(id)
    return await this.getTask(id)
  }

async materializeTaskPositions(rows: { id: string; position: number | null }[]): Promise<void> {
    const statements = rows.map((row, index) => {
      const position = (index + 1) * TASK_POSITION_STEP
      row.position = position
      return this.db.prepare(
        `UPDATE todos_tasks SET position = ?3 WHERE user_id = ?1 AND id = ?2`,
      ).bind(this.userId, row.id, position)
    })
    if (statements.length) await this.db.batch(statements)
  }

async deleteTask(id: string, expectedRev?: number): Promise<boolean> {
    if (expectedRev !== undefined) {
      const existing = await this.getTask(id)
      if (!existing) return false
      if (existing.rev !== expectedRev) throw this.taskConflict(id, existing)
    }
    const at = Date.now()
    const guard = expectedRev === undefined ? '' : ' AND rev = ?4'
    const changed = await this.write(
      `UPDATE todos_tasks SET deleted_at = ?3, updated_at = ?3, rev = rev + 1
        WHERE user_id = ?1 AND id = ?2 AND ${TASK_LIVE_PREDICATE}${guard}`,
      id, at, ...(expectedRev === undefined ? [] : [expectedRev]),
    )
    return changed > 0
  }

async restoreTask(id: string): Promise<{ task: TodoTask | null; droppedReminders: number }> {
    const now = Date.now()
    // The trash suspends a reminder rather than cancelling it: the sweep reads live tasks only, so every
    // pending instant that passed while the row was away is still standing there, eligible on the next
    // minute tick. Bringing a task back must not detonate a batch of alerts for time the reader spent
    // not looking at it, so the ones whose moment has gone are dropped and only the future ones come
    // back with the row — the same reading a cleared due date gets, where the distance has no anchor.
    // The trash predicate is repeated inside the delete so this cannot cost a *live* task its
    // reminders if a stale id reaches here: nothing moves unless the row really was away.
    const droppedReminders = await this.write(
      `DELETE FROM todos_reminders
        WHERE user_id = ?1 AND task_id = ?2 AND fired_at IS NULL AND remind_at <= ?3
          AND task_id IN (SELECT id FROM todos_tasks WHERE user_id = ?1 AND id = ?2 AND ${TASK_TRASHED_PREDICATE})`,
      id, now,
    )
    const changed = await this.write(
      `UPDATE todos_tasks SET deleted_at = NULL, updated_at = ?3, rev = rev + 1
        WHERE user_id = ?1 AND id = ?2 AND ${TASK_TRASHED_PREDICATE}`,
      id, now,
    )
    if (!changed) return { task: null, droppedReminders: 0 }
    return { task: await this.getTask(id), droppedReminders }
  }

async listTrash(options: { limit?: number, offset?: number } = {}): Promise<{ tasks: TodoTask[], total: number }> {
    const totalRow = await this.one<{ n: number | null }>(
      `SELECT COUNT(*) AS n FROM todos_tasks WHERE user_id = ?1 AND ${TASK_TRASHED_PREDICATE}`,
      this.userId,
    )
    const q = new Query(this.userId).raw(TASK_TRASHED_PREDICATE)
    // The page size is the shared one the trash screen asks for, not the listing's ceiling: a read
    // nobody narrowed would otherwise hand back a whole shelf of rows no screen can show.
    const limit = Math.min(Math.max(1, Math.trunc(options.limit ?? TRASH_PAGE_SIZE)), MAX_TASKS_PER_QUERY)
    const offset = Math.max(0, Math.trunc(options.offset ?? 0))
    const rows = await this.rows<TaskRow>(
      `SELECT *, ${TASK_REMINDER_TIMES}, ${TASK_TIME_ROLLUP} FROM todos_tasks WHERE ${q.where}
        ORDER BY deleted_at DESC, id DESC LIMIT ${q.add(limit)} OFFSET ${q.add(offset)}`,
      ...q.binds,
    )
    return { tasks: await this.tasksWithDetails(rows), total: totalRow?.n ?? 0 }
  }

async purgeTask(id: string): Promise<boolean> {
    const row = await this.one<{ id: string }>(
      `SELECT id FROM todos_tasks WHERE user_id = ?1 AND id = ?2 AND ${TASK_TRASHED_PREDICATE}`,
      this.userId, id,
    )
    if (!row) return false
    await this.db.batch(purgeTaskStatements(this.db, this.userId, [id]))
    return true
  }

async planTask(id: string, date: string | null, expectedRev?: number): Promise<TodoTask | null> {
    // No row is read first: unlike the patch and the move, a pick needs nothing from the row to compute
    // what it writes, so the guard is the statement's own `rev = ?` and a stale caller costs no read.
    //
    // A pick also takes the row off the shelf. `planned_for` alone would be a write that succeeds and
    // leaves the row invisible — and the today view's own search box is the door that offers a shelved
    // row as pickable, so that silent no-op is reachable from the screen whose whole job is to put work
    // in front of the reader. Un-picking (`null`) leaves the shelf exactly where it was: it answers
    // "not today", not "put it back".
    const fields: (readonly [string, unknown])[] = [['planned_for', date]]
    if (date !== null) fields.push(['archived_at', null])
    fields.push(['updated_at', Date.now()])
    const changed = await this.updateTaskRow(id, fields, expectedRev)
    if (!changed) return await this.missingOrConflict(id)
    return await this.getTask(id)
  }

async completeTask(
    id: string,
    timeZone: string,
    expectedRev?: number,
    existing?: TodoTask,
  ): Promise<{ task: TodoTask; next: TodoTask | null } | null> {
    const written = await this.completeTaskRow(id, timeZone, expectedRev, existing)
    if (!written) return null
    const task = written.finished ?? await this.getTask(id)
    if (!task) return null
    const next = written.nextId ? await this.getTask(written.nextId) : null
    return { task, next }
  }

  /**
   * The batch door's completion: same write as `completeTask`, answering only with the occurrence it
   * filed. The batch route already read every row it names and never returns the finished row, so
   * reading it back here would spend a full task read per row for an answer nobody reads.
   */
  async completeTaskForBatch(
    id: string,
    timeZone: string,
    expectedRev?: number,
    existing?: TodoTask,
  ): Promise<{ next: TodoTask | null } | null> {
    const written = await this.completeTaskRow(id, timeZone, expectedRev, existing)
    if (!written) return null
    return { next: written.nextId ? await this.getTask(written.nextId) : null }
  }

  /**
   * The write half of `completeTask`: moves the row to done, files a repeating task's next occurrence
   * in the same batch, and says which row was written. `finished` carries the row only when it was
   * already done before this call (the idempotent answer); otherwise the caller reads the fresh row.
   */
  private async completeTaskRow(
    id: string,
    timeZone: string,
    expectedRev?: number,
    existing?: TodoTask,
  ): Promise<{ finished: TodoTask | null; nextId: string | null } | null> {
    const row = existing ?? await this.getTask(id)
    if (!row) return null
    if (isTaskDone(row.status)) return { finished: row, nextId: null }
    const at = Date.now()
    const completedAt = row.status === 'cancelled' ? at : (row.completedAt ?? at)
    const completedOn = await this.taskDay(completedAt, timeZone)
    const statements: D1PreparedStatement[] = []
    let nextId: string | null = null

    if (row.repeat && !row.spawnedNextId) {
      const advanced = advanceRepeat(row.repeat, {
        anchorDueAt: row.dueAt,
        completedAt,
        timeZone,
      })
      if (advanced.dueAt !== null) {
        nextId = newId()
        const nextInstant = advanced.dueAt
        const anchorDue = row.dueAt
        const dueAt = anchorDue === null ? null : nextInstant
        const offsets = anchorDue === null ? [] : (row.reminders ?? []).map((remindAt) => remindAt - anchorDue)
        const startAt = anchorDue === null || row.startAt == null
          ? null
          : nextInstant + (row.startAt - anchorDue)
        const plannedFor = row.plannedFor === null ? null : localDate(nextInstant, timeZone)
        const nextInput: NewTask = {
          title: row.title,
          description: row.description,
          priority: row.priority,
          important: row.important ?? null,
          urgent: row.urgent ?? null,
          dueAt,
          dueAllDay: row.dueAllDay === true,
          dueOn: row.dueAllDay === true && advanced.dueAt !== null ? localDate(advanced.dueAt, timeZone) : null,
          startAt,
          icon: row.icon,
          color: row.color,
          plannedFor,
          projectId: row.projectId,
          listId: row.listId,
          starred: row.starred,
          repeat: advanced.rule,
          reminders: offsets.map((offset) => nextInstant + offset),
          noteId: row.noteId,
          conversationId: row.conversationId,
          timeEstimateMs: row.timeEstimateMs ?? null,
        }
        const nextCreatedOn = await this.taskDay(at, timeZone)
        statements.push(this.taskInsertStatement(
          nextInput, nextId, at, nextCreatedOn, null, 'todo', advanced.rule,
          { currentId: id, nextId },
        ))
        statements.push(this.db.prepare(
          `INSERT INTO todos_task_events (user_id, id, task_id, at, on_day, kind, from_status, to_status)
           SELECT ?1, ?2, ?3, ?4, ?5, 'born', NULL, 'todo'
            WHERE EXISTS (SELECT 1 FROM todos_tasks WHERE user_id = ?1 AND id = ?3)`,
        ).bind(this.userId, newId(), nextId, at, nextCreatedOn))
        if (row.tags.length) {
          statements.push(this.db.prepare(
            `INSERT INTO todos_tag_links (user_id, task_id, tag_id, created_at)
             SELECT ?1, ?2, json_extract(j.value, '$.id'), ?4 FROM json_each(?3) AS j
              WHERE EXISTS (SELECT 1 FROM todos_tasks WHERE user_id = ?1 AND id = ?5)`,
          ).bind(this.userId, nextId, JSON.stringify(row.tags.map((tag) => ({ id: tag.id }))), at, nextId))
        }
        const steps = await this.listSteps(id)
        if (steps.length) statements.push(this.stepInsertStatement(nextId, steps.map((step) => step.text), at, nextId))
        if (nextInput.reminders?.length) statements.push(this.reminderInsertStatement(nextId, nextInput.reminders, at, nextId))
        statements.push(this.db.prepare(
          `INSERT INTO todos_attachments (user_id, task_id, attachment_id, created_at)
           SELECT ?1, ?2, ta.attachment_id, ?3
             FROM todos_attachments ta
             JOIN attachments a ON a.id = ta.attachment_id AND a.user_id = ta.user_id
            WHERE ta.user_id = ?1 AND ta.task_id = ?4
              AND EXISTS (SELECT 1 FROM todos_tasks WHERE user_id = ?1 AND id = ?5)`,
        ).bind(this.userId, nextId, at, id, nextId))
      }
    }

    const guard = expectedRev === undefined ? '' : ' AND rev = ?7'
    const update = this.db.prepare(
      `UPDATE todos_tasks
          SET status = 'done', completed_at = ?3, completed_on = ?4, updated_at = ?5,
              rev = rev + 1, spawned_next_id = COALESCE(spawned_next_id, ?6)
        WHERE user_id = ?1 AND id = ?2 AND ${TASK_LIVE_PREDICATE} AND status <> 'done'${guard}`,
    ).bind(
      this.userId, id, completedAt, completedOn, at, nextId,
      ...(expectedRev === undefined ? [] : [expectedRev]),
    )
    statements.unshift(update)
    if (row.reminders?.length) {
      statements.push(this.db.prepare(
        `DELETE FROM todos_reminders
          WHERE user_id = ?1 AND task_id = ?2 AND fired_at IS NULL
            AND EXISTS (
              SELECT 1 FROM todos_tasks
               WHERE user_id = ?1 AND id = ?2 AND status = 'done' AND completed_at = ?3
            )`,
      ).bind(this.userId, id, completedAt))
    }
    statements.push(this.db.prepare(
      `INSERT INTO todos_task_events (user_id, id, task_id, at, on_day, kind, from_status, to_status)
       SELECT ?1, ?2, ?3, ?4, ?5, 'status', ?6, 'done'
        WHERE EXISTS (
          SELECT 1 FROM todos_tasks
           WHERE user_id = ?1 AND id = ?3 AND status = 'done' AND completed_at = ?4
        )
          AND NOT EXISTS (
            SELECT 1 FROM todos_task_events
             WHERE user_id = ?1 AND task_id = ?3 AND kind = 'status' AND to_status = 'done' AND at = ?4
          )`,
    ).bind(this.userId, newId(), id, completedAt, completedOn, row.status))
    const results = await this.db.batch(statements)
    if (!(Number(results[0]?.meta?.changes ?? 0) > 0)) {
      const current = await this.getTask(id)
      if (current && isTaskDone(current.status)) return { finished: current, nextId: null }
      await this.missingOrConflict(id)
      return null
    }
    return { finished: null, nextId }
  }

async resolveTask(ref: string): Promise<TodoTask | null> {
    const direct = await this.getTask(ref)
    if (direct) return direct
    const q = this.taskQuery()
    q.raw(`title LIKE ${q.add(containsPattern(ref))} ESCAPE '\\'`)
    const list = await this.rows<TaskRow>(
      `SELECT *, ${TASK_REMINDER_TIMES}, ${TASK_TIME_ROLLUP} FROM todos_tasks WHERE ${q.where}
        ORDER BY ${SQL_TASK_DONE}, updated_at DESC LIMIT 2`,
      ...q.binds,
    )
    if (list.length !== 1) return null
    const [task] = await this.tasksWithDetails(list)
    return task ?? null
  }

async taskCounts(dayEnd: number, today?: string, zone?: string): Promise<TaskCounts> {
    const now = Date.now()
    const timezone = zone ?? (await this.getSettings()).timezone
    const pickedFor = today ?? localDate(now, timezone)
    // The badge and the list are the same window, so they take the same boundary: counted in days in
    // the account's zone rather than as 7 × 24 hours after the day end.
    const upcomingEnd = upcomingBoundary(dayEnd, timezone)
    const totals = await this.one<{
      inbox: number | null; today: number | null; upcoming: number | null; overdue: number | null
      open: number | null; completed: number | null; starred: number | null
    }>(
      // A put-away list's work is out of every count this account shows: the shelf is not part of
      // what the reader is looking at, and a badge that still counted it would point at a screen
      // with no row for it. The same `taskVisible` clause `taskFilter` opens with is what makes a
      // badge and the rows under it the same number; a join here instead was how they diverged.
      `SELECT
         SUM(CASE WHEN ${sqlTaskOpen('t.status')} AND t.list_id IS NULL THEN 1 ELSE 0 END) AS inbox,
         SUM(CASE WHEN ${sqlTaskOpen('t.status')} AND ((t.due_at IS NOT NULL AND t.due_at < ?2)
              OR (t.due_at IS NULL AND t.status = 'in_progress')
              OR t.planned_for = ?5) THEN 1 ELSE 0 END) AS today,
         SUM(CASE WHEN ${sqlTaskOpen('t.status')} AND t.due_at IS NOT NULL AND t.due_at >= ?2 AND t.due_at < ?3 THEN 1 ELSE 0 END) AS upcoming,
         SUM(CASE WHEN ${sqlTaskOpen('t.status')} AND t.due_at IS NOT NULL AND t.due_at < ?4 THEN 1 ELSE 0 END) AS overdue,
         SUM(CASE WHEN ${sqlTaskOpen('t.status')} THEN 1 ELSE 0 END) AS open,
         SUM(CASE WHEN ${sqlTaskDone('t.status')} THEN 1 ELSE 0 END) AS completed,
         SUM(CASE WHEN ${sqlTaskOpen('t.status')} AND t.starred = 1 THEN 1 ELSE 0 END) AS starred
       FROM todos_tasks t
       WHERE t.user_id = ?1 AND ${taskVisible('t')}`,
      this.userId, dayEnd, upcomingEnd, now, pickedFor,
    )
    // The inbox is folded in under its own key: a card shows the same `done / total` line whether
    // the list is the reader's or the one every unfiled task lands in. A shelved list has no group
    // at all here, which is what leaves its board card with no work on it.
    const perList = await this.rows<{ list_id: string; status: string; n: number }>(
      `SELECT COALESCE(list_id, 'inbox') AS list_id, status, COUNT(*) AS n FROM todos_tasks
        WHERE user_id = ?1 AND ${TASK_VISIBLE_PREDICATE} GROUP BY COALESCE(list_id, 'inbox'), status`,
      this.userId,
    )
    const byList: Record<string, { open: number; done: number }> = {}
    for (const row of perList) {
      const bucket = byList[row.list_id] ?? { open: 0, done: 0 }
      // Two sets consulted, not one negation: a status in neither belongs to neither half of the pair,
      // so a card that gains a way to be abandoned cannot quietly grow its `total`.
      if (isTaskDone(row.status)) bucket.done += row.n
      else if (isTaskOpen(row.status)) bucket.open += row.n
      byList[row.list_id] = bucket
    }
    const perTag = await this.rows<{ tag_id: string; status: string; n: number }>(
      `SELECT l.tag_id, t.status, COUNT(*) AS n FROM todos_tag_links l
         JOIN todos_tasks t ON t.user_id = l.user_id AND t.id = l.task_id
        WHERE l.user_id = ?1 AND ${taskVisible('t')} GROUP BY l.tag_id, t.status`,
      this.userId,
    )
    const byTag: Record<string, { open: number; done: number }> = {}
    for (const row of perTag) {
      const bucket = byTag[row.tag_id] ?? { open: 0, done: 0 }
      // The same three-way reading as the lists: the pair beside a tag is finished and owed, nothing else.
      if (isTaskDone(row.status)) bucket.done += row.n
      else if (isTaskOpen(row.status)) bucket.open += row.n
      byTag[row.tag_id] = bucket
    }
    return {
      inbox: totals?.inbox ?? 0,
      today: totals?.today ?? 0,
      upcoming: totals?.upcoming ?? 0,
      overdue: totals?.overdue ?? 0,
      all: totals?.open ?? 0,
      completed: totals?.completed ?? 0,
      starred: totals?.starred ?? 0,
      byList,
      byTag,
    }
  }
}
