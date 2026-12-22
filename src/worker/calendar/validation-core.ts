import { Temporal } from 'temporal-polyfill'
import { isValidTimeZone } from '@shared/time-zone'
import {
  containsSecretMetaKey,
  isCalendarEntityId,
  isCalendarSource,
  isTemporalKind,
  MAX_CALENDAR_IDS_PER_EVENT,
  MAX_CONFERENCE_URL,
  MAX_EVENT_DESCRIPTION,
  MAX_EVENT_META_BYTES,
  MAX_EVENT_TITLE,
  MAX_RECURRENCE_RULE,
  temporalToEpochMs,
  toTemporalValue,
  TASK_PRIORITIES,
  type CalendarConferenceDto,
  type CalendarEventKind,
  type CalendarSource,
  type CalendarTaskPriority,
  type TemporalKind,
  type TemporalValue,
} from '@shared/calendar/model'
import { utf8ByteLength } from '@shared/text-utils'
import { ApiError } from '../lib/errors'
import type { CalendarTaskWrite } from './store'

export interface ParseEventOptions {
  /** The account's display zone, used when the value carries no zone of its own. */
  defaultTimeZone?: string
  /** Public event APIs disable this; only server-side sync/import callers may preserve provider identity. */
  allowSourceIdentity?: boolean
}

export interface ParsedTemporal {
  value: TemporalValue
  ms: number
}

export function requireRecord(value: unknown, field: string): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw ApiError.badRequest(`${field} must be an object`)
  }
  return value as Record<string, unknown>
}

export function parseEntityId(value: unknown, field: string): string {
  if (!isCalendarEntityId(value)) throw ApiError.badRequest(`${field} is not a valid id`)
  return value
}

export function booleanValue(value: unknown, field: string): boolean {
  if (typeof value !== 'boolean') throw ApiError.badRequest(`${field} must be true or false`)
  return value
}

export function integerValue(value: unknown, field: string, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max) {
    throw ApiError.badRequest(`${field} must be a whole number between ${min} and ${max}`)
  }
  return value
}

export const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

export function eventTitle(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('title must be text')
  const title = value.trim()
  if (!title) throw ApiError.badRequest('title is required')
  if (title.length > MAX_EVENT_TITLE) {
    throw ApiError.badRequest(`title is longer than ${MAX_EVENT_TITLE} characters`)
  }
  if (CONTROL_CHARS.test(title)) throw ApiError.badRequest('title must not contain control characters')
  return title
}

export function eventDescription(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw ApiError.badRequest('description must be text')
  if (value.length > MAX_EVENT_DESCRIPTION) {
    throw ApiError.badRequest(`description is longer than ${MAX_EVENT_DESCRIPTION} characters`)
  }
  if (value.includes('\u0000')) throw ApiError.badRequest('description must not contain NUL characters')
  return value
}

export function eventKind(value: unknown): CalendarEventKind {
  if (value === undefined || value === null) return 'event'
  if (value === 'event' || value === 'task') return value
  throw ApiError.badRequest('kind must be event or task')
}

export function taskPriority(value: unknown): CalendarTaskPriority {
  if (typeof value === 'string' && (TASK_PRIORITIES as readonly string[]).includes(value)) {
    return value as CalendarTaskPriority
  }
  throw ApiError.badRequest('task priority must be none, low, medium or high')
}

export function assertTimeZone(zone: string, field: string): void {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
  } catch {
    throw ApiError.badRequest(`${field} is not a known time zone`)
  }
}

export function parseTemporalField(value: unknown, field: string, fallbackTimeZone: string): ParsedTemporal {
  const record = requireRecord(value, field)
  if (typeof record.value !== 'string' || !isTemporalKind(record.type)) {
    throw ApiError.badRequest(`${field} must be a Temporal value with a type`)
  }
  const kind: TemporalKind = record.type
  const raw = record.value
  // A client can send an unknown zone (an older browser, a hand-written value). The account's own
  // zone is the fallback: the event stays on the calendar instead of the whole request failing.
  const suppliedZone = typeof record.timeZone === 'string' && record.timeZone ? record.timeZone : null
  const zone = suppliedZone && isValidTimeZone(suppliedZone) ? suppliedZone : fallbackTimeZone
  let parsed: Temporal.PlainDate | Temporal.PlainDateTime | Temporal.ZonedDateTime
  try {
    if (kind === 'date') {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(raw)) throw new Error('date')
      parsed = Temporal.PlainDate.from(raw)
    } else if (kind === 'datetime') {
      if (/[zZ]|[+-]\d{2}:?\d{2}$/.test(raw) || raw.includes('[')) throw new Error('datetime')
      parsed = Temporal.PlainDateTime.from(raw)
    } else if (raw.includes('[')) {
      parsed = Temporal.ZonedDateTime.from(raw)
    } else {
      parsed = Temporal.PlainDateTime.from(raw).toZonedDateTime(zone)
    }
  } catch {
    throw ApiError.badRequest(`${field} is not a valid ${kind} value`)
  }
  const normalized = toTemporalValue(parsed)
  let ms: number
  try {
    ms = temporalToEpochMs(parsed, normalized.timeZone ?? fallbackTimeZone)
  } catch {
    throw ApiError.badRequest(`${field} could not be placed on the timeline`)
  }
  return { value: normalized, ms }
}

