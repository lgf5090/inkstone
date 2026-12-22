/** ICS parsing for recurrence rules, categories, attendees, and date fields. */
import ICAL from 'ical.js'
import { MAX_CONFERENCE_URL, MAX_RECURRENCE_RULE } from '@shared/calendar/model'
import type { CalendarAttendeeDto, TemporalValue } from '@shared/calendar/model'
import { addWarning, readText, sourceFor, temporalValueFor } from './ics-time'
import { ICS_CONTROL_CHARS, MAX_CATEGORIES, MAX_ICS_ATTENDEES, MAX_ICS_ATTENDEE_NAME_CHARS, MAX_ICS_CATEGORY_CHARS, MAX_META_DATES, asString, normalizeIanaZone } from './ics-types'
import type { IcalComponent, TimeContext, WarningContext } from './ics-types'
export function readRecurrenceRule(
  component: IcalComponent,
  context: WarningContext,
): string | null {
  const property = component.getFirstProperty('rrule')
  if (!property) return null
  try {
    const value = property.getFirstValue()
    const raw = value instanceof ICAL.Recur
      ? value.toString()
      : typeof value === 'string' ? value : ''
    const rule = raw.replace(/^RRULE:/i, '').trim()
    if (!rule) return null
    if (rule.length > MAX_RECURRENCE_RULE) {
      addWarning(context, 'invalid_recurrence', 'The recurrence rule exceeds the size limit and was ignored.')
      return null
    }
    return rule
  } catch {
    addWarning(context, 'invalid_recurrence', 'The recurrence rule could not be read and was ignored.')
    return null
  }
}

export function readCategories(
  component: IcalComponent,
  fallback: IcalComponent | undefined,
  context: WarningContext,
): string[] {
  const source = sourceFor(component, fallback, 'categories')
  const categories: string[] = []
  for (const property of source.getAllProperties('categories')) {
    try {
      for (const value of property.getValues()) {
        if (typeof value !== 'string') continue
        const category = value.trim().slice(0, MAX_ICS_CATEGORY_CHARS)
        if (category && !categories.includes(category) && categories.length < MAX_CATEGORIES) {
          categories.push(category)
        }
      }
    } catch {
      addWarning(context, 'invalid_property', 'CATEGORIES could not be read.')
    }
  }
  return categories
}

export function mailAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const address = value.trim().replace(/^mailto:/i, '')
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) ? address.toLowerCase() : null
}

export function attendeeStatus(partstat: unknown): CalendarAttendeeDto['status'] {
  if (typeof partstat !== 'string') return 'needs-action'
  switch (partstat.toUpperCase()) {
    case 'ACCEPTED': return 'accepted'
    case 'DECLINED': return 'declined'
    case 'TENTATIVE': return 'tentative'
    default: return 'needs-action'
  }
}

export function readAttendees(
  component: IcalComponent,
  fallback: IcalComponent | undefined,
  context: WarningContext,
): CalendarAttendeeDto[] {
  const source = sourceFor(component, fallback, 'attendee')
  const guests: CalendarAttendeeDto[] = []
  for (const property of source.getAllProperties('attendee')) {
    try {
      const email = mailAddress(property.getFirstValue())
      if (!email || guests.some(guest => guest.email === email)) continue
      const name = property.getParameter('cn')
      guests.push({
        email,
        name: typeof name === 'string' ? name.trim().slice(0, MAX_ICS_ATTENDEE_NAME_CHARS) : '',
        status: attendeeStatus(property.getParameter('partstat')),
      })
      if (guests.length >= MAX_ICS_ATTENDEES) break
    } catch {
      addWarning(context, 'invalid_property', 'ATTENDEE could not be read.')
    }
  }
  return guests
}

export function readOrganizer(
  component: IcalComponent,
  fallback: IcalComponent | undefined,
  context: WarningContext,
): string | null {
  try {
    const property = sourceFor(component, fallback, 'organizer').getFirstProperty('organizer')
    return property ? mailAddress(property.getFirstValue()) : null
  } catch {
    addWarning(context, 'invalid_property', 'ORGANIZER could not be read.')
    return null
  }
}

export function readDatesProperty(
  component: IcalComponent,
  name: 'exdate' | 'rdate',
  context: WarningContext,
): TemporalValue[] {
  const dates: TemporalValue[] = []
  for (const property of component.getAllProperties(name)) {
    const tzid = asString(property.getFirstParameter('tzid')) ?? ''
    const zone = tzid ? normalizeIanaZone(tzid) : null
    try {
      for (const value of property.getValues()) {
        if (!(value instanceof ICAL.Time)) continue
        const timeContext: TimeContext = value.isDate
          ? { mode: 'date' }
          : zone
            ? { mode: 'zoned', zone, useInstant: false }
            : value.zone?.tzid === 'UTC'
              ? { mode: 'zoned', zone: 'UTC', useInstant: false }
              : { mode: 'floating' }
        dates.push(temporalValueFor(value, timeContext))
        if (dates.length >= MAX_META_DATES) return dates
      }
    } catch {
      addWarning(context, 'invalid_property', `${name.toUpperCase()} could not be read.`)
    }
  }
  return dates
}

export function isCancelled(component: IcalComponent, context: WarningContext): boolean {
  const status = readText(component, 'status', context)
  return typeof status === 'string' && status.trim().toUpperCase() === 'CANCELLED'
}

export function safeHttpUrl(value: unknown, httpsOnly: boolean): string | null {
  if (typeof value !== 'string' || !value || value.length > MAX_CONFERENCE_URL) return null
  // URL parsing removes raw line breaks; returning the original value would write them back into ICS.
  if (ICS_CONTROL_CHARS.test(value)) return null
  try {
    const url = new URL(value)
    if (httpsOnly ? url.protocol !== 'https:' : (url.protocol !== 'https:' && url.protocol !== 'http:')) {
      return null
    }
    if (url.username || url.password) return null
    return value
  } catch {
    return null
  }
}
