/** ICS event mapping and series import. */
import ICAL from 'ical.js'
import { MAX_EVENT_META_BYTES } from '@shared/calendar/model'
import type { CalendarEventInput, TemporalValue } from '@shared/calendar/model'
import { addWarning, readText, readTimeProperty, resolveTimeContext, sourceFor, temporalValueFor } from './ics-time'
import { isCancelled, readAttendees, readCategories, readDatesProperty, readOrganizer, readRecurrenceRule, safeHttpUrl } from './ics-fields'
import { IcsParseError } from './ics-types'
import type { IcalComponent, IcalTime, IcsWarning, TimeContext, WarningContext } from './ics-types'


export interface MapEventOptions {
  component: IcalComponent
  fallback?: IcalComponent
  uid: string
  uidLine: number
  startTime: IcalTime
  endTime: IcalTime | null
  timeContext: TimeContext
  recurrenceId?: IcalTime
  recurrenceIdContext?: TimeContext
  keepRecurrenceRule: boolean
  flattened: boolean
  warnings: IcsWarning[]
}

export function mapEvent(options: MapEventOptions): CalendarEventInput {
  const warningContext: WarningContext = {
    warnings: options.warnings,
    uid: options.uid,
    line: options.uidLine,
  }
  const { component, fallback } = options
  const summary = readText(sourceFor(component, fallback, 'summary'), 'summary', warningContext)?.trim()
  const title = summary ? summary : '(Untitled)'
  const description = readText(
    sourceFor(component, fallback, 'description'),
    'description',
    warningContext,
  ) ?? ''
  const location = readText(
    sourceFor(component, fallback, 'location'),
    'location',
    warningContext,
  )?.trim()
  const categories = readCategories(component, fallback, warningContext)
  const url = readText(sourceFor(component, fallback, 'url'), 'url', warningContext)
  const conferenceUrl = readText(
    sourceFor(component, fallback, 'x-google-conference'),
    'x-google-conference',
    warningContext,
  )
  const joinUrl = safeHttpUrl(conferenceUrl, true) ?? safeHttpUrl(url, true)
  const httpUrl = safeHttpUrl(url, false)

  const start = temporalValueFor(options.startTime, options.timeContext)
  const endTime = options.endTime && options.endTime.compare(options.startTime) >= 0
    ? options.endTime
    : options.startTime
  const end = temporalValueFor(endTime, options.timeContext)
  const allDay = options.timeContext.mode === 'date'

  let recurrenceRule: string | null = null
  if (options.keepRecurrenceRule) {
    recurrenceRule = readRecurrenceRule(component, warningContext)
  }

  const meta: Record<string, unknown> = options.uid ? { originalUid: options.uid } : {}
  if (location) meta.location = location
  if (categories.length > 0) meta.categories = categories
  if (httpUrl) meta.url = httpUrl
  if (recurrenceRule) meta.recurrenceRule = recurrenceRule
  const attendees = readAttendees(component, fallback, warningContext)
  if (attendees.length > 0) meta.attendees = attendees
  const organizerEmail = readOrganizer(component, fallback, warningContext)
  if (organizerEmail) meta.organizerEmail = organizerEmail
  if (options.recurrenceId) {
    meta.recurrenceId = temporalValueFor(
      options.recurrenceId,
      options.recurrenceIdContext ?? options.timeContext,
    )
  }
  if (!options.flattened) {
    const exdates = readDatesProperty(component, 'exdate', warningContext)
    const rdates = readDatesProperty(component, 'rdate', warningContext)
    if (exdates.length > 0) meta.exdates = exdates
    if (rdates.length > 0) meta.rdates = rdates
  }
  if (JSON.stringify(meta).length > MAX_EVENT_META_BYTES) {
    throw new IcsParseError('invalid_ics', 'Event metadata exceeds the size limit.')
  }

  return {
    title,
    description,
    kind: 'event',
    task: null,
    conference: joinUrl ? { joinUrl } : null,
    start,
    end,
    allDay,
    meta,
    recurrenceRule,
  }
}

export function mapSingleEvent(
  component: IcalComponent,
  uid: string | null,
  uidLine: number,
  defaultTimeZone: string,
  warnings: IcsWarning[],
): CalendarEventInput | null {
  const warningContext: WarningContext = { warnings, ...(uid ? { uid } : {}), line: uidLine }
  if (isCancelled(component, warningContext)) {
    addWarning(warningContext, 'cancelled_event', 'The cancelled event was skipped.')
    return null
  }
  const start = readTimeProperty(component, 'dtstart', warningContext)
  if (!start) {
    addWarning(warningContext, 'invalid_event', 'The event has no usable DTSTART and was skipped.')
    return null
  }
  let icalEvent: InstanceType<typeof ICAL.Event>
  try {
    icalEvent = new ICAL.Event(component)
  } catch {
    addWarning(warningContext, 'invalid_event', 'The event could not be read and was skipped.')
    return null
  }
  const endTime = icalEvent.endDate ?? start.time
  const recurrenceId = readTimeProperty(component, 'recurrence-id', warningContext)
  return mapEvent({
    component,
    uid: uid ?? '',
    uidLine,
    startTime: start.time,
    endTime,
    timeContext: resolveTimeContext(start.property, start.time, defaultTimeZone, warningContext),
    ...(recurrenceId ? { recurrenceId: recurrenceId.time } : {}),
    keepRecurrenceRule: !recurrenceId,
    flattened: false,
    warnings,
  })
}

export interface EventGroup {
  uid: string | null
  line: number
  master: IcalComponent | null
  exceptions: IcalComponent[]
  duplicateMasters: IcalComponent[]
}

export function importSeries(
  group: EventGroup,
  defaultTimeZone: string,
  limit: number,
  events: CalendarEventInput[],
  warnings: IcsWarning[],
): void {
  const warningContext: WarningContext = { warnings, ...(group.uid ? { uid: group.uid } : {}), line: group.line }
  const master = group.master ? mapSingleEvent(group.master, group.uid, group.line, defaultTimeZone, warnings) : null
  const exceptions = group.exceptions
    .map(exception => mapSingleEvent(exception, group.uid, group.line, defaultTimeZone, warnings))
    .filter((event): event is CalendarEventInput => Boolean(event))
  if (master) {
    const exdates = Array.isArray(master.meta?.exdates) ? [...master.meta.exdates] : []
    for (const exception of exceptions) {
      const recurrenceId = exception.meta?.recurrenceId
      if (!recurrenceId || typeof recurrenceId !== 'object' || Array.isArray(recurrenceId)) continue
      const value = (recurrenceId as TemporalValue).value
      if (!exdates.some(entry => entry && typeof entry === 'object' && (entry as TemporalValue).value === value)) {
        exdates.push(recurrenceId)
      }
    }
    if (exdates.length > 0) master.meta = { ...master.meta, exdates }
    if (events.length >= limit) throw new IcsParseError('too_many_events', `The calendar has more than ${limit} events.`)
    events.push(master)
  }
  for (const event of exceptions) {
    if (events.length >= limit) throw new IcsParseError('too_many_events', `The calendar has more than ${limit} events.`)
    events.push(event)
  }
  addWarning(warningContext, 'flattened', 'The recurring series and its exceptions were preserved without flattening.')
}