export function ensureEndNotBeforeStart(start: ParsedTemporal, end: ParsedTemporal): void {
  if (end.ms < start.ms) throw ApiError.badRequest('An event cannot end before it starts')
}

export function allDayFlag(value: unknown, start: TemporalValue, end: TemporalValue): boolean {
  const bothDates = start.type === 'date' && end.type === 'date'
  const requested = value === undefined ? bothDates : booleanValue(value, 'allDay')
  if (requested !== bothDates) {
    throw ApiError.badRequest('An all-day event must use date values for start and end')
  }
  return requested
}

export function parseIcon(value: unknown): boolean | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'boolean') throw ApiError.badRequest('icon must be true, false or null')
  return value
}

export function parseIconName(value: unknown): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string' || !value.trim()) throw ApiError.badRequest('icon must be text or null')
  if (value.length > 100) throw ApiError.badRequest('icon is too long')
  if (CONTROL_CHARS.test(value)) throw ApiError.badRequest('icon must not contain control characters')
  return value
}

export function parseCalendarIds(record: Record<string, unknown>, required: boolean): string[] | undefined {
  const hasList = record.calendarIds !== undefined
  const hasOne = record.calendarId !== undefined
  if (!hasList && !hasOne) {
    if (required) throw ApiError.badRequest('An event needs at least one calendar')
    return undefined
  }
  let values: unknown[] = []
  if (hasList) {
    if (!Array.isArray(record.calendarIds)) throw ApiError.badRequest('calendarIds must be an array')
    values = record.calendarIds
  } else {
    values = [record.calendarId]
  }
  const ids: string[] = []
  for (const value of values) {
    const id = parseEntityId(value, 'calendarIds')
    if (!ids.includes(id)) ids.push(id)
  }
  if (ids.length === 0) throw ApiError.badRequest('An event needs at least one calendar')
  if (ids.length > MAX_CALENDAR_IDS_PER_EVENT) {
    throw ApiError.badRequest(`An event may belong to at most ${MAX_CALENDAR_IDS_PER_EVENT} calendars`)
  }
  return ids
}

export function parseMeta(value: unknown): Record<string, unknown> {
  if (value === undefined || value === null) return {}
  const meta = { ...requireRecord(value, 'meta') }
  // Guests have their own table. Old clients used to hide them in meta; that intermediate shape is
  // accepted at the boundary but never allowed to become a second source of truth.
  delete meta.attendees
  if ('resourceId' in meta) throw ApiError.badRequest('resourceId is not supported')
  if (utf8ByteLength(JSON.stringify(meta)) > MAX_EVENT_META_BYTES) {
    throw ApiError.badRequest('meta is too large')
  }
  if (containsSecretMetaKey(meta)) {
    throw ApiError.badRequest('meta must not contain secret-looking keys')
  }
  return meta
}

export const MAX_RECURRENCE_TIMES_PER_DAY = 24

export function normalizeRecurrence(value: unknown, field: string): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw ApiError.badRequest(`${field} must be text`)
  let rule = value.trim()
  if (!rule) return null
  rule = rule.replace(/^RRULE:/i, '')
  if (!rule) return null
  if (rule.length > MAX_RECURRENCE_RULE) {
    throw ApiError.badRequest(`${field} is longer than ${MAX_RECURRENCE_RULE} characters`)
  }
  if (!/(?:^|;)FREQ=(?:DAILY|WEEKLY|MONTHLY|YEARLY)(?:;|$)/i.test(rule)) {
    throw ApiError.badRequest(`${field} must name a daily, weekly, monthly or yearly frequency`)
  }
  const part = (name: string): string | undefined => rule.split(';').find(entry => entry.toUpperCase().startsWith(`${name}=`))
  const times = (name: string): number => {
    const raw = part(name)
    return raw === undefined ? 1 : Math.max(1, new Set(raw.slice(name.length + 1).split(',')).size)
  }
  if (times('BYHOUR') * times('BYMINUTE') * times('BYSECOND') > MAX_RECURRENCE_TIMES_PER_DAY) {
    throw ApiError.badRequest(`${field} creates more than ${MAX_RECURRENCE_TIMES_PER_DAY} occurrences per day`)
  }
  return rule
}

