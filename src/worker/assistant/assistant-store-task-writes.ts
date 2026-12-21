
import { MAX_TASKS_PER_QUERY, TRASH_PAGE_SIZE, advanceRepeat, normalizeReminderTimes, normalizeTagNames, taskColorOrNull, taskFaceDrops, taskIconOrNull, type TaskCounts, type TaskRef, type TaskTag, type TodoTask } from '@shared/todos/model'
import { SQL_TASK_DONE, isTaskDone, isTaskOpen, sqlTaskDone, sqlTaskOpen } from '@shared/todos/status'
import { localDate } from '@shared/assistant-time'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { Query, TASK_LIVE_PREDICATE, TASK_TRASHED_PREDICATE, TASK_VISIBLE_PREDICATE, containsPattern, taskVisible } from './assistant-store-core'
import { purgeTaskStatements } from './assistant-store-maintenance'
import { TASK_MANUAL_ORDER, TASK_POSITION_STEP, TASK_REMINDER_TIMES, TASK_SORT_ORDERS, TASK_TIME_ROLLUP, TaskCompletionRequiresCompleteTask, cleanStepTexts, reminderTimesOf, upcomingBoundary, withDroppedFace } from './assistant-store-task-contracts'
import { flagValue, insertionPosition, toTask } from './assistant-store-task-rows'
import type { NewTask } from './assistant-store-task-contracts'
import type { TaskRow } from './assistant-store-task-rows'
import { AssistantStoreTaskQueries } from './assistant-store-task-queries'
export abstract class AssistantStoreTaskWrites extends AssistantStoreTaskQueries {

  async createTask(input: NewTask, timeZone?: string): Promise<TodoTask> {
    await this.assertTaskReferences(input)
    const id = newId()
    const at = Date.now()
    const status = input.status ?? 'todo'
    const repeat = input.repeat ?? null
    const createdOn = await this.taskDay(at, timeZone)
    // A new row's place in the tree is judged ahead of the insert: the parent has to be this account's
    // own live task, and the chain above it has to stop short of the depth the screens indent.
    const parentId = input.parentId ? await this.checkedTaskParent(id, input.parentId) : null
    // The task's birth rides in the same batch as the row it opens: a task whose history starts
    // late would replay as work the flow never saw arrive.
    const insert = this.taskInsertStatement(input, id, at, createdOn, parentId, status, repeat)
    await this.db.batch([insert, this.taskEvent(id, at, createdOn, 'born', null, status)])
    // The children are written in bulk: a create is one gesture, and before this each tag, step and
    // reminder cost its own round trip. A brand-new task has no links to clear, so its tags are
    // inserted and linked in one batch rather than going through the replace path's delete.
    const steps = cleanStepTexts(input.steps ?? [])
    const reminders = normalizeReminderTimes(
      input.reminders ?? (input.remindAt != null ? [input.remindAt] : []),
    )
    let tags: TaskTag[] = []
    try {
      tags = input.tags?.length
        ? await this.linkTaskTags(id, normalizeTagNames(input.tags), false)
        : []
      if (steps.length) await this.stepInsertStatement(id, steps, at).run()
      if (reminders.length) await this.reminderInsertStatement(id, reminders, at).run()
      // The dependency set is written after the row exists, because the walk that refuses a cycle has to
      // be able to see this task as a node. A create names a set or names none; it never replaces one.
      if (input.dependsOn?.length) await this.replaceTaskDeps(id, input.dependsOn)
    } catch (error) {
      try {
        await this.db.batch([
          this.db.prepare(`DELETE FROM todos_steps WHERE user_id = ?1 AND task_id = ?2`).bind(this.userId, id),
          this.db.prepare(`DELETE FROM todos_tag_links WHERE user_id = ?1 AND task_id = ?2`).bind(this.userId, id),
          this.db.prepare(`DELETE FROM todos_task_links WHERE user_id = ?1 AND task_id = ?2`).bind(this.userId, id),
          this.db.prepare(`DELETE FROM todos_task_links WHERE user_id = ?1 AND depends_on_id = ?2`).bind(this.userId, id),
          this.db.prepare(`DELETE FROM todos_reminders WHERE user_id = ?1 AND task_id = ?2`).bind(this.userId, id),
          this.db.prepare(`DELETE FROM todos_task_events WHERE user_id = ?1 AND task_id = ?2`).bind(this.userId, id),
          this.db.prepare(`DELETE FROM todos_tasks WHERE user_id = ?1 AND id = ?2`).bind(this.userId, id),
        ])
      } catch (rollbackError) {
        console.error('[inkstone] task create rollback failed:', rollbackError)
      }
      throw error
    }
    // One row read, dressed with the children this call just wrote. A dependency graph needs its
    // referenced statuses, so only that less common shape pays for the full read.
    const created = input.dependsOn?.length
      ? await this.getTask(id)
      : await this.readNewTask(id, {
        tags,
        dependsOn: [],
        blocks: [],
        stepTotal: steps.length,
        stepDone: 0,
      })
    if (!created) throw new Error(`The task ${id} was written but could not be read back.`)
    // The face the row could not carry is reported to the caller rather than swallowed: an agent that
    // set an icon and got null back has to be able to say so instead of promising one.
    return withDroppedFace(created, taskFaceDrops(input.icon, input.color))
  }

