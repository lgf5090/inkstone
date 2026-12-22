/** Prompt, repeat-date and serialisation helpers for the to-do editor. */
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { addDaysKey } from '../../lib/time'
import { IconButton } from '../../components/primitives'
import { dueValue } from './todo-ui'
import { parseLocalTime } from '@shared/assistant-time'
import { daysInMonth } from '@shared/assistant-schedule'
import type { MessageKey } from '@shared/locales/en-US'
import { MAX_REPEAT_COUNT, MIN_REPEAT_COUNT, type RepeatRule } from '@shared/todos/model'
import type { TodoTemplate } from '@shared/types'
export const PRIORITIES = ['low', 'medium', 'high', 'urgent'] as const

/** How much of the task's note an inline question carries, the same clip the chat seed uses. */
export const ASK_CONTEXT_CHARS = 400

/** How many steps ride along before the prompt stops growing. */
export const ASK_STEP_LIMIT = 20

/**
 * The question the inline window asks, with the task put in front of the model.
 *
 * Built the way `startChatAboutTask` seeds the composer — the title, the id and a clipped note — and
 * then the steps, because "what should I do next" asked from this panel is a question about the steps
 * on screen. The reader's own words close the prompt; nothing is sent until they press Ask.
 */
export function taskAskPrompt(
  task: { id: string, title: string, notes: string, steps: readonly string[] },
  question: string,
): string {
  const excerpt = task.notes.replace(/\s+/g, ' ').trim().slice(0, ASK_CONTEXT_CHARS)
  const head = t('todo.chat.about_task', { title: task.title.trim() || t('todo.task.untitled'), id: task.id })
  const steps = task.steps.map((step) => step.trim()).filter(Boolean).slice(0, ASK_STEP_LIMIT)
  return [
    `${head}${excerpt}`,
    steps.length ? `${t('todo.task.steps_label')}:\n${steps.map((step) => `- ${step}`).join('\n')}` : '',
    question.trim(),
  ].filter(Boolean).join('\n\n')
}

/**
 * What the inline window is showing.
 *
 * The answer and the three non-answers are separate states rather than one nullable string: a turn
 * still running, a refusal, and a reply with no words in it each need their own sentence, and folding
 * them together is how "nothing came back" gets said while the assistant is still writing.
 */
export type TaskAskState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'answer', text: string }
  | { status: 'failed', message: string }
  | { status: 'empty' }

/**
 * The weekday buttons, Monday first as a calendar reads. The values are the rule's own: 0 is Sunday.
 * The labels are the assistant's weekday names, which are already translated and short enough for a
 * row of seven.
 */
export const WEEKDAY_CHOICES: readonly { day: number, label: MessageKey }[] = [
  { day: 1, label: 'assistant.weekday.1' },
  { day: 2, label: 'assistant.weekday.2' },
  { day: 3, label: 'assistant.weekday.3' },
  { day: 4, label: 'assistant.weekday.4' },
  { day: 5, label: 'assistant.weekday.5' },
  { day: 6, label: 'assistant.weekday.6' },
  { day: 0, label: 'assistant.weekday.7' },
]

/** The positions a monthly nth-weekday rule can name: a month holds a given weekday at most five times. */
export const NTH_CHOICES = [1, 2, 3, 4, 5] as const

/** The words one of those positions reads as. */
export const NTH_LABELS: Record<(typeof NTH_CHOICES)[number], MessageKey> = {
  1: 'todo.repeat.nth_1',
  2: 'todo.repeat.nth_2',
  3: 'todo.repeat.nth_3',
  4: 'todo.repeat.nth_4',
  5: 'todo.repeat.nth_5',
}

/** The nth weekday of a month that its `day` is, as the repeat rule counts it. */
export function nthOfMonth(day: number): number {
  return Math.ceil(day / 7)
}

/** The day of `month` that is the nth `weekday`, falling back to the month's last one when it has four. */
export function dayOfNthWeekday(year: number, month: number, weekday: number, nth: number): number {
  const firstWeekday = new Date(Date.UTC(year, month - 1, 1)).getUTCDay()
  const day = 1 + (weekday - firstWeekday + 7) % 7 + (nth - 1) * 7
  return day <= daysInMonth(year, month) ? day : day - 7
}

