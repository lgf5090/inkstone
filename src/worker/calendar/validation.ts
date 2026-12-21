/**
 * The calendar routes' input boundary.
 *
 * Every parser here takes `unknown` from a JSON body or a query string, returns a normalized value
 * the store can bind, and refuses anything else with `ApiError.badRequest`. The rules live here rather
 * than in the store because they are properties of the request ("a title is 1–300 characters"), while
 * the store owns the rules that must hold whatever the caller sent (membership, revisions, scoping).
 *
 * Temporal values are parsed once, here, and both the canonical string and the epoch milliseconds the
 * range query needs are returned together, so the store never re-derives time from text. Nothing in
 * this file logs or echoes the raw upstream text of a parse failure.
 */

export type { ParseEventOptions } from './validation-core'
export { parseEntityId } from './validation-core'
export {
  parseEventInput,
  parseEventPatch,
  parseReminderMinutes,
  RECURRENCE_CHANGE_SCOPES,
  RECURRENCE_CHANGE_ACTIONS,
  parseRecurrenceChange,
} from './validation-events'
export type { RecurrenceChangeScope, RecurrenceChangeAction, RecurrenceChangeInput } from './validation-events'
export { parseAttendeeList } from './validation-attendees'
export {
  parseCalendarInput,
  parseCalendarPatch,
  parseGroupInput,
  parseGroupPatch,
  parsePreferences,
} from './validation-calendar'
export {
  parseRange,
  parseCalendarIdList,
  parseReorder,
  parseRevQuery,
  parseCountdownInput,
  parseCountdownPatch,
} from './validation-query'
export type { ParsedRange, CountdownWriteInput } from './validation-query'