  /**
   * A just-created task, read once and dressed with the children the create already knows.
   *
   * The row read is the same select `getTask` uses, so every column and the ledger rollup still come
   * from the database. The extras are values this request wrote a moment ago: the tags the bulk
   * insert resolved and the steps it inserted, none of them done. Reading the step counts and tag
   * links again would spend two more statements to learn what is already in hand, and the create
   * path is held to a statement budget. Reminders are still parsed off the row, not off the list
   * passed in, so the returned instants are the ones the database holds.
   */
  async readNewTask(
    id: string,
    extras: { tags: TaskTag[]; dependsOn: TaskRef[]; blocks: TaskRef[]; stepTotal: number; stepDone: number },
  ): Promise<TodoTask | null> {
    const row = await this.one<TaskRow>(
      `SELECT *, ${TASK_REMINDER_TIMES}, ${TASK_TIME_ROLLUP} FROM todos_tasks
        WHERE user_id = ?1 AND id = ?2 AND ${TASK_LIVE_PREDICATE}`,
      this.userId, id,
    )
    if (!row) return null
    return toTask(row, {
      tags: extras.tags,
      dependsOn: extras.dependsOn,
      blocks: extras.blocks,
      stepTotal: extras.stepTotal,
      stepDone: extras.stepDone,
      reminders: reminderTimesOf(row.reminder_times),
    })
  }

  /**
   * Writes one task's pending reminders, replacing whatever was still to fire.
   *
   * One batch, so a list is either the list the reader saved or the one they had before — never half
   * of each. Fired rows are left alone: they are the record that a reminder was delivered, and
   * deleting them would erase history the notification list still refers to.
   */
  async replaceTaskReminders(taskId: string, times: readonly number[]): Promise<void> {
    const at = Date.now()
    const wanted = normalizeReminderTimes(times)
    const statements: D1PreparedStatement[] = [
      this.db.prepare(
        `DELETE FROM todos_reminders WHERE user_id = ?1 AND task_id = ?2 AND fired_at IS NULL`,
      ).bind(this.userId, taskId),
    ]
    if (wanted.length) statements.push(this.reminderInsertStatement(taskId, wanted, at))
    await this.db.batch(statements)
  }

  /**
   * One task's pending reminders in one statement.
   *
   * `normalizeReminderTimes` has already deduped, sorted and capped the list, so the rows go in
   * exactly as the callers above expect them — the same values the per-reminder inserts wrote.
   */
  reminderInsertStatement(
    taskId: string,
    times: readonly number[],
    at: number,
    guardTaskId?: string,
  ): D1PreparedStatement {
    const rows = JSON.stringify(times.map((remindAt) => ({ id: newId(), remindAt })))
    return this.db.prepare(
      `INSERT INTO todos_reminders (user_id, id, task_id, remind_at, fired_at, created_at)
       SELECT ?1, json_extract(j.value, '$.id'), ?2, json_extract(j.value, '$.remindAt'), NULL, ?4
         FROM json_each(?3) AS j
        ${guardTaskId ? 'WHERE EXISTS (SELECT 1 FROM todos_tasks WHERE user_id = ?1 AND id = ?5)' : ''}`,
    ).bind(this.userId, taskId, rows, at, ...(guardTaskId ? [guardTaskId] : []))
  }