/**
 * The half of a rule this panel edits: the series rather than the rhythm.
 *
 * `produced` rides with them although no control shows it. The counter is what makes a bounded series
 * end where the reader said, and a save writes the rule whole, so a panel that dropped it would start
 * a series again from its first occurrence every time it edited the title.
 */
export type RepeatSeries = Pick<RepeatRule, 'untilAt' | 'count' | 'produced' | 'paused' | 'fromCompletionDate' | 'excludedDays'>

export const NO_SERIES: RepeatSeries = {}

export const NO_TEMPLATES: TodoTemplate[] = []

export function EditorIconButton(props: React.ComponentProps<typeof IconButton>) {
  return <IconButton {...props} size="sm" className={cn('size-11 md:size-7', props.className)} />
}

/** The series a row or a quick-add draft already carries; an absent limit reads as no limit. */
export function seriesOf(rule: RepeatRule | null | undefined): RepeatSeries {
  if (!rule) return NO_SERIES
  return {
    untilAt: rule.untilAt ?? null,
    count: rule.count ?? null,
    produced: rule.produced,
    paused: rule.paused,
    fromCompletionDate: rule.fromCompletionDate,
    excludedDays: rule.excludedDays,
  }
}

/**
 * The last instant of a day the picker names.
 *
 * The ceiling is compared against the instants the occurrences land on, so a day stored at its own
 * midnight would stop a series an occurrence the reader asked to include: "until the 31st" means the
 * report owed at nine on the 31st still comes.
 */
export function endOfLocalDay(key: string, timeZone: string): number | null {
  if (!key) return null
  const nextDay = parseLocalTime(addDaysKey(key, 1), timeZone)
  return nextDay === null ? parseLocalTime(key, timeZone) : nextDay - 1
}

/** The number the occurrences box holds; empty text is the reader clearing the ceiling. */
export function countOrNull(text: string): number | null {
  if (!text) return null
  const value = Number(text)
  if (!Number.isFinite(value)) return null
  return Math.max(MIN_REPEAT_COUNT, Math.min(MAX_REPEAT_COUNT, Math.trunc(value)))
}

/**
 * The series as the row stores it: the fields that carry an answer, and only those.
 *
 * The controls hold `null` for "no ceiling" because a box needs something to show, but a rule that
 * reads `untilAt: null, count: null, paused: undefined` states five absences the reader would have to
 * decode, and every one of them is already what a missing field means to the server, to the counter
 * and to the next time this panel opens. Keeping the stored shape minimal is also what makes the rule
 * this panel writes read back as the rule it wrote.
 */
export function storedSeries(series: RepeatSeries): RepeatSeries {
  const stored: RepeatSeries = {}
  if (series.untilAt != null) stored.untilAt = series.untilAt
  if (series.count != null) stored.count = series.count
  if (series.produced != null) stored.produced = series.produced
  if (series.paused) stored.paused = true
  if (series.fromCompletionDate) stored.fromCompletionDate = true
  if (series.excludedDays?.length) stored.excludedDays = series.excludedDays
  return stored
}

/**
 * The due field's wall-clock reading, in the one shape the field and the route both take.
 *
 * The time is carried only when the date being replaced had one: a task nobody has owed at an hour
 * yet stays a day, and picking a weekday does not quietly invent a 00:00 it will remind at.
 */
export function dueKey(year: number, month: number, day: number, hour: number, minute: number, timed: boolean): string {
  const date = `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  return timed ? `${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}` : date
}

/**
 * What the start field opens with.
 *
 * An existing task reads its own start; a draft carries one of the two shapes `dueAt` does — an
 * instant, or a local `YYYY-MM-DD[THH:MM]` the picker wrote — and a draft that names neither opens
 * empty, exactly as the due field beside it does. The calendar's box-select seeds a draft with the
 * local shape, so a selection drawn at 09:00–10:30 arrives in the field as those two clock times.
 */
export function seedStartText(
  source: { startAt?: number | string | null },
  task: { startAt?: number | null } | null | undefined,
  timezone: string,
): string {
  if (task) return dueValue(task.startAt ?? null, timezone)
  if (typeof source.startAt === 'string') return source.startAt
  return source.startAt ? dueValue(source.startAt, timezone) : ''
}

export type TodoPriority = 'low' | 'medium' | 'high' | 'urgent'
