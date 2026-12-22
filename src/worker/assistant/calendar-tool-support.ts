/** Calendar lookup, timeline and recurrence helpers shared by calendar tool definitions. */
import { Temporal } from 'temporal-polyfill'
import {
  CALENDAR_RANGE_MAX_MS,
  isSharedCalendarId,
  parseSharedCalendarId,
  temporalValueToEpochMs,
  type CalendarDto,
  type CalendarEventDto,
  type TemporalValue,
} from '@shared/calendar/model'
import { parseLocalTime, toLocalMinute } from '@shared/assistant-time'
import { expandRecurringEvents } from '../calendar/ics'
import { CalendarStore } from '../calendar/store'
import { ApiError } from '../lib/errors'
import { ToolError, type FieldSpec, type ToolContext } from './tool-contract'

export const DATE_TEXT = /^\d{4}-\d{2}-\d{2}$/
export const MINUTE_TEXT = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}$/
export const OCCURRENCE_MARK = '::repeat-'
export const DEFAULT_EVENT_MINUTES = 60
export const DEFAULT_RANGE_MS = 7 * 24 * 60 * 60 * 1000
export const MAX_LISTED_EVENTS = 200
export const MAX_SLOT_RESULTS = 20
export const MAX_DATE_RANGE_DAYS = 62

/** A local date or local minute, as the model writes it. */
export const localDateField = (description: string, optional = true): FieldSpec => ({
  type: 'string',
  description: `${description} Local to the reader: YYYY-MM-DD, or YYYY-MM-DDTHH:MM for a time.`,
  maxLength: 32,
  ...(optional ? { optional: true } : {}),
})

export const CALENDAR_ID_FIELD: FieldSpec = {
  type: 'string',
  description: 'Calendar id from calendar_list_calendars. Omit to use the default calendar.',
  maxLength: 64,
  optional: true,
}

export const CALENDAR_IDS_FIELD: FieldSpec = {
  type: 'array',
  description: 'Calendar ids to include or create the event in. Omit to use the default calendar.',
  items: 'string',
  maxItems: 20,
  optional: true,
}

export interface WriteTarget {
  store: CalendarStore
  calendarIds: string[]
  /** Set on a shared write: the synthetic ids the reader sees, mapped back to the owner's raw ids. */
  ownerId?: string
}

export interface FoundEvent {
  store: CalendarStore
  event: CalendarEventDto
  /** The id the model was given: an own id, a shared synthetic id, or an occurrence id. */
  visibleId: string
  /** The id the owning store's methods take. */
  rawId: string
  /** Set when `visibleId` names one occurrence of a series. */
  occurrenceStartMs?: number
}

export interface CalendarIndex {
  calendars: CalendarDto[]
  byId: Map<string, CalendarDto>
}

export function storeOf(ctx: ToolContext): CalendarStore {
  return new CalendarStore(ctx.env.DB, ctx.store.userId)
}

/** Store calls answer with `ApiError` for a refusal; the model reads a tool error, not an HTTP status. */
export async function ask<T>(work: () => Promise<T>): Promise<T> {
  try {
    return await work()
  } catch (error) {
    if (error instanceof ToolError) throw error
    if (error instanceof ApiError) throw new ToolError(error.message)
    throw error
  }
}

export function assertTimeZone(zone: string): string {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return zone
  } catch {
    throw new ToolError(`"${zone}" is not a known time zone.`)
  }
}

export async function zoneOf(ctx: ToolContext, requested?: unknown): Promise<string> {
  if (typeof requested === 'string' && requested.trim()) return assertTimeZone(requested.trim())
  const preferences = await ask(() => storeOf(ctx).preferences())
  return preferences.timeZone || assertTimeZone(ctx.timezone)
}

export async function calendarIndex(ctx: ToolContext): Promise<CalendarIndex> {
  const meta = await ask(() => storeOf(ctx).meta())
  const calendars = meta.calendars
  return { calendars, byId: new Map(calendars.map((calendar) => [calendar.id, calendar])) }
}

export function calendarNameFor(calendarId: string, index: CalendarIndex): string {
  const direct = index.byId.get(calendarId)
  if (direct) return direct.name
  const raw = parseSharedCalendarId(calendarId)?.calendarId
  if (raw) {
    for (const calendar of index.calendars) {
      if (isSharedCalendarId(calendar.id) && parseSharedCalendarId(calendar.id)?.calendarId === raw) {
        return calendar.name
      }
    }
  }
  return calendarId
}

