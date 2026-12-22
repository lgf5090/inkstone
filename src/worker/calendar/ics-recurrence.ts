/** ICS recurring event expansion. */
import ICAL from 'ical.js'
import { MAX_RECURRENCE_RULE, temporalValueToEpochMs } from '@shared/calendar/model'
import type { CalendarEventDto, TemporalValue } from '@shared/calendar/model'
import { addTimeProperty, diagnosticDetail, metaDates } from './ics-parser'
import { temporalValueFor } from './ics-time'
import type { IcalComponent, IcalTime, TimeContext } from './ics-types'
export const MAX_RECURRENCE_OCCURRENCES = 2000

export const MAX_RECURRENCE_ITERATIONS = 50_000

export const MAX_RECURRENCE_ITERATIONS_TOTAL = 50_000

export interface RecurrenceExpansion {
  occurrences: CalendarEventDto[]
  truncated: boolean
}

export function expansionContext(value: TemporalValue, fallbackTimeZone: string): TimeContext {
  if (value.type === 'date') return { mode: 'date' }
  if (value.type === 'datetime') return { mode: 'floating' }
  return { mode: 'zoned', zone: value.timeZone ?? fallbackTimeZone, useInstant: false }
}

/**
 * Expand a stored RRULE for one request range.
 *
 * The client renders non-month views from these rows; month keeps DayFlow's own expansion so a
 * series can still be edited there. Occurrence ids carry `::repeat-`, are never accepted by the API
 * as entity ids, and are skipped by the persistence queue.
 */
export function expandRecurringEvents(
  events: readonly CalendarEventDto[],
  fromMs: number,
  toMs: number,
  fallbackTimeZone: string,
): RecurrenceExpansion {
  const occurrences: CalendarEventDto[] = []
  let truncated = false
  let iterationsRemaining = MAX_RECURRENCE_ITERATIONS_TOTAL
  for (const event of events) {
    if (iterationsRemaining <= 0) {
      truncated = true
      break
    }
    const rule = (event.recurrenceRule
      ?? (typeof event.meta?.recurrenceRule === 'string' ? event.meta.recurrenceRule : null))
      ?.replace(/^RRULE:/i, '').trim()
    if (!rule) continue
    let vevent: IcalComponent
    let context: TimeContext
    let masterStartMs: number
    try {
      context = expansionContext(event.start, fallbackTimeZone)
      masterStartMs = temporalValueToEpochMs(event.start, fallbackTimeZone)
      if (rule.length > MAX_RECURRENCE_RULE) continue
      vevent = new ICAL.Component('vevent')
      addTimeProperty(vevent, 'dtstart', event.start)
      addTimeProperty(vevent, 'dtend', event.end)
      vevent.addPropertyWithValue('rrule', ICAL.Recur.fromString(rule))
      for (const exdate of metaDates(event.meta, 'exdates')) addTimeProperty(vevent, 'exdate', exdate)
      for (const rdate of metaDates(event.meta, 'rdates')) addTimeProperty(vevent, 'rdate', rdate)
    } catch (error) {
      console.warn('[inkstone] calendar recurrence expansion failed:', event.id, 'setup', diagnosticDetail(error))
      continue
    }
    let icalEvent: InstanceType<typeof ICAL.Event>
    try {
      icalEvent = new ICAL.Event(vevent)
    } catch (error) {
      console.warn('[inkstone] calendar recurrence expansion failed:', event.id, 'event', diagnosticDetail(error))
      continue
    }
    const iterator = icalEvent.iterator()
    const eventIterationLimit = Math.min(MAX_RECURRENCE_ITERATIONS, iterationsRemaining)
    let iterations = 0
    for (; iterations < eventIterationLimit; iterations += 1) {
      iterationsRemaining -= 1
      const next = iterator.next() as IcalTime | null
      if (!next) break
      let start: TemporalValue
      let end: TemporalValue
      let startMs: number
      let endMs: number
      try {
        const details = icalEvent.getOccurrenceDetails(next)
        start = temporalValueFor(details.startDate, context)
        end = temporalValueFor(details.endDate, context)
        startMs = temporalValueToEpochMs(start, fallbackTimeZone)
        endMs = temporalValueToEpochMs(end, fallbackTimeZone)
      } catch (error) {
        console.warn('[inkstone] calendar recurrence expansion failed:', event.id, 'occurrence', diagnosticDetail(error))
        continue
      }
      if (endMs > startMs ? endMs <= fromMs : startMs < fromMs) continue
      if (startMs > toMs) break
      if (startMs === masterStartMs) continue
      if (occurrences.length >= MAX_RECURRENCE_OCCURRENCES) {
        truncated = true
        break
      }
      const meta = { ...event.meta }
      delete meta.recurrenceRule
      delete meta.exdates
      delete meta.rdates
      occurrences.push({
        ...event,
        id: `${event.id}::repeat-${startMs}`,
        start,
        end,
        allDay: start.type === 'date',
        meta,
        recurrenceRule: null,
        externalId: null,
        rev: 0,
      })
    }
    if (iterations >= eventIterationLimit || iterationsRemaining <= 0) truncated = true
    if (truncated) break
  }
  return { occurrences, truncated }
}
