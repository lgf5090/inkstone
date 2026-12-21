/** Task, list, tag and habit tool definitions for the assistant. */
import type { Task, TaskPriority } from '@shared/assistant'
import { MAX_TASK_TITLE_CHARS, TASK_PRIORITIES, TASK_STATUSES } from '@shared/assistant'
import { MAX_BATCH_TASKS, MAX_LIST_NAME_CHARS, MAX_REMINDERS_PER_TASK, MAX_STEPS_PER_TASK, MAX_STEP_TEXT_CHARS, MAX_TAGS_PER_TASK, MAX_TAG_NAME_CHARS, REMIND_OFFSETS, REPEAT_FREQUENCIES, REPEAT_MONTHLY_MODES, MAX_COUNTER_DAY_AMOUNT, MAX_SINGLE_TIME_ENTRY_MS, MAX_TIME_ESTIMATE_MS, SNOOZE_MINUTES, isSnoozeMinutes, parseRepeatRule, remindAtFor, withPreviousSeries, type RemindOffset, type RepeatRule, type TaskCounts, type TaskStep, type TaskTag, type TodoTask } from '@shared/todos/model'
import { DEFAULT_PLAN_TODAY_SUGGESTIONS, MAX_PLAN_TODAY_CANDIDATES, MAX_PLAN_TODAY_SUGGESTIONS, planSuggestions } from '@shared/todos/plan-suggestions'
import { organizerColorOrNull } from '@shared/organizer-colors'
import { parseNoteCheckboxes } from '@shared/todos/note-parse'
import { isTaskDone } from '@shared/todos/status'
import { addCounterTick, getCounter, listCounters, loadCounterReadings } from '../todos/counters'
import type { TodoCounter } from '@shared/todos/model'
import { localDate, parseLocalTime } from '@shared/assistant-time'
import { addDays, isStatsDay, loadTodoStats } from '../todos/stats'
import { ToolError, type ToolContext, type ToolDefinition } from './tool-contract'
import { loadMcpNote } from '../mcp/retrieval'
import { MAX_DEPS_PER_TASK } from './store'
import { assertNoteReadable } from './note-scope'
import { asToolError, localDateField, quoted, tool } from './tool-kit'
export function dueMillis(value: unknown, ctx: ToolContext): number | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (typeof value !== 'string') throw new ToolError('A date must be given as text.')
  const parsed = parseLocalTime(value, ctx.timezone)
  if (parsed === null) throw new ToolError(`Could not understand the date "${value.slice(0, 40)}". Use YYYY-MM-DD or YYYY-MM-DDTHH:MM.`)
  return parsed
}

export function plannedDay(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new ToolError('A planned day must be YYYY-MM-DD.')
  }
  return value
}

export function repeatRule(
  args: Record<string, unknown>,
  allowNone: boolean,
  previous?: RepeatRule | null,
): RepeatRule | null | undefined {
  const freq = args.repeat
  if (freq === undefined) {
    if (args.repeatDays !== undefined || args.repeatMonthly !== undefined || args.repeatInterval !== undefined) {
      throw new ToolError('Name the repeat frequency with the days or interval that narrow it.')
    }
    return undefined
  }
  if (allowNone && freq === 'none') return null
  if (typeof freq !== 'string' || !REPEAT_FREQUENCIES.includes(freq as (typeof REPEAT_FREQUENCIES)[number])) {
    throw new ToolError('A repeat frequency must be one of the known rhythms.')
  }
  const interval = args.repeatInterval === undefined ? 1 : Number(args.repeatInterval)
  if (!Number.isInteger(interval) || interval < 1 || interval > 99) {
    throw new ToolError('A repeat interval must be a whole number between 1 and 99.')
  }
  let weekdays: number[] | undefined
  if (typeof args.repeatDays === 'string' && args.repeatDays.trim()) {
    const days = args.repeatDays.split(',').map((entry) => Number(entry.trim()))
    if (!days.every((day) => Number.isInteger(day) && day >= 0 && day <= 6)) {
      throw new ToolError('Repeat days are weekdays from 0 (Sunday) to 6 (Saturday).')
    }
    weekdays = [...new Set(days)].sort((a, b) => a - b)
  }
  if (weekdays && freq !== 'weekly') throw new ToolError('Repeat days only narrow a weekly rhythm.')
  const monthly = args.repeatMonthly
  if (monthly !== undefined
    && (typeof monthly !== 'string' || !REPEAT_MONTHLY_MODES.includes(monthly as (typeof REPEAT_MONTHLY_MODES)[number]))) {
    throw new ToolError('A monthly rhythm lands on the same day, the last day, or the same nth weekday.')
  }
  if (monthly !== undefined && freq !== 'monthly') throw new ToolError('That monthly choice only narrows a monthly rhythm.')
  const rule = parseRepeatRule({
    freq,
    interval,
    ...(weekdays ? { weekdays } : {}),
    ...(monthly ? { monthlyMode: monthly } : {}),
  })
  if (!rule) throw new ToolError('That repeat rule is not one the app can store.')
  return withPreviousSeries(rule, previous)
}

