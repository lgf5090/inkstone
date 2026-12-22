/** ICS calendar parsing and diagnostics helpers. */
import ICAL from 'ical.js'
import { Temporal } from 'temporal-polyfill'
import { MAX_CALENDAR_NAME, MAX_ICS_BYTES, MAX_ICS_EVENTS, isTemporalKind, temporalValueToEpochMs } from '@shared/calendar/model'
import type { CalendarEventInput, TemporalValue } from '@shared/calendar/model'
import { isCancelled } from './ics-fields'
import { importSeries, mapSingleEvent } from './ics-event-mapping'
import { addWarning } from './ics-time'
import { IcsParseError, MAX_ICS_ATTENDEES, MAX_ICS_ATTENDEE_NAME_CHARS, MAX_ICS_COMPONENT_DEPTH, MAX_ICS_LINE_CHARS, MAX_META_DATES, asString, normalizeIanaZone } from './ics-types'
import type { EventGroup } from './ics-event-mapping'
import type { IcalComponent, IcsParseInput, IcsParseResult, IcsSerializableEvent, IcsWarning, WarningContext } from './ics-types'
export function assertComponentDepth(node: unknown, depth: number): void {
  if (!Array.isArray(node)) return
  const [name, properties] = node
  if (typeof name !== 'string' || !Array.isArray(properties)) return
  if (depth > MAX_ICS_COMPONENT_DEPTH) {
    throw new IcsParseError('invalid_ics', 'The calendar contains components nested too deeply.')
  }
  for (let index = 2; index < node.length; index++) {
    assertComponentDepth(node[index], depth + 1)
  }
}

export function buildUidLines(lines: readonly string[]): Map<string, number> {
  const uidLines = new Map<string, number>()
  lines.forEach((line, index) => {
    const match = /^UID:(.*)$/i.exec(line)
    const uid = match?.[1]?.trim()
    if (uid && !uidLines.has(uid)) uidLines.set(uid, index + 1)
  })
  return uidLines
}

