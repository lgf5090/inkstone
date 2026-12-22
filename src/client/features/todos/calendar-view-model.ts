

import { toLocalMinute } from '@shared/assistant-time'
import { MAX_TASKS_PER_QUERY, type TodoTask } from '@shared/todos/model'

import { localeTag, t } from '../../lib/i18n'

import { dateKey, formatDateKey, startOfWeek, type WeekStartDay } from '../../lib/time'

import { TODO_DRAG_GROUP_TYPE, TODO_DRAG_TYPE, pickedTodoGroup } from './TaskCard'

export type CalendarMode = 'month' | 'week'
export type LoadState = 'loading' | 'ready' | 'error'

/**
 * How many open rows one calendar window reads. It is the listing's own ceiling, not a calendar number:
 * a route answers at most `MAX_TASKS_PER_QUERY` rows however wide the window is, so a busy month can
 * carry more than one page and the screen has to say so rather than draw the first page as the whole.
 */
export const CALENDAR_LIMIT = MAX_TASKS_PER_QUERY
export const TITLES_PER_DAY = 3
export const WEEK_LENGTH = 7
/** The date row a month cell reserves above its chips, and the height of one bar lane. */
export const DAY_HEADER_H = 26
export const LANE_H = 18
export const HOURS = Array.from({ length: 24 }, (_, hour) => hour)
/** How far the pointer travels before a press on the axis counts as a drag rather than a click. */
export const DRAG_SLOP_PX = 4
/** The minute the "now" line is drawn at is re-read on this clock, not frozen at the first render. */
export const NOW_TICK_MS = 60_000

/** A box-select in progress: the column it started in, and where the pointer has got to. */
export interface DragState {
  dayKey: string
  fromMinute: number
  toMinute: number
  /** The press's clientY, so a drag that never moved can be told from a click. */
  fromY: number
  /** The pressed column's box, so a pointer that wanders off still measures against it. */
  top: number
  height: number
}

export interface WeekDayCell {
  key: string
  day: number
  inMonth: boolean
  today: boolean
  date: Date
}

export function shiftDays(date: Date, delta: number): Date {
  const next = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  next.setDate(next.getDate() + delta)
  return next
}

export function shiftMonths(date: Date, delta: number): Date {
  return new Date(date.getFullYear(), date.getMonth() + delta, 1)
}

export function weekCells(anchor: Date, weekStart: WeekStartDay, todayKey: string): WeekDayCell[] {
  const start = startOfWeek(anchor, weekStart)
  return Array.from({ length: WEEK_LENGTH }, (_, index) => {
    const date = shiftDays(start, index)
    const key = dateKey(date)
    return { key, day: date.getDate(), inMonth: true, today: key === todayKey, date }
  })
}

export function monthTitle(date: Date): string {
  return new Intl.DateTimeFormat(localeTag(), { year: 'numeric', month: 'long' }).format(date)
}

export function dayLabel(key: string, count: number): string {
  // The count is always spoken, including zero: a screen reader should not have to infer an empty day
  // from a label that suddenly loses half of its shape.
  return t('todo.calendar.day_aria', { date: formatDateKey(key), count })
}

export function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value)
}

/** A minute of the day as the clock reads it, for the instants a slot or a selection names. */
export function mmClock(minute: number): string {
  return `${pad2(Math.floor(minute / 60))}:${pad2(minute % 60)}`
}

/** The clock time a task reads at, or null for an all-day one. */
export function timeOf(task: TodoTask, timezone: string): string | null {
  if (task.dueAt === null) return null
  const minute = toLocalMinute(task.dueAt, timezone)
  return minute.endsWith('T23:59') ? null : minute.slice(11)
}

export function startTaskDrag(event: React.DragEvent, taskId: string, rows: readonly TodoTask[]): void {
  event.dataTransfer.setData(TODO_DRAG_TYPE, taskId)
  event.dataTransfer.effectAllowed = 'move'
  const group = pickedTodoGroup(taskId, rows)
  if (group.length > 0) event.dataTransfer.setData(TODO_DRAG_GROUP_TYPE, JSON.stringify(group))
}