  /**
   * Adds one reminder to a task, leaving the ones it already carries in place.
   *
   * This is what a "remind me again" press means: a second chance at the same task, not a cancellation
   * of the reminders the reader set earlier. The route owns the ceiling and the finished-task refusal;
   * this answers with the row as it now reads, or null when the task is gone.
   *
   * `expectedRev` is the revision the caller read. It guards the row's own bump, and the reminder is
   * queued only after that bump lands: a reminder inserted in the same batch as a guarded update would
   * land even when the guard matched nothing, so a refused "remind me again" would still announce
   * itself later and quietly spend one of the five slots.
   */
  async snoozeTask(id: string, remindAt: number, expectedRev?: number): Promise<TodoTask | null> {
    const existing = await this.getTask(id)
    if (!existing) return null
    if (expectedRev !== undefined && existing.rev !== expectedRev) throw this.taskConflict(id, existing)
    const changes = await this.updateTaskRow(id, [['updated_at', Date.now()]], expectedRev)
    if (!changes) return await this.missingOrConflict(id)
    await this.write(
      `INSERT INTO todos_reminders (user_id, id, task_id, remind_at, fired_at, created_at)
       VALUES (?1, ?2, ?3, ?4, NULL, ?5)`,
      newId(), id, Math.trunc(remindAt), Date.now(),
    )
    return await this.getTask(id)
  }

  /** Moves every pending reminder with its due date, which is what editing the date used to do. */
  async shiftTaskReminders(taskId: string, delta: number): Promise<void> {
    if (!delta) return
    await this.write(
      `UPDATE todos_reminders SET remind_at = remind_at + ?3
        WHERE user_id = ?1 AND task_id = ?2 AND fired_at IS NULL`,
      taskId, delta,
    )
  }

  /**
   * The shell every task patch goes through: read the row, refuse a completion, hand the rest down.
   *
   * `expectedRev` is the revision the caller read, so a row that moved between that read and this call
   * is refused with a conflict before anything is written; the revision it needs back is in the
   * error's `details`.
   *
   * A real transition into `done` is not this method's to write. Completing a task also files the next
   * occurrence of a repeating task, and only `completeTask` does that, so a patch naming `done` for an
   * open row throws instead of moving the row and dropping the rhythm — the half-finished write the
   * card's checkbox made until the route grew its own `completing` branch. It throws rather than
   * rerouting the call or ignoring the flag, because a caller that still means it must break loudly and
   * name the task, not become a second path that runs and means something else.
   *
   * A face the row will not carry is the other kind of half-truth, and it is answered quietly on
   * purpose: `droppedFace` on the row this write returns names the field and why, so a tool or an agent
   * that has no 400 to be refused by still cannot report a face the task never got.
   */
  async updateTask(
    id: string,
    patch: Partial<NewTask>,
    timeZone?: string,
    expectedRev?: number,
  ): Promise<TodoTask | null> {
    const existing = await this.getTask(id)
    if (!existing) return null
    if (expectedRev !== undefined && existing.rev !== expectedRev) throw this.taskConflict(id, existing)
    await this.assertTaskReferences(patch)
    if (isTaskDone(patch.status) && !isTaskDone(existing.status)) {
      throw new TaskCompletionRequiresCompleteTask(id)
    }
    const wrote = await this.applyTaskPatch(id, existing, patch, timeZone, expectedRev)
    // Nothing was refused or moved, so there is no landing to report: a null answer is the caller's
    // own conflict or 404, and the face has no part in it.
    return wrote ? withDroppedFace(wrote, taskFaceDrops(patch.icon, patch.color)) : null
  }

