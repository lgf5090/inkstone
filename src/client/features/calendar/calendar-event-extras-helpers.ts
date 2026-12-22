import type { CalendarAttendeeStatus, CalendarDto } from '@shared/calendar/model'
import { t } from '../../lib/i18n'


export interface CalendarEventExtrasProps {
  eventId: string
  /** The zone the calendar itself is read in; an event without a zone of its own uses it. */
  accountTimeZone: string
  locale: string
  calendars: readonly CalendarDto[]
  /** True when any member calendar is read-only; the server would refuse every write anyway. */
  readOnly?: boolean
  onClose: () => void
  onRevision: (eventId: string, rev: number) => void
  /** The row moved in time: the surface has to re-read the range so the grid shows the new instant. */
  onChanged: (eventId: string) => void
}

export function leadLabel(minutes: number): string {
  if (minutes === 0) return t('calendar.event.reminder_at_start')
  if (minutes >= 1440) {
    const days = Math.round(minutes / 1440)
    return days === 1 ? t('calendar.settings.reminder_day') : t('calendar.extras.reminder_days', { days })
  }
  return t('calendar.settings.reminder_minutes', { minutes })
}

export function clockText(millis: number, timeZone: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'medium', timeStyle: 'short', timeZone,
  }).format(new Date(millis))
}

export function statusLabels(): Record<CalendarAttendeeStatus, string> {
  return {
    'needs-action': t('calendar.attendee.needs_action'),
    accepted: t('calendar.attendee.accepted'),
    tentative: t('calendar.attendee.tentative'),
    declined: t('calendar.attendee.declined'),
  }
}

