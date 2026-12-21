import {
  isCalendarAttendeeStatus,
  MAX_ATTENDEES_PER_EVENT,
  MAX_ATTENDEE_EMAIL,
  MAX_ATTENDEE_NAME,
  type CalendarAttendeeDto,
  type CalendarAttendeeStatus,
} from '@shared/calendar/model'
import { ApiError } from '../lib/errors'
import { integerValue, requireRecord } from './validation-core'

const ATTENDEE_EMAIL = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/

/**
 * `{ attendees: […], rev }`. Emails are the key of the list, so they are lower-cased and de-duplicated
 * here rather than in the store: the write replaces the whole list and a repeated guest would answer twice.
 */
export function parseAttendeeList(value: unknown): { attendees: CalendarAttendeeDto[]; rev: number } {
  const record = requireRecord(value, 'body')
  const rev = integerValue(record.rev, 'rev', 1, Number.MAX_SAFE_INTEGER)
  return { attendees: parseAttendees(record.attendees, 'attendees'), rev }
}

export function parseAttendees(value: unknown, field: string): CalendarAttendeeDto[] {
  if (!Array.isArray(value)) throw ApiError.badRequest(`${field} must be an array`)
  if (value.length > MAX_ATTENDEES_PER_EVENT) {
    throw ApiError.badRequest(`An event may invite at most ${MAX_ATTENDEES_PER_EVENT} guests`)
  }
  const seen = new Set<string>()
  const attendees: CalendarAttendeeDto[] = []
  for (const entry of value) {
    const guest = requireRecord(entry, 'attendee')
    const email = attendeeEmail(guest.email)
    if (seen.has(email)) continue
    seen.add(email)
    attendees.push({
      email,
      name: attendeeName(guest.name),
      status: guest.status === undefined
        ? 'needs-action'
        : attendeeStatus(guest.status),
    })
  }
  return attendees
}

export function attendeeEmail(value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('attendee email must be a string')
  const email = value.trim().toLowerCase()
  if (email.length === 0 || email.length > MAX_ATTENDEE_EMAIL) {
    throw ApiError.badRequest(`attendee email must be between 1 and ${MAX_ATTENDEE_EMAIL} characters`)
  }
  if (!ATTENDEE_EMAIL.test(email)) throw ApiError.badRequest('attendee email is not an address')
  return email
}

export function attendeeName(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value !== 'string') throw ApiError.badRequest('attendee name must be a string')
  const name = value.trim()
  if (name.length > MAX_ATTENDEE_NAME) {
    throw ApiError.badRequest(`attendee name is longer than ${MAX_ATTENDEE_NAME} characters`)
  }
  return name
}

export function attendeeStatus(value: unknown): CalendarAttendeeStatus {
  if (!isCalendarAttendeeStatus(value)) throw ApiError.badRequest('attendee status is not recognised')
  return value
}