export function reminderInstants(value: unknown, ctx: ToolContext): number[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value)) throw new ToolError('Reminders must be a list of local date-times.')
  if (value.length > MAX_REMINDERS_PER_TASK) throw new ToolError(`A task can carry at most ${MAX_REMINDERS_PER_TASK} reminders.`)
  const times = value.map((entry) => {
    if (typeof entry !== 'string') throw new ToolError('Each reminder must be YYYY-MM-DDTHH:MM.')
    const parsed = parseLocalTime(entry, ctx.timezone)
    if (parsed === null) throw new ToolError(`Could not understand the reminder "${entry.slice(0, 40)}".`)
    return parsed
  })
  return [...new Set(times)].sort((left, right) => left - right)
}

/**
 * A task as the model sees it.
 *
 * Everything the reader set is named, because a model that cannot see a list or a step count will
 * happily rewrite the field it cannot see. The list travels as an id: names are the reader's, and
 * `list_task_lists` is the one call that knows them.
 */
export function presentTask(task: TodoTask): Record<string, unknown> {
  return {
    id: task.id,
    title: task.title,
    status: task.status,
    priority: task.priority,
    due_at: task.dueAt,
    starred: task.starred,
    list_id: task.listId,
    // The row's own face: a tool that sets one has to be able to see it landed, and a task that wears
    // its list's answers null for both, which is what the columns hold.
    ...(task.icon !== undefined ? { icon: task.icon } : {}),
    ...(task.color !== undefined ? { color: task.color } : {}),
    ...(task.reminders?.length ? { reminders: task.reminders } : {}),
    ...(task.tags.length ? { tags: task.tags.map((tag) => tag.name) } : {}),
    ...(task.repeat ? { repeat: task.repeat.interval > 1 ? `${task.repeat.freq} x${task.repeat.interval}` : task.repeat.freq } : {}),
    ...(task.remindAt !== null ? { remind_at: task.remindAt } : {}),
    ...(task.stepTotal ? { steps: `${task.stepDone}/${task.stepTotal}` } : {}),
    ...(task.description ? { description: task.description.slice(0, 300) } : {}),
    ...(task.noteId ? { note_id: task.noteId } : {}),
    ...(task.conversationId ? { conversation_id: task.conversationId } : {}),
    // Where the row sits and what it waits for, so a call that set either can read back what it got.
    ...(task.parentId ? { parent_id: task.parentId } : {}),
    ...(task.dependsOn.length ? { waits_on: task.dependsOn.map((entry) => entry.id) } : {}),
    ...(task.blocks.length ? { blocking: task.blocks.map((entry) => entry.id) } : {}),
  }
}

/** The counts a listing answers with, so "how many are left" needs no second call. */
export function presentCounts(counts: TaskCounts): Record<string, number> {
  return {
    inbox: counts.inbox,
    today: counts.today,
    upcoming: counts.upcoming,
    overdue: counts.overdue,
    open: counts.all,
    completed: counts.completed,
    starred: counts.starred,
  }
}

/**
 * The list a name or id points at.
 *
 * A name the reader does not have is refused with what they do have, rather than silently filing the
 * task in the inbox: the model said "Work", and a task that landed nowhere would read as a success.
 */
export async function resolveListId(ref: unknown, ctx: ToolContext): Promise<string | null> {
  if (ref === undefined || ref === null || ref === '') return null
  if (typeof ref !== 'string') throw new ToolError('A list is named by its name or id.')
  const found = await ctx.store.resolveTaskList(ref.trim().slice(0, 200))
  if (!found) throw new ToolError(`No list matches "${ref.slice(0, 60)}". Call list_task_lists to see the lists.`)
  return found.id
}

/** A note a task came from, checked against the turn's own note scope. */
export async function resolveNoteId(ref: string, ctx: ToolContext): Promise<string> {
  const id = ref.trim()
  await assertNoteReadable(ctx.env.DB, ctx.store.userId, id, await ctx.noteScope())
  return id
}

export async function resolveTaskOrThrow(ref: unknown, ctx: ToolContext): Promise<TodoTask> {
  const task = await ctx.store.resolveTask(String(ref))
  if (!task) throw new ToolError(`No single task matches "${String(ref).slice(0, 80)}". List tasks to find the exact one.`)
  return task
}

/**
 * The tasks one argument names, as ids.
 *
 * A reader names another task the way they would say it out loud — a title, half-remembered — so every
 * entry is read exactly the way an update reads its own `task` argument: an id, or a title matching one
 * task, and an entry that matches nothing is refused with the sentence that says what to do instead.
 * The store still judges the set — its ceiling, a self-wait, a cycle, whose task it is; this turns words into ids.
 */
