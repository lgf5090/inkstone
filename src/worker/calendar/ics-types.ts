/** ICS types, constants, errors, and external identifier helpers. */
import ICAL from 'ical.js'
import { isCalendarEntityId } from '@shared/calendar/model'
import type { CalendarAttendeeDto, CalendarEventInput } from '@shared/calendar/model'
import { sha256Hex } from '../lib/encoding'
export type IcalComponent = InstanceType<typeof ICAL.Component>

export type IcalProperty = InstanceType<typeof ICAL.Property>

export type IcalTime = InstanceType<typeof ICAL.Time>

export const MAX_ICS_LINE_CHARS = 16 * 1024

export const MAX_ICS_PROPERTY_CHARS = 64 * 1024

export const MAX_ICS_COMPONENT_DEPTH = 4

export const MAX_CATEGORIES = 100

export const MAX_META_DATES = 500

export const MAX_ZONE_CACHE_ENTRIES = 500

export const MAX_ICS_CATEGORY_CHARS = 200

export const MAX_ICS_ATTENDEES = 50

export const MAX_ICS_ATTENDEE_NAME_CHARS = 120

export const VTIMEZONE_TRANSITION_PRECISION_MS = 60_000

export const ICS_CONTROL_CHARS = /[\u0000-\u001F\u007F]/

/** A stable per-calendar external id; flattened occurrences need their recurrence id in the key. */
export async function icsExternalId(
  calendarId: string,
  uid: string,
  recurrenceId?: string | null,
): Promise<string | null> {
  const encodedCalendar = encodeFeedPart(calendarId)
  const encodedUid = encodeFeedPart(uid)
  const encodedOccurrence = recurrenceId ? `:${encodeFeedPart(recurrenceId)}` : ''
  const direct = `ics:${encodedCalendar}:${encodedUid}${encodedOccurrence}`
  if (isCalendarEntityId(direct)) return direct
  const digest = await sha256Hex(`${calendarId}\u0000${uid}\u0000${recurrenceId ?? ''}`)
  const fallback = `ics:${encodedCalendar}:${digest}`
  return isCalendarEntityId(fallback) ? fallback : null
}

export function encodeFeedPart(value: string): string {
  return encodeURIComponent(value).replaceAll(/[!'()*]/g, (char) =>
    `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
}

export type IcsWarningCode =
  | 'cancelled_event'
  | 'duplicate_uid'
  | 'flattened'
  | 'invalid_event'
  | 'invalid_property'
  | 'invalid_recurrence'
  | 'invalid_timezone'
  | 'missing_uid'
  | 'unknown_timezone'
  | 'unsupported_component'

export interface IcsWarning {
  line: number
  uid?: string
  code: IcsWarningCode
  message: string
}

export type IcsParseErrorCode = 'invalid_ics' | 'too_large' | 'too_many_events'

export class IcsParseError extends Error {
  readonly code: IcsParseErrorCode

  constructor(code: IcsParseErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options)
    this.name = 'IcsParseError'
    this.code = code
  }
}

export interface IcsParseInput {
  content: string
  defaultTimeZone: string
  maxEvents: number
}

export interface IcsParseResult {
  name?: string
  events: CalendarEventInput[]
  warnings: IcsWarning[]
}

export interface IcsSerializableEvent extends CalendarEventInput {
  attendees?: readonly CalendarAttendeeDto[]
}

export interface IcsSerializeInput {
  name: string
  events: readonly IcsSerializableEvent[]
  timeZone: string
  organizerEmail?: string
}

export type TimeContext =
  | { mode: 'date' }
  | { mode: 'floating' }
  | { mode: 'zoned', zone: string, useInstant: boolean }

export interface WarningContext {
  warnings: IcsWarning[]
  uid?: string
  line: number
}

export const ianaZoneCache = new Map<string, string | null>()

export function isIanaZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone }).format(0)
    return true
  } catch {
    // An unknown TZID is an expected parse outcome; callers warn or try a recognized suffix.
    return false
  }
}

export function normalizeIanaZone(raw: string): string | null {
  const trimmed = raw.trim()
  if (!trimmed) return null
  const cached = ianaZoneCache.get(trimmed)
  if (cached !== undefined) return cached
  let resolved: string | null = null
  if (isIanaZone(trimmed)) {
    resolved = trimmed
  } else {
    const parts = trimmed.split('/').filter(Boolean)
    for (let i = 1; i < parts.length && resolved === null; i++) {
      const candidate = parts.slice(i).join('/')
      if (isIanaZone(candidate)) resolved = candidate
    }
  }
  ianaZoneCache.set(trimmed, resolved)
  if (ianaZoneCache.size > MAX_ZONE_CACHE_ENTRIES) ianaZoneCache.clear()
  return resolved
}

export function asString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}
