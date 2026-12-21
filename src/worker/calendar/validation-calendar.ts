import {
  CALENDAR_EVENT_TRIGGERS,
  CALENDAR_REMINDER_MINUTES,
  CALENDAR_SYSTEMS,
  CALENDAR_VIEWS,
  CALENDAR_YEAR_VIEW_MODES,
  defaultCalendarPreferences,
  normalizeCalendarPreferences,
  TIME_FORMATS,
  type CalendarEventTrigger,
  type CalendarPreferences,
  type CalendarSystem,
  type CalendarViewName,
  MAX_CALENDAR_NAME,
  MAX_GROUP_NAME,
} from '@shared/calendar/model'
import { ApiError } from '../lib/errors'
import type { CalendarGroupWriteInput, CalendarPatchInput, CalendarWriteInput } from './store'
import {
  assertTimeZone,
  booleanValue,
  CONTROL_CHARS,
  integerValue,
  parseEntityId,
  parseIconName,
  parseSource,
  requireRecord,
} from './validation-core'

function parseWorkingHours(value: unknown): CalendarPreferences['workingHours'] {
  const record = requireRecord(value, 'workingHours')
  const known = new Set(['enabled', 'startHour', 'endHour'])
  for (const key of Object.keys(record)) {
    if (!known.has(key)) throw ApiError.badRequest(`Unknown workingHours field: ${key}`)
  }
  const enabled = booleanValue(record.enabled ?? false, 'workingHours.enabled')
  const startHour = integerValue(record.startHour ?? 9, 'workingHours.startHour', 0, 22)
  const endHour = integerValue(record.endHour ?? 18, 'workingHours.endHour', 1, 24)
  if (endHour <= startHour) throw ApiError.badRequest('workingHours.endHour must come after startHour')
  return { enabled, startHour, endHour }
}

const HEX_COLOR = /^#(?:[0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i
export function calendarColor(value: unknown, field: string): string {
  if (typeof value !== 'string' || !HEX_COLOR.test(value)) {
    throw ApiError.badRequest(`${field} must be a hex colour`)
  }
  return value
}

export function parseCalendarInput(value: unknown): CalendarWriteInput {
  const record = requireRecord(value, 'calendar')
  if (typeof record.name !== 'string') throw ApiError.badRequest('name must be text')
  const name = record.name.trim()
  if (!name) throw ApiError.badRequest('name is required')
  if (name.length > MAX_CALENDAR_NAME) {
    throw ApiError.badRequest(`name is longer than ${MAX_CALENDAR_NAME} characters`)
  }
  if (CONTROL_CHARS.test(name)) throw ApiError.badRequest('name must not contain control characters')
  const input: CalendarWriteInput = { name }
  if (record.id !== undefined && record.id !== null) input.id = parseEntityId(record.id, 'Calendar id')
  if (record.color !== undefined) input.color = calendarColor(record.color, 'color')
  if (record.darkColor !== undefined) input.darkColor = calendarColor(record.darkColor, 'darkColor')
  if (record.icon !== undefined) input.icon = parseIconName(record.icon)
  if (record.groupId !== undefined) {
    input.groupId = record.groupId === null ? null : parseEntityId(record.groupId, 'groupId')
  }
  if (record.isDefault !== undefined) input.isDefault = booleanValue(record.isDefault, 'isDefault')
  if (record.isVisible !== undefined) input.isVisible = booleanValue(record.isVisible, 'isVisible')
  if (record.readOnly !== undefined) input.readOnly = booleanValue(record.readOnly, 'readOnly')
  if (record.source !== undefined) input.source = parseSource(record.source)
  return input
}