  /**
   * A partial write: only the columns the caller named.
   *
   * Writing the whole row back from a snapshot read a moment earlier is how two edits made at once
   * lose one of themselves, and it is how a column this method does not know about gets cleared.
   *
   * `existing` is the row as the caller read it: the guard above and this write share one read, so a
   * patch costs no second round trip. `expectedRev` is the revision that read carried, checked here as
   * well because `completeTask` comes to this method directly — the statement matches only that
   * revision, so a stale edit writes nothing at all and is refused with a conflict.
   *
   * The write and the read-back are two doors over one write: {@link writeTaskPatch} is the same
   * statement work answered with whether it landed, for a caller that already holds the rows it is
   * changing and has no use for a fresh copy of each.
   */
  async applyTaskPatch(
    id: string,
    existing: TodoTask,
    patch: Partial<NewTask>,
    timeZone?: string,
    expectedRev?: number,
  ): Promise<TodoTask | null> {
    if (!(await this.writeTaskPatch(id, patch, timeZone, expectedRev, existing))) return null
    return await this.getTask(id)
  }

  /**
   * Writes a partial patch, answering only whether it landed.
   *
   * The whole of the column work, the history event and the reminder bookkeeping — everything
   * `applyTaskPatch` does except the read-back that dresses the answer. A caller that has just read
   * the rows it is changing (a batch) is owed the write, not a second copy of each row, and the read
   * it would spend is three statements a row.
   *
   * `existing` is the row the caller read; when it is left out the row is read here, which is what the
   * single-task doors do. `false` means the row is gone or — with a guard — moved under the caller,
   * which `missingOrConflict` tells apart by reading it once more, exactly as before.
   */
  async writeTaskPatch(
    id: string,
    patch: Partial<NewTask>,
    timeZone?: string,
    expectedRev?: number,
    existing?: TodoTask,
  ): Promise<boolean> {
    const row = existing ?? await this.getTask(id)
    if (!row) return false
    // The refusal to finish a task through a general patch lives in `updateTask`, the door a caller
    // reaches for a row's content: `completeTask` is the only way to `done`, and it arrives here
    // through `applyTaskPatch` with a row it has already read.
    return await this.patchTaskRow(id, row, patch, timeZone, expectedRev)
  }

