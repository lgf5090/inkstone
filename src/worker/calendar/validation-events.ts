import { defaultTimeZone, MAX_REMINDER_MINUTES, MAX_REMINDERS_PER_EVENT, type TemporalValue } from '@shared/calendar/model'
import { ApiError } from '../lib/errors'
import type { CalendarEventPatchInput, CalendarEventWriteInput } from './store'
import {
  allDayFlag,
  applyRecurrenceMeta,
  booleanValue,
  ensureEndNotBeforeStart,
  eventDescription,
  eventKind,
  eventTitle,
  integerValue,
  normalizeRecurrence,
  parseCalendarIds,
  parseConference,
  parseEntityId,
  parseIcon,
  parseMeta,
  parseSource,
  parseTask,
  parseTemporalField,
  recurringRuleFrom,
  requireRecord,
  type ParseEventOptions,
} from './validation-core'
import { parseAttendees } from './validation-attendees'
import { calendarColor } from './validation-calendar'

export function parseEventInput(value: unknown, options: ParseEventOptions = {}): CalendarEventWriteInput {
  const record = requireRecord(value, 'event')
  const fallback = options.defaultTimeZone ?? defaultTimeZone()
  const id = record.id === undefined || record.id === null ? undefined : parseEntityId(record.id, 'Event id')
  if (record.start === undefined || record.end === undefined) {
    throw ApiError.badRequest('An event needs a start and an end')
  }
  const start = parseTemporalField(record.start, 'start', fallback)
  const end = parseTemporalField(record.end, 'end', fallback)
  ensureEndNotBeforeStart(start, end)
  const meta = parseMeta(record.meta)
  const kind = eventKind(record.kind)
  const task = parseTask(record.task, fallback) ?? (kind === 'task'
    ? { completed: false, completedAt: null, completedAtMs: null, priority: null }
    : null)
  const recurrenceRule = recurringRuleFrom(record, meta)
  const source = record.source === undefined ? 'local' : parseSource(record.source)
  const externalId = record.externalId === undefined || record.externalId === null
    ? null
    : parseEntityId(record.externalId, 'External id')
  return {
    ...(id === undefined ? {} : { id }),
    title: eventTitle(record.title),
    description: eventDescription(record.description),
    kind,
    task,
    conference: parseConference(record.conference),
    start: start.value,
    end: end.value,
    startMs: start.ms,
    endMs: end.ms,
    allDay: allDayFlag(record.allDay, start.value, end.value),
    calendarIds: parseCalendarIds(record, true)!,
    meta,
    ...(record.attendees === undefined ? {} : { attendees: parseAttendees(record.attendees, 'attendees') }),
    icon: parseIcon(record.icon),
    color: record.color === undefined || record.color === null ? null : calendarColor(record.color, 'color'),
    recurrenceRule,
    source: options.allowSourceIdentity === false ? 'local' : source,
    externalId: options.allowSourceIdentity === false ? null : externalId,
    ...(record.rev === undefined ? {} : { rev: integerValue(record.rev, 'rev', 1, Number.MAX_SAFE_INTEGER) }),
  }
}

