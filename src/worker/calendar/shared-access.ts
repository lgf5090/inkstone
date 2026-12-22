import type { Context } from 'hono'
import {
  isSharedCalendarId,
  parseSharedCalendarId,
  sharedCalendarId,
  type CalendarEventDto,
} from '@shared/calendar/model'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { CalendarStore, type CalendarEventWriteInput } from './store'
import { parseEntityId } from './validation'

type Ctx = Context<AppBindings>

export interface SharedWriterTarget {
  ownerId: string
  store: CalendarStore
  calendarIds: string[]
}

export interface SharedEventTarget {
  ownerId: string
  store: CalendarStore
  eventId: string
  event: CalendarEventDto
}

export function calendarPathId(c: Ctx): string {
  const value = c.req.param('id') ?? ''
  if (isSharedCalendarId(value)) {
    if (!parseSharedCalendarId(value)) throw ApiError.badRequest('id is not a valid id')
    return value
  }
  return parseEntityId(value, 'id')
}

export async function sharedWriterIds(c: Ctx, ids: readonly string[]): Promise<SharedWriterTarget> {
  const parsed = ids.map(id => parseSharedCalendarId(id))
  if (parsed.some(entry => entry === null)) {
    throw ApiError.badRequest('A shared write cannot mix shared and owned calendars')
  }
  const owners = new Set(parsed.map(entry => entry!.ownerId))
  if (owners.size !== 1) throw ApiError.badRequest('A shared write must name one owner')
  const ownerId = [...owners][0]!
  const raw = parsed.map(entry => entry!.calendarId)
  const writable = await new CalendarStore(c.env.DB, c.get('userId')).sharedWriterCalendarIds(ownerId, raw)
  if (raw.some(calendarId => !writable.has(calendarId))) {
    throw ApiError.forbidden('The shared calendar is read-only for this account')
  }
  return { ownerId, store: new CalendarStore(c.env.DB, ownerId), calendarIds: raw }
}

export async function sharedEventDtosFor(
  c: Ctx,
  ownerId: string,
  events: readonly CalendarEventDto[],
): Promise<CalendarEventDto[]> {
  const calendarIds = [...new Set(events.flatMap(event => event.calendarIds))]
  const visible = await new CalendarStore(c.env.DB, c.get('userId')).sharedVisibleCalendarIds(ownerId, calendarIds)
  return events.map(event => {
    const sharedIds = event.calendarIds
      .filter(calendarId => visible.has(calendarId))
      .map(calendarId => sharedCalendarId(ownerId, calendarId))
    return {
      ...event,
      id: sharedCalendarId(ownerId, event.id),
      calendarId: sharedIds[0] ?? '',
      calendarIds: sharedIds,
    }
  })
}

export async function sharedEventDto(
  c: Ctx,
  ownerId: string,
  event: CalendarEventDto,
): Promise<CalendarEventDto> {
  const [dto] = await sharedEventDtosFor(c, ownerId, [event])
  return dto!
}

export async function prepareSharedWrite(
  c: Ctx,
  body: Record<string, unknown>,
): Promise<{ body: Record<string, unknown>; target: SharedWriterTarget | null }> {
  const named = Array.isArray(body.calendarIds)
    ? body.calendarIds.filter((id): id is string => typeof id === 'string')
    : typeof body.calendarId === 'string' ? [body.calendarId] : []
  if (!named.some(isSharedCalendarId)) return { body, target: null }
  if (named.some(id => !isSharedCalendarId(id))) {
    throw ApiError.badRequest('A shared write cannot mix shared and owned calendars')
  }
  const target = await sharedWriterIds(c, named)
  const next = { ...body }
  if (Array.isArray(body.calendarIds)) next.calendarIds = target.calendarIds
  if (typeof body.calendarId === 'string') next.calendarId = target.calendarIds[0]
  return { body: next, target }
}

export async function sharedEventTarget(c: Ctx, id: string): Promise<SharedEventTarget | null> {
  if (!parseSharedCalendarId(id)) return null
  const visible = await new CalendarStore(c.env.DB, c.get('userId')).sharedEvent(id)
  if (!visible) return null
  const store = new CalendarStore(c.env.DB, visible.ownerId)
  const event = await store.getEvent(visible.eventId)
  if (!event) return null
  await sharedWriterIds(c, event.calendarIds.map(calendarId => sharedCalendarId(visible.ownerId, calendarId)))
  return { ownerId: visible.ownerId, store, eventId: event.id, event }
}

export async function canReadSharedExtras(
  c: Ctx,
  ownerId: string,
  eventId: string,
): Promise<boolean> {
  const raw = await new CalendarStore(c.env.DB, ownerId).getEvent(eventId)
  if (!raw || raw.calendarIds.length === 0) return false
  const writable = await new CalendarStore(c.env.DB, c.get('userId'))
    .sharedWriterCalendarIds(ownerId, raw.calendarIds)
  return raw.calendarIds.every(calendarId => writable.has(calendarId))
}

export async function assertSharedBatchUpsertWritable(
  c: Ctx,
  target: SharedWriterTarget,
  inputs: readonly CalendarEventWriteInput[],
): Promise<void> {
  for (const input of inputs) {
    if (input.id === undefined) continue
    const existing = await target.store.getEvent(input.id)
    if (!existing) continue
    await sharedWriterIds(c, existing.calendarIds.map(calendarId => sharedCalendarId(target.ownerId, calendarId)))
  }
}