export function parseCalendarPatch(value: unknown): CalendarPatchInput {
  const record = requireRecord(value, 'calendar patch')
  const patch: CalendarPatchInput = {
    rev: integerValue(record.rev, 'rev', 1, Number.MAX_SAFE_INTEGER),
  }
  let touched = false
  if (record.name !== undefined) {
    const input = parseCalendarInput({ name: record.name })
    patch.name = input.name
    touched = true
  }
  if (record.color !== undefined) {
    patch.color = calendarColor(record.color, 'color')
    touched = true
  }
  if (record.darkColor !== undefined) {
    patch.darkColor = calendarColor(record.darkColor, 'darkColor')
    touched = true
  }
  if (record.icon !== undefined) {
    patch.icon = parseIconName(record.icon)
    touched = true
  }
  if (record.groupId !== undefined) {
    patch.groupId = record.groupId === null ? null : parseEntityId(record.groupId, 'groupId')
    touched = true
  }
  if (record.isDefault !== undefined) {
    patch.isDefault = booleanValue(record.isDefault, 'isDefault')
    touched = true
  }
  if (record.isVisible !== undefined) {
    patch.isVisible = booleanValue(record.isVisible, 'isVisible')
    touched = true
  }
  if (record.readOnly !== undefined) {
    patch.readOnly = booleanValue(record.readOnly, 'readOnly')
    touched = true
  }
  if (!touched) throw ApiError.badRequest('The patch does not change anything')
  return patch
}

export function parseGroupInput(value: unknown): CalendarGroupWriteInput {
  const record = requireRecord(value, 'group')
  if (typeof record.name !== 'string') throw ApiError.badRequest('name must be text')
  const name = record.name.trim()
  if (!name) throw ApiError.badRequest('name is required')
  if (name.length > MAX_GROUP_NAME) {
    throw ApiError.badRequest(`name is longer than ${MAX_GROUP_NAME} characters`)
  }
  if (CONTROL_CHARS.test(name)) throw ApiError.badRequest('name must not contain control characters')
  const input: CalendarGroupWriteInput = { name }
  if (record.id !== undefined && record.id !== null) input.id = parseEntityId(record.id, 'Group id')
  return input
}

export function parseGroupPatch(value: unknown): { name: string } {
  const record = requireRecord(value, 'group patch')
  if (typeof record.name !== 'string') throw ApiError.badRequest('name must be text')
  const name = record.name.trim()
  if (!name) throw ApiError.badRequest('name is required')
  if (name.length > MAX_GROUP_NAME) {
    throw ApiError.badRequest(`name is longer than ${MAX_GROUP_NAME} characters`)
  }
  if (CONTROL_CHARS.test(name)) throw ApiError.badRequest('name must not contain control characters')
  return { name }
}

/**
 * The full preference shape, with every supplied value checked and every omitted value taken from the
 * defaults. Unknown keys are refused rather than silently dropped: a client that sends a setting this
 * server does not know is a version mismatch worth reporting, not a no-op.
 */

