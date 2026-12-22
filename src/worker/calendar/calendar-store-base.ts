/** Shared D1 state and domain contracts for CalendarStore. */
import type { CalendarDto, CalendarEventDto, CalendarGroupDto, CalendarInviteDto, CalendarMetaDto, CalendarPreferences, CalendarRangeRevisionDto, CalendarSearchResultDto, CalendarSubscriptionDto, CalendarAttendeeDto } from '@shared/calendar/model'
import type { CalendarDeleteOptions, CalendarEventPatchInput, CalendarEventWriteInput, CalendarGroupWriteInput, CalendarPatchInput, CalendarRow, CalendarWriteInput, EventRow, GroupRow, RecurrenceChangeWrite, TimelineEventWrite } from './calendar-store-types'
export abstract class CalendarStoreBase {

  constructor(
    protected readonly db: D1Database,
    readonly userId: string,
  ) {}
  abstract ensureDefaultCalendar(name?: string): Promise<CalendarDto[]>;
  abstract listCalendars(): Promise<CalendarDto[]>;
  abstract listSharedCalendars(): Promise<CalendarDto[]>;
  abstract sharedWriterCalendarIds(ownerId: string, calendarIds: readonly string[]): Promise<Set<string>>;
  abstract listInvites(): Promise<CalendarInviteDto[]>;
  abstract meta(defaultCalendarName?: string): Promise<CalendarMetaDto>;
  abstract hasPreferences(): Promise<boolean>;
  abstract calendarRow(id: string): Promise<CalendarRow | null>;
  abstract calendarCount(): Promise<number>;
  abstract assertGroupOwned(groupId: string | null | undefined): Promise<void>;
  abstract createCalendar(input: CalendarWriteInput): Promise<CalendarDto>;
  abstract updateCalendar(id: string, patch: CalendarPatchInput): Promise<CalendarDto>;
  abstract deleteCalendar(id: string, options: CalendarDeleteOptions): Promise<void>;
  abstract reorderCalendars(ids: readonly string[]): Promise<void>;
  abstract calendarSelectStatement(id: string): D1PreparedStatement;
  abstract listGroups(): Promise<CalendarGroupDto[]>;
  abstract createGroup(input: CalendarGroupWriteInput): Promise<CalendarGroupDto>;
  abstract renameGroup(id: string, name: string): Promise<CalendarGroupDto>;
  abstract deleteGroup(id: string): Promise<void>;
  abstract reorderGroups(ids: readonly string[]): Promise<void>;
  abstract groupRow(id: string): Promise<GroupRow | null>;
  abstract groupSelectStatement(id: string): D1PreparedStatement;
  abstract listEvents(fromMs: number, toMs: number, calendarIds?: readonly string[]): Promise<{ events: CalendarEventDto[]; truncated: boolean }>;
  abstract eventsRevision(fromMs: number, toMs: number, calendarIds?: readonly string[]): Promise<CalendarRangeRevisionDto>;
  abstract exportSizeFor(calendarId: string): Promise<{ events: number; storedBytes: number }>;
  abstract listAllEvents(): Promise<CalendarEventDto[]>;
  abstract getEvent(id: string): Promise<CalendarEventDto | null>;
  abstract sharedEvent(id: string): Promise<{ ownerId: string; eventId: string; event: CalendarEventDto } | null>;
  abstract eventRow(id: string): Promise<EventRow | null>;
  abstract eventRowsByIds(ids: readonly string[]): Promise<EventRow[]>;
  abstract membershipsFor(eventIds: readonly string[]): Promise<Map<string, string[]>>;
  abstract calendarAccess(ids: readonly string[]): Promise<Array<{ id: string; read_only: number }>>;
  abstract assertCalendarsForWrite(ids: readonly string[], allowReadOnly: boolean): Promise<void>;
  abstract assertEventWritable(eventId: string): Promise<void>;
  abstract assertEventsWritable(eventIds: readonly string[]): Promise<void>;
  abstract fillTimeline(inputs: readonly CalendarEventWriteInput[]): Promise<TimelineEventWrite[]>;
  abstract createEvent(incoming: CalendarEventWriteInput): Promise<CalendarEventDto>;
  abstract createEvents(inputs: readonly CalendarEventWriteInput[], mode: 'create' | 'upsert', options?: { allowReadOnly?: boolean; requireRevision?: boolean; preserveAttendees?: boolean }): Promise<CalendarEventDto[]>;
  abstract mergeEventPatch(id: string, row: EventRow, patch: CalendarEventPatchInput): Promise<TimelineEventWrite>;
  abstract updateEvent(id: string, patch: CalendarEventPatchInput): Promise<CalendarEventDto>;
  abstract deleteEvent(id: string, rev: number): Promise<void>;
  abstract removeEventMembershipsAndDeleteOrphans(calendarId: string, eventIds: readonly string[]): Promise<number>;
  abstract applyRecurrenceChange(masterId: string, change: RecurrenceChangeWrite): Promise<{ masterId: string | null }>;
  abstract recurrenceOverrideDeleteStatements(masterId: string, masterRev: number, predicate: string, params: readonly (string | number)[], now: number): D1PreparedStatement[];
  abstract eventDeleteStatements(id: string, rev: number): D1PreparedStatement[];
  abstract recurrenceOverrides(masterId: string): Promise<Array<{ id: string; recurrenceId: string | null; startMs: number }>>;
  abstract snoozeEvent(id: string, minutes: number, occurrenceStartMs?: number): Promise<{ notifyAt: number }>;
  abstract eventReminders(eventIds: readonly string[]): Promise<Map<string, number[]>>;
  abstract setEventReminders(id: string, minutes: readonly number[], rev: number): Promise<{ event: CalendarEventDto; reminders: number[] }>;
  abstract eventAttendeesFor(eventIds: readonly string[]): Promise<Map<string, CalendarAttendeeDto[]>>;
  abstract eventAttendees(eventId: string): Promise<CalendarAttendeeDto[]>;
  abstract setEventAttendees(id: string, attendees: readonly CalendarAttendeeDto[], rev: number): Promise<{ event: CalendarEventDto; attendees: CalendarAttendeeDto[] }>;
  abstract searchEvents(q: string, limit: number, filters?: {
      calendarIds?: readonly string[]
      fromMs?: number
      toMs?: number
      kind?: 'event' | 'task'
      attendee?: string
      location?: string
      recurring?: boolean
      taskStatus?: 'open' | 'done'
    }): Promise<{ results: CalendarSearchResultDto[]; truncated: boolean }>;
  abstract preferences(): Promise<CalendarPreferences>;
  abstract savePreferences(preferences: CalendarPreferences): Promise<CalendarPreferences>;
  abstract listSubscriptions(): Promise<CalendarSubscriptionDto[]>;
  abstract eventWriteValues(input: TimelineEventWrite): unknown[];
  abstract insertEventStatement(input: TimelineEventWrite, id: string, now: number, batchKey: string | null, guard?: { id: string; rev: number }): D1PreparedStatement;
  abstract upsertEventStatement(input: TimelineEventWrite, id: string, now: number): D1PreparedStatement;
  abstract updateEventStatement(input: TimelineEventWrite, rev: number, now: number): D1PreparedStatement;
  abstract attendeeReplaceStatements(eventId: string, attendees: readonly CalendarAttendeeDto[], guard?: { id: string; rev: number }): D1PreparedStatement[];
  abstract membershipInsertStatements(eventId: string, calendarIds: readonly string[], rev?: number, guardEventId?: unknown): D1PreparedStatement[];
}
