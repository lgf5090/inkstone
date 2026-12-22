/**
 * The calendar tools the assistant can call.
 *
 * Every tool here goes through `CalendarStore`, which owns the account scoping, the read-only rule and
 * the revision check; nothing in this file builds SQL or trusts a calendar id the model made up. Times
 * arrive as the reader's wall clock ("2026-11-04T15:00") and are placed on the timeline with the
 * account's calendar time zone, because a meeting typed in Shanghai must not land an hour off in a
 * browser set to another zone.
 *
 * A repeating event is listed as both its series and the occurrences inside the queried range. An
 * occurrence id carries its series and start (`<id>::repeat-<startMs>`), so moving or deleting one
 * answers through `applyRecurrenceChange` with the "this occurrence" scope instead of silently
 * rewriting the whole series.
 */

import { Temporal } from 'temporal-polyfill'
import { isSharedCalendarId, sharedCalendarId, type CalendarEventKind } from '@shared/calendar/model'
import { toLocalMinute } from '@shared/assistant-time'
import { parseEventInput, parseEventPatch } from '../calendar/validation'
import { ToolError, type PreparedTarget, type ToolContext, type ToolDefinition } from './tool-contract'
import type { FoundEvent } from './calendar-tool-support'
import { DATE_TEXT, MAX_LISTED_EVENTS, MAX_SLOT_RESULTS, MAX_DATE_RANGE_DAYS, localDateField, CALENDAR_ID_FIELD, CALENDAR_IDS_FIELD, storeOf, ask, zoneOf, calendarIndex, minuteMs, dayStartMs, zonedValue, timelineFrom, presentEvent, calendarIdsOf, createTarget, rangeFrom, findEvent, existingDurationMinutes, metaWithLocation, recurrenceRuleOf, collectEvents, busyBlocks } from './calendar-tool-support'

// ---------------------------------------------------------------- tools