export function parsePreferences(value: unknown): CalendarPreferences {
  const record = requireRecord(value, 'preferences')
  const defaults = defaultCalendarPreferences()
  const known = new Set(Object.keys(defaults))
  for (const key of Object.keys(record)) {
    if (!known.has(key)) throw ApiError.badRequest(`Unknown preference: ${key}`)
  }
  const result: CalendarPreferences = { ...defaults }
  if (record.defaultView !== undefined) {
    if (!(CALENDAR_VIEWS as readonly unknown[]).includes(record.defaultView)) {
      throw ApiError.badRequest('defaultView is not a known view')
    }
    result.defaultView = record.defaultView as CalendarViewName
  }
  if (record.weekStart !== undefined) result.weekStart = integerValue(record.weekStart, 'weekStart', 0, 6)
  if (record.showWeekNumbers !== undefined) result.showWeekNumbers = booleanValue(record.showWeekNumbers, 'showWeekNumbers')
  if (record.showHalfHourLines !== undefined) {
    result.showHalfHourLines = booleanValue(record.showHalfHourLines, 'showHalfHourLines')
  }
  if (record.enableTasks !== undefined) result.enableTasks = booleanValue(record.enableTasks, 'enableTasks')
  if (record.monthScroll !== undefined) result.monthScroll = booleanValue(record.monthScroll, 'monthScroll')
  if (record.snapToMonth !== undefined) result.snapToMonth = booleanValue(record.snapToMonth, 'snapToMonth')
  if (record.eventDetailDialog !== undefined) {
    result.eventDetailDialog = booleanValue(record.eventDetailDialog, 'eventDetailDialog')
  }
  if (record.showMiniCalendar !== undefined) {
    result.showMiniCalendar = booleanValue(record.showMiniCalendar, 'showMiniCalendar')
  }
  if (record.showEventDots !== undefined) result.showEventDots = booleanValue(record.showEventDots, 'showEventDots')
  if (record.eventReminderMinutes !== undefined) {
    if (!(CALENDAR_REMINDER_MINUTES as readonly unknown[]).includes(record.eventReminderMinutes)) {
      throw ApiError.badRequest('eventReminderMinutes is not a supported reminder')
    }
    result.eventReminderMinutes = record.eventReminderMinutes as number
  }
  if (record.workingHours !== undefined) {
    result.workingHours = parseWorkingHours(record.workingHours)
  }
  if (record.timeFormat !== undefined) {
    if (!(TIME_FORMATS as readonly unknown[]).includes(record.timeFormat)) {
      throw ApiError.badRequest('timeFormat must be 12h or 24h')
    }
    result.timeFormat = record.timeFormat as CalendarPreferences['timeFormat']
  }
  if (record.timeZone !== undefined) {
    if (typeof record.timeZone !== 'string' || !record.timeZone) {
      throw ApiError.badRequest('timeZone must be text')
    }
    assertTimeZone(record.timeZone, 'timeZone')
    result.timeZone = record.timeZone
  }
  if (record.secondaryTimeZone !== undefined) {
    if (record.secondaryTimeZone === null || record.secondaryTimeZone === '') {
      result.secondaryTimeZone = null
    } else if (typeof record.secondaryTimeZone === 'string') {
      assertTimeZone(record.secondaryTimeZone, 'secondaryTimeZone')
      result.secondaryTimeZone = record.secondaryTimeZone
    } else {
      throw ApiError.badRequest('secondaryTimeZone must be text or null')
    }
  }
  if (record.calendarSystem !== undefined) {
    if (!(CALENDAR_SYSTEMS as readonly unknown[]).includes(record.calendarSystem)) {
      throw ApiError.badRequest('calendarSystem must be gregorian or jalali')
    }
    result.calendarSystem = record.calendarSystem as CalendarSystem
  }
  if (record.dayHourHeight !== undefined) {
    result.dayHourHeight = integerValue(record.dayHourHeight, 'dayHourHeight', 32, 160)
  }
  if (record.yearViewMode !== undefined) {
    if (!(CALENDAR_YEAR_VIEW_MODES as readonly unknown[]).includes(record.yearViewMode)) {
      throw ApiError.badRequest('yearViewMode is not a known year view mode')
    }
    result.yearViewMode = record.yearViewMode as CalendarPreferences['yearViewMode']
  }
  if (record.yearShowTimedEvents !== undefined) {
    result.yearShowTimedEvents = booleanValue(record.yearShowTimedEvents, 'yearShowTimedEvents')
  }
  if (record.yearHeatmapLevels !== undefined) {
    result.yearHeatmapLevels = integerValue(record.yearHeatmapLevels, 'yearHeatmapLevels', 3, 7)
  }
  if (record.agendaDays !== undefined) {
    result.agendaDays = integerValue(record.agendaDays, 'agendaDays', 1, 365)
  }
  if (record.agendaShowEmptyDays !== undefined) {
    result.agendaShowEmptyDays = booleanValue(record.agendaShowEmptyDays, 'agendaShowEmptyDays')
  }
  if (record.eventDetailTrigger !== undefined) {
    if (!(CALENDAR_EVENT_TRIGGERS as readonly unknown[]).includes(record.eventDetailTrigger)) {
      throw ApiError.badRequest('eventDetailTrigger must be click or dbClick')
    }
    result.eventDetailTrigger = record.eventDetailTrigger as CalendarEventTrigger
  }
  if (record.emailReminders !== undefined) {
    result.emailReminders = booleanValue(record.emailReminders, 'emailReminders')
  }
  if (record.travelMode !== undefined) {
    result.travelMode = booleanValue(record.travelMode, 'travelMode')
  }
  if (record.organizerEmail !== undefined) {
    result.organizerEmail = optionalEmail(record.organizerEmail, 'organizerEmail')
  }
  if (record.reminderEmail !== undefined) {
    result.reminderEmail = optionalEmail(record.reminderEmail, 'reminderEmail')
  }
  return normalizeCalendarPreferences(result)
}

function optionalEmail(value: unknown, field: string): string {
  if (value === null || value === '') return ''
  if (typeof value !== 'string') throw ApiError.badRequest(`${field} must be text`)
  const email = value.trim()
  if (email.length > 254 || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
    throw ApiError.badRequest(`${field} must be an email address`)
  }
  return email
}
