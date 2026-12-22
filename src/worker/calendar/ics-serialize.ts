/** ICS time zone and calendar serialization. */
import ICAL from 'ical.js'
import { Temporal } from 'temporal-polyfill'
import { MAX_CALENDAR_NAME, MAX_RECURRENCE_RULE, isCalendarAttendeeStatus } from '@shared/calendar/model'
import { mailAddress, safeHttpUrl } from './ics-fields'
import { addTimeProperty, attendeeName, attendeesFor, compareText, metaDates, metaOf, sortKey, temporalValueFrom, uidFor } from './ics-parser'
import { IcsParseError, MAX_CATEGORIES, MAX_ICS_CATEGORY_CHARS, MAX_ZONE_CACHE_ENTRIES, VTIMEZONE_TRANSITION_PRECISION_MS } from './ics-types'
import type { IcalComponent, IcsSerializableEvent, IcsSerializeInput } from './ics-types'
export const VTIMEZONE_START_MS = Date.parse('1970-01-01T00:00:00Z')

export const VTIMEZONE_END_MS = Date.parse('2101-01-01T00:00:00Z')

export const VTIMEZONE_STEP_MS = 7 * 24 * 60 * 60 * 1000

export const vtimezoneCache = new Map<string, string>()

export function offsetMinutes(zone: string, at: number): number {
  const offset = Temporal.Instant.fromEpochMilliseconds(at).toZonedDateTimeISO(zone).offset
  const match = /^([+-])(\d{2}):(\d{2})$/.exec(offset)
  if (!match) throw new Error(`Unsupported timezone offset: ${offset}`)
  return (match[1] === '-' ? -1 : 1) * (Number(match[2]) * 60 + Number(match[3]))
}

export function offsetProperty(component: IcalComponent, name: string, minutes: number): void {
  const sign = minutes < 0 ? '-' : '+'
  const absolute = Math.abs(minutes)
  const value = `${sign}${String(Math.floor(absolute / 60)).padStart(2, '0')}:${String(absolute % 60).padStart(2, '0')}`
  const property = new ICAL.Property(name)
  property.setValue(ICAL.UtcOffset.fromString(value))
  component.addProperty(property)
}

export function addObservance(
  component: IcalComponent,
  kind: 'standard' | 'daylight',
  localStart: Temporal.PlainDateTime,
  fromMinutes: number,
  toMinutes: number,
): void {
  const observance = new ICAL.Component(kind)
  observance.updatePropertyWithValue('dtstart', ICAL.Time.fromDateTimeString(localStart.toString({ smallestUnit: 'second' })))
  offsetProperty(observance, 'tzoffsetfrom', fromMinutes)
  offsetProperty(observance, 'tzoffsetto', toMinutes)
  component.addSubcomponent(observance)
}

export function vtimezoneFor(zone: string): string {
  const cached = vtimezoneCache.get(zone)
  if (cached) return cached
  const component = new ICAL.Component('vtimezone')
  component.updatePropertyWithValue('tzid', zone)
  component.updatePropertyWithValue('x-lic-location', zone)
  let previousAt = VTIMEZONE_START_MS
  let previousOffset = offsetMinutes(zone, previousAt)
  const initialLocal = Temporal.Instant.fromEpochMilliseconds(previousAt)
    .toZonedDateTimeISO('UTC').toPlainDateTime().add({ minutes: previousOffset })
  addObservance(component, 'standard', initialLocal, previousOffset, previousOffset)
  for (let at = previousAt + VTIMEZONE_STEP_MS; at <= VTIMEZONE_END_MS; at += VTIMEZONE_STEP_MS) {
    const currentOffset = offsetMinutes(zone, at)
    if (currentOffset === previousOffset) continue
    let low = previousAt
    let high = at
    while (high - low > VTIMEZONE_TRANSITION_PRECISION_MS) {
      const middle = low + Math.max(
        VTIMEZONE_TRANSITION_PRECISION_MS,
        Math.floor((high - low) / (VTIMEZONE_TRANSITION_PRECISION_MS * 2)) * VTIMEZONE_TRANSITION_PRECISION_MS,
      )
      if (offsetMinutes(zone, middle) === previousOffset) low = middle
      else high = middle
    }
    const transition = high
    const nextOffset = offsetMinutes(zone, transition)
    const localStart = Temporal.Instant.fromEpochMilliseconds(transition)
      .toZonedDateTimeISO('UTC').toPlainDateTime().add({ minutes: previousOffset })
    addObservance(component, nextOffset > previousOffset ? 'daylight' : 'standard', localStart, previousOffset, nextOffset)
    previousAt = transition
    previousOffset = nextOffset
  }
  const text = ICAL.stringify(component.jCal)
  vtimezoneCache.set(zone, text)
  if (vtimezoneCache.size > MAX_ZONE_CACHE_ENTRIES) vtimezoneCache.clear()
  return text
}

export const ICS_FOOTER = 'END:VCALENDAR\r\n'

/**
 * The document as separate text blocks: one header, one block per event, one footer.
 *
 * The export route measures and ships these blocks, so a heavy calendar is never held as one ICAL
 * tree and one string at the same time; that pair is what used to exhaust the isolate.
 */
