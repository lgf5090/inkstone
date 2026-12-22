/**
 * The small readings the to-do screens share: how a due date reads, how a priority looks, and the
 * words a repeat rule is described with.
 *
 * Kept out of the components because three of them need the same answer, and because a date that
 * reads one way on a card and another in the editor is the kind of difference a reader notices.
 */

import { localDate, toLocalMinute } from '@shared/assistant-time'
import type { TaskPriority, RepeatRule } from '@shared/todos/model'
import { getLocale, t } from '../../lib/i18n'
import type { MessageKey } from '@shared/locales/en-US'

const PRIORITY_KEYS: Record<TaskPriority, MessageKey> = {
  low: 'todo.priority.low',
  medium: 'todo.priority.medium',
  high: 'todo.priority.high',
  urgent: 'todo.priority.urgent',
}

/** The class a priority dot is painted with. The label always rides along, so colour is never alone. */
const PRIORITY_DOTS: Record<TaskPriority, string> = {
  low: 'bg-[var(--text-quaternary)]',
  medium: 'bg-[var(--accent)]',
  high: 'bg-[var(--warning)]',
  urgent: 'bg-[var(--danger)]',
}

export function priorityLabel(priority: TaskPriority): string {
  return t(PRIORITY_KEYS[priority])
}

export function priorityDot(priority: TaskPriority): string {
  return PRIORITY_DOTS[priority]
}

/**
 * A due date as a card shows it: the time when it is today, the day otherwise.
 *
 * An explicit all-day flag keeps a real 23:59 task distinct from a calendar-day task. Older rows that
 * predate the flag keep their end-of-day reading, so existing date-only tasks do not grow a clock time.
 *
 * Every reading of the instant — the day it is filed under, the minute it prints, the day it prints —
 * is the account's zone's, because the groups the row sits in are cut by that same zone. Print it in
 * the machine's zone and a task correctly grouped under "today" arrives wearing tomorrow's date.
 */
export function dueLabel(
  dueAt: number | null,
  bounds: { dayEnd: number; now: number },
  timezone: string,
  options: { allDay?: boolean; dueOn?: string | null } = {},
): { text: string; overdue: boolean } | null {
  if (dueAt === null) return null
  const locale = getLocale()
  const today = localDate(bounds.now, timezone)
  const minute = toLocalMinute(dueAt, timezone)
  const allDay = options.allDay === true || (options.allDay === undefined && minute.endsWith('T23:59'))
  const day = allDay ? options.dueOn ?? minute.slice(0, 10) : localDate(dueAt, timezone)
  const hasTime = !allDay
  const overdue = allDay ? day < today : dueAt < bounds.now
  if (day === today) {
    if (!hasTime) return { text: t('todo.smart.today'), overdue }
    return { text: minute.slice(11), overdue }
  }
  const formatted = new Intl.DateTimeFormat(locale, { month: 'short', day: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${day}T12:00:00Z`))
  return { text: formatted, overdue }
}

/**
 * A day heading as a date band prints it: the month and day in the interface language.
 *
 * The day string is already a calendar day in the account's zone; formatting it at noon UTC keeps the
 * formatter's own zone from shifting it a day either way. The browser's locale is deliberately left
 * out: a reader who sets the app to Chinese expects every heading on the screen to speak Chinese,
 * whatever their operating system says.
 */
export function dayHeading(day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return day
  return new Intl.DateTimeFormat(getLocale(), { month: 'short', day: 'numeric', timeZone: 'UTC' })
    .format(new Date(`${day}T12:00:00Z`))
}

/** The words a repeat rule is described with, or null when the task does not repeat. */
export function repeatLabel(rule: RepeatRule | null): string | null {
  if (!rule) return null
  if (rule.interval <= 1) return t(`todo.repeat.${rule.freq}` as MessageKey)
  return t('todo.repeat.every', {
    count: rule.interval,
    unit: t(`todo.repeat.unit.${rule.freq}` as MessageKey),
  })
}

/** A due date as the date picker wants it: local wall time, or an empty string. */
export function dueValue(dueAt: number | null, timezone: string): string {
  if (dueAt === null) return ''
  const minute = toLocalMinute(dueAt, timezone)
  return minute.endsWith('T23:59') ? minute.slice(0, 10) : minute
}

/**
 * The colour a new list starts on: the palette's blue, named rather than indexed.
 *
 * These used to be `ORGANIZER_COLORS[8]` / `[10]`, which meant inserting a colour into the ramp silently
 * changed every new list's default. The ramp is shared with folders and note tags, so that is a change
 * this module must not absorb by accident.
 */
export const DEFAULT_LIST_COLOR = '#2563eb'
/** The colour a new tag starts on: the palette's purple. */
export const DEFAULT_TAG_COLOR = '#9333ea'