export function parseIcsCalendar(input: IcsParseInput): IcsParseResult {
  const content = input.content.replace(/^\uFEFF/, '')
  const byteLength = new TextEncoder().encode(content).byteLength
  if (byteLength > MAX_ICS_BYTES) {
    throw new IcsParseError('too_large', `The calendar exceeds the ${MAX_ICS_BYTES} byte limit.`)
  }
  const lines = content.split(/\r\n|\n|\r/)
  for (const line of lines) {
    if (line.length > MAX_ICS_LINE_CHARS) {
      throw new IcsParseError('invalid_ics', 'The calendar contains a line that is too long.')
    }
  }
  if (!/BEGIN:VCALENDAR/i.test(content)) {
    throw new IcsParseError('invalid_ics', 'The content is not an iCalendar document.')
  }

  let jCal: unknown
  try {
    jCal = ICAL.parse(content)
  } catch (error) {
    throw new IcsParseError('invalid_ics', 'The calendar could not be parsed.', { cause: error })
  }
  if (Array.isArray(jCal) && Array.isArray(jCal[0])) {
    throw new IcsParseError('invalid_ics', 'Only a single VCALENDAR document is supported.')
  }
  assertComponentDepth(jCal, 0)

  let root: IcalComponent
  try {
    root = new ICAL.Component(jCal as unknown[])
  } catch (error) {
    throw new IcsParseError('invalid_ics', 'The calendar could not be read.', { cause: error })
  }
  if (root.name !== 'vcalendar') {
    throw new IcsParseError('invalid_ics', 'The content is not an iCalendar document.')
  }

  const warnings: IcsWarning[] = []
  const registeredZones: string[] = []
  for (const timezone of root.getAllSubcomponents('vtimezone')) {
    try {
      const tzid = asString(timezone.getFirstPropertyValue('tzid'))?.trim()
      if (!tzid) continue
      const existed = ICAL.TimezoneService.has(tzid)
      ICAL.TimezoneService.register(timezone)
      if (!existed) registeredZones.push(tzid)
    } catch {
      warnings.push({
        line: 1,
        code: 'invalid_timezone',
        message: 'An embedded VTIMEZONE could not be registered and was ignored.',
      })
    }
  }

  try {
    const uidLines = buildUidLines(lines)
    const defaultTimeZone = normalizeIanaZone(input.defaultTimeZone) ?? 'UTC'
    const limit = Number.isInteger(input.maxEvents) && input.maxEvents >= 0
      ? Math.min(input.maxEvents, MAX_ICS_EVENTS)
      : MAX_ICS_EVENTS
    const calendarName = (
      asString(root.getFirstPropertyValue('x-wr-calname'))
      ?? asString(root.getFirstPropertyValue('name'))
      ?? ''
    ).trim()
    const events: CalendarEventInput[] = []

    const groups = new Map<string, EventGroup>()
    const supported = new Set(['vevent', 'vtimezone'])
    let eventIndex = 0
    for (const component of root.getAllSubcomponents()) {
      if (component.name !== 'vevent') {
        if (!supported.has(component.name)) {
          warnings.push({
            line: 1,
            code: 'unsupported_component',
            message: `The ${component.name.toUpperCase()} component is not imported.`,
          })
        }
        continue
      }
      eventIndex += 1
      const uidValue = asString(component.getFirstPropertyValue('uid'))?.trim() ?? ''
      const uid = uidValue || null
      const line = uid ? uidLines.get(uid) ?? 1 : 1
      if (!uid) {
        warnings.push({
          line,
          code: 'missing_uid',
          message: 'The event has no UID; it was imported with a calendar-local identity.',
        })
      }
      const recurrenceId = component.getFirstProperty('recurrence-id')
      const key = uid ?? `\u0000missing-${eventIndex}`
      let group = groups.get(key)
      if (!group) {
        group = { uid, line, master: null, exceptions: [], duplicateMasters: [] }
        groups.set(key, group)
      }
      if (recurrenceId) {
        group.exceptions.push(component)
      } else if (!group.master) {
        group.master = component
      } else {
        group.duplicateMasters.push(component)
      }
    }

    for (const group of groups.values()) {
      if (group.duplicateMasters.length > 0) {
        warnings.push({
          line: group.line,
          ...(group.uid ? { uid: group.uid } : {}),
          code: 'duplicate_uid',
          message: 'Additional events with the same UID were skipped.',
        })
      }
      if (!group.master) {
        for (const exception of group.exceptions) {
          const event = mapSingleEvent(exception, group.uid, group.line, defaultTimeZone, warnings)
          if (!event) continue
          if (events.length >= limit) {
            throw new IcsParseError('too_many_events', `The calendar has more than ${limit} events.`)
          }
          events.push(event)
        }
        continue
      }
      const masterWarningContext: WarningContext = {
        warnings,
        ...(group.uid ? { uid: group.uid } : {}),
        line: group.line,
      }
      if (isCancelled(group.master, masterWarningContext)) {
        addWarning(masterWarningContext, 'cancelled_event', 'The cancelled event was skipped.')
        continue
      }
      const hasExceptions = group.exceptions.length > 0
        || group.master.hasProperty('exdate')
        || group.master.hasProperty('rdate')
      if (hasExceptions) {
        importSeries(group, defaultTimeZone, limit, events, warnings)
        continue
      }
      const event = mapSingleEvent(group.master, group.uid, group.line, defaultTimeZone, warnings)
      if (!event) continue
      if (events.length >= limit) {
        throw new IcsParseError('too_many_events', `The calendar has more than ${limit} events.`)
      }
      events.push(event)
    }

    return {
      ...(calendarName ? { name: calendarName.slice(0, MAX_CALENDAR_NAME) } : {}),
      events,
      warnings,
    }
  } finally {
    for (const tzid of registeredZones) {
      ICAL.TimezoneService.remove(tzid)
    }
  }
}

