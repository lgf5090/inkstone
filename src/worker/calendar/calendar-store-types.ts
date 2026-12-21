/** Calendar store row, write input and DTO contracts. */
import type { CalendarConferenceDto, CalendarEventInput, CalendarEventKind, CalendarSource, CalendarTaskDto, CalendarAttendeeDto, CalendarTaskPriority, TemporalValue } from '@shared/calendar/model'
/** Light/dark pairs the first calendar and any uncoloured create draw from, in order. */
export const DEFAULT_CALENDAR_COLORS: ReadonlyArray<{ color: string; darkColor: string }> = [
  { color: '#3b82f6', darkColor: '#60a5fa' },
  { color: '#10b981', darkColor: '#34d399' },
  { color: '#f59e0b', darkColor: '#fbbf24' },
  { color: '#ef4444', darkColor: '#f87171' },
  { color: '#8b5cf6', darkColor: '#a78bfa' },
  { color: '#ec4899', darkColor: '#f472b6' },
  { color: '#06b6d4', darkColor: '#22d3ee' },
  { color: '#84cc16', darkColor: '#a3e635' },
]

// D1 refuses a statement with more than 100 bound variables. The external-id lookup binds two
// variables per pair, so it keeps its own smaller window; the single-column IN lookups can use
// the wider one because they add only one variable per id.
export const SQL_CHUNK = 80

export const EXTERNAL_MATCH_CHUNK = 40

export const MAX_BATCH_STATEMENTS = 80

export interface CalendarTaskWrite {
  completed: boolean
  completedAt: TemporalValue | null
  completedAtMs: number | null
  priority: CalendarTaskPriority | null
}

/**
 * One event a write may carry. Validation hands over every field, while import/sync callers may hand
 * over the shared `CalendarEventInput` shape; `fillTimeline` supplies the defaults and the epoch
 * milliseconds the range columns need.
 */
export interface CalendarEventWriteInput extends Omit<CalendarEventInput, 'task'> {
  task?: CalendarTaskDto | CalendarTaskWrite | null
  startMs?: number
  endMs?: number
  /** Server-side normalized guest list; public callers use the top-level `attendees` field. */
  attendees?: readonly CalendarAttendeeDto[]
}

export type TimelineEventWrite = CalendarEventWriteInput & {
  description: string
  kind: CalendarEventKind
  task: CalendarTaskWrite | null
  conference: CalendarConferenceDto | null
  startMs: number
  endMs: number
  allDay: boolean
  calendarIds: string[]
  meta: Record<string, unknown>
  attendees?: readonly CalendarAttendeeDto[]
  icon: boolean | null
  color: string | null
  recurrenceRule: string | null
  recurrenceParentId: string | null
  recurrenceId: string | null
  recurrenceCancelled: boolean
  source: CalendarSource
  externalId: string | null
}

export interface RecurrenceChangeWrite {
  rev: number
  occurrenceStart: TemporalValue
  occurrenceEnd: TemporalValue
  scope: 'this' | 'following' | 'all'
  action: 'update' | 'cancel'
  patch: CalendarEventPatchInput | null
}

export interface CalendarEventPatchInput {
  rev: number
  title?: string
  description?: string
  kind?: CalendarEventKind
  task?: CalendarTaskWrite | null
  conference?: CalendarConferenceDto | null
  start?: TemporalValue
  end?: TemporalValue
  startMs?: number
  endMs?: number
  allDay?: boolean
  calendarIds?: string[]
  meta?: Record<string, unknown>
  attendees?: readonly CalendarAttendeeDto[]
  icon?: boolean | null
  color?: string | null
  recurrenceRule?: string | null
  recurrenceCancelled?: boolean
}

export interface CalendarWriteInput {
  id?: string
  name: string
  color?: string
  darkColor?: string
  icon?: string | null
  groupId?: string | null
  isDefault?: boolean
  isVisible?: boolean
  readOnly?: boolean
  source?: CalendarSource
}

export interface CalendarPatchInput {
  rev: number
  name?: string
  color?: string
  darkColor?: string
  icon?: string | null
  groupId?: string | null
  isDefault?: boolean
  isVisible?: boolean
  readOnly?: boolean
}

export interface CalendarGroupWriteInput {
  id?: string
  name: string
}

export interface CalendarDeleteOptions {
  mode: 'merge' | 'delete'
  targetId?: string | null
  rev?: number | null
  allowLast?: boolean
}

export interface CalendarRow {
  id: string
  name: string
  color: string
  dark_color: string
  icon: string | null
  group_id: string | null
  is_default: number
  is_visible: number
  read_only: number
  source: string
  subscription_id: string | null
  position: number
  rev: number
}

export interface SharedCalendarRow extends CalendarRow {
  owner_user_id: string
  owner_name: string | null
  owner_username: string
  member_role: string
}

export interface GroupRow {
  id: string
  name: string
  position: number
}

export interface EventRow {
  user_id: string
  id: string
  title: string
  description: string
  kind: string
  task_completed: number | null
  task_completed_at: number | null
  task_completed_at_value: string | null
  task_priority: string | null
  conference_json: string | null
  start_value: string
  start_type: string
  time_zone: string | null
  start_ms: number
  end_value: string
  end_type: string
  end_ms: number
  all_day: number
  icon_json: string | null
  color: string | null
  meta_json: string
  recurrence_rule: string | null
  recurrence_parent_id: string | null
  recurrence_id: string | null
  recurrence_cancelled: number
  calendar_source: string
  external_scope: string
  external_id: string | null
  rev: number
}

export interface SubscriptionRow {
  id: string
  calendar_id: string
  kind: string
  url: string | null
  enabled: number
  last_sync_at: number | null
  last_error_code: string | null
  created_at: number
  updated_at: number
}