export const CALENDAR_TOOLS: readonly ToolDefinition[] = [
  {
    name: 'calendar_list_calendars',
    description: 'List the calendars this account can see, with ids, names, the default, read-only state and shared role. Call this before creating or moving an event unless the page context already names the calendar.',
    permission: 'read',
    fields: {},
    async run(_args, ctx) {
      const index = await calendarIndex(ctx)
      const preferences = await ask(() => storeOf(ctx).preferences())
      return {
        calendars: index.calendars.map((calendar) => ({
          id: calendar.id,
          name: calendar.name,
          default: calendar.isDefault,
          visible: calendar.isVisible,
          read_only: calendar.readOnly,
          source: calendar.source,
          ...(calendar.ownerName ? { owner: calendar.ownerName, shared_role: calendar.sharedRole } : {}),
        })),
        time_zone: preferences.timeZone,
      }
    },
  },
  {
    name: 'calendar_list_events',
    description: 'List events and tasks in a time range, expanding repeating series into real occurrences. Defaults to the next seven days. Use it to see what is on the calendar before answering or changing it.',
    permission: 'read',
    fields: {
      from: localDateField('Start of the range; defaults to now.'),
      to: localDateField('End of the range; defaults to seven days from now.'),
      calendarId: CALENDAR_ID_FIELD,
      calendarIds: CALENDAR_IDS_FIELD,
      kind: { type: 'string', enum: ['event', 'task'], description: 'Only events, or only tasks.', optional: true },
      limit: { type: 'integer', description: 'Maximum rows to return, 1–200. Default 100.', minimum: 1, maximum: MAX_LISTED_EVENTS, optional: true },
    },
    async run(args, ctx) {
      const zone = await zoneOf(ctx)
      const { fromMs, toMs } = rangeFrom(args, zone, ctx.now ?? Date.now())
      const limit = typeof args.limit === 'number' ? Math.min(MAX_LISTED_EVENTS, Math.max(1, args.limit)) : 100
      const kind = args.kind as CalendarEventKind | undefined
      const collected = await collectEvents(ctx, fromMs, toMs, calendarIdsOf(args))
      const index = await calendarIndex(ctx)
      const rows = collected.rows.filter((row) => (kind ? row.event.kind === kind : true))
      return {
        from: toLocalMinute(fromMs, collected.zone),
        to: toLocalMinute(toMs, collected.zone),
        time_zone: collected.zone,
        events: rows.slice(0, limit).map((row) => presentEvent(row.event, row.event.id, index, collected.zone)),
        ...(rows.length > limit || collected.truncated ? { truncated: true, note: `Only ${limit} rows are shown; narrow the range for the rest.` } : {}),
      }
    },
  },
  {
    name: 'calendar_search',
    description: 'Search events this account owns by title, description, attendee or location, optionally within a range. Recurring series match here but only their stored series row does; calendar_list_events expands occurrences.',
    permission: 'read',
    fields: {
      query: { type: 'string', description: 'Words from the title or description.', minLength: 1, maxLength: 200 },
      limit: { type: 'integer', description: 'Maximum results, 1–50. Default 20.', minimum: 1, maximum: 50, optional: true },
      from: localDateField('Only events starting on or after this local day.'),
      to: localDateField('Only events starting on or before this local day.'),
      calendarId: CALENDAR_ID_FIELD,
      calendarIds: CALENDAR_IDS_FIELD,
      kind: { type: 'string', enum: ['event', 'task'], description: 'Only events, or only tasks.', optional: true },
      attendee: { type: 'string', description: 'Attendee name or email fragment.', maxLength: 200, optional: true },
      location: { type: 'string', description: 'Location text.', maxLength: 200, optional: true },
      recurring: { type: 'boolean', description: 'True for repeating series, false for one-off events.', optional: true },
      taskStatus: { type: 'string', enum: ['open', 'done'], description: 'For task rows: still open, or already done.', optional: true },
    },
    async run(args, ctx) {
      const zone = await zoneOf(ctx)
      const limit = typeof args.limit === 'number' ? Math.min(50, Math.max(1, args.limit)) : 20
      const fromMs = typeof args.from === 'string'
        ? (DATE_TEXT.test(args.from.trim()) ? dayStartMs(args.from.trim(), zone) : minuteMs(args.from.trim(), zone))
        : undefined
      const toMs = typeof args.to === 'string'
        ? (DATE_TEXT.test(args.to.trim())
          ? dayStartMs(Temporal.PlainDate.from(args.to.trim()).add({ days: 1 }).toString(), zone)
          : minuteMs(args.to.trim(), zone))
        : undefined
      const found = await ask(() => storeOf(ctx).searchEvents(String(args.query), limit, {
        ...(calendarIdsOf(args) ? { calendarIds: calendarIdsOf(args) } : {}),
        ...(fromMs === undefined ? {} : { fromMs }),
        ...(toMs === undefined ? {} : { toMs }),
        ...(args.kind ? { kind: args.kind as CalendarEventKind } : {}),
        ...(typeof args.attendee === 'string' ? { attendee: args.attendee } : {}),
        ...(typeof args.location === 'string' ? { location: args.location } : {}),
        ...(args.recurring === undefined ? {} : { recurring: args.recurring === true }),
        ...(args.taskStatus ? { taskStatus: args.taskStatus as 'open' | 'done' } : {}),
      }))
      const index = await calendarIndex(ctx)
      return {
        results: found.results.map((hit) => ({
          ...presentEvent(hit.event, hit.event.id, index, zone),
          calendar: hit.calendarName,
        })),
        ...(found.truncated ? { truncated: true } : {}),
      }
    },
  },
  {
    name: 'calendar_create_event',
    description: 'Create a real calendar event (or task) in D1. Give the title and a local start; a missing end defaults to one hour. A date without a time makes an all-day event. Location is stored on the event meta and shows in the calendar.',
    permission: 'write',
    approvalByDefault: true,
    fields: {
      title: { type: 'string', description: 'Event title.', minLength: 1, maxLength: 300 },
      start: localDateField('Start, local to the reader.', false),
      end: localDateField('End, local to the reader. Omit to use durationMinutes, or one hour.'),
      durationMinutes: { type: 'integer', description: 'Length in minutes when end is omitted. Default 60.', minimum: 5, maximum: 1440, optional: true },
      timeZone: { type: 'string', description: 'IANA zone for the times. Omit to use the calendar settings zone.', maxLength: 64, optional: true },
      allDay: { type: 'boolean', description: 'Force an all-day event, or force a timed one.', optional: true },
      location: { type: 'string', description: 'Where it happens, shown on the event.', maxLength: 300, optional: true },
      description: { type: 'string', description: 'Notes carried on the event.', maxLength: 20_000, optional: true },
      recurrenceRule: { type: 'string', description: 'An RRULE body such as FREQ=WEEKLY;BYDAY=MO,WE. Omit for a one-off event.', maxLength: 1000, optional: true },
      calendarId: CALENDAR_ID_FIELD,
      calendarIds: CALENDAR_IDS_FIELD,
      kind: { type: 'string', enum: ['event', 'task'], description: 'Write an event or a task row. Default event.', optional: true },
    },
    async run(args, ctx) {
      const zone = await zoneOf(ctx, args.timeZone)
      const target = await createTarget(ctx, calendarIdsOf(args))
      const timeline = timelineFrom(args.start, args.end, args.durationMinutes, args.allDay, zone)
      const meta: Record<string, unknown> = {}
      if (typeof args.location === 'string' && args.location.trim()) meta.location = args.location.trim()
      const recurrenceRule = recurrenceRuleOf(args.recurrenceRule)
      const input = parseEventInput({
        title: args.title,
        ...(typeof args.description === 'string' ? { description: args.description } : {}),
        ...(args.kind ? { kind: args.kind } : {}),
        start: timeline.start,
        end: timeline.end,
        allDay: timeline.allDay,
        calendarIds: target.calendarIds,
        meta,
        ...(recurrenceRule === undefined ? {} : { recurrenceRule }),
        source: 'local',
      }, { defaultTimeZone: zone })
      const event = await ask(() => target.store.createEvent(input))
      const index = await calendarIndex(ctx)
      return {
        created: true,
        event: presentEvent(event, target.ownerId ? sharedCalendarId(target.ownerId, event.id) : event.id, index, zone),
      }
    },
  },
  {
    name: 'calendar_update_event',
    description: 'Edit an existing event: title, description, location, times, recurrence rule or calendars. Pass the event id from a list/search, or a distinct query. Repeating series: pass the series id to edit all of it, or an occurrence id to edit only that occurrence.',
    permission: 'write',
    approvalByDefault: true,
    fields: {
      id: { type: 'string', description: 'Event id from calendar_list_events or calendar_search.', maxLength: 96, optional: true },
      query: { type: 'string', description: 'Title words when the id is unknown. Must match exactly one event.', maxLength: 200, optional: true },
      from: localDateField('Range used with query, defaults to the last seven days through the next year.'),
      to: localDateField('Range used with query.'),
      title: { type: 'string', description: 'New title.', minLength: 1, maxLength: 300, optional: true },
      description: { type: 'string', description: 'New notes; an empty string clears them.', maxLength: 20_000, optional: true },
      location: { type: 'string', description: 'New location; an empty string clears it.', maxLength: 300, optional: true },
      start: localDateField('New start. The existing length is kept unless end or durationMinutes is given.'),
      end: localDateField('New end. Requires start.'),
      durationMinutes: { type: 'integer', description: 'New length in minutes. Requires start.', minimum: 5, maximum: 1440, optional: true },
      allDay: { type: 'boolean', description: 'Switch to an all-day event (with a date start) or to a timed one (with a time start).', optional: true },
      recurrenceRule: { type: 'string', description: 'New RRULE body; null clears the repeat.', maxLength: 1000, optional: true, nullable: true },
      calendarId: CALENDAR_ID_FIELD,
      calendarIds: CALENDAR_IDS_FIELD,
    },
    async run(args, ctx) {
      const zone = await zoneOf(ctx)
      const found = await findEvent(args, ctx, zone, true)
      if (found.occurrenceStartMs !== undefined) {
        return updateOccurrence(found, args, zone, ctx)
      }
      const event = found.event
      const record: Record<string, unknown> = { rev: event.rev }
      let touched = false
      if (typeof args.title === 'string') {
        record.title = args.title
        touched = true
      }
      if (typeof args.description === 'string') {
        record.description = args.description
        touched = true
      }
      if (args.location !== undefined) {
        record.meta = metaWithLocation(event, args.location)
        touched = true
      }
      if (args.start !== undefined) {
        const durationMinutes = typeof args.durationMinutes === 'number'
          ? args.durationMinutes
          : typeof args.end === 'string' ? undefined : existingDurationMinutes(event, zone)
        const timeline = timelineFrom(
          args.start,
          args.end,
          durationMinutes,
          args.allDay === undefined ? event.allDay : args.allDay,
          zone,
        )
        record.start = timeline.start
        record.end = timeline.end
        record.allDay = timeline.allDay
        touched = true
      } else if (args.end !== undefined || args.durationMinutes !== undefined || args.allDay !== undefined) {
        throw new ToolError('Pass "start" together with a new end, duration or all-day switch.')
      }
      const recurrenceRule = recurrenceRuleOf(args.recurrenceRule)
      if (recurrenceRule !== undefined) {
        record.recurrenceRule = recurrenceRule
        touched = true
      }
      const calendarIds = calendarIdsOf(args)
      if (calendarIds) {
        if (calendarIds.some(isSharedCalendarId)) {
          throw new ToolError('Changing the calendars of an event is only supported for this account\'s own calendars.')
        }
        record.calendarIds = calendarIds
        touched = true
      }
      if (!touched) throw new ToolError('Nothing was changed. Name at least one field to edit.')
      const patch = parseEventPatch(record, { defaultTimeZone: zone })
      const updated = await ask(() => found.store.updateEvent(found.rawId, patch))
      const index = await calendarIndex(ctx)
      return { updated: true, event: presentEvent(updated, found.visibleId, index, zone) }
    },
  },
  {
    name: 'calendar_move_event',
    description: 'Move an event to a new start while keeping its length, or give it a new length too. This is the tool for "move Friday\'s review to Monday at 10". Pass an occurrence id to move only that occurrence of a series.',
    permission: 'write',
    approvalByDefault: true,
    fields: {
      id: { type: 'string', description: 'Event id from calendar_list_events or calendar_search.', maxLength: 96, optional: true },
      query: { type: 'string', description: 'Title words when the id is unknown. Must match exactly one event.', maxLength: 200, optional: true },
      from: localDateField('Range used with query, defaults to the last seven days through the next year.'),
      to: localDateField('Range used with query.'),
      start: localDateField('New start, local to the reader.', false),
      durationMinutes: { type: 'integer', description: 'New length in minutes; omit to keep the current length.', minimum: 5, maximum: 1440, optional: true },
      timeZone: { type: 'string', description: 'IANA zone for the new start. Omit to use the calendar settings zone.', maxLength: 64, optional: true },
    },
    async run(args, ctx) {
      const zone = await zoneOf(ctx, args.timeZone)
      const found = await findEvent(args, ctx, zone, true)
      if (found.occurrenceStartMs !== undefined) return moveOccurrence(found, args, zone, ctx)
      const event = found.event
      const allDay = DATE_TEXT.test(String(args.start))
      const durationMinutes = typeof args.durationMinutes === 'number'
        ? args.durationMinutes
        : existingDurationMinutes(event, zone)
      const timeline = timelineFrom(args.start, undefined, durationMinutes, allDay, zone)
      const patch = parseEventPatch({
        rev: event.rev,
        start: timeline.start,
        end: timeline.end,
        allDay: timeline.allDay,
      }, { defaultTimeZone: zone })
      const updated = await ask(() => found.store.updateEvent(found.rawId, patch))
      const index = await calendarIndex(ctx)
      return { moved: true, event: presentEvent(updated, found.visibleId, index, zone) }
    },
  },
  {
    name: 'calendar_free_busy',
    description: 'Return the busy stretches in a range, merged across the named calendars, so a gap can be reasoned about honestly. Tasks are excluded, exactly as the calendar\'s booking page excludes them.',
    permission: 'read',
    fields: {
      from: localDateField('Start of the range; defaults to now.'),
      to: localDateField('End of the range; defaults to seven days from now.'),
      calendarId: CALENDAR_ID_FIELD,
      calendarIds: CALENDAR_IDS_FIELD,
    },
    async run(args, ctx) {
      const zone = await zoneOf(ctx)
      const { fromMs, toMs } = rangeFrom(args, zone, ctx.now ?? Date.now())
      const { blocks } = await busyBlocks(ctx, fromMs, toMs, calendarIdsOf(args))
      return {
        from: toLocalMinute(fromMs, zone),
        to: toLocalMinute(toMs, zone),
        time_zone: zone,
        busy: blocks.map((block) => ({ start: toLocalMinute(block.startMs, zone), end: toLocalMinute(block.endMs, zone), start_ms: block.startMs, end_ms: block.endMs })),
      }
    },
  },
  {
    name: 'calendar_find_slot',
    description: 'Find real free slots in a range for a meeting of a given length, inside working hours and on the requested weekdays. It reads the stored events and returns actual times, not a guess.',
    permission: 'read',
    fields: {
      durationMinutes: { type: 'integer', description: 'Meeting length, 5–480. Default 30.', minimum: 5, maximum: 480, optional: true },
      from: localDateField('First day to consider; defaults to now.'),
      to: localDateField('Last day to consider; defaults to seven days from now.'),
      dayStartHour: { type: 'integer', description: 'Earliest hour of the working window, 0–23. Default 9.', minimum: 0, maximum: 23, optional: true },
      dayEndHour: { type: 'integer', description: 'Latest hour of the working window, 1–24. Default 18.', minimum: 1, maximum: 24, optional: true },
      days: { type: 'string', description: 'Weekdays as 0=Sunday…6=Saturday, comma separated. Default 1,2,3,4,5.', maxLength: 32, optional: true },
      stepMinutes: { type: 'integer', description: 'Granularity of the search, 5–60. Default 15.', minimum: 5, maximum: 60, optional: true },
      limit: { type: 'integer', description: 'How many slots to return, 1–20. Default 5.', minimum: 1, maximum: MAX_SLOT_RESULTS, optional: true },
      calendarId: CALENDAR_ID_FIELD,
      calendarIds: CALENDAR_IDS_FIELD,
    },
    async run(args, ctx) {
      const zone = await zoneOf(ctx)
      const clock = ctx.now ?? Date.now()
      const { fromMs, toMs } = rangeFrom(args, zone, clock)
      const duration = typeof args.durationMinutes === 'number' ? args.durationMinutes : 30
      const startHour = typeof args.dayStartHour === 'number' ? args.dayStartHour : 9
      const endHour = typeof args.dayEndHour === 'number' ? args.dayEndHour : 18
      const step = typeof args.stepMinutes === 'number' ? args.stepMinutes : 15
      const limit = typeof args.limit === 'number' ? Math.min(MAX_SLOT_RESULTS, Math.max(1, args.limit)) : 5
      if (endHour <= startHour) throw new ToolError('"dayEndHour" must come after "dayStartHour".')
      const allowedDays = typeof args.days === 'string' && args.days.trim()
        ? args.days.split(',').map((entry) => Number(entry.trim())).filter((entry) => Number.isInteger(entry) && entry >= 0 && entry <= 6)
        : [1, 2, 3, 4, 5]
      if (allowedDays.length === 0) throw new ToolError('"days" must name weekdays from 0 to 6.')
      const { blocks } = await busyBlocks(ctx, fromMs, toMs, calendarIdsOf(args))
      // "Not in the past" is measured against the turn's clock, so a fixed test day keeps the same
      // answer whatever hour the suite runs at.
      const earliest = Math.max(fromMs, clock + 60_000)
      const firstDay = Temporal.Instant.fromEpochMilliseconds(earliest).toZonedDateTimeISO(zone).toPlainDate()
      const lastDay = Temporal.Instant.fromEpochMilliseconds(toMs).toZonedDateTimeISO(zone).toPlainDate()
      const slots: Array<{ start: string; end: string; start_ms: number; end_ms: number; day: string }> = []
      let day = firstDay
      for (let offset = 0; offset < MAX_DATE_RANGE_DAYS && slots.length < limit; offset += 1) {
        if (Temporal.PlainDate.compare(day, lastDay) > 0) break
        if (allowedDays.includes(day.dayOfWeek % 7)) {
          // Build the window from the wall clock, not by adding elapsed hours to midnight: on a DST
          // changeover day an exact-hour add would move "9:00" to 8:00 or 10:00, and 24:00 to 23:00.
          const windowStart = day.toZonedDateTime({ timeZone: zone, plainTime: { hour: startHour } }).epochMilliseconds
          const windowEnd = endHour === 24
            ? day.add({ days: 1 }).toZonedDateTime(zone).epochMilliseconds
            : day.toZonedDateTime({ timeZone: zone, plainTime: { hour: endHour } }).epochMilliseconds
          const stride = step * 60_000
          let cursor = Math.max(windowStart, earliest)
          cursor = windowStart + Math.ceil((cursor - windowStart) / stride) * stride
          while (cursor + duration * 60_000 <= windowEnd && slots.length < limit) {
            const slotEnd = cursor + duration * 60_000
            if (!blocks.some((block) => block.startMs < slotEnd && block.endMs > cursor)) {
              slots.push({
                start: toLocalMinute(cursor, zone),
                end: toLocalMinute(slotEnd, zone),
                start_ms: cursor,
                end_ms: slotEnd,
                day: day.toString(),
              })
              // One gap per day: "which gaps does this week have" is answered by five days, not by the
              // five overlapping starts a quarter-hour step would put on the first free morning.
              break
            }
            cursor += stride
          }
        }
        day = day.add({ days: 1 })
      }
      return {
        from: toLocalMinute(fromMs, zone),
        to: toLocalMinute(toMs, zone),
        time_zone: zone,
        duration_minutes: duration,
        slots,
        ...(slots.length === 0 ? { note: 'No free slot fits that window. Widen the range, shorten the meeting, or move the working hours.' } : {}),
      }
    },
  },
  {
    name: 'calendar_delete_event',
    description: 'Erase one event from the calendar. This is not undoable, so it is proposed for approval rather than run: the card names the event and its time. Pass an occurrence id to remove only that occurrence of a series.',
    permission: 'destructive',
    fields: {
      id: { type: 'string', description: 'Event id from calendar_list_events or calendar_search.', maxLength: 96, optional: true },
      query: { type: 'string', description: 'Title words when the id is unknown. Must match exactly one event.', maxLength: 200, optional: true },
      from: localDateField('Range used with query, defaults to the last seven days through the next year.'),
      to: localDateField('Range used with query.'),
    },
    async prepare(args, ctx): Promise<PreparedTarget> {
      const zone = await zoneOf(ctx)
      const found = await findEvent(args, ctx, zone, true)
      const index = await calendarIndex(ctx)
      const view = presentEvent(found.event, found.visibleId, index, zone)
      const when = found.occurrenceStartMs === undefined
        ? `${view.start}–${view.end}`
        : `${toLocalMinute(found.occurrenceStartMs, zone)}–${toLocalMinute(found.occurrenceStartMs + existingDurationMinutes(found.event, zone) * 60_000, zone)}`
      return { targetId: found.visibleId, targetLabel: `${found.event.title} · ${when}` }
    },
    async commit(targetId, ctx) {
      const zone = await zoneOf(ctx)
      const found = await findEvent({ id: targetId }, ctx, zone, true)
      if (found.occurrenceStartMs !== undefined) {
        const duration = existingDurationMinutes(found.event, zone)
        await ask(() => found.store.applyRecurrenceChange(found.rawId, {
          rev: found.event.rev,
          occurrenceStart: zonedValue(found.occurrenceStartMs!, zone),
          occurrenceEnd: zonedValue(found.occurrenceStartMs! + duration * 60_000, zone),
          scope: 'this',
          action: 'cancel',
          patch: null,
        }))
      } else {
        await ask(() => found.store.deleteEvent(found.rawId, found.event.rev))
      }
      return { deleted: true, id: targetId, title: found.event.title }
    },
  },
]

