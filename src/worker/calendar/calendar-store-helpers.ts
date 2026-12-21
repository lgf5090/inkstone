/** Pure calendar recurrence, metadata and DTO mapping helpers. */
import type { CalendarConferenceDto, CalendarDto, CalendarEventDto, CalendarEventKind, CalendarGroupDto, CalendarTaskDto, CalendarTaskPriority, TemporalValue } from '@shared/calendar/model'
import { isCalendarSource, isTemporalKind, temporalValueToEpochMs } from '@shared/calendar/model'
import { ApiError } from '../lib/errors'
import { Temporal } from 'temporal-polyfill'
import { RRule } from 'rrule'
import { parseStoredJson, storedObject } from '../lib/json'
import type { CalendarRow, EventRow, GroupRow } from './calendar-store-types'
export function placeholders(count: number): string {
  return Array.from({ length: count }, () => '?').join(', ')
}

/**
 * The membership clause a range read optionally carries, in the shape both the read and its revision
 * fingerprint need. The caller binds `user_id, toMs, fromMs` first either way.
 */
export function rangeCalendarFilter(calendarIds?: readonly string[]): string {
  return calendarIds && calendarIds.length > 0
    ? `AND EXISTS (
         SELECT 1 FROM calendar_event_calendars ec
          WHERE ec.user_id = e.user_id AND ec.event_id = e.id
            AND ec.calendar_id IN (${placeholders(calendarIds.length)})
       )`
    : ''
}

export function subscriptionHost(raw: string | null): string | null {
  if (!raw) return null
  try {
    return new URL(raw).hostname
  } catch (cause) {
    console.warn('[inkstone] Calendar subscription URL host could not be read.', cause)
    return null
  }
}

export function chunks<T>(items: readonly T[], size: number): T[][] {
  const out: T[][] = []
  for (let start = 0; start < items.length; start += size) out.push(items.slice(start, start + size))
  return out
}

export function isUniqueViolation(error: unknown): boolean {
  return error instanceof Error && /UNIQUE constraint failed/i.test(error.message)
}

export function conflictFromWrite(error: unknown, message: string): never {
  if (isUniqueViolation(error)) throw ApiError.conflict(message)
  throw error
}

export function temporalFromRow(value: string, type: string, timeZone: string | null): TemporalValue {
  const kind = isTemporalKind(type) ? type : 'datetime'
  return kind === 'zoned' && timeZone ? { value, type: kind, timeZone } : { value, type: kind }
}

export function temporalKey(value: TemporalValue): string {
  return value.value
}

export function temporalPlainDateTime(value: TemporalValue, fallbackZone: string): Temporal.PlainDateTime {
  if (value.type === 'date') return Temporal.PlainDate.from(value.value).toPlainDateTime()
  if (value.type === 'datetime') return Temporal.PlainDateTime.from(value.value)
  const zoned = value.value.includes('[')
    ? Temporal.ZonedDateTime.from(value.value)
    : Temporal.PlainDateTime.from(value.value).toZonedDateTime(value.timeZone ?? fallbackZone)
  return zoned.withTimeZone(value.timeZone ?? fallbackZone).toPlainDateTime()
}

export function wallClockDate(value: TemporalValue, fallbackZone: string): Date {
  const plain = temporalPlainDateTime(value, fallbackZone)
  return new Date(Date.UTC(plain.year, plain.month - 1, plain.day, plain.hour, plain.minute, plain.second))
}

export function shiftTemporal(value: TemporalValue, from: TemporalValue, to: TemporalValue, fallbackZone: string): TemporalValue {
  if (value.type === 'date' && from.type === 'date' && to.type === 'date') {
    const days = Temporal.PlainDate.from(from.value).until(Temporal.PlainDate.from(to.value)).days
    return { type: 'date', value: Temporal.PlainDate.from(value.value).add({ days }).toString() }
  }
  const delta = temporalPlainDateTime(from, fallbackZone)
    .since(temporalPlainDateTime(to, fallbackZone), { largestUnit: 'days' }).negated()
  const shifted = temporalPlainDateTime(value, fallbackZone).add(delta)
  if (value.type === 'datetime') {
    return { type: 'datetime', value: shifted.toString({ smallestUnit: 'second' }) }
  }
  const zone = value.timeZone ?? fallbackZone
  const zoned = Temporal.ZonedDateTime.from({
    timeZone: zone, year: shifted.year, month: shifted.month, day: shifted.day,
    hour: shifted.hour, minute: shifted.minute, second: shifted.second,
  })
  return { type: 'zoned', value: zoned.toString(), timeZone: zone }
}