export function applyRecurrenceMeta(meta: Record<string, unknown>, rule: string | null): void {
  if (rule) meta.recurrenceRule = rule
  else delete meta.recurrenceRule
}

export function parseTask(value: unknown, fallbackTimeZone: string): CalendarTaskWrite | null {
  if (value === undefined || value === null) return null
  const record = requireRecord(value, 'task')
  const completed = record.completed === undefined ? false : booleanValue(record.completed, 'task.completed')
  const priority = record.priority === undefined || record.priority === null
    ? null
    : taskPriority(record.priority)
  if (record.completedAt !== undefined && record.completedAt !== null) {
    if (!completed) throw ApiError.badRequest('task.completedAt is only valid on a completed task')
    const parsed = parseTemporalField(record.completedAt, 'task.completedAt', fallbackTimeZone)
    return { completed, completedAt: parsed.value, completedAtMs: parsed.ms, priority }
  }
  return { completed, completedAt: null, completedAtMs: null, priority }
}

export function httpsUrl(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) throw ApiError.badRequest(`${field} must be a URL`)
  if (value.length > MAX_CONFERENCE_URL) throw ApiError.badRequest(`${field} is too long`)
  let parsed: URL
  try {
    parsed = new URL(value)
  } catch {
    throw ApiError.badRequest(`${field} is not a valid URL`)
  }
  if (parsed.protocol !== 'https:') throw ApiError.badRequest(`${field} must use https`)
  if (parsed.username || parsed.password) throw ApiError.badRequest(`${field} must not carry credentials`)
  return value
}

export function optionalShortText(value: unknown, field: string, max: number): string | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'string') throw ApiError.badRequest(`${field} must be text`)
  if (value.length > max) throw ApiError.badRequest(`${field} is too long`)
  return value
}

export function parseConference(value: unknown): CalendarConferenceDto | null {
  if (value === undefined || value === null) return null
  const record = requireRecord(value, 'conference')
  const joinUrl = httpsUrl(record.joinUrl, 'conference.joinUrl')
  const hostUrl = record.hostUrl === undefined || record.hostUrl === null
    ? undefined
    : httpsUrl(record.hostUrl, 'conference.hostUrl')
  const provider = optionalShortText(record.provider, 'conference.provider', 100)
  const meetingId = optionalShortText(record.meetingId, 'conference.meetingId', 500)
  const password = optionalShortText(record.password, 'conference.password', 500)
  let meta: Record<string, unknown> | undefined
  if (record.meta !== undefined && record.meta !== null) {
    meta = requireRecord(record.meta, 'conference.meta')
    if (utf8ByteLength(JSON.stringify(meta)) > MAX_EVENT_META_BYTES) {
      throw ApiError.badRequest('conference.meta is too large')
    }
  }
  return {
    joinUrl,
    ...(provider === undefined ? {} : { provider }),
    ...(meetingId === undefined ? {} : { meetingId }),
    ...(hostUrl === undefined ? {} : { hostUrl }),
    ...(password === undefined ? {} : { password }),
    ...(meta === undefined ? {} : { meta }),
  }
}

export function parseSource(value: unknown): CalendarSource {
  if (!isCalendarSource(value)) throw ApiError.badRequest('source is not a known calendar source')
  return value
}

export function recurringRuleFrom(
  record: Record<string, unknown>,
  meta: Record<string, unknown>,
): string | null {
  // An explicit null/empty value clears the rule even when meta still carries a mirrored copy; only
  // an omitted field falls back to meta so older payloads keep working.
  const rule = record.recurrenceRule === undefined
    ? normalizeRecurrence(meta.recurrenceRule, 'meta.recurrenceRule')
    : normalizeRecurrence(record.recurrenceRule, 'recurrenceRule')
  applyRecurrenceMeta(meta, rule)
  return rule
}