export async function resolveTaskRefsOrThrow(value: unknown, ctx: ToolContext): Promise<string[]> {
  if (!Array.isArray(value)) throw new ToolError('Tasks to wait on are named as a list of ids or titles.')
  const ids: string[] = []
  for (const entry of value) {
    const task = await ctx.store.resolveTask(String(entry))
    if (!task) throw new ToolError(`No single task matches "${String(entry).slice(0, 80)}". List tasks to find the exact one.`)
    if (!ids.includes(task.id)) ids.push(task.id)
  }
  return ids
}

/**
 * A tag the account really has, by name or id.
 *
 * Refused with what the reader can do instead rather than passed through as a rename that touches
 * nothing: a tag the account does not have is not a smaller version of the request, it is a different
 * one. The leading `#` is dropped the way the reader writes it.
 */
export async function resolveTagOrThrow(ref: unknown, ctx: ToolContext): Promise<TaskTag> {
  if (typeof ref !== 'string' || !ref.trim()) throw new ToolError('A tag is named by its name or id.')
  const tag = await ctx.store.resolveTaskTag(ref.replace(/^#/, '').trim())
  if (!tag) throw new ToolError(`No tag matches "${ref.slice(0, 60)}". List tasks to see the tags in use.`)
  return tag
}

/**
 * The one step a partial text names, the same matching `check_task_step` has always used.
 *
 * Two matches are refused rather than resolved by order: the model said "write", and ticking or
 * deleting the wrong half of a task is a silent edit the reader never asked for.
 */
/**
 * The habit a name or id points at.
 *
 * A habit is not a task, so it has its own table and its own resolver: by id first, then by the one
 * title that matches exactly. Two habits with the same name are refused rather than resolved by order,
 * because ticking the wrong one is a silent edit the reader never asked for.
 */
export async function findHabit(ctx: ToolContext, ref: string): Promise<TodoCounter> {
  const wanted = ref.trim().slice(0, MAX_LIST_NAME_CHARS)
  const direct = await getCounter(ctx.env.DB, ctx.store.userId, wanted)
  if (direct) return direct
  const named = await listCounters(ctx.env.DB, ctx.store.userId)
  const matches = named.filter((counter) => counter.title.toLowerCase() === wanted.toLowerCase())
  if (matches.length !== 1) {
    throw new ToolError(matches.length
      ? `Several habits are called "${wanted.slice(0, 60)}". Name the one you mean more fully.`
      : `No habit is called "${wanted.slice(0, 60)}". Call list_habits to see the ones this account has.`)
  }
  return matches[0]!
}

export async function resolveStepOrThrow(task: TodoTask, ref: unknown, ctx: ToolContext): Promise<TaskStep> {
  const steps = await ctx.store.listSteps(task.id)
  const needle = String(ref).trim().toLowerCase()
  const matches = steps.filter((step) => step.text.toLowerCase().includes(needle))
  if (matches.length !== 1) {
    throw new ToolError(matches.length
      ? `Several steps match "${quoted(String(ref))}". Name the one you mean more fully.`
      : `No step matches "${quoted(String(ref))}". Read the task first to see its steps.`)
  }
  return matches[0]!
}

export async function resolveProjectIdOrThrow(ref: unknown, ctx: ToolContext): Promise<string | null | undefined> {
  if (ref === undefined) return undefined
  if (ref === null || ref === '') return null
  const found = await ctx.store.resolveProject(String(ref).slice(0, 200))
  if (!found) throw new ToolError(`Project "${String(ref).slice(0, 80)}" does not exist. Create it first with create_project.`)
  return found.id
}

/**
 * How many tasks one sweep of a note may create.
 *
 * A note is a page, and a page of boxes is normally a handful; the ceiling is what keeps one call from
 * turning a long checklist into an unbounded write. Anything past it is left for a second call, which
 * is also what makes the cap honest: the boxes are named in `remaining` rather than dropped.
 */
export const MAX_TASKS_FROM_NOTE = 50

/**
 * The comparison an idempotency check uses: the same words, whatever the spacing and case.
 *
 * The title is the half of the key the reader wrote, so two spellings of one line must not become two
 * tasks. This is deliberately a comparison key and not a stored value: the task keeps the box's words.
 */
export function taskTitleKey(title: string): string {
  return title.trim().replace(/\s+/g, ' ').toLowerCase()
}

export const TASK_TOOLS: ToolDefinition[] = [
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
  }),
  tool({
    name: 'rename_task_tag',
    permission: 'write',
    maxCallsPerTurn: 3,
    description: 'Rename a tag the reader uses on tasks. Every task carrying it shows the new name.',
    fields: {
      tag: { type: 'string', description: 'Tag name or id.', minLength: 1, maxLength: MAX_TAG_NAME_CHARS },
      name: { type: 'string', description: 'The new tag name.', minLength: 1, maxLength: MAX_TAG_NAME_CHARS },
    },
    async run(args, ctx) {
      const tag = await resolveTagOrThrow(args.tag, ctx)
      const name = String(args.name)
      // The table's unique index refuses a duplicate name with a database error; naming the clash is the
      // answer the reader can act on, and the call writes nothing.
      const clash = await ctx.store.findTaskTagByName(name)
      if (clash && clash.id !== tag.id) throw new ToolError(`A tag named "${name}" already exists.`)
      const updated = await ctx.store.updateTaskTag(tag.id, { name })
      if (!updated) throw new ToolError('This tag no longer exists.')
      return { updated: { id: updated.id, name: updated.name, open: updated.openCount } }
    },
  }),
  tool({
    name: 'delete_task_tag',
    permission: 'destructive',
    maxCallsPerTurn: 3,
    description: 'Propose deleting a tag from every task carrying it. Nothing is deleted until the reader approves it.',
    fields: {
      tag: { type: 'string', description: 'Tag name or id.', minLength: 1, maxLength: MAX_TAG_NAME_CHARS },
    },
    async prepare(args, ctx) {
      const tag = await resolveTagOrThrow(args.tag, ctx)
      return { targetId: tag.id, targetLabel: quoted(tag.name) }
    },
    async commit(targetId, ctx) {
      const tag = await ctx.store.getTaskTag(targetId)
      if (!tag) throw new ToolError('This tag no longer exists.')
      await ctx.store.deleteTaskTag(tag.id)
    },
  }),
  tool({
    name: 'list_task_lists',
    permission: 'read',
    maxCallsPerTurn: 3,
    description: 'List the reader\'s to-do lists, with how many tasks each still has open.',
    fields: {},
    async run(_args, ctx) {
      const lists = await ctx.store.listTaskLists()
      return {
        lists: lists.map((list) => ({
          id: list.id,
          name: list.name,
          open: list.openCount,
          total: list.openCount + list.doneCount,
        })),
      }
    },
  }),
  tool({
    name: 'create_task_list',
    permission: 'write',
    maxCallsPerTurn: 3,
    description: 'Create a to-do list. A list whose name already exists is returned instead of duplicated.',
    fields: {
      name: { type: 'string', minLength: 1, maxLength: MAX_LIST_NAME_CHARS },
      color: { type: 'string', description: 'A hex colour from the app palette.', maxLength: 7, optional: true },
    },
    async run(args, ctx) {
      const list = await ctx.store.createTaskList({
        name: String(args.name),
        color: typeof args.color === 'string' ? args.color : null,
      })
      return { list: { id: list.id, name: list.name, open: list.openCount, total: list.openCount + list.doneCount } }
    },
  }),
  tool({
    name: 'update_task_list',
    permission: 'write',
    maxCallsPerTurn: 3,
    description: 'Change a to-do list: its name, colour, icon or archive state. Use list_task_lists first if unsure which list it is.',
    fields: {
      list: { type: 'string', description: 'List name or id.', minLength: 1, maxLength: 200 },
      name: { type: 'string', minLength: 1, maxLength: MAX_LIST_NAME_CHARS, optional: true },
      color: { type: 'string', description: 'A hex colour; null clears it.', maxLength: 7, optional: true, nullable: true },
      icon: { type: 'string', description: 'One emoji or an icon name; null clears it.', maxLength: 40, optional: true, nullable: true },
      archived: { type: 'boolean', description: 'Archive the list (true) or put it back (false).', optional: true },
    },
    async run(args, ctx) {
      const listId = await resolveListId(args.list, ctx)
      if (!listId) throw new ToolError('A list is named by its name or id.')
      let color: string | null | undefined
      if (args.color !== undefined) {
        if (args.color === null) color = null
        else {
          color = organizerColorOrNull(args.color)
          if (!color) throw new ToolError('That colour is not one of the palette.')
        }
      }
      const icon = args.icon === undefined
        ? undefined
        : args.icon === null
          ? null
          : (String(args.icon).replace(/[\u0000-\u001f\u007f]/g, '').trim() || null)
      const patch = {
        ...(args.name !== undefined ? { name: String(args.name) } : {}),
        ...(color !== undefined ? { color } : {}),
        ...(icon !== undefined ? { icon } : {}),
        ...(args.archived !== undefined ? { archivedAt: args.archived === true ? Date.now() : null } : {}),
      }
      if (!Object.keys(patch).length) throw new ToolError('Name a new name, colour or icon to change.')
      const list = await ctx.store.updateTaskList(listId, patch)
      if (!list) throw new ToolError('This list no longer exists.')
      return {
        updated: {
          id: list.id,
          name: list.name,
          icon: list.icon,
          color: list.color,
          open: list.openCount,
          total: list.openCount + list.doneCount,
        },
      }
    },
  }),
  tool({
    name: 'delete_task_list',
    permission: 'destructive',
    maxCallsPerTurn: 2,
    description: 'Propose deleting a to-do list. Its tasks move to the inbox, not the trash; nothing changes until the reader approves it.',
    fields: {
      list: { type: 'string', description: 'List name or id.', minLength: 1, maxLength: 200 },
    },
    async prepare(args, ctx) {
      const listId = await resolveListId(args.list, ctx)
      if (!listId) throw new ToolError('A list is named by its name or id.')
      const list = await ctx.store.getTaskList(listId)
      if (!list) throw new ToolError('This list no longer exists.')
      return { targetId: list.id, targetLabel: quoted(list.name) }
    },
    async commit(targetId, ctx) {
      const list = await ctx.store.getTaskList(targetId)
      if (!list) throw new ToolError('This list no longer exists.')
      await ctx.store.deleteTaskList(list.id)
    },
  }),
  tool({
    name: 'delete_completed_tasks',
    permission: 'destructive',
    maxCallsPerTurn: 1,
    description: `Propose clearing completed tasks, up to ${MAX_BATCH_TASKS} rows per approval — the batch way to remove many at once, so do not call delete_task once per row. A second call takes the next batch if the first said more remain.`,
    fields: {},
    async prepare(_args, ctx) {
      // One page, in the completed list's own order: the cap is the batch route's ceiling, and the count
      // says whether this approval covers all of them or only the first page.
      const completed = await ctx.store.listTasks({ status: 'all', view: 'completed', limit: MAX_BATCH_TASKS })
      if (!completed.length) throw new ToolError('There are no completed tasks to delete.')
      const total = await ctx.store.countTasks({ status: 'all', view: 'completed' })
      const count = completed.length
      return {
        targetId: completed.map((task) => task.id).join(','),
        targetLabel: count < total
          ? `${count} of ${total} completed tasks`
          : `${count} completed task${count === 1 ? '' : 's'}`,
      }
    },
    async commit(targetId, ctx) {
      // Only the rows that were completed when the card was raised: a task the reader reopened in the
      // meantime is work again, and the approval was not a statement about it.
      const ids = targetId.split(',').filter(Boolean)
      let deleted = 0
      for (const id of ids) {
        const task = await ctx.store.getTask(id)
        if (!task || !isTaskDone(task.status)) continue
        await ctx.store.deleteTask(id)
        deleted++
      }
      if (!deleted) throw new ToolError('Those tasks are no longer completed.')
      return { deleted }
    },
  }),
  tool({
    name: 'add_task_step',
    permission: 'write',
    maxCallsPerTurn: 8,
    description: 'Add one step (sub-task) to a task, at the end of its list.',
    fields: {
      task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
      text: { type: 'string', minLength: 1, maxLength: MAX_STEP_TEXT_CHARS },
    },
    async run(args, ctx) {
      const task = await resolveTaskOrThrow(args.task, ctx)
      const step = await ctx.store.addStep(task.id, String(args.text))
      if (!step) throw new ToolError('This task already has the maximum number of steps.')
      return { added: step.text, steps: (await ctx.store.listSteps(task.id)).length }
    },
  }),
  tool({
    name: 'check_task_step',
    permission: 'write',
    maxCallsPerTurn: 10,
    description: 'Tick or untick one step of a task. The step is matched by its text.',
    fields: {
      task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
      step: { type: 'string', description: 'The step\'s text, or enough of it to match exactly one step.', minLength: 1, maxLength: MAX_STEP_TEXT_CHARS },
      done: { type: 'boolean', description: 'Defaults to true.', optional: true },
    },
    async run(args, ctx) {
      const task = await resolveTaskOrThrow(args.task, ctx)
      const step = await resolveStepOrThrow(task, args.step, ctx)
      const done = args.done !== false
      await ctx.store.updateStep(task.id, step.id, { done })
      return { step: step.text, done }
    },
  }),
  tool({
    name: 'delete_task_step',
    permission: 'destructive',
    maxCallsPerTurn: 3,
    description: 'Propose deleting one step of a task. Nothing is deleted until the reader approves it.',
    fields: {
      task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
      step: { type: 'string', description: 'The step\'s text, or enough of it to match exactly one step.', minLength: 1, maxLength: MAX_STEP_TEXT_CHARS },
    },
    async prepare(args, ctx) {
      const task = await resolveTaskOrThrow(args.task, ctx)
      const step = await resolveStepOrThrow(task, args.step, ctx)
      // The separator cannot occur in an id: both are minted from the same alphabet, which has no colon.
      return { targetId: `${task.id}:${step.id}`, targetLabel: quoted(`${task.title} · ${step.text}`) }
    },
    async commit(targetId, ctx) {
      const [taskId, stepId] = targetId.split(':')
      if (!taskId || !stepId) throw new ToolError('This action no longer exists.')
      const task = await ctx.store.getTask(taskId)
      if (!task) throw new ToolError('This task no longer exists.')
      const steps = await ctx.store.listSteps(task.id)
      const step = steps.find((entry) => entry.id === stepId)
      if (!step) throw new ToolError('This step no longer exists.')
      if (!(await ctx.store.deleteStep(task.id, step.id))) throw new ToolError('This step no longer exists.')
    },
  }),
  tool({
    name: 'decompose_task',
    permission: 'write',
    maxCallsPerTurn: 3,
    description: 'Propose a step-by-step breakdown of one task, optionally with the day the whole thing should be finished by. This is a draft: it writes nothing. The reader accepts or edits the steps in the task editor, so do not add them one by one with add_task_step afterwards.',
    fields: {
      task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
      steps: { type: 'array', items: 'string', maxItems: MAX_STEPS_PER_TASK, maxLength: MAX_STEP_TEXT_CHARS, description: 'The proposed steps, in the order they should be done.' },
      by: localDateField('When the whole task should be finished.'),
    },
    async run(args, ctx) {
      const task = await resolveTaskOrThrow(args.task, ctx)
      const steps = (args.steps as string[]).filter(Boolean)
      if (!steps.length) throw new ToolError('A breakdown needs at least one step.')
      const byAt = dueMillis(args.by, ctx) ?? null
      // A draft rather than a write: the steps are answered to the model and shown to the reader, and
      // only the task editor's own save turns them into rows. The same rule as an approval card, for a
      // change too small to deserve one.
      return {
        draft: true,
        task: { id: task.id, title: task.title, steps: task.stepTotal },
        steps,
        ...(byAt !== null ? { due_at: byAt } : {}),
        note: 'Nothing was saved: this is a proposal for the reader to accept or edit in the task editor. Do not call add_task_step for these steps unless the reader asks.',
      }
    },
  }),
  tool({
    name: 'plan_today',
    permission: 'write',
    maxCallsPerTurn: 2,
    description: 'Propose which open tasks belong in today, and why. This is a draft: it writes nothing. The result carries suggestions with a reason code — overdue, starred_due (starred and due within the coming week) or unscheduled (no plan and not due today) — and the reader accepts them in the Today screen, which calls the plan endpoint one row at a time. Do not plan, update or complete anything yourself.',
    fields: {
      limit: {
        type: 'integer',
        minimum: 1,
        maximum: MAX_PLAN_TODAY_SUGGESTIONS,
        description: `How many suggestions to return. Defaults to ${DEFAULT_PLAN_TODAY_SUGGESTIONS}.`,
        optional: true,
      },
    },
    async run(args, ctx) {
      const now = Date.now()
      const today = localDate(now, ctx.timezone)
      // One page, read in the order the list itself is read, and one rule — the same one the Today
      // screen runs, in `shared/todos/plan-suggestions`. The tool used to carry its own copy of the
      // three passes, with a comment promising the two agreed and nothing making them.
      const pool = await ctx.store.listTasks({
        status: 'open',
        view: 'open',
        limit: MAX_PLAN_TODAY_CANDIDATES,
      })
      const asked = typeof args.limit === 'number' ? args.limit : DEFAULT_PLAN_TODAY_SUGGESTIONS
      return {
        draft: true,
        today,
        suggestions: planSuggestions(pool, { today, dayEnd: ctx.dayEnd, now, limit: asked }),
        note: 'Nothing was saved. The reason is a code: overdue, starred_due or unscheduled. The reader accepts these in the Today screen; do not call update_task or complete_task for them.',
      }
    },
  }),
  tool({
    name: 'task_stats',
    permission: 'read',
    maxCallsPerTurn: 2,
    description: 'Read the reader\'s to-do statistics for a date range: completed, created, completion rate, abandoned rate (tasks given up, counted separately from the completion rate rather than inside it), on-time rate, current and longest streak, overdue, and the per-list split. Call this first when writing a weekly review, then base the review on these numbers rather than recounting the list. Defaults to the last seven days ending today in the reader\'s zone.',
    fields: {
      from: {
        type: 'string',
        description: 'First day to count, YYYY-MM-DD in the reader\'s zone. Defaults to six days before the end of the range.',
        maxLength: 10,
        optional: true,
      },
      to: {
        type: 'string',
        description: 'Last day to count, inclusive, YYYY-MM-DD in the reader\'s zone. Defaults to today.',
        maxLength: 10,
        optional: true,
      },
    },
    async run(args, ctx) {
      const now = Date.now()
      const today = localDate(now, ctx.timezone)
      const to = typeof args.to === 'string' && args.to ? args.to : today
      const from = typeof args.from === 'string' && args.from ? args.from : addDays(to, -6)
      if (!isStatsDay(from) || !isStatsDay(to)) {
        throw new ToolError('"from" and "to" must be calendar days like 2026-01-31.')
      }
      if (from > to) throw new ToolError('"from" must not be after "to".')
      // The numbers are the statistics screen's own: the same range reader, the same arithmetic. A
      // second formula here would let the review and the screen disagree about the same week.
      const stats = await loadTodoStats(ctx.env.DB, ctx.store.userId, {
        from,
        to,
        bucket: 'day',
        timezone: ctx.timezone,
        now,
      })
      const { summary } = stats
      return {
        range: stats.range,
        summary: {
          completed: summary.completed,
          created: summary.created,
          open: summary.open,
          completionRate: summary.completionRate,
          abandoned: summary.abandoned,
          abandonedRate: summary.abandonedRate,
          onTime: summary.onTime,
          onTimeDue: summary.onTimeDue,
          onTimeRate: summary.onTimeRate,
          currentStreak: summary.currentStreak,
          longestStreak: summary.longestStreak,
          overdue: summary.overdue,
          medianLeadTimeMs: summary.medianLeadTimeMs,
        },
        by_list: stats.distributions.byList,
        note: 'These are the Statistics screen\'s own numbers; base the review on them rather than recounting the list. The range is the reader\'s calendar, so say which days it covers.',
      }
    },
  }),
  tool({
    name: 'set_task_face',
    permission: 'write',
    maxCallsPerTurn: 5,
    description: 'Give a task its own icon and colour, or clear them so it wears its list\'s. The icon is one emoji or an icon name; the colour is one of the palette. An unusable value is answered as null with the reason rather than written.',
    fields: {
      task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
      icon: { type: 'string', description: 'One emoji or an icon name; null clears it.', maxLength: 40, optional: true, nullable: true },
      color: { type: 'string', description: 'A colour from the palette; null clears it.', maxLength: 40, optional: true, nullable: true },
    },
    async run(args, ctx) {
      if (args.icon === undefined && args.color === undefined) {
        throw new ToolError('Name an icon, a colour, or both.')
      }
      const task = await resolveTaskOrThrow(args.task, ctx)
      const updated = await ctx.store.updateTask(task.id, {
        ...(args.icon !== undefined ? { icon: args.icon as string | null } : {}),
        ...(args.color !== undefined ? { color: args.color as string | null } : {}),
      })
      if (!updated) throw new ToolError('This task no longer exists.')
      // The row could not carry what was asked of it: say which half was lost rather than promising a
      // face the reader will not see.
      if (updated.droppedFace?.length) {
        // The fields the row could not carry, in the shape the guards named them, so the answer says
        // what to send instead rather than a sentence a caller has to parse.
        return { task: presentTask(updated), dropped: updated.droppedFace }
      }
      return { task: presentTask(updated) }
    },
  }),
  tool({
    name: 'set_time_estimate',
    permission: 'write',
    maxCallsPerTurn: 5,
    description: 'Say how long a task is expected to take, in milliseconds, or clear the estimate with null. "No estimate" and "an estimate of none" are different answers, so null is a real value.',
    fields: {
      task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
      ms: {
        type: 'integer',
        minimum: 0,
        maximum: MAX_TIME_ESTIMATE_MS,
        description: `Whole milliseconds between 0 and ${MAX_TIME_ESTIMATE_MS} (about 10 days); null clears it.`,
        optional: true,
        nullable: true,
      },
    },
    async run(args, ctx) {
      if (args.ms === undefined) throw new ToolError('Name an estimate in milliseconds, or null to clear it.')
      const task = await resolveTaskOrThrow(args.task, ctx)
      const updated = await ctx.store.updateTask(task.id, {
        timeEstimateMs: args.ms === null ? null : Number(args.ms),
      })
      if (!updated) throw new ToolError('This task no longer exists.')
      return { task: presentTask(updated), time_estimate_ms: updated.timeEstimateMs }
    },
  }),
  tool({
    name: 'archive_task',
    permission: 'write',
    maxCallsPerTurn: 5,
    description: 'Put a task on the shelf, or take it back down with false. Archiving is not deleting: the row, its hours and its place in the statistics stay, and it simply leaves every list the reader browses.',
    fields: {
      task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
      archived: { type: 'boolean', description: 'True shelves it, false brings it back.', optional: true },
    },
    async run(args, ctx) {
      const task = await resolveTaskOrThrow(args.task, ctx)
      const shelf = args.archived === undefined ? true : args.archived === true
      const updated = await ctx.store.updateTask(task.id, {
        archivedAt: shelf ? Date.now() : null,
      })
      if (!updated) throw new ToolError('This task no longer exists.')
      return { task: presentTask(updated), archived: updated.archivedAt !== null }
    },
  }),
  tool({
    name: 'start_task_timer',
    permission: 'write',
    maxCallsPerTurn: 5,
    description: 'Start the account\'s one running interval on this task. The task also moves to in_progress, because "am I working on this" has to have one answer. Starting another task\'s timer closes this one first.',
    fields: {
      task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
    },
    async run(args, ctx) {
      const task = await resolveTaskOrThrow(args.task, ctx)
      if (!isTaskDone(task.status) && task.status !== 'in_progress') {
        const moved = await ctx.store.updateTask(task.id, { status: 'in_progress' })
        if (!moved) throw new ToolError('This task no longer exists.')
      }
      const entry = await ctx.store.openTimeEntry(task.id, Date.now())
      if (!entry) throw new ToolError('This task no longer exists.')
      return { entry, running: true }
    },
  }),
  tool({
    name: 'stop_task_timer',
    permission: 'write',
    maxCallsPerTurn: 5,
    description: 'Stop this task\'s running interval. The row keeps whatever status it had: putting a task down is not finishing it.',
    fields: {
      task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
    },
    async run(args, ctx) {
      const task = await resolveTaskOrThrow(args.task, ctx)
      const entries = await ctx.store.closeTimeEntry(task.id, Date.now())
      if (!entries) throw new ToolError('No timer is running for this task.')
      const ms = entries.reduce((total, entry) => total + ((entry.endAt ?? 0) - entry.startAt), 0)
      return { entries, stopped: true, minutes: Math.round(ms / 60_000) }
    },
  }),
  tool({
    name: 'log_task_time',
    permission: 'write',
    maxCallsPerTurn: 5,
    description: 'Record a span of work that was never timed, in the reader\'s own clock. The span is refused past four hours rather than trimmed, and the account\'s own day ceiling still applies.',
    fields: {
      task: { type: 'string', description: 'Task id, or a title that matches exactly one task.', minLength: 1, maxLength: 300 },
      start: localDateField('When the work began.'),
      end: localDateField('When it finished.'),
    },
    async run(args, ctx) {
      const startAt = dueMillis(args.start, ctx)
      const endAt = dueMillis(args.end, ctx)
      if (startAt == null || endAt == null) throw new ToolError('Name both ends of the span.')
      if (endAt <= startAt) throw new ToolError('The span ends before it begins.')
      if (endAt - startAt > MAX_SINGLE_TIME_ENTRY_MS) {
        throw new ToolError(`One span cannot be longer than ${MAX_SINGLE_TIME_ENTRY_MS / 3_600_000} hours — log it in shorter pieces.`)
      }
      const task = await resolveTaskOrThrow(args.task, ctx)
      const entries = await ctx.store.addManualTime(task.id, startAt, endAt)
      if (!entries) throw new ToolError('This task no longer exists.')
      const ms = entries.reduce((total, entry) => total + ((entry.endAt ?? 0) - entry.startAt), 0)
      return { entries, minutes: Math.round(ms / 60_000) }
    },
  }),
  tool({
    name: 'list_habits',
    permission: 'read',
    maxCallsPerTurn: 2,
    description: 'List the reader\'s habits with their target, their kind and how much of today is already done.',
    fields: {},
    async run(_args, ctx) {
      const today = localDate(Date.now(), ctx.timezone)
      const readings = await loadCounterReadings(ctx.env.DB, ctx.store.userId, today)
      return {
        today,
        habits: readings.map((reading) => ({
          id: reading.counter.id,
          title: reading.counter.title,
          kind: reading.counter.kind,
          goal: reading.counter.goal,
          // The day's own amount, read off the window the screen reads rather than counted again here.
          today: reading.days.find((day) => day.day === today)?.amount ?? 0,
        })),
      }
    },
  }),
  tool({
    name: 'tick_habit',
    permission: 'write',
    maxCallsPerTurn: 5,
    description: 'Record one press of a habit, adding to or taking back from today\'s amount. A habit that counts seconds is not a stopwatch: use the timer tools on a task for that.',
    fields: {
      habit: { type: 'string', description: 'Habit id, or a title that matches exactly one habit.', minLength: 1, maxLength: 60 },
      delta: {
        type: 'integer',
        minimum: -MAX_COUNTER_DAY_AMOUNT,
        maximum: MAX_COUNTER_DAY_AMOUNT,
        description: 'How much to add (or take back with a negative number). Zero changes nothing.',
      },
    },
    async run(args, ctx) {
      if (!Number.isInteger(args.delta) || args.delta === 0) {
        throw new ToolError('A tick is a whole number of the habit\'s own unit, and zero changes nothing.')
      }
      const today = localDate(Date.now(), ctx.timezone)
      const counter = await findHabit(ctx, String(args.habit))
      const amount = await addCounterTick(ctx.env.DB, ctx.store.userId, counter.id, today, args.delta as number)
      return { habit: counter.title, day: today, amount }
    },
  }),
]