export function readMetaDates(meta: Record<string, unknown>, key: string): TemporalValue[] {
  const raw = meta[key]
  if (!Array.isArray(raw)) return []
  return raw.filter((entry): entry is TemporalValue => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false
    const record = entry as Record<string, unknown>
    return typeof record.value === 'string' && isTemporalKind(record.type)
  })
}

export function ruleParts(rule: string): string[] {
  return rule.split(';').map(part => part.trim()).filter(Boolean)
}

export function formatRuleUntil(value: Date, start: TemporalValue): string {
  const instant = Temporal.Instant.fromEpochMilliseconds(value.getTime())
  if (start.type === 'date') return instant.toZonedDateTimeISO('UTC').toPlainDate().toString().replaceAll('-', '')
  if (start.type === 'datetime') {
    return instant.toZonedDateTimeISO('UTC').toPlainDateTime()
      .toString({ smallestUnit: 'second' }).replaceAll('-', '').replaceAll(':', '')
  }
  return instant.toString({ smallestUnit: 'second' }).replaceAll('-', '').replaceAll(':', '')
}

export function splitRule(
  rule: string,
  start: TemporalValue,
  occurrenceStart: TemporalValue,
  fallbackZone: string,
): { past: string; future: string | null; pastCount: number } {
  const parts = ruleParts(rule)
  const countPart = parts.find(part => /^COUNT=/i.test(part))
  const untilPart = parts.find(part => /^UNTIL=/i.test(part))
  const originalCount = countPart ? Number(countPart.slice(6)) : null
  if (originalCount !== null && (!Number.isSafeInteger(originalCount) || originalCount < 1)) {
    throw ApiError.badRequest('The recurrence count is invalid')
  }
  const parsed = RRule.fromString(rule)
  const options = { ...parsed.origOptions, dtstart: wallClockDate(start, fallbackZone) }
  if (options.until && start.type === 'zoned') {
    const until = Temporal.Instant.from(options.until.toISOString())
      .toZonedDateTimeISO(start.timeZone ?? fallbackZone).toPlainDateTime()
    options.until = new Date(Date.UTC(until.year, until.month - 1, until.day, until.hour, until.minute, until.second))
  }
  const boundary = wallClockDate(occurrenceStart, fallbackZone)
  const pastDates = new RRule(options).between(new Date(options.dtstart.getTime() - 1), boundary, false)
  if (pastDates.length > 50_000) throw ApiError.badRequest('The recurrence is too large to split')
  const pastCount = pastDates.length
  const base = parts.filter(part => !/^(COUNT|UNTIL)=/i.test(part))
  const previous = pastDates.at(-1)
  const past = pastCount === 0 || !previous
    ? rule
    : [...base, originalCount === null
      ? `UNTIL=${formatRuleUntil(previous, start)}`
      : `COUNT=${pastCount}`].join(';')
  const futureCount = originalCount === null ? null : Math.max(0, originalCount - pastCount)
  const future = futureCount === 0
    ? null
    : [...base, futureCount === null
      ? (untilPart ? [untilPart] : [])
      : [`COUNT=${futureCount}`]].join(';')
  return { past, future, pastCount }
}

export function partitionMetaDates(
  meta: Record<string, unknown>,
  boundaryMs: number,
  zone: string,
): { past: Record<string, unknown>; future: Record<string, unknown> } {
  const past = { ...meta }
  const future = { ...meta }
  for (const key of ['exdates', 'rdates'] as const) {
    const dates = readMetaDates(meta, key)
    const before = dates.filter(value => temporalValueToEpochMs(value, zone) < boundaryMs)
    const after = dates.filter(value => temporalValueToEpochMs(value, zone) >= boundaryMs)
    if (before.length > 0) past[key] = before
    else delete past[key]
    if (after.length > 0) future[key] = after
    else delete future[key]
  }
  return { past, future }
}