  /** The column work of one patch: the guard, the write, the history event and the reminders. */
  async patchTaskRow(
    id: string,
    existing: TodoTask,
    patch: Partial<NewTask>,
    timeZone?: string,
    expectedRev?: number,
  ): Promise<boolean> {
    if (expectedRev !== undefined && existing.rev !== expectedRev) throw this.taskConflict(id, existing)
    const at = Date.now()
    const fields: (readonly [string, unknown])[] = []
    if (patch.title !== undefined) fields.push(['title', patch.title.trim().slice(0, 300)])
    if (patch.description !== undefined) fields.push(['description', patch.description])
    if (patch.priority !== undefined) fields.push(['priority', patch.priority])
    // Null clears the reader's own answer and lets the axis be derived again, so it is written
    // rather than skipped.
    if (patch.important !== undefined) fields.push(['matrix_important', flagValue(patch.important)])
    if (patch.urgent !== undefined) fields.push(['matrix_urgent', flagValue(patch.urgent)])
    if (patch.dueAt !== undefined) fields.push(['due_at', patch.dueAt])
    if (patch.dueAllDay !== undefined) fields.push(['due_all_day', patch.dueAllDay ? 1 : 0])
    if (patch.dueOn !== undefined) fields.push(['due_on', patch.dueOn])
    if (patch.startAt !== undefined) fields.push(['start_at', patch.startAt])
    if (patch.projectId !== undefined) fields.push(['project_id', patch.projectId])
    if (patch.listId !== undefined) fields.push(['list_id', patch.listId])
    // A place in the tree is judged before it is written, the way a dependency set is: `null` puts the
    // row back at the top and needs no judgment, and an id has to be this account's own live task, not
    // the row itself, and not one that would loop or bury it.
    if (patch.parentId !== undefined) {
      fields.push(['parent_id', patch.parentId === null ? null : await this.checkedTaskParent(id, patch.parentId)])
    }
    // The two face columns answer to the same guards the route uses, and those guards live in shared so
    // the client can pre-check the same rule. What differs is only how a refusal is answered: the route
    // sends a 400 and writes nothing, this door writes the rest of the patch and names the loss.
    // An unusable value is therefore a refused write, not a clear. Null is also what taking the face
    // away writes, so pushing it here would let a caller's typo erase a face the reader chose
    // themselves — and the callers behind this door are usually models, which is the last place to
    // leave "you sent something unusable" and "you asked for none" looking like the same answer.
    // A refused field is left out of the write and named on `droppedFace` instead.
    if (patch.icon !== undefined) {
      const icon = taskIconOrNull(patch.icon)
      if (icon !== null || patch.icon === null || patch.icon === '') fields.push(['icon', icon])
    }
    if (patch.color !== undefined) {
      const color = taskColorOrNull(patch.color)
      if (color !== null || patch.color === null || patch.color === '') fields.push(['color', color])
    }
    if (patch.starred !== undefined) fields.push(['starred', patch.starred ? 1 : 0])
    // The shelf, not the trash: this writes the stamp that `taskVisible` reads, and leaves status,
    // hours and the completed list exactly where they were. Only the batch door names it.
    if (patch.archivedAt !== undefined) fields.push(['archived_at', patch.archivedAt])
    // The estimate is the row's own column, so it is written like one: absent leaves the plan the reader
    // made alone, null takes it back out, and a number replaces it. Nothing here reads the ledger —
    // `timeSpentMs` is derived on the way out and has no column to be written into (D3).
    if (patch.timeEstimateMs !== undefined) fields.push(['time_estimate_ms', patch.timeEstimateMs])
    if (patch.repeat !== undefined) fields.push(['repeat_rule', patch.repeat ? JSON.stringify(patch.repeat) : null])
    if (patch.noteId !== undefined) fields.push(['note_id', patch.noteId])
    if (patch.conversationId !== undefined) fields.push(['conversation_id', patch.conversationId])
    let event: D1PreparedStatement | null = null
    const terminal = patch.status !== undefined && !isTaskOpen(patch.status)
    if (patch.status !== undefined) {
      // `completed_at` is the row's end moment, not only its finish moment: it is stamped for both ways
      // a row stops being owed — finished and abandoned — and cleared on a reopen. Reading it off the
      // open set rather than the done set is what keeps an abandoned row's end time on the row while the
      // done-only statistics (lead time, streak, `completionRate`) still refuse to count it: the column
      // says "this is when it left the plate", the status says why.
      const terminal = !isTaskOpen(patch.status)
      /**
       * A row abandoned and then finished is finished *now*, not when it was abandoned.
       *
       * `existing.completedAt` is kept on any other terminal-to-terminal move because the row already
       * holds the moment it left the plate and rewriting it would move a recorded fact. The one
       * exception is `cancelled → done`: the abandonment's stamp is the moment the reader gave up, and
       * carrying it into a completion files the work under a day it was not done on — the statistics
       * count it in the wrong bucket, and the history records a completion before the reader finished.
       */
      const finishedAfterAbandoning = existing.status === 'cancelled' && patch.status === 'done'
      const completedAt = terminal ? (finishedAfterAbandoning ? at : existing.completedAt ?? at) : null
      fields.push(['status', patch.status])
      fields.push(['completed_at', completedAt])
      // The day column follows the same transition: reopened clears it, a row that stopped being owed
      // files it under the reader's day. Left untouched when the status did not change, so a zone edit
      // never rewrites a day that was already recorded.
      if (patch.status !== existing.status) {
        const completedOn = completedAt === null ? null : await this.taskDay(completedAt, timeZone)
        fields.push(['completed_on', completedOn])
        // One event per real transition, written with the row it explains. Its instant is the one
        // the row records — the completion's own moment when it has one, the write's otherwise —
        // and its day is the account's calendar day of that instant, so a completion's row and its
        // event cannot disagree about when it happened. A patch naming the status the row already
        // has moves nothing and records nothing.
        event = this.taskStatusEventStatement(
          id,
          completedAt ?? at,
          completedOn ?? (await this.taskDay(at, timeZone)),
          existing.status,
          patch.status,
        )
      }
    }
    fields.push(['updated_at', at])
    const extra: D1PreparedStatement[] = event ? [event] : []
    if (terminal && patch.status !== existing.status) {
      extra.push(this.db.prepare(
        `DELETE FROM todos_reminders
          WHERE user_id = ?1 AND task_id = ?2 AND fired_at IS NULL
            AND EXISTS (SELECT 1 FROM todos_tasks WHERE user_id = ?1 AND id = ?2 AND status = ?3)`,
      ).bind(this.userId, id, patch.status))
    }
    const changes = await this.updateTaskRow(id, fields, expectedRev, extra)
    if (!changes) {
      // The row was gone, or (with a guard) moved between the read and the write: the guarded statement
      // wrote nothing either way, so the caller gets the answer `missingOrConflict` sorts the two out.
      await this.missingOrConflict(id)
      return false
    }
    if (patch.tags !== undefined) await this.replaceTaskTags(id, patch.tags)
    // Absent leaves the graph alone; a list — empty included — is the reader's new answer about what
    // this row waits on, so it replaces the whole set rather than adding to it.
    if (patch.dependsOn !== undefined) await this.replaceTaskDeps(id, patch.dependsOn)
    // Reminders follow their due date unless the caller named a list (or the single instant the
    // assistant's tools speak). `reminders` wins: it is the whole pending list, not an addition.
    const named = patch.reminders ?? (patch.remindAt !== undefined
      ? patch.remindAt === null ? [] : [patch.remindAt]
      : undefined)
    if (named !== undefined) await this.replaceTaskReminders(id, named)
    else if (patch.dueAt === null && existing.dueAt !== null) {
      // The date is gone, and every pending reminder was a distance from it, so there is nothing left to
      // count from: they are dropped rather than shifted or kept. A reminder that survives its own due
      // date would go off at a schedule the reader just erased — the loudest possible way to say "the
      // field you cleared still owns your evening". This is the same reading `completeTask` already
      // gives a repeating task with no due date, whose reminders go whole for want of an anchor.
      await this.replaceTaskReminders(id, [])
    } else if (patch.dueAt !== undefined && patch.dueAt !== null && existing.dueAt !== null) {
      await this.shiftTaskReminders(id, patch.dueAt - existing.dueAt)
    }
    return true
  }

