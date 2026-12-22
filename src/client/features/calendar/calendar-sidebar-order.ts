import type { CalendarType } from '@dayflow/react'
import { parseSharedCalendarId } from '@shared/calendar/model'

function isOwnedId(id: string): boolean {
  return parseSharedCalendarId(id) === null
}

function isOwned(calendar: CalendarType): boolean {
  return isOwnedId(calendar.id)
}

export function moveCalendarIndexes(
  calendars: readonly CalendarType[],
  groupOf: (calendar: CalendarType) => string | null,
  calendarId: string,
  delta: -1 | 1,
): [number, number] | null {
  if (!isOwnedId(calendarId)) return null
  const calendar = calendars.find(item => item.id === calendarId)
  if (!calendar) return null
  const family = calendars.filter(item => isOwned(item) && groupOf(item) === groupOf(calendar))
  const local = family.findIndex(item => item.id === calendarId)
  const neighbour = family[local + delta]
  if (local < 0 || !neighbour) return null
  const from = calendars.findIndex(item => item.id === calendarId)
  const to = calendars.findIndex(item => item.id === neighbour.id)
  return from < 0 || to < 0 ? null : [from, to]
}

export function dropCalendarIndexes(
  calendars: readonly CalendarType[],
  groupOf: (calendar: CalendarType) => string | null,
  sourceId: string,
  targetId: string,
): [number, number] | null {
  if (!sourceId || sourceId === targetId || !isOwnedId(sourceId) || !isOwnedId(targetId)) return null
  const source = calendars.find(item => item.id === sourceId)
  const target = calendars.find(item => item.id === targetId)
  if (!source || !target || groupOf(source) !== groupOf(target)) return null
  const from = calendars.findIndex(item => item.id === sourceId)
  const to = calendars.findIndex(item => item.id === targetId)
  return from < 0 || to < 0 ? null : [from, to]
}