export function readCompletedAt(raw: string | null): TemporalValue | null {
  if (!raw) return null
  const value = parseStoredJson(raw)
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    console.warn('[inkstone] Task completion timestamp is invalid; omitting it.')
    return null
  }
  const record = value as Record<string, unknown>
  if (typeof record.value !== 'string' || !isTemporalKind(record.type)) {
    console.warn('[inkstone] Task completion timestamp has an invalid shape; omitting it.')
    return null
  }
  return record.timeZone === undefined
    ? { value: record.value, type: record.type }
    : typeof record.timeZone === 'string'
      ? { value: record.value, type: record.type, timeZone: record.timeZone }
      : { value: record.value, type: record.type }
}

export function readConferenceJson(raw: string): CalendarConferenceDto | null {
  const value = parseStoredJson(raw)
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    console.warn('[inkstone] Event conference metadata is invalid; omitting it.')
    return null
  }
  return value as CalendarConferenceDto
}

export function readIcon(raw: string | null): boolean | null {
  if (raw === 'true') return true
  if (raw === 'false') return false
  return null
}

export function asPriority(value: string | null): CalendarTaskPriority | null {
  return value === 'none' || value === 'low' || value === 'medium' || value === 'high' ? value : null
}

export function asKind(value: string): CalendarEventKind {
  return value === 'task' ? 'task' : 'event'
}

export function toCalendarDto(row: CalendarRow): CalendarDto {
  return {
    id: row.id,
    name: row.name,
    color: row.color,
    darkColor: row.dark_color,
    icon: row.icon,
    groupId: row.group_id,
    isDefault: row.is_default === 1,
    isVisible: row.is_visible === 1,
    readOnly: row.read_only === 1,
    source: isCalendarSource(row.source) ? row.source : 'local',
    subscriptionId: row.subscription_id,
    position: row.position,
    rev: row.rev,
  }
}

export function toGroupDto(row: GroupRow): CalendarGroupDto {
  return { id: row.id, name: row.name, position: row.position }
}

export function eventMetaForDto(raw: string): Record<string, unknown> {
  const meta = storedObject(raw)
  delete meta.attendees
  return meta
}

export function toEventDto(row: EventRow, calendarIds: readonly string[]): CalendarEventDto {
  const hasTask = row.task_completed !== null
    || row.task_completed_at_value !== null
    || row.task_priority !== null
  const completedAt = readCompletedAt(row.task_completed_at_value)
  const priority = asPriority(row.task_priority)
  const task: CalendarTaskDto | null = hasTask
    ? {
        completed: row.task_completed === 1,
        ...(completedAt ? { completedAt } : {}),
        ...(priority ? { priority } : {}),
      }
    : asKind(row.kind) === 'task'
      ? { completed: false }
      : null
  const conference = row.conference_json ? readConferenceJson(row.conference_json) : null
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    kind: asKind(row.kind),
    task,
    conference: conference && typeof conference === 'object' && !Array.isArray(conference)
      ? conference as CalendarConferenceDto
      : null,
    start: temporalFromRow(row.start_value, row.start_type, row.time_zone),
    end: temporalFromRow(row.end_value, row.end_type, row.time_zone),
    allDay: row.all_day === 1,
    calendarId: calendarIds[0] ?? '',
    calendarIds: [...calendarIds],
    meta: eventMetaForDto(row.meta_json),
    icon: readIcon(row.icon_json),
    color: row.color,
    recurrenceRule: row.recurrence_rule,
    recurrenceParentId: row.recurrence_parent_id,
    recurrenceId: row.recurrence_id,
    recurrenceCancelled: row.recurrence_cancelled === 1,
    rev: row.rev,
    source: isCalendarSource(row.calendar_source) ? row.calendar_source : 'local',
    externalId: row.external_id,
  }
}

/** The event columns a write binds, in the order both statements below spell them. */
export const EVENT_WRITE_COLUMNS = [
  'title', 'description', 'kind', 'task_completed', 'task_completed_at',
  'task_completed_at_value', 'task_priority', 'conference_json', 'start_value', 'start_type',
  'time_zone', 'start_ms', 'end_value', 'end_type', 'end_ms', 'all_day', 'icon_json',
  'color', 'meta_json', 'recurrence_rule', 'recurrence_parent_id', 'recurrence_id',
  'recurrence_cancelled', 'calendar_source', 'external_scope', 'external_id',
] as const
