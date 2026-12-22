/** ICS time zone parsing, time properties and context helpers. */
import ICAL from 'ical.js'
import { Temporal } from 'temporal-polyfill'
import { toTemporalValue } from '@shared/calendar/model'
import type { TemporalValue } from '@shared/calendar/model'
import { IcsParseError, MAX_ICS_PROPERTY_CHARS, asString, normalizeIanaZone } from './ics-types'
import type { IcalComponent, IcalProperty, IcalTime, IcsWarningCode, TimeContext, WarningContext } from './ics-types'
export function pad(value: number): string {
  return String(value).padStart(2, '0')
}

export function formatDate(time: IcalTime): string {
  return `${String(time.year).padStart(4, '0')}-${pad(time.month)}-${pad(time.day)}`
}

export function formatDateTime(time: IcalTime): string {
  return `${formatDate(time)}T${pad(time.hour)}:${pad(time.minute)}:${pad(time.second)}`
}

export function temporalValueFor(time: IcalTime, context: TimeContext): TemporalValue {
  if (context.mode === 'date') {
    return { value: formatDate(time), type: 'date' }
  }
  if (context.mode === 'floating') {
    return { value: formatDateTime(time), type: 'datetime' }
  }
  if (context.useInstant) {
    const zoned = Temporal.Instant
      .fromEpochMilliseconds(time.toJSDate().getTime())
      .toZonedDateTimeISO(context.zone)
    return toTemporalValue(zoned)
  }
  return toTemporalValue(Temporal.ZonedDateTime.from({
    timeZone: context.zone,
    year: time.year,
    month: time.month,
    day: time.day,
    hour: time.hour,
    minute: time.minute,
    second: time.second,
  }))
}

export function addWarning(context: WarningContext, code: IcsWarningCode, message: string): void {
  context.warnings.push({
    line: Math.max(1, context.line),
    ...(context.uid ? { uid: context.uid } : {}),
    code,
    message,
  })
}

export function readTimeProperty(
  component: IcalComponent,
  name: string,
  context: WarningContext,
): { property: IcalProperty, time: IcalTime } | null {
  const property = component.getFirstProperty(name)
  if (!property) return null
  try {
    const value = property.getFirstValue()
    if (value instanceof ICAL.Time) return { property, time: value }
    addWarning(context, 'invalid_property', `${name.toUpperCase()} is not a date or date-time.`)
  } catch {
    addWarning(context, 'invalid_property', `${name.toUpperCase()} could not be read.`)
  }
  return null
}

export function readText(
  component: IcalComponent,
  name: string,
  context: WarningContext,
): string | undefined {
  const property = component.getFirstProperty(name)
  if (!property) return undefined
  try {
    const value = property.getFirstValue()
    if (typeof value !== 'string') return undefined
    if (value.length > MAX_ICS_PROPERTY_CHARS) {
      throw new IcsParseError('invalid_ics', `${name.toUpperCase()} exceeds the property size limit.`)
    }
    return value
  } catch (error) {
    if (error instanceof IcsParseError) throw error
    addWarning(context, 'invalid_property', `${name.toUpperCase()} could not be read.`)
    return undefined
  }
}

export function sourceFor(
  component: IcalComponent,
  fallback: IcalComponent | undefined,
  name: string,
): IcalComponent {
  return component.hasProperty(name) || !fallback ? component : fallback
}

export function resolveTimeContext(
  property: IcalProperty | null,
  time: IcalTime,
  defaultTimeZone: string,
  context: WarningContext,
): TimeContext {
  if (time.isDate) return { mode: 'date' }
  const tzid = property ? asString(property.getFirstParameter('tzid'))?.trim() ?? '' : ''
  if (tzid) {
    const zone = normalizeIanaZone(tzid)
    if (zone) return { mode: 'zoned', zone, useInstant: false }
    const embeddedZone = time.zone?.tzid ?? ''
    addWarning(
      context,
      'unknown_timezone',
      `The time zone "${tzid}" is not recognized; the event was converted to ${defaultTimeZone}.`,
    )
    return {
      mode: 'zoned',
      zone: defaultTimeZone,
      useInstant: embeddedZone !== '' && embeddedZone !== 'floating' && embeddedZone !== 'UTC',
    }
  }
  if (time.zone?.tzid === 'UTC') return { mode: 'zoned', zone: 'UTC', useInstant: false }
  return { mode: 'floating' }
}