async function updateOccurrence(
  found: FoundEvent,
  args: Record<string, unknown>,
  zone: string,
  ctx: ToolContext,
): Promise<Record<string, unknown>> {
  const occurrenceStartMs = found.occurrenceStartMs!
  const duration = existingDurationMinutes(found.event, zone)
  const record: Record<string, unknown> = { rev: found.event.rev }
  if (typeof args.title === 'string') record.title = args.title
  if (typeof args.description === 'string') record.description = args.description
  if (args.location !== undefined) record.meta = metaWithLocation(found.event, args.location)
  let startMs = occurrenceStartMs
  let endMs = occurrenceStartMs + duration * 60_000
  let allDay = false
  if (args.start !== undefined) {
    const timeline = timelineFrom(
      args.start,
      args.end,
      typeof args.durationMinutes === 'number' ? args.durationMinutes : duration,
      args.allDay === undefined ? false : args.allDay,
      zone,
    )
    record.start = timeline.start
    record.end = timeline.end
    record.allDay = timeline.allDay
    startMs = timeline.startMs
    endMs = timeline.endMs
    allDay = timeline.allDay
  }
  if (Object.keys(record).length === 1) throw new ToolError('Nothing was changed. Name at least one field to edit.')
  const patch = parseEventPatch(record, { defaultTimeZone: zone })
  const answer = await ask(() => found.store.applyRecurrenceChange(found.rawId, {
    rev: found.event.rev,
    occurrenceStart: zonedValue(occurrenceStartMs, zone),
    occurrenceEnd: zonedValue(occurrenceStartMs + duration * 60_000, zone),
    scope: 'this',
    action: 'update',
    patch,
  }))
  const index = await calendarIndex(ctx)
  return {
    updated: true,
    series_id: answer.masterId,
    occurrence: presentEvent({ ...found.event, start: zonedValue(startMs, zone), end: zonedValue(endMs, zone), allDay }, found.visibleId, index, zone),
  }
}

