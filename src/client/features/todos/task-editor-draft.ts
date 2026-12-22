import { PRIORITIES, type RepeatSeries, type TodoPriority } from './task-editor-support'
import {
  REPEAT_FREQUENCIES,
  REPEAT_MONTHLY_MODES,
  type RepeatFrequency,
  type RepeatMonthlyMode,
  type TaskRef,
} from '@shared/todos/model'

/**
 * One task-editor form as it travels through `sessionStorage`.
 *
 * It mirrors the fields that make the form dirty, plus the full blocker refs (not just ids) so a
 * restored form can show the same rows without looking them up again. Every field is validated on
 * read, because session storage survives reloads and may hold a snapshot from an older build.
 */
export interface EditorDraftSnapshot {
  title: string
  notes: string
  priority: TodoPriority
  starred: boolean
  dueText: string
  dueAllDay: boolean
  startText: string
  estimate: number | null
  listId: string
  icon: string | null
  color: string | null
  repeat: 'none' | RepeatFrequency
  interval: number
  weekdays: number[]
  monthlyMode: RepeatMonthlyMode
  series: RepeatSeries
  reminders: number[]
  tagNames: string[]
  dependsOn: TaskRef[]
  parentId: string | null
  stepInput: string
  tagInput: string
  askQuestion: string
  steps: string[]
}

const STATUSES = new Set(['todo', 'in_progress', 'done', 'cancelled'])
const MONTHLY_MODES = new Set<string>(REPEAT_MONTHLY_MODES)

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNullableString(value: unknown): value is string | null {
  return value === null || typeof value === 'string'
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'string')
}

function isNumberArray(value: unknown): value is number[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === 'number' && Number.isFinite(entry))
}

function isNullableNumber(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isFinite(value))
}

function parseSeries(value: unknown): RepeatSeries | null {
  if (!isRecord(value)) return null
  const series: RepeatSeries = {}
  if (value.untilAt !== undefined) {
    if (!isNullableNumber(value.untilAt)) return null
    series.untilAt = value.untilAt
  }
  if (value.count !== undefined) {
    if (!isNullableNumber(value.count)) return null
    series.count = value.count
  }
  if (value.produced !== undefined) {
    if (typeof value.produced !== 'number' || !Number.isFinite(value.produced)) return null
    series.produced = value.produced
  }
  if (value.paused !== undefined) {
    if (typeof value.paused !== 'boolean') return null
    series.paused = value.paused
  }
  if (value.fromCompletionDate !== undefined) {
    if (typeof value.fromCompletionDate !== 'boolean') return null
    series.fromCompletionDate = value.fromCompletionDate
  }
  if (value.excludedDays !== undefined) {
    if (!isStringArray(value.excludedDays)) return null
    series.excludedDays = value.excludedDays
  }
  return series
}

function parseTaskRefs(value: unknown): TaskRef[] | null {
  if (!Array.isArray(value)) return null
  const refs: TaskRef[] = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.title !== 'string'
      || typeof entry.status !== 'string' || !STATUSES.has(entry.status)) return null
    refs.push({ id: entry.id, title: entry.title, status: entry.status as TaskRef['status'] })
  }
  return refs
}

export function parseEditorDraft(raw: unknown): EditorDraftSnapshot | null {
  if (!isRecord(raw)) return null
  const { title, notes, priority, starred, dueText, dueAllDay, startText, estimate, listId, icon, color } = raw
  const { repeat, interval, weekdays, monthlyMode, series, reminders, tagNames, parentId, stepInput, tagInput, askQuestion, steps } = raw
  if (typeof title !== 'string' || typeof notes !== 'string') return null
  if (typeof priority !== 'string' || !(PRIORITIES as readonly string[]).includes(priority)) return null
  if (typeof starred !== 'boolean' || typeof dueText !== 'string' || typeof dueAllDay !== 'boolean') return null
  if (typeof startText !== 'string' || !isNullableNumber(estimate)) return null
  if (typeof listId !== 'string' || !isNullableString(icon) || !isNullableString(color)) return null
  if (typeof repeat !== 'string' || (repeat !== 'none' && !(REPEAT_FREQUENCIES as readonly string[]).includes(repeat))) return null
  if (typeof interval !== 'number' || !Number.isFinite(interval)) return null
  if (!isNumberArray(weekdays) || typeof monthlyMode !== 'string' || !MONTHLY_MODES.has(monthlyMode)) return null
  const parsedSeries = parseSeries(series)
  if (!parsedSeries || !isNumberArray(reminders) || !isStringArray(tagNames)) return null
  const dependsOn = parseTaskRefs(raw.dependsOn)
  if (!dependsOn || !isNullableString(parentId)) return null
  if (typeof stepInput !== 'string' || typeof tagInput !== 'string' || typeof askQuestion !== 'string') return null
  if (!isStringArray(steps)) return null
  return {
    title,
    notes,
    priority: priority as TodoPriority,
    starred,
    dueText,
    dueAllDay,
    startText,
    estimate,
    listId,
    icon,
    color,
    repeat: repeat as 'none' | RepeatFrequency,
    interval,
    weekdays,
    monthlyMode: monthlyMode as RepeatMonthlyMode,
    series: parsedSeries,
    reminders,
    tagNames,
    dependsOn,
    parentId,
    stepInput,
    tagInput,
    askQuestion,
    steps,
  }
}