export function* icsCalendarChunks(input: IcsSerializeInput): Generator<string> {
  const calendar = new ICAL.Component(['vcalendar', [], []])
  calendar.updatePropertyWithValue('version', '2.0')
  calendar.updatePropertyWithValue('prodid', '-//Inkstone//Calendar//EN')
  calendar.updatePropertyWithValue('calscale', 'GREGORIAN')
  const name = input.name.trim().slice(0, MAX_CALENDAR_NAME)
  if (name) calendar.updatePropertyWithValue('x-wr-calname', name)

  const ordered = input.events
    .map((event, index) => ({
      event,
      index,
      key: sortKey(event, input.timeZone, index),
      uid: uidFor(event, index),
    }))
    .sort((left, right) => left.key - right.key
      || compareText(left.uid, right.uid)
      || compareText(left.event.title, right.event.title)
      || left.index - right.index)

  const header = ICAL.stringify(calendar.jCal)
  yield header.slice(0, header.length - ICS_FOOTER.length)
  const timeZones = new Set<string>()
  for (const event of input.events) {
    if (event.start.type === 'zoned' && event.start.timeZone) timeZones.add(event.start.timeZone)
    if (event.end.type === 'zoned' && event.end.timeZone) timeZones.add(event.end.timeZone)
  }
  for (const zone of timeZones) {
    if (zone !== 'UTC') yield vtimezoneFor(zone)
  }

  for (const { event, uid } of ordered) {
    yield ICAL.stringify(veventFor(event, uid, input.organizerEmail).jCal)
  }

  yield ICS_FOOTER
}

export function serializeIcsCalendar(input: IcsSerializeInput): string {
  let text = ''
  for (const chunk of icsCalendarChunks(input)) text += chunk
  return text
}

/**
 * The encoded blocks, or `null` once they grow past `maxBytes`.
 *
 * The size question is answered while the blocks are made, so an oversized calendar costs one
 * budget of work instead of building the whole file and only then noticing it does not fit. The
 * blocks go straight into the response stream, so the document never becomes one concatenated string.
 */
export function encodeIcsChunks(input: IcsSerializeInput, maxBytes: number): Uint8Array[] | null {
  const encoder = new TextEncoder()
  const parts: Uint8Array[] = []
  let bytes = 0
  for (const chunk of icsCalendarChunks(input)) {
    const encoded = encoder.encode(chunk)
    bytes += encoded.byteLength
    if (bytes > maxBytes) return null
    parts.push(encoded)
  }
  return parts
}

export function veventFor(event: IcsSerializableEvent, uid: string, organizerEmail?: string): IcalComponent {
  const meta = metaOf(event)
  const vevent = new ICAL.Component('vevent')
  vevent.updatePropertyWithValue('uid', uid)
  vevent.updatePropertyWithValue('dtstamp', ICAL.Time.fromJSDate(new Date(), true))
  addTimeProperty(vevent, 'dtstart', event.start)
  addTimeProperty(vevent, 'dtend', event.end)
  const recurrenceId = temporalValueFrom(meta.recurrenceId)
  if (recurrenceId) addTimeProperty(vevent, 'recurrence-id', recurrenceId)

  const rule = (event.recurrenceRule
    ?? (typeof meta.recurrenceRule === 'string' ? meta.recurrenceRule : null))
    ?.replace(/^RRULE:/i, '').trim()
  if (rule) {
    if (rule.length > MAX_RECURRENCE_RULE) {
      throw new IcsParseError('invalid_ics', 'The recurrence rule exceeds the size limit.')
    }
    vevent.addPropertyWithValue('rrule', ICAL.Recur.fromString(rule))
  }
  for (const exdate of metaDates(meta, 'exdates')) addTimeProperty(vevent, 'exdate', exdate)
  for (const rdate of metaDates(meta, 'rdates')) addTimeProperty(vevent, 'rdate', rdate)

  vevent.updatePropertyWithValue('summary', event.title || '(Untitled)')
  if (event.description) vevent.updatePropertyWithValue('description', event.description)
  const location = meta.location
  if (typeof location === 'string' && location) {
    vevent.updatePropertyWithValue('location', location)
  }
  const categories = meta.categories
  if (Array.isArray(categories)) {
    let added = 0
    for (const category of categories) {
      if (typeof category !== 'string' || !category.trim()) continue
      vevent.addPropertyWithValue('categories', category.trim().slice(0, MAX_ICS_CATEGORY_CHARS))
      added += 1
      if (added >= MAX_CATEGORIES) break
    }
  }

  const joinUrl = safeHttpUrl(event.conference?.joinUrl, true)
    ?? safeHttpUrl(meta.url, true)
  const pageUrl = safeHttpUrl(meta.url, false)
  const url = joinUrl ?? pageUrl
  if (url) vevent.updatePropertyWithValue('url', url)

  const organizer = mailAddress(organizerEmail ?? (typeof meta.organizerEmail === 'string' ? meta.organizerEmail : null))
  if (organizer) {
    const property = new ICAL.Property('organizer')
    property.setValue(`mailto:${organizer}`)
    vevent.addProperty(property)
  }

  for (const candidate of attendeesFor(event)) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) continue
    const guest = candidate as Record<string, unknown>
    const email = mailAddress(guest.email)
    if (!email) continue
    const property = new ICAL.Property('attendee')
    property.setValue(`mailto:${email}`)
    const name = attendeeName(guest.name)
    if (name) property.setParameter('cn', name)
    property.setParameter('partstat', isCalendarAttendeeStatus(guest.status)
      ? guest.status.toUpperCase()
      : 'NEEDS-ACTION')
    vevent.addProperty(property)
  }

  return vevent
}