  /**
   * Places one task before another in a list, or at the end when the anchor is null.
   *
   * The anchor is a task id rather than an index because two devices can move rows between the read
   * and the write: "before this row" means the same thing after somebody else's drop, while "index
   * three" has already moved. The target collection is the task's own unless the caller names one,
   * and naming it is what makes a cross-list move one write rather than a move followed by a patch.
   *
   * Positions are REAL and folded between the two neighbours, exactly as folders already do it. A
   * target whose rows have never been moved has no places at all, so the first move writes the order
   * the list reads in today — otherwise the moved row would sort ahead of every unplaced sibling and
   * jump to the top of a list the reader only nudged. A gap with no room left is renumbered the same
   * way and then folded again; a second failure is a conflict rather than a duplicated place.
   *
   * `expectedRev` guards the row the way it guards an edit. The neighbours are read before the write,
   * so a move is exactly the kind of write that can land on a row somebody else already moved: the
   * fold it computed is a decision about a listing the caller no longer holds.
   */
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

  /**
   * Writes a whole sibling run as evenly spaced places, in the order it was read.
   *
   * This is bookkeeping rather than an edit: no revision moves, because a reader holding one of these
   * rows did not change it and a conflict would be a lie. The caller has already put the run in the
   * order the listing reads, so the numbers only make that order explicit.
   */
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

  /**
   * Moves one task to the trash.
   *
   * The row stays, stamped, with its steps, tag links and pending reminders untouched: that is what
   * makes a restore the same task rather than a copy, and what lets an undo after a delete put the
   * original row back instead of minting a second one. The stamp and the revision move together, so a
   * client holding the row sees a changed version. Every task read filters the stamp out; the reminder
   * sweep joins the task and skips a trashed one, so a pending reminder cannot be delivered while the
   * task is away.
   */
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

