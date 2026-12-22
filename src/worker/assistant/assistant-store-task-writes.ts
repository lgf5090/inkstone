import { normalizeReminderTimes, normalizeTagNames, taskColorOrNull, taskFaceDrops, taskIconOrNull, type TaskRef, type TaskTag, type TodoTask } from '@shared/todos/model'
import { isTaskDone, isTaskOpen } from '@shared/todos/status'

import { newId } from '../lib/id'
import { TASK_LIVE_PREDICATE } from './assistant-store-core'

import { TASK_REMINDER_TIMES, TASK_TIME_ROLLUP, TaskCompletionRequiresCompleteTask, cleanStepTexts, reminderTimesOf, withDroppedFace } from './assistant-store-task-contracts'
import { flagValue, toTask } from './assistant-store-task-rows'
import type { NewTask } from './assistant-store-task-contracts'
import type { TaskRow } from './assistant-store-task-rows'

import { AssistantStoreTaskLifecycle } from './assistant-store-task-lifecycle'

export abstract class AssistantStoreTaskWrites extends AssistantStoreTaskLifecycle {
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

async shiftTaskReminders(taskId: string, delta: number): Promise<void> {
    if (!delta) return
    await this.write(
      `UPDATE todos_reminders SET remind_at = remind_at + ?3
        WHERE user_id = ?1 AND task_id = ?2 AND fired_at IS NULL`,
      taskId, delta,
    )
  }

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
}