async function moveOccurrence(
  found: FoundEvent,
  args: Record<string, unknown>,
  zone: string,
  ctx: ToolContext,
): Promise<Record<string, unknown>> {
  const duration = typeof args.durationMinutes === 'number' ? args.durationMinutes : existingDurationMinutes(found.event, zone)
  const allDay = DATE_TEXT.test(String(args.start))
  const timeline = timelineFrom(args.start, undefined, duration, allDay, zone)
  const patch = parseEventPatch({
    rev: found.event.rev,
    start: timeline.start,
    end: timeline.end,
    allDay: timeline.allDay,
  }, { defaultTimeZone: zone })
  const answer = await ask(() => found.store.applyRecurrenceChange(found.rawId, {
    rev: found.event.rev,
    occurrenceStart: zonedValue(found.occurrenceStartMs!, zone),
    occurrenceEnd: zonedValue(found.occurrenceStartMs! + existingDurationMinutes(found.event, zone) * 60_000, zone),
    scope: 'this',
    action: 'update',
    patch,
  }))
  const index = await calendarIndex(ctx)
  return {
    moved: true,
    series_id: answer.masterId,
    occurrence: presentEvent(
      { ...found.event, start: timeline.start, end: timeline.end, allDay: timeline.allDay },
      found.visibleId,
      index,
      zone,
    ),
  }
}
