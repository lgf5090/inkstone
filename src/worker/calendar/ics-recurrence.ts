/** ICS recurring event expansion. */
import ICAL from 'ical.js'
import { Temporal } from 'temporal-polyfill'
import { MAX_EVENTS_PER_QUERY, MAX_RECURRENCE_RULE, temporalValueToEpochMs } from '@shared/calendar/model'
import type { CalendarEventDto, TemporalValue } from '@shared/calendar/model'
import { addTimeProperty, diagnosticDetail, metaDates } from './ics-parser'
import { temporalValueFor } from './ics-time'
import type { IcalComponent, IcalTime, TimeContext } from './ics-types'
export const MAX_RECURRENCE_OCCURRENCES = MAX_EVENTS_PER_QUERY

export const MAX_RECURRENCE_ITERATIONS = 5_000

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

function shiftedStartValue(
  start: TemporalValue,
  fromMs: number,
  durationMs: number,
  recur: ICAL.Recur,
  fallbackTimeZone: string,
): TemporalValue | null {
  const freq = String(recur.freq)
  if (recur.count !== null && recur.count !== undefined) return null
  if (freq !== 'DAILY' && freq !== 'WEEKLY' && freq !== 'MONTHLY' && freq !== 'YEARLY') return null
  const interval = Math.max(1, Math.trunc(Number(recur.interval) || 1))
  let baseDate: Temporal.PlainDate
  let zone: string | null = null
  if (start.type === 'date') {
    baseDate = Temporal.PlainDate.from(start.value)
  } else if (start.type === 'datetime') {
    baseDate = Temporal.PlainDateTime.from(start.value).toPlainDate()
  } else {
    baseDate = Temporal.ZonedDateTime.from(start.value).toPlainDate()
    zone = start.timeZone ?? fallbackTimeZone
  }
  const targetMs = fromMs - Math.max(0, durationMs)
  const targetDate = Temporal.Instant.fromEpochMilliseconds(targetMs)
    .toZonedDateTimeISO(zone ?? fallbackTimeZone).toPlainDate()
  const daysDiff = targetDate.since(baseDate).days
  if (daysDiff <= 0) return null
  let periods = 0
  if (freq === 'DAILY') {
    periods = Math.floor(daysDiff / interval)
  } else if (freq === 'WEEKLY') {
    periods = Math.floor(daysDiff / (7 * interval))
  } else if (freq === 'MONTHLY') {
    if (baseDate.day > 28) return null
    periods = Math.floor(((targetDate.year - baseDate.year) * 12 + (targetDate.month - baseDate.month)) / interval)
  } else {
    if (baseDate.month === 2 && baseDate.day === 29) return null
    periods = Math.floor((targetDate.year - baseDate.year) / interval)
  }
  if (periods <= 0) return null
  const build = (count: number): TemporalValue => {
    const date = freq === 'DAILY'
      ? baseDate.add({ days: count * interval })
      : freq === 'WEEKLY'
        ? baseDate.add({ days: count * 7 * interval })
        : freq === 'MONTHLY'
          ? baseDate.add({ months: count * interval })
          : baseDate.add({ years: count * interval })
    if (start.type === 'date') return { value: date.toString(), type: 'date' }
    if (start.type === 'datetime') {
      const base = Temporal.PlainDateTime.from(start.value)
      return { value: date.toPlainDateTime(base.toPlainTime()).toString({ smallestUnit: 'second' }), type: 'datetime' }
    }
    const base = Temporal.ZonedDateTime.from(start.value)
    const next = Temporal.ZonedDateTime.from({
      timeZone: base.timeZoneId,
      year: date.year,
      month: date.month,
      day: date.day,
      hour: base.hour,
      minute: base.minute,
      second: base.second,
      millisecond: base.millisecond,
    })
    return { value: next.toString({ smallestUnit: 'second' }), type: 'zoned', timeZone: next.timeZoneId }
  }
  let shifted = build(periods)
  while (periods > 0 && temporalValueToEpochMs(shifted, fallbackTimeZone) > targetMs) {
    periods -= 1
    if (periods > 0) shifted = build(periods)
  }
  return periods > 0 ? shifted : null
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
    let masterEndMs: number
    let recur: ICAL.Recur
    try {
      context = expansionContext(event.start, fallbackTimeZone)
      masterStartMs = temporalValueToEpochMs(event.start, fallbackTimeZone)
      masterEndMs = temporalValueToEpochMs(event.end, fallbackTimeZone)
      if (rule.length > MAX_RECURRENCE_RULE) continue
      recur = ICAL.Recur.fromString(rule)
      vevent = new ICAL.Component('vevent')
      addTimeProperty(vevent, 'dtstart', event.start)
      addTimeProperty(vevent, 'dtend', event.end)
      vevent.addPropertyWithValue('rrule', recur)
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
    let iterator: ReturnType<typeof icalEvent.iterator>
    try {
      const shifted = shiftedStartValue(
        event.start, fromMs, masterEndMs - masterStartMs, recur, fallbackTimeZone,
      )
      if (shifted) {
        const holder = new ICAL.Component('vevent')
        addTimeProperty(holder, 'dtstart', shifted)
        const startTime = holder.getFirstPropertyValue('dtstart')
        iterator = startTime instanceof ICAL.Time ? icalEvent.iterator(startTime) : icalEvent.iterator()
      } else {
        iterator = icalEvent.iterator()
      }
    } catch {
      iterator = icalEvent.iterator()
    }
    const eventIterationLimit = Math.min(MAX_RECURRENCE_ITERATIONS, iterationsRemaining)
    let iterations = 0
    let eventExhausted = false
    let outputFull = false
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
        outputFull = true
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
    if (iterations >= eventIterationLimit) {
      eventExhausted = true
      truncated = true
      console.warn('[inkstone] calendar recurrence expansion truncated:', event.id)
    }
    if (outputFull) break
    if (eventExhausted && iterationsRemaining <= 0) break
  }
  return { occurrences, truncated }
}
