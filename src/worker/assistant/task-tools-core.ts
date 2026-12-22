/** core tool definitions. */
import type { Task, TaskPriority } from '@shared/assistant'
import { MAX_TASK_TITLE_CHARS, TASK_PRIORITIES, TASK_STATUSES } from '@shared/assistant'
import { MAX_REMINDERS_PER_TASK, MAX_STEP_TEXT_CHARS, MAX_TAGS_PER_TASK, REMIND_OFFSETS, REPEAT_FREQUENCIES, REPEAT_MONTHLY_MODES, SNOOZE_MINUTES, isSnoozeMinutes, remindAtFor, type RemindOffset, type TodoTask } from '@shared/todos/model'
import { parseNoteCheckboxes } from '@shared/todos/note-parse'
import { isTaskDone } from '@shared/todos/status'
import { parseLocalTime } from '@shared/assistant-time'
import { ToolError, type ToolDefinition } from './tool-contract'
import { loadMcpNote } from '../mcp/retrieval'
import { MAX_DEPS_PER_TASK } from './store'
import { assertNoteReadable } from './note-scope'
import { asToolError, localDateField, quoted, tool } from './tool-kit'
import { MAX_TASKS_FROM_NOTE, dueMillis, plannedDay, presentCounts, presentTask, reminderInstants, repeatRule, resolveListId, resolveNoteId, resolveProjectIdOrThrow, resolveTaskOrThrow, resolveTaskRefsOrThrow, taskTitleKey } from './task-tools-support'
export const TASK_CORE_TOOLS: ToolDefinition[] = [
  tool({
      name: 'create_task',
      permission: 'write',
      maxCallsPerTurn: 5,
      description: 'Create a to-do for the reader. Use for action items, not for facts. A list, tags and steps are optional; a task without a list lands in the inbox. A parent or a task to wait on is named by id or exact title.',
      fields: {
        title: { type: 'string', description: 'What needs doing, in a few words.', minLength: 1, maxLength: MAX_TASK_TITLE_CHARS },
        description: { type: 'string', description: 'Optional longer note.', maxLength: 2000, optional: true },
        priority: { type: 'string', enum: TASK_PRIORITIES, description: 'Defaults to medium.', optional: true },
        due: localDateField('When it is due.'),
        start: localDateField('When it becomes available; pass null for none.', true),
        planned: { type: 'string', description: 'Plan it for a day in My Day, YYYY-MM-DD; null clears it.', maxLength: 10, optional: true, nullable: true },
        list: { type: 'string', description: 'List name or id. Call list_task_lists first if unsure what exists.', maxLength: 200, optional: true },
        project: { type: 'string', description: 'Project name or id.', maxLength: 200, optional: true },
        parent: { type: 'string', description: 'The task this one is a step of, by id or exact title. A child is an ordinary task; the parent only groups it on screen.', maxLength: 300, optional: true },
        waitsOn: { type: 'array', items: 'string', maxItems: MAX_DEPS_PER_TASK, maxLength: 300, description: 'Tasks this one waits on, by id or exact title. A waiting task is still listed and counted; it just says why.', optional: true },
        tags: { type: 'array', items: 'string', maxItems: MAX_TAGS_PER_TASK, description: 'Tag names. One that does not exist yet is created.', optional: true },
        steps: { type: 'array', items: 'string', maxItems: 20, maxLength: MAX_STEP_TEXT_CHARS, description: 'Sub-tasks, in order.', optional: true },
        repeat: { type: 'string', enum: REPEAT_FREQUENCIES, description: 'How often it comes back. Leave it out for a one-off.', optional: true },
        repeatInterval: { type: 'integer', minimum: 1, maximum: 99, description: 'Occurrences every N weeks, months or years. Defaults to 1.', optional: true },
        repeatDays: { type: 'string', description: 'For a weekly rhythm: comma-separated weekdays, 0=Sunday to 6=Saturday.', maxLength: 20, optional: true },
        repeatMonthly: { type: 'string', enum: REPEAT_MONTHLY_MODES, description: 'For a monthly rhythm: the same day, the last day, or the same nth weekday of the due date.', optional: true },
        remind: { type: 'string', enum: REMIND_OFFSETS, description: 'When to remind the reader, relative to the due time. Defaults to none.', optional: true },
        reminders: { type: 'array', items: 'string', maxItems: MAX_REMINDERS_PER_TASK, description: 'Absolute reminders as local YYYY-MM-DDTHH:MM values. Replaces remind when given.', optional: true },
        starred: { type: 'boolean', description: 'Mark it as one to keep in sight.', optional: true },
        note: { type: 'string', description: 'The id of a note this task came from.', maxLength: 26, optional: true },
      },
      async run(args, ctx) {
        const dueAt = dueMillis(args.due, ctx) ?? null
        const startAt = dueMillis(args.start, ctx) ?? null
        const planned = plannedDay(args.planned)
        const repeat = repeatRule(args, false)
        const reminders = reminderInstants(args.reminders, ctx)
        const listId = await resolveListId(args.list, ctx)
        const noteId = typeof args.note === 'string' && args.note.trim() ? await resolveNoteId(args.note, ctx) : null
        // Where the new row sits and what it waits for are read the way every other task reference is:
        // words the reader would use, turned into ids here, judged by the store on the write.
        const parentId = args.parent === undefined ? undefined : (await resolveTaskOrThrow(args.parent, ctx)).id
        const waitsOn = args.waitsOn === undefined ? undefined : await resolveTaskRefsOrThrow(args.waitsOn, ctx)
        const task = await asToolError(async () => ctx.store.createTask({
          title: String(args.title),
          description: typeof args.description === 'string' ? args.description : '',
          priority: args.priority as TaskPriority | undefined,
          dueAt,
          startAt,
          projectId: (await resolveProjectIdOrThrow(args.project, ctx)) ?? null,
          listId,
          ...(parentId !== undefined ? { parentId } : {}),
          ...(waitsOn !== undefined ? { dependsOn: waitsOn } : {}),
          starred: args.starred === true,
          repeat: repeat ?? null,
          ...(reminders !== undefined
            ? { reminders }
            : { remindAt: remindAtFor(dueAt, (args.remind as RemindOffset | undefined) ?? 'none') }),
          noteId,
          conversationId: ctx.conversationId ?? null,
          tags: Array.isArray(args.tags) ? args.tags as string[] : undefined,
          steps: Array.isArray(args.steps) ? args.steps as string[] : undefined,
        }))
        if (planned !== undefined) await ctx.store.planTask(task.id, planned)
        const saved = planned !== undefined ? await ctx.store.getTask(task.id) ?? task : task
        await ctx.store.recordActivity('task.created', saved.title)
        return { created: presentTask(saved) }
      },
    }),
  tool({
      name: 'create_tasks_from_note',
      permission: 'write',
      maxCallsPerTurn: 3,
      description: 'Create tasks from the checkboxes in one note. Every box whose title is not already a task from this note becomes one, so calling it twice on the same note adds nothing. filter "open" (the default) takes unticked boxes only; "all" also takes ticked ones and files them as completed.',
      fields: {
        note: { type: 'string', description: 'The id of the note to read. Use search_notes or list_notes to find it.', minLength: 1, maxLength: 26 },
        filter: { type: 'string', enum: ['open', 'all'], description: 'Which boxes to take. Defaults to open.', optional: true },
      },
      async run(args, ctx) {
        const noteId = String(args.note)
        await assertNoteReadable(ctx.env.DB, ctx.store.userId, noteId, await ctx.noteScope())
        const note = await loadMcpNote(ctx.env.DB, ctx.store.userId, noteId)
        const boxes = parseNoteCheckboxes(note.content)
        const includeDone = args.filter === 'all'
        // The idempotency key is the note the box came from plus the box's own words. It is loaded once
        // rather than asked per box: a note with fifty boxes should cost one query, not fifty.
        const existing = await ctx.env.DB.prepare(
          `SELECT title FROM todos_tasks WHERE user_id = ?1 AND note_id = ?2`,
        ).bind(ctx.store.userId, noteId).all<{ title: string }>()
        const seen = new Set((existing.results ?? []).map((row) => taskTitleKey(row.title)))
        const tasks: Array<{ id: string, title: string }> = []
        let skipped = 0
        let ignored = 0
        let remaining = 0
        for (const box of boxes) {
          if (!box.title) { ignored++; continue }
          // A ticked box is already done in the note; taking it by default would file finished work as
          // something to do. `filter: 'all'` is the reader asking for the history too.
          if (box.done && !includeDone) { ignored++; continue }
          const key = taskTitleKey(box.title)
          if (seen.has(key)) { skipped++; continue }
          if (tasks.length >= MAX_TASKS_FROM_NOTE) { remaining++; continue }
          const task = await ctx.store.createTask({
            title: box.title,
            noteId,
            // The note writes a bare day; the account's zone is what that day means, the same zone the
            // task list's own "today" is read in.
            dueAt: box.due ? parseLocalTime(box.due, ctx.timezone) : null,
            status: box.done ? 'done' : 'todo',
            conversationId: ctx.conversationId ?? null,
          }, ctx.timezone)
          seen.add(key)
          tasks.push({ id: task.id, title: task.title })
        }
        // One activity line for the sweep, not one per task: fifty rows would bury everything else the
        // reader did that day in the activity list.
        if (tasks.length) await ctx.store.recordActivity('task.created', `${tasks.length} task(s) from note “${note.title}”`)
        return {
          note: { id: note.id, title: note.title },
          created: tasks.length,
          skipped,
          ...(ignored ? { ignored } : {}),
          ...(remaining ? { remaining, note_limit: `Only ${MAX_TASKS_FROM_NOTE} were created; the note has more boxes than one call takes. Tell the reader the rest can be taken on their next request.` } : {}),
          tasks,
        }
      },
    }),
  tool({
      name: 'list_tasks',
      permission: 'read',
      maxCallsPerTurn: 3,
      description: 'List the reader\'s tasks. view: today (due today or overdue), upcoming, overdue, inbox (no list), starred, open, completed.',
      fields: {
        view: { type: 'string', enum: ['today', 'upcoming', 'overdue', 'inbox', 'starred', 'open', 'completed'], description: 'Defaults to open.', optional: true },
        query: { type: 'string', description: 'Substring of a title or note.', maxLength: 200, optional: true },
        list: { type: 'string', description: 'Only tasks in this list (name or id).', maxLength: 200, optional: true },
        tag: { type: 'string', description: 'Only tasks carrying this tag.', maxLength: 40, optional: true },
        priority: { type: 'string', enum: TASK_PRIORITIES, optional: true },
        limit: { type: 'integer', minimum: 1, maximum: 50, optional: true },
      },
      async run(args, ctx) {
        const view = (args.view as string | undefined) ?? 'open'
        const listId = await resolveListId(args.list, ctx)
        const tagId = typeof args.tag === 'string' && args.tag.trim()
          ? (await ctx.store.resolveTaskTag(args.tag.replace(/^#/, '').trim()))?.id
          : undefined
        const tasks = await ctx.store.listTasks({
          status: view === 'open' ? 'open' : 'all',
          view: view === 'open' ? 'open' : view as 'today' | 'upcoming' | 'overdue' | 'inbox' | 'starred' | 'completed',
          query: typeof args.query === 'string' ? args.query : undefined,
          listId,
          tagId,
          priority: args.priority as TaskPriority | undefined,
          limit: typeof args.limit === 'number' ? args.limit : 25,
          dayEnd: ctx.dayEnd,
        })
        const counts = await ctx.store.taskCounts(ctx.dayEnd)
        return { count: tasks.length, tasks: tasks.map(presentTask), counts: presentCounts(counts) }
      },
    }),
  tool({
      name: 'get_task',
      permission: 'read',
      maxCallsPerTurn: 5,
      description: 'Read one task with its steps, so you can tell which step is done before changing it.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
      },
      async run(args, ctx) {
        const task = await resolveTaskOrThrow(args.task, ctx)
        const steps = await ctx.store.listSteps(task.id)
        return { task: presentTask(task), steps: steps.map((step) => ({ text: step.text, done: step.done })) }
      },
    }),
  tool({
      name: 'update_task',
      permission: 'write',
      maxCallsPerTurn: 5,
      description: 'Change a task: title, note, status, priority, due or start date, My Day plan, list, parent, the tasks it waits on, tags, star, repeat or reminder. Naming done completes it: a repeating task files its next occurrence, and the answer says its date.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
        title: { type: 'string', minLength: 1, maxLength: MAX_TASK_TITLE_CHARS, optional: true },
        description: { type: 'string', maxLength: 2000, optional: true },
        status: { type: 'string', enum: TASK_STATUSES, optional: true },
        priority: { type: 'string', enum: TASK_PRIORITIES, optional: true },
        due: localDateField('New due date; pass null to clear it.', true),
        start: localDateField('New start date; pass null to clear it.', true),
        planned: { type: 'string', description: 'Move it to a day in My Day (YYYY-MM-DD); null clears the plan.', maxLength: 10, optional: true, nullable: true },
        list: { type: 'string', description: 'List name or id; null moves it to the inbox.', maxLength: 200, optional: true, nullable: true },
        project: { type: 'string', description: 'Project name or id; null clears it.', maxLength: 200, optional: true, nullable: true },
        parent: { type: 'string', description: 'The task this one is a step of, by id or exact title; null puts it back at the top.', maxLength: 300, optional: true, nullable: true },
        waitsOn: { type: 'array', items: 'string', maxItems: MAX_DEPS_PER_TASK, maxLength: 300, description: 'The tasks this one waits on, replacing the set it has; an empty list waits on nothing.', optional: true },
        tags: { type: 'array', items: 'string', maxItems: MAX_TAGS_PER_TASK, description: 'The task\'s tags, replacing the ones it has.', optional: true },
        repeat: { type: 'string', enum: [...REPEAT_FREQUENCIES, 'none'], description: 'Set or clear how often it repeats.', optional: true },
        repeatInterval: { type: 'integer', minimum: 1, maximum: 99, description: 'Occurrences every N weeks, months or years. Defaults to 1.', optional: true },
        repeatDays: { type: 'string', description: 'For a weekly rhythm: comma-separated weekdays, 0=Sunday to 6=Saturday.', maxLength: 20, optional: true },
        repeatMonthly: { type: 'string', enum: REPEAT_MONTHLY_MODES, description: 'For a monthly rhythm: the same day, the last day, or the same nth weekday of the due date.', optional: true },
        remind: { type: 'string', enum: REMIND_OFFSETS, description: 'Set or clear the reminder.', optional: true },
        reminders: { type: 'array', items: 'string', maxItems: MAX_REMINDERS_PER_TASK, description: 'Replace the pending reminders with these local YYYY-MM-DDTHH:MM values.', optional: true },
        starred: { type: 'boolean', optional: true },
        note: { type: 'string', description: 'The id of a note this task came from; null clears it.', maxLength: 26, optional: true, nullable: true },
      },
      async run(args, ctx) {
        const task = await resolveTaskOrThrow(args.task, ctx)
        const dueAt = dueMillis(args.due, ctx)
        const startAt = dueMillis(args.start, ctx)
        const planned = plannedDay(args.planned)
        const repeat = repeatRule(args, true, task.repeat)
        const reminders = reminderInstants(args.reminders, ctx)
        const status = args.status !== undefined ? args.status as Task['status'] : undefined
        /**
         * Whether this call is the reader finishing the task.
         *
         * Finishing is not a column: a repeating task files its next occurrence, and `completeTask` is
         * the only place that happens — `updateTask` now refuses the transition, so a chat that ticked a
         * weekly task by name left it finished with no rhythm to come back. The status therefore leaves
         * the patch below and lands as its own call, after every other field and in the same order the
         * single-task route keeps: the row being finished already carries the new title, due date, list
         * and tags, and the occurrence copied from it carries them too.
         */
        const completing = isTaskDone(status) && !isTaskDone(task.status)
        // Read before the write, so a reference that matches nothing is refused as a tool error rather
        // than as a half-applied patch.
        const parentId = args.parent === undefined
          ? undefined
          : args.parent === null
            ? null
            : (await resolveTaskOrThrow(args.parent, ctx)).id
        const waitsOn = args.waitsOn === undefined ? undefined : await resolveTaskRefsOrThrow(args.waitsOn, ctx)
        const updated = await asToolError(async () => ctx.store.updateTask(task.id, {
          ...(args.title !== undefined ? { title: String(args.title) } : {}),
          ...(args.description !== undefined ? { description: String(args.description) } : {}),
          ...(status === undefined || completing ? {} : { status }),
          ...(args.priority !== undefined ? { priority: args.priority as Task['priority'] } : {}),
          ...(dueAt !== undefined ? { dueAt } : {}),
          ...(startAt !== undefined ? { startAt } : {}),
          ...(args.list !== undefined ? { listId: await resolveListId(args.list, ctx) } : {}),
          ...(args.project !== undefined ? { projectId: (await resolveProjectIdOrThrow(args.project, ctx)) ?? null } : {}),
          ...(parentId !== undefined ? { parentId } : {}),
          ...(waitsOn !== undefined ? { dependsOn: waitsOn } : {}),
          ...(args.tags !== undefined ? { tags: args.tags as string[] } : {}),
          ...(repeat !== undefined ? { repeat } : {}),
          ...(reminders !== undefined
            ? { reminders }
            : args.remind !== undefined
              ? { remindAt: remindAtFor(dueAt === undefined ? task.dueAt : dueAt, args.remind as RemindOffset) }
              : {}),
          ...(args.starred !== undefined ? { starred: args.starred === true } : {}),
          ...(args.note !== undefined
            ? { noteId: typeof args.note === 'string' && args.note.trim() ? await resolveNoteId(args.note, ctx) : null }
            : {}),
        }))
        let finished: TodoTask | null = updated
        // The next occurrence belongs in the payload: a model that cannot see the date it just filed
        // would tell the reader a date of its own, and be wrong about it.
        let next: TodoTask | null = null
        if (completing) {
          const done = await ctx.store.completeTask(updated?.id ?? task.id, ctx.timezone)
          if (!done) throw new ToolError('This task no longer exists.')
          finished = done.task
          next = done.next
          await ctx.store.recordActivity('task.completed', done.task.title)
        }
        if (planned !== undefined && finished) {
          const plannedTask = await ctx.store.planTask(finished.id, planned)
          return {
            updated: plannedTask ? presentTask(plannedTask) : null,
            ...(next ? { next: presentTask(next) } : {}),
          }
        }
        return {
          updated: finished ? presentTask(finished) : null,
          ...(next ? { next: presentTask(next) } : {}),
        }
      },
    }),
  tool({
      name: 'plan_task',
      permission: 'write',
      maxCallsPerTurn: 5,
      description: 'Put a task on a day in the reader\'s My Day, or clear that plan by passing null. This does not change the due date.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
        day: { type: 'string', description: 'The day to plan it for, YYYY-MM-DD; null clears the plan.', maxLength: 10, nullable: true },
      },
      async run(args, ctx) {
        const task = await resolveTaskOrThrow(args.task, ctx)
        const day = args.day === null || args.day === '' ? null : String(args.day)
        if (day !== null && !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new ToolError('A planned day must be YYYY-MM-DD.')
        const planned = await ctx.store.planTask(task.id, day)
        return { planned: planned ? presentTask(planned) : null }
      },
    }),
  tool({
      name: 'complete_task',
      permission: 'write',
      maxCallsPerTurn: 10,
      description: 'Mark a task done. A repeating task files the next occurrence and tells you its date; say that date in your reply.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
      },
      async run(args, ctx) {
        const task = await resolveTaskOrThrow(args.task, ctx)
        const result = await ctx.store.completeTask(task.id, ctx.timezone)
        if (!result) throw new ToolError('This task no longer exists.')
        await ctx.store.recordActivity('task.completed', result.task.title)
        return {
          completed: presentTask(result.task),
          ...(result.next ? { next: presentTask(result.next) } : {}),
        }
      },
    }),
  tool({
      name: 'snooze_task',
      permission: 'write',
      maxCallsPerTurn: 5,
      description: `Remind the reader about a task again in ${SNOOZE_MINUTES.join(', ')} minutes. The new reminder is added to the ones the task already has; it does not replace them.`,
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
        minutes: {
          type: 'integer',
          minimum: SNOOZE_MINUTES[0],
          maximum: SNOOZE_MINUTES[SNOOZE_MINUTES.length - 1],
          description: `How long to wait: ${SNOOZE_MINUTES.join(', ')} minutes.`,
        },
      },
      async run(args, ctx) {
        if (!isSnoozeMinutes(args.minutes)) {
          throw new ToolError(`A snooze must be ${SNOOZE_MINUTES.join(', ')} minutes.`)
        }
        const task = await resolveTaskOrThrow(args.task, ctx)
        if (isTaskDone(task.status)) throw new ToolError('A finished task cannot be snoozed.')
        if ((task.reminders?.length ?? 0) >= MAX_REMINDERS_PER_TASK) {
          throw new ToolError(`This task already has ${MAX_REMINDERS_PER_TASK} reminders.`)
        }
        const remindAt = Date.now() + args.minutes * 60_000
        const updated = await ctx.store.snoozeTask(task.id, remindAt)
        if (!updated) throw new ToolError('This task no longer exists.')
        return { snoozed: presentTask(updated), remind_at: remindAt }
      },
    }),
  tool({
      name: 'move_task',
      permission: 'write',
      maxCallsPerTurn: 5,
      description: 'Move a task within its list, or into another list. Name the task it should land before; null puts it at the end. A list alone appends it there.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
        before: { type: 'string', description: 'The task it should land before; null means the end.', maxLength: 300, optional: true, nullable: true },
        list: { type: 'string', description: 'Move it to this list; null is the inbox.', maxLength: 200, optional: true, nullable: true },
      },
      async run(args, ctx) {
        if (args.before === undefined && args.list === undefined) {
          throw new ToolError('Name a list, a task to land before, or both.')
        }
        const task = await resolveTaskOrThrow(args.task, ctx)
        const beforeId = typeof args.before === 'string' ? (await resolveTaskOrThrow(args.before, ctx)).id : null
        const listId = args.list === undefined ? undefined : args.list === null ? null : await resolveListId(args.list, ctx)
        const moved = await ctx.store.moveTask(task.id, {
          beforeId,
          ...(listId !== undefined ? { listId } : {}),
        })
        return { moved: moved ? presentTask(moved) : null }
      },
    }),
  tool({
      name: 'list_trash',
      permission: 'read',
      maxCallsPerTurn: 2,
      description: 'List tasks in the trash, newest deletion first, so one can be restored by id.',
      fields: {
        limit: { type: 'integer', minimum: 1, maximum: 50, description: 'How many rows to return. Defaults to 20.', optional: true },
      },
      async run(args, ctx) {
        const limit = typeof args.limit === 'number' ? Math.min(50, Math.max(1, Math.trunc(args.limit))) : 20
        const page = await ctx.store.listTrash({ limit })
        return {
          count: page.tasks.length,
          total: page.total,
          tasks: page.tasks.map((task) => ({ ...presentTask(task), deleted_at: task.deletedAt ?? null })),
        }
      },
    }),
  tool({
      name: 'restore_task',
      permission: 'write',
      maxCallsPerTurn: 5,
      description: 'Restore one task from the trash by its id. Call list_trash first to find the exact id.',
      fields: {
        id: { type: 'string', description: 'The trashed task id.', minLength: 1, maxLength: 64 },
      },
      async run(args, ctx) {
        const { task: restored, droppedReminders } = await ctx.store.restoreTask(String(args.id))
        if (!restored) throw new ToolError('No trashed task has that id.')
        // Say so rather than let the model report a clean restore: the reminders that had already passed
        // were dropped on the way back in, and a model that does not know will promise an alert that never comes.
        return {
          restored: presentTask(restored),
          ...(droppedReminders > 0 ? { dropped_reminders: droppedReminders } : {}),
        }
      },
    }),
  tool({
      name: 'delete_task',
      permission: 'destructive',
      maxCallsPerTurn: 3,
      description: 'Propose permanently deleting a task. Nothing is deleted until the reader approves it.',
      fields: {
        task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
      },
      async prepare(args, ctx) {
        const task = await resolveTaskOrThrow(args.task, ctx)
        return { targetId: task.id, targetLabel: quoted(task.title) }
      },
      async commit(targetId, ctx) {
        const task = await ctx.store.getTask(targetId)
        if (!task) throw new ToolError('This task no longer exists.')
        await ctx.store.deleteTask(task.id)
        await ctx.store.recordActivity('task.deleted', task.title)
      },
    })
]