export function fullDateText(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new ToolError(`"${field}" must be text.`)
  const text = value.trim()
  let day: string | null = null
  if (DATE_TEXT.test(text)) day = text
  else if (MINUTE_TEXT.test(text)) day = text.slice(0, 10)
  if (!day) throw new ToolError(`"${field}" must be YYYY-MM-DD or YYYY-MM-DDTHH:MM.`)
  try {
    Temporal.PlainDate.from(day)
  } catch {
    throw new ToolError(`"${field}" is not a real calendar date.`)
  }
  return day
}

export function minuteMs(value: string, zone: string): number {
  const parsed = parseLocalTime(value, zone)
  if (parsed === null) throw new ToolError(`Could not understand the time "${value.slice(0, 40)}".`)
  return parsed
}

export function dayStartMs(day: string, zone: string): number {
  return minuteMs(`${day}T00:00`, zone)
}

export function zonedValue(instantMs: number, zone: string): TemporalValue {
  const value = Temporal.Instant.fromEpochMilliseconds(instantMs).toZonedDateTimeISO(zone)
  return { type: 'zoned', value: value.toString({ smallestUnit: 'minute' }), timeZone: zone }
}

export function dateValue(day: string): TemporalValue {
  return { type: 'date', value: day }
}

export interface Timeline {
  start: TemporalValue
  end: TemporalValue
  allDay: boolean
  startMs: number
  endMs: number
}

/**
 * One start/end pair as the calendar stores it.
 *
 * A start with no time, and an end with no time, is an all-day event; `allDay` overrides that. A
 * timed start with no end keeps the caller's duration, or the hour an ordinary meeting takes.
 */
export function timelineFrom(
  startValue: unknown,
  endValue: unknown,
  durationMinutes: unknown,
  allDayFlag: unknown,
  zone: string,
): Timeline {
  if (typeof startValue !== 'string' || !startValue.trim()) throw new ToolError('"start" must be text.')
  const startText = startValue.trim()
  const endText = typeof endValue === 'string' && endValue.trim() ? endValue.trim() : null
  const startIsDate = DATE_TEXT.test(startText)
  const endIsDate = endText === null ? startIsDate : DATE_TEXT.test(endText)
  const allDay = allDayFlag === true || (allDayFlag !== false && startIsDate && endIsDate)
  const duration = durationMinutes === undefined ? null : Number(durationMinutes)
  if (duration !== null && (!Number.isFinite(duration) || duration < 1)) {
    throw new ToolError('"durationMinutes" must be a positive number.')
  }
  if (allDay) {
    const startDay = fullDateText(startText, 'start')
    let endDay: string | null = endText ? fullDateText(endText, 'end') : null
    let days = duration === null ? 1 : Math.max(1, Math.ceil(duration / 1440))
    if (endDay) {
      // The stored end is exclusive, so an end the reader names as the same day still means one day.
      const span = Temporal.PlainDate.from(startDay).until(Temporal.PlainDate.from(endDay)).days
      if (span > 0) days = span
    }
    endDay = Temporal.PlainDate.from(startDay).add({ days }).toString()
    return {
      start: dateValue(startDay),
      end: dateValue(endDay),
      allDay: true,
      startMs: dayStartMs(startDay, zone),
      endMs: dayStartMs(endDay, zone),
    }
  }
  const startMs = minuteMs(startIsDate ? `${startText}T09:00` : startText, zone)
  const resolvedEndMs = endText
    ? minuteMs(DATE_TEXT.test(endText) ? `${endText}T23:59` : endText, zone)
    : startMs + (duration === null ? DEFAULT_EVENT_MINUTES : duration) * 60_000
  if (resolvedEndMs < startMs) throw new ToolError('An event cannot end before it starts.')
  return {
    start: zonedValue(startMs, zone),
    end: zonedValue(resolvedEndMs, zone),
    allDay: false,
    startMs,
    endMs: resolvedEndMs,
  }
}

export function eventStartMs(event: CalendarEventDto, zone: string): number {
  return temporalValueToEpochMs(event.start, event.start.timeZone ?? zone)
}

