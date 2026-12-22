/**
 * Copy for the public booking page and confirmation email.
 *
 * The page is served by the worker outside the app shell, so its two languages live together here
 * rather than in the interface catalog.
 */
export const EN_US_CALENDAR_BOOKING = {
  minutes: 'min',
  empty: 'No open slots in the next two weeks.',
  name: 'Your name',
  email: 'Email (optional)',
  company: 'Company',
  submit: 'Book this time',
  genericError: 'Could not book that time.',
  conflictError: 'That slot was just booked. Pick another time.',
  invalidError: 'That time cannot be booked. Pick another time.',
  saveFailed: 'The booking could not be saved.',
  success: 'Booked for {when}.',
  successMeta: "A calendar event was added to the owner's calendar.",
  emailSubject: 'Booking confirmed: {title}',
  emailBody: 'Your booking for {title} is confirmed for {when}.',
}

export type CalendarBookingCopy = typeof EN_US_CALENDAR_BOOKING