export function metaOf(event: CalendarEventInput): Record<string, unknown> {
  const meta = event.meta
  return meta && typeof meta === 'object' && !Array.isArray(meta)
    ? meta as Record<string, unknown>
    : {}
}

export function attendeesFor(event: IcsSerializableEvent): unknown[] {
  return Array.isArray(event.attendees) ? event.attendees.slice(0, MAX_ICS_ATTENDEES) : []
}

export function attendeeName(value: unknown): string {
  return typeof value === 'string'
    ? value.replace(/[\r\n]+/g, ' ').trim().slice(0, MAX_ICS_ATTENDEE_NAME_CHARS)
    : ''
}

export function temporalValueFrom(value: unknown): TemporalValue | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (typeof record.value !== 'string' || !isTemporalKind(record.type)) return null
  if (record.timeZone !== undefined && typeof record.timeZone !== 'string') return null
  return {
    value: record.value,
    type: record.type,
    ...(typeof record.timeZone === 'string' && record.timeZone ? { timeZone: record.timeZone } : {}),
  }
}

export function metaDates(meta: Record<string, unknown>, key: 'exdates' | 'rdates'): TemporalValue[] {
  const raw = meta[key]
  if (!Array.isArray(raw)) return []
  return raw
    .map(temporalValueFrom)
    .filter((value): value is TemporalValue => value !== null)
    .slice(0, MAX_META_DATES)
}

export function zonedFrom(value: TemporalValue): Temporal.ZonedDateTime {
  if (value.value.includes('[')) return Temporal.ZonedDateTime.from(value.value)
  const plain = Temporal.PlainDateTime.from(value.value)
  return Temporal.ZonedDateTime.from({
    timeZone: value.timeZone ?? 'UTC',
    year: plain.year,
    month: plain.month,
    day: plain.day,
    hour: plain.hour,
    minute: plain.minute,
    second: plain.second,
  })
}

export function addTimeProperty(
  component: IcalComponent,
  name: string,
  value: TemporalValue,
): void {
  if (value.type === 'date') {
    const time = ICAL.Time.fromDateString(Temporal.PlainDate.from(value.value).toString())
    component.addPropertyWithValue(name, time)
    return
  }
  if (value.type === 'datetime') {
    const time = ICAL.Time.fromDateTimeString(
      Temporal.PlainDateTime.from(value.value).toString({ smallestUnit: 'second' }),
    )
    component.addPropertyWithValue(name, time)
    return
  }
  const zoned = zonedFrom(value)
  if (zoned.timeZoneId === 'UTC') {
    const time = ICAL.Time.fromJSDate(new Date(zoned.epochMilliseconds), true)
    component.addPropertyWithValue(name, time)
    return
  }
  const time = ICAL.Time.fromDateTimeString(
    zoned.toPlainDateTime().toString({ smallestUnit: 'second' }),
  )
  const property = component.addPropertyWithValue(name, time)
  property.setParameter('tzid', zoned.timeZoneId)
}

export function uidFor(event: CalendarEventInput, index: number): string {
  const meta = metaOf(event)
  const originalUid = meta.originalUid
  if (typeof originalUid === 'string' && originalUid.trim()) return originalUid.trim()
  if (typeof event.id === 'string' && event.id) return event.id
  return `inkstone-${index + 1}@calendar.local`
}

export function diagnosticDetail(error: unknown): string {
  return (error instanceof Error ? `${error.name}: ${error.message}` : String(error)).slice(0, 200)
}

export function sortKey(event: CalendarEventInput, fallbackTimeZone: string, index: number): number {
  try {
    return temporalValueToEpochMs(event.start, fallbackTimeZone)
  } catch (error) {
    console.warn('[inkstone] calendar ICS event sort failed:', event.id, diagnosticDetail(error))
    return index
  }
}

export function compareText(left: string, right: string): number {
  if (left === right) return 0
  return left < right ? -1 : 1
}
