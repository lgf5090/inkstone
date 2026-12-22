/** Assistant task tool parsing, presentation and reminder helper functions. */
import { MAX_LIST_NAME_CHARS, MAX_REMINDERS_PER_TASK, REPEAT_FREQUENCIES, REPEAT_MONTHLY_MODES, parseRepeatRule, withPreviousSeries, type RepeatRule, type TaskCounts, type TaskStep, type TaskTag, type TodoTask } from '@shared/todos/model'
import { getCounter, listCounters } from '../todos/counters'
import type { TodoCounter } from '@shared/todos/model'
import { parseLocalTime } from '@shared/assistant-time'
import { ToolError, type ToolContext } from './tool-contract'
import { assertNoteReadable } from './note-scope'
import { quoted } from './tool-kit'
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
