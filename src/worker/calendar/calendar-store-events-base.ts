/** Shared D1 state and domain contracts for CalendarStoreEvents. */
import type { CalendarEventDto, CalendarRangeRevisionDto } from '@shared/calendar/model'
import type { CalendarEventPatchInput, CalendarEventWriteInput, EventRow, RecurrenceChangeWrite, TimelineEventWrite } from './calendar-store-types'
import { CalendarStoreCalendars } from './calendar-store-calendars'
export abstract class CalendarStoreEventsBase extends CalendarStoreCalendars {
  abstract listEvents(fromMs: number, toMs: number, calendarIds?: readonly string[]): Promise<{ events: CalendarEventDto[]; truncated: boolean }>;
  abstract eventsRevision(fromMs: number, toMs: number, calendarIds?: readonly string[]): Promise<CalendarRangeRevisionDto>;
  abstract exportSizeFor(calendarId: string): Promise<{ events: number; storedBytes: number }>;
  abstract listAllEvents(): Promise<CalendarEventDto[]>;
  abstract getEvent(id: string): Promise<CalendarEventDto | null>;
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
}