export function eventEndMs(event: CalendarEventDto, zone: string): number {
  return temporalValueToEpochMs(event.end, event.end.timeZone ?? event.start.timeZone ?? zone)
}

export function locationOf(event: CalendarEventDto): string | null {
  const value = event.meta.location
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

export function recurrenceOf(event: CalendarEventDto): string | null {
  const rule = event.recurrenceRule
    ?? (typeof event.meta.recurrenceRule === 'string' ? event.meta.recurrenceRule : null)
  return rule ? rule.replace(/^RRULE:/i, '').trim() : null
}

export function occurrenceOf(id: string): { masterId: string; startMs: number } | null {
  const index = id.indexOf(OCCURRENCE_MARK)
  if (index < 0) return null
  const startMs = Number(id.slice(index + OCCURRENCE_MARK.length))
  if (!Number.isFinite(startMs)) return null
  return { masterId: id.slice(0, index), startMs }
}

export function seriesIdOf(id: string): string | null {
  return occurrenceOf(id)?.masterId ?? null
}

export function presentEvent(event: CalendarEventDto, visibleId: string, index: CalendarIndex, zone: string): Record<string, unknown> {
  const startMs = eventStartMs(event, zone)
  const endMs = eventEndMs(event, zone)
  const location = locationOf(event)
  const recurrence = recurrenceOf(event)
  return {
    id: visibleId,
    title: event.title,
    kind: event.kind,
    all_day: event.allDay,
    start: event.allDay ? event.start.value : toLocalMinute(startMs, zone),
    end: event.allDay ? event.end.value : toLocalMinute(endMs, zone),
    start_ms: startMs,
    end_ms: endMs,
    time_zone: zone,
    calendars: event.calendarIds.map((calendarId) => calendarNameFor(calendarId, index)),
    calendar_ids: [...event.calendarIds],
    ...(location ? { location } : {}),
    ...(recurrence ? { recurrence_rule: recurrence } : {}),
    ...(event.description ? { description: event.description.slice(0, 400) } : {}),
    ...(seriesIdOf(visibleId) ? { series_id: seriesIdOf(visibleId) } : {}),
  }
}

export function calendarIdsOf(args: Record<string, unknown>): string[] | undefined {
  const list = Array.isArray(args.calendarIds)
    ? args.calendarIds.filter((entry): entry is string => typeof entry === 'string').map((entry) => entry.trim()).filter(Boolean)
    : []
  const one = typeof args.calendarId === 'string' && args.calendarId.trim() ? [args.calendarId.trim()] : []
  const ids = [...new Set([...one, ...list])]
  return ids.length > 0 ? ids : undefined
}

/** The default calendar, creating the account's first one when it has none. */
export async function defaultCalendarIds(ctx: ToolContext): Promise<string[]> {
  const meta = await ask(() => storeOf(ctx).meta())
  const owned = meta.calendars.filter((calendar) => !isSharedCalendarId(calendar.id))
  const chosen = owned.find((calendar) => calendar.isDefault) ?? owned[0]
  if (!chosen) throw new ToolError('This account has no calendar yet. Open the calendar app once, then try again.')
  if (chosen.readOnly) throw new ToolError('The default calendar is read-only.')
  return [chosen.id]
}

export async function assertSharedWriter(ctx: ToolContext, ownerId: string, rawCalendarIds: readonly string[]): Promise<void> {
  const writable = await ask(() => storeOf(ctx).sharedWriterCalendarIds(ownerId, rawCalendarIds))
  if (rawCalendarIds.some((calendarId) => !writable.has(calendarId))) {
    throw new ToolError('The shared calendar is read-only for this account.')
  }
}

export async function createTarget(ctx: ToolContext, ids: string[] | undefined): Promise<WriteTarget> {
  if (!ids || ids.length === 0) return { store: storeOf(ctx), calendarIds: await defaultCalendarIds(ctx) }
  if (ids.some(isSharedCalendarId)) {
    if (ids.some((id) => !isSharedCalendarId(id))) {
      throw new ToolError('A shared write cannot mix shared and own calendars.')
    }
    const parsed = ids.map((id) => parseSharedCalendarId(id))
    const owners = new Set(parsed.map((entry) => entry!.ownerId))
    if (owners.size !== 1) throw new ToolError('A shared write must name one owner.')
    const ownerId = [...owners][0]!
    const raw = parsed.map((entry) => entry!.calendarId)
    await assertSharedWriter(ctx, ownerId, raw)
    return { store: new CalendarStore(ctx.env.DB, ownerId), calendarIds: raw, ownerId }
  }
  return { store: storeOf(ctx), calendarIds: ids }
}

export async function loadEvent(ctx: ToolContext, visibleId: string, needWrite: boolean): Promise<FoundEvent> {
  const own = storeOf(ctx)
  if (isSharedCalendarId(visibleId)) {
    const shared = await ask(() => own.sharedEvent(visibleId))
    if (!shared) throw new ToolError('That shared event is not visible to this account any more.')
    if (needWrite) await assertSharedWriter(ctx, shared.ownerId, shared.event.calendarIds)
    return {
      store: new CalendarStore(ctx.env.DB, shared.ownerId),
      event: shared.event,
      visibleId,
      rawId: shared.eventId,
    }
  }
  const event = await ask(() => own.getEvent(visibleId))
  if (!event) throw new ToolError('No event has that id. Call calendar_search or calendar_list_events for the ids.')
  return { store: own, event, visibleId, rawId: visibleId }
}

export function rangeFrom(args: Record<string, unknown>, zone: string, clock: number): { fromMs: number; toMs: number } {
  const now = clock
  const fromValue = args.from
  const toValue = args.to
  let fromMs = now
  let toMs = now + DEFAULT_RANGE_MS
  if (fromValue !== undefined) {
    const text = typeof fromValue === 'string' ? fromValue.trim() : ''
    fromMs = DATE_TEXT.test(text) ? dayStartMs(text, zone) : minuteMs(text, zone)
  }
  if (toValue !== undefined) {
    const text = typeof toValue === 'string' ? toValue.trim() : ''
    if (DATE_TEXT.test(text)) {
      toMs = dayStartMs(Temporal.PlainDate.from(fullDateText(text, 'to')).add({ days: 1 }).toString(), zone)
    } else {
      toMs = minuteMs(text, zone)
    }
  }
  if (toMs <= fromMs) throw new ToolError('"to" must be after "from".')
  if (toMs - fromMs > CALENDAR_RANGE_MAX_MS) toMs = fromMs + CALENDAR_RANGE_MAX_MS
  return { fromMs, toMs }
}

export async function findEvent(args: Record<string, unknown>, ctx: ToolContext, zone: string, needWrite: boolean): Promise<FoundEvent> {
  const id = typeof args.id === 'string' ? args.id.trim() : ''
  if (id) {
    const occurrence = occurrenceOf(id)
    if (occurrence) {
      const master = await loadEvent(ctx, occurrence.masterId, needWrite)
      if (!recurrenceOf(master.event)) throw new ToolError('That is not an occurrence of a repeating event.')
      return { ...master, visibleId: id, occurrenceStartMs: occurrence.startMs }
    }
    return loadEvent(ctx, id, needWrite)
  }
  const query = typeof args.query === 'string' ? args.query.trim() : ''
  if (!query) throw new ToolError('Name the event by "id" (preferred) or "query".')
  // A title search may mean something the reader did last month as easily as next Friday, so a query
  // looks wider than the default listing range rather than quietly hiding the older row.
  const now = Date.now()
  const fromMs = typeof args.from === 'string' && args.from.trim()
    ? (DATE_TEXT.test(args.from.trim()) ? dayStartMs(args.from.trim(), zone) : minuteMs(args.from.trim(), zone))
    : now - 90 * 24 * 60 * 60 * 1000
  const toMs = typeof args.to === 'string' && args.to.trim()
    ? (DATE_TEXT.test(args.to.trim())
      ? dayStartMs(Temporal.PlainDate.from(args.to.trim()).add({ days: 1 }).toString(), zone)
      : minuteMs(args.to.trim(), zone))
    : now + 365 * 24 * 60 * 60 * 1000
  const found = await ask(() => storeOf(ctx).searchEvents(query, 20, { fromMs, toMs }))
  const results = found.results
  if (results.length === 0) throw new ToolError(`No event matches "${query.slice(0, 60)}". Call calendar_search to look wider.`)
  if (results.length > 1) {
    const candidates = results.slice(0, 5)
      .map((hit) => `${hit.event.title} (${toLocalMinute(eventStartMs(hit.event, zone), zone)}) id=${hit.event.id}`)
      .join('; ')
    throw new ToolError(`More than one event matches "${query.slice(0, 60)}". Call again with one id: ${candidates}`)
  }
  const hit = results[0]!
  return { store: storeOf(ctx), event: hit.event, visibleId: hit.event.id, rawId: hit.event.id }
}

export function existingDurationMinutes(event: CalendarEventDto, zone: string): number {
  if (event.allDay) {
    const days = Temporal.PlainDate.from(event.start.value).until(Temporal.PlainDate.from(event.end.value)).days
    return Math.max(1, days) * 1440
  }
  const span = eventEndMs(event, zone) - eventStartMs(event, zone)
  return Math.max(1, Math.round(span / 60_000))
}

export function metaWithLocation(event: CalendarEventDto, location: unknown): Record<string, unknown> {
  const meta: Record<string, unknown> = { ...event.meta }
  if (location === undefined || location === null || location === '') delete meta.location
  else if (typeof location === 'string') meta.location = location.trim().slice(0, 300)
  return meta
}

/**
 * The recurrence rule as the calendar stores it: the body of an RRULE.
 *
 * The model is asked for the standard spelling rather than a weekend of keyword parsing here; a rule
 * the expander cannot read would otherwise be stored and silently never repeat.
 */
export function recurrenceRuleOf(value: unknown): string | null | undefined {
  if (value === undefined) return undefined
  if (value === null || value === '') return null
  if (typeof value !== 'string') throw new ToolError('"recurrenceRule" must be text such as FREQ=WEEKLY;BYDAY=MO.')
  const rule = value.trim().replace(/^RRULE:/i, '').toUpperCase()
  if (!/^[A-Z]+=[A-Z0-9,;:/+-]+(?:;[A-Z]+=[A-Z0-9,;:/+-]+)*$/.test(rule)) {
    throw new ToolError('"recurrenceRule" must be an RRULE such as FREQ=WEEKLY;BYDAY=MO,WE.')
  }
  if (rule.length > 1000) throw new ToolError('"recurrenceRule" is too long.')
  return rule
}

export async function collectEvents(
  ctx: ToolContext,
  fromMs: number,
  toMs: number,
  calendarIds?: readonly string[],
): Promise<{ rows: Array<{ event: CalendarEventDto; startMs: number; endMs: number }>; truncated: boolean; zone: string }> {
  const zone = await zoneOf(ctx)
  const found = await ask(() => storeOf(ctx).listEvents(fromMs, toMs, calendarIds))
  const expansion = expandRecurringEvents(found.events, fromMs, toMs, zone)
  const rows = [...found.events, ...expansion.occurrences]
    .filter((event) => !event.recurrenceCancelled)
    .map((event) => ({
      event,
      startMs: eventStartMs(event, zone),
      endMs: eventEndMs(event, zone),
    }))
    .filter((row) => row.startMs <= toMs && row.endMs >= fromMs)
    .sort((left, right) => left.startMs - right.startMs || left.event.id.localeCompare(right.event.id))
  return { rows, truncated: found.truncated || expansion.truncated, zone }
}

export function mergeBusy(blocks: ReadonlyArray<{ startMs: number; endMs: number }>): Array<{ startMs: number; endMs: number }> {
  const merged: Array<{ startMs: number; endMs: number }> = []
  for (const block of blocks.toSorted((left, right) => left.startMs - right.startMs)) {
    const last = merged[merged.length - 1]
    if (last && block.startMs <= last.endMs) last.endMs = Math.max(last.endMs, block.endMs)
    else merged.push({ ...block })
  }
  return merged
}

export async function busyBlocks(
  ctx: ToolContext,
  fromMs: number,
  toMs: number,
  calendarIds?: readonly string[],
): Promise<{ blocks: Array<{ startMs: number; endMs: number }>; zone: string }> {
  const collected = await collectEvents(ctx, fromMs, toMs, calendarIds)
  const blocks = collected.rows
    .filter((row) => row.event.kind !== 'task')
    .map((row) => ({
      startMs: Math.max(row.startMs, fromMs),
      endMs: Math.min(row.endMs, toMs),
    }))
    .filter((block) => block.endMs > block.startMs)
  return { blocks: mergeBusy(blocks), zone: collected.zone }
}