export function parseEventPatch(value: unknown, options: ParseEventOptions = {}): CalendarEventPatchInput {
  const record = requireRecord(value, 'patch')
  const fallback = options.defaultTimeZone ?? defaultTimeZone()
  const rev = integerValue(record.rev, 'rev', 1, Number.MAX_SAFE_INTEGER)
  const patch: CalendarEventPatchInput = { rev }
  let touched = false
  if (record.title !== undefined) {
    patch.title = eventTitle(record.title)
    touched = true
  }
  if (record.description !== undefined) {
    patch.description = eventDescription(record.description)
    touched = true
  }
  if (record.kind !== undefined) {
    patch.kind = eventKind(record.kind)
    touched = true
  }
  if ('task' in record) {
    patch.task = parseTask(record.task, fallback)
    touched = true
  }
  if (patch.kind === 'task' && patch.task === null) {
    patch.task = { completed: false, completedAt: null, completedAtMs: null, priority: null }
  }
  if ('conference' in record) {
    patch.conference = parseConference(record.conference)
    touched = true
  }
  if (record.start !== undefined) {
    const start = parseTemporalField(record.start, 'start', fallback)
    patch.start = start.value
    patch.startMs = start.ms
    touched = true
  }
  if (record.end !== undefined) {
    const end = parseTemporalField(record.end, 'end', fallback)
    patch.end = end.value
    patch.endMs = end.ms
    touched = true
  }
  if (record.allDay !== undefined) {
    patch.allDay = booleanValue(record.allDay, 'allDay')
    touched = true
  }
  if (record.calendarId !== undefined || record.calendarIds !== undefined) {
    patch.calendarIds = parseCalendarIds(record, true)!
    touched = true
  }
  if (record.meta !== undefined) {
    const meta = parseMeta(record.meta)
    if (record.recurrenceRule === undefined) {
      applyRecurrenceMeta(meta, normalizeRecurrence(meta.recurrenceRule, 'meta.recurrenceRule'))
    }
    patch.meta = meta
    touched = true
  }
  if (record.attendees !== undefined) {
    patch.attendees = parseAttendees(record.attendees, 'attendees')
    touched = true
  }
  if (record.icon !== undefined) {
    patch.icon = parseIcon(record.icon)
    touched = true
  }
  if (record.color !== undefined) {
    patch.color = record.color === null ? null : calendarColor(record.color, 'color')
    touched = true
  }
  if (record.recurrenceCancelled !== undefined) {
    patch.recurrenceCancelled = booleanValue(record.recurrenceCancelled, 'recurrenceCancelled')
    touched = true
  }
  if (record.recurrenceRule !== undefined) {
    patch.recurrenceRule = normalizeRecurrence(record.recurrenceRule, 'recurrenceRule')
    touched = true
  }
  if (!touched) throw ApiError.badRequest('The patch does not change anything')
  return patch
}

export const RECURRENCE_CHANGE_SCOPES = ['this', 'following', 'all'] as const
export type RecurrenceChangeScope = (typeof RECURRENCE_CHANGE_SCOPES)[number]
export const RECURRENCE_CHANGE_ACTIONS = ['update', 'cancel'] as const
export type RecurrenceChangeAction = (typeof RECURRENCE_CHANGE_ACTIONS)[number]

export interface RecurrenceChangeInput {
  rev: number
  occurrenceStart: TemporalValue
  occurrenceEnd: TemporalValue
  scope: RecurrenceChangeScope
  action: RecurrenceChangeAction
  patch: CalendarEventPatchInput | null
}

/** One edit aimed at a single occurrence of a stored series. */
export function parseRecurrenceChange(value: unknown, options: ParseEventOptions = {}): RecurrenceChangeInput {
  const record = requireRecord(value, 'recurrence')
  const fallback = options.defaultTimeZone ?? defaultTimeZone()
  const rev = integerValue(record.rev, 'rev', 1, Number.MAX_SAFE_INTEGER)
  if (!(RECURRENCE_CHANGE_SCOPES as readonly string[]).includes(record.scope as string)) {
    throw ApiError.badRequest('scope must be this, following or all')
  }
  if (!(RECURRENCE_CHANGE_ACTIONS as readonly string[]).includes(record.action as string)) {
    throw ApiError.badRequest('action must be update or cancel')
  }
  const occurrenceStart = parseTemporalField(record.occurrenceStart, 'occurrenceStart', fallback).value
  const occurrenceEnd = parseTemporalField(record.occurrenceEnd, 'occurrenceEnd', fallback).value
  const patch = record.patch === undefined || record.patch === null
    ? null
    : parseEventPatch({ ...requireRecord(record.patch, 'patch'), rev }, options)
  if (record.action === 'update' && !patch) throw ApiError.badRequest('An update needs a patch')
  return {
    rev,
    occurrenceStart,
    occurrenceEnd,
    scope: record.scope as RecurrenceChangeScope,
    action: record.action as RecurrenceChangeAction,
    patch,
  }
}

/** `{ minutes: […], rev }` — the whole of a reminder write. */
export function parseReminderMinutes(value: unknown): { minutes: number[]; rev: number } {
  const record = requireRecord(value, 'body')
  const rev = integerValue(record.rev, 'rev', 1, Number.MAX_SAFE_INTEGER)
  if (!Array.isArray(record.minutes)) throw ApiError.badRequest('minutes must be an array')
  if (record.minutes.length > MAX_REMINDERS_PER_EVENT) {
    throw ApiError.badRequest(`An event may carry at most ${MAX_REMINDERS_PER_EVENT} reminders`)
  }
  return {
    minutes: record.minutes.map((entry) => integerValue(entry, 'minutes', 0, MAX_REMINDER_MINUTES)),
    rev,
  }
}

/** A shape check, not an RFC: it keeps the separators that would make one field two guests out. */