  /**
   * Takes one trashed task back out of the trash.
   *
   * Only a stamped row matches, so restoring a live task is a 404 at the route rather than a silent
   * success that suggests it had been deleted. Nothing is re-created: the same row — with its steps,
   * tags, reminders and original id — becomes visible again to every read.
   */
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

  /**
   * One page of the trash, newest deletion first.
   *
   * A separate read rather than a view on `listTasks`: these are the rows every other query hides, and
   * they carry when they were deleted so the screen can say how long is left. The account and the stamp
   * are the index `idx_todos_tasks_trash`, and the page is read and counted in the same shape the main
   * listing uses so `total` is the size of the whole trash and not of the page.
   */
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

  /**
   * Removes one trashed task for good.
   *
   * Only a stamped row qualifies: the endpoint is the trash's own door, and a live task sent here is a
   * 404 rather than a delete that bypasses the trash. The batch is one unit, so a task cannot lose its
   * steps while keeping its row — and a task that is really gone cannot leave a row nested inside it.
   */
  async purgeTask(id: string): Promise<boolean> {
    const row = await this.one<{ id: string }>(
      `SELECT id FROM todos_tasks WHERE user_id = ?1 AND id = ?2 AND ${TASK_TRASHED_PREDICATE}`,
      this.userId, id,
    )
    if (!row) return false
    await this.db.batch(purgeTaskStatements(this.db, this.userId, [id]))
    return true
  }

  /**
   * Picks a task into a day, or clears the pick with `null`.
   *
   * The day is a plain `YYYY-MM-DD` in the account's zone and the route is what decides it is a real
   * calendar day: the store's boundary is the account, not the shape of the text. Planning twice is
   * one row either way, and a day in the past is kept as written — a backfilled record is still a
   * record, it simply is not today. Does not touch the due date, the reminder or the status.
   *
   * `expectedRev` guards the pick the way it guards an edit: the app sends the revision it rendered,
   * and a day the reader did not see is not theirs to overwrite.
   */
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

  /**
   * Completes a task, and returns the next occurrence when it repeats.
   *
   * This is the only door that finishes a task: `updateTask` refuses the transition to `done` so no
   * caller can move the row and leave the rhythm behind. The finished row stays: "I did write that
   * report last week" is a fact worth keeping, and a task that silently moved its own due date forward
   * would erase it. The next one is a new row carrying the same content — its steps unchecked, its
   * face, its pick and its files — with its due date counted from the old one, or from the completion
   * when the old row never had one, which is when the new row gets none either.
   *
   * `expectedRev` guards the completion the same way it guards an edit, which is what lets the batch
   * bar and the route's checkbox name the revision they read: a row that moved first is refused with a
   * conflict and files nothing, rather than being finished over whoever changed it. An already finished
   * row answers with itself and no next occurrence either way — repeating the press owes nothing.
   */
  async completeTask(
    id: string,
    timeZone: string,
    expectedRev?: number,
    existing?: TodoTask,
  ): Promise<{ task: TodoTask; next: TodoTask | null } | null> {
    const row = existing ?? await this.getTask(id)
    if (!row) return null
    if (isTaskDone(row.status)) return { task: row, next: null }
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
      if (current && isTaskDone(current.status)) return { task: current, next: null }
      return await this.missingOrConflict(id)
    }
    const task = await this.getTask(id)
    if (!task) return null
    const next = nextId ? await this.getTask(nextId) : null
    return { task, next }
  }

  /** By id, or by a title match that is unambiguous: the assistant must not guess which task was meant. */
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

  /**
   * The counts every smart list and every sidebar row shows.
   *
   * Computed here rather than in the browser because "today" is a span in the reader's timezone:
   * two implementations would disagree for exactly the hours around midnight. A list and a tag each
   * carry an open and a finished number, because a collection's own view shows both groups and one
   * number cannot be checked against either of them.
   *
   * `today` is the account-zone day the today view adds its picked rows by; the route passes the one
   * it listed with, so the badge and the page cannot land on different sides of midnight. Callers
   * that do not name it (the MCP and assistant surfaces) get the account's own day, read here.
   */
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
