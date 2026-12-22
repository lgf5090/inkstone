/** Event listing, creation, patching, deletion and recurrence methods. */
import type { CalendarEventDto, CalendarRangeRevisionDto } from '@shared/calendar/model'
import { isCalendarEntityId, isSharedCalendarId, parseSharedCalendarId, MAX_CALENDAR_IDS_PER_EVENT, MAX_EVENTS_PER_QUERY, sharedCalendarId, temporalValueToEpochMs } from '@shared/calendar/model'
import { ApiError } from '../lib/errors'
import { normalizeEventAttendees } from './attendees'
import { chunks, placeholders, rangeCalendarFilter, toEventDto } from './calendar-store-helpers'
import { SQL_CHUNK } from './calendar-store-types'
import type { CalendarEventWriteInput, CalendarTaskWrite, EventRow, TimelineEventWrite } from './calendar-store-types'

import { CalendarStoreEventsWrite } from './calendar-store-events-write'

export abstract class CalendarStoreEvents extends CalendarStoreEventsWrite {

  // ------------------------------------------------------------- events

  /**
   * Events overlapping the range, plus every recurrence master so the client can expand a series
   * wherever it navigates. A master outside the window still belongs to the answer.
   *
   * Membership is joined into the same query: a year view can hold thousands of rows, and asking for
   * their calendars eighty ids at a time used to multiply one page into dozens of D1 round trips.
   */
  async listEvents(
    fromMs: number,
    toMs: number,
    calendarIds?: readonly string[],
  ): Promise<{ events: CalendarEventDto[]; truncated: boolean }> {
    const requested = calendarIds ?? null
    const requestedOwned = requested === null ? null : requested.filter(id => !isSharedCalendarId(id))
    const requestedShared = requested === null ? [] : requested.filter(isSharedCalendarId)
    const wantsOwned = requested === null || requestedOwned!.length > 0
    const wantsShared = requested === null || requestedShared.length > 0
    const groups = new Map<string, { row: EventRow; calendarIds: string[]; shared?: { ownerId: string } }>()
    const collectOwned = (results: Array<EventRow & { membership_calendar_id: string }> | null | undefined): void => {
      for (const row of results ?? []) {
        const group = groups.get(row.id)
        if (group) group.calendarIds.push(row.membership_calendar_id)
        else groups.set(row.id, { row, calendarIds: [row.membership_calendar_id] })
      }
    }
    const collectShared = (results: Array<EventRow & { shared_calendar_id: string; shared_owner_id: string }> | null | undefined): void => {
      for (const row of results ?? []) {
        const synthetic = sharedCalendarId(row.shared_owner_id, row.shared_calendar_id)
        const key = sharedCalendarId(row.shared_owner_id, row.id)
        const group = groups.get(key)
        if (group) {
          if (!group.calendarIds.includes(synthetic)) group.calendarIds.push(synthetic)
        } else {
          groups.set(key, { row, calendarIds: [synthetic], shared: { ownerId: row.shared_owner_id } })
        }
      }
    }
    let ownedMasters: Array<EventRow & { membership_calendar_id: string }> = []
    let sharedMasters: Array<EventRow & { shared_calendar_id: string; shared_owner_id: string }> = []

    if (wantsOwned) {
      const ownedIds = requestedOwned && requestedOwned.length > 0 ? requestedOwned : requested === null ? undefined : []
      const filter = ownedIds === undefined || ownedIds.length > 0 ? rangeCalendarFilter(ownedIds) : 'AND 0'
      const ordinary = await this.db.prepare(
        `SELECT e.*, m.calendar_id AS membership_calendar_id
           FROM (
             SELECT * FROM calendar_events e
              WHERE e.user_id = ? AND e.recurrence_rule IS NULL
                AND e.start_ms <= ? AND e.end_ms >= ?
                ${filter}
              ORDER BY e.start_ms ASC, e.id ASC
              LIMIT ?
           ) e
           JOIN calendar_event_calendars m
             ON m.user_id = e.user_id AND m.event_id = e.id
          ORDER BY e.start_ms ASC, e.id ASC, m.position ASC, m.calendar_id ASC`,
      ).bind(
        this.userId, toMs, fromMs,
        ...(ownedIds ?? []),
        MAX_EVENTS_PER_QUERY + 1,
      ).all<EventRow & { membership_calendar_id: string }>()
      collectOwned(ordinary.results)
      const masters = await this.db.prepare(
        `SELECT e.*, m.calendar_id AS membership_calendar_id
           FROM calendar_events e
           JOIN calendar_event_calendars m
             ON m.user_id = e.user_id AND m.event_id = e.id
          WHERE e.user_id = ? AND e.recurrence_rule IS NOT NULL AND e.start_ms <= ?
            ${filter}
          ORDER BY e.start_ms ASC, e.id ASC, m.position ASC, m.calendar_id ASC
          LIMIT ?`,
      ).bind(this.userId, toMs, ...(ownedIds ?? []), MAX_EVENTS_PER_QUERY + 1)
        .all<EventRow & { membership_calendar_id: string }>()
      ownedMasters = masters.results ?? []
    }

    if (wantsShared) {
      const sharedPairs = requestedShared.flatMap((id) => {
        const parsed = parseSharedCalendarId(id)
        return parsed ? [[parsed.ownerId, parsed.calendarId] as const] : []
      })
      const pairChunks = sharedPairs.length > 0 ? chunks(sharedPairs, 40) : [[]]
      for (const pairChunk of pairChunks) {
        const sharedFilter = pairChunk.length > 0
          ? `AND (${pairChunk.map(() => '(c.user_id = ? AND m.calendar_id = ?)').join(' OR ')})`
          : requested === null ? '' : 'AND 0'
        const pairValues = pairChunk.flatMap(([ownerId, calendarId]) => [ownerId, calendarId])
        const ordinary = await this.db.prepare(
          `SELECT e.*, m.calendar_id AS shared_calendar_id, c.user_id AS shared_owner_id
             FROM calendar_events e
             JOIN calendar_event_calendars m
               ON m.user_id = e.user_id AND m.event_id = e.id
             JOIN calendar_calendars c
               ON c.user_id = m.user_id AND c.id = m.calendar_id
             JOIN calendar_members mem
               ON mem.owner_user_id = c.user_id AND mem.calendar_id = c.id
            WHERE mem.member_user_id = ? AND mem.status = 'accepted'
              AND e.recurrence_rule IS NULL AND e.start_ms <= ? AND e.end_ms >= ?
              ${sharedFilter}
            ORDER BY e.start_ms ASC, e.id ASC, m.position ASC, m.calendar_id ASC
            LIMIT ?`,
        ).bind(
          this.userId, toMs, fromMs,
          ...pairValues,
          MAX_EVENTS_PER_QUERY + 1,
        ).all<EventRow & { shared_calendar_id: string; shared_owner_id: string }>()
        collectShared(ordinary.results)
        const masters = await this.db.prepare(
          `SELECT e.*, m.calendar_id AS shared_calendar_id, c.user_id AS shared_owner_id
             FROM calendar_events e
             JOIN calendar_event_calendars m
               ON m.user_id = e.user_id AND m.event_id = e.id
             JOIN calendar_calendars c
               ON c.user_id = m.user_id AND c.id = m.calendar_id
             JOIN calendar_members mem
               ON mem.owner_user_id = c.user_id AND mem.calendar_id = c.id
            WHERE mem.member_user_id = ? AND mem.status = 'accepted'
              AND e.recurrence_rule IS NOT NULL AND e.start_ms <= ?
              ${sharedFilter}
            ORDER BY e.start_ms ASC, e.id ASC, m.position ASC, m.calendar_id ASC
            LIMIT ?`,
        ).bind(
          this.userId, toMs,
          ...pairValues,
          MAX_EVENTS_PER_QUERY + 1,
        ).all<EventRow & { shared_calendar_id: string; shared_owner_id: string }>()
        sharedMasters.push(...(masters.results ?? []))
      }
    }

    collectOwned(ownedMasters)
    collectShared(sharedMasters)
    const entries = [...groups.entries()]
    const truncated = entries.length > MAX_EVENTS_PER_QUERY
    return {
      truncated,
      events: entries.slice(0, MAX_EVENTS_PER_QUERY).map(([key, group]) => {
        const ids = group.calendarIds
        const dto = toEventDto(group.row, ids)
        return group.shared
          ? { ...dto, id: key, calendarId: ids[0] ?? '', calendarIds: [...ids] }
          : dto
      }),
    }
  }

  /**
   * A cheap fingerprint of the rows one range read would return.
   *
   * `count` catches inserts and deletes, `revSum` catches edits (every write bumps `rev`), and the
   * timestamp catches the one coincidence the first two cannot: one row deleted while another is
   * created, leaving both totals identical. A client holding this range compares the triple instead of
   * downloading every row again, and the comparison is exact because both sides read rows, not DTOs.
   */
  async eventsRevision(
    fromMs: number,
    toMs: number,
    calendarIds?: readonly string[],
  ): Promise<CalendarRangeRevisionDto> {
    const requested = calendarIds ?? null
    const requestedOwned = requested === null ? null : requested.filter(id => !isSharedCalendarId(id))
    const requestedShared = requested === null ? [] : requested.filter(isSharedCalendarId)
    const wantsOwned = requested === null || requestedOwned!.length > 0
    const wantsShared = requested === null || requestedShared.length > 0
    let count = 0
    let revSum = 0
    let maxUpdatedAt = 0
    if (wantsOwned) {
      const ownedIds = requestedOwned && requestedOwned.length > 0 ? requestedOwned : requested === null ? undefined : []
      const filter = ownedIds === undefined || ownedIds.length > 0 ? rangeCalendarFilter(ownedIds) : 'AND 0'
      const revisionFilter = ownedIds && ownedIds.length > 0
        ? `AND EXISTS (
             SELECT 1 FROM calendar_event_calendars ec
              WHERE ec.user_id = e.user_id AND ec.event_id = e.id
                AND ec.calendar_id IN (${ownedIds.map((_, index) => `?${index + 4}`).join(', ')})
           )`
        : filter
      const row = await this.db.prepare(
        `SELECT COUNT(*) AS count, COALESCE(SUM(rev), 0) AS rev_sum,
                COALESCE(MAX(updated_at), 0) AS updated_at
           FROM (
             SELECT e.rev, e.updated_at FROM calendar_events e
              WHERE e.user_id = ?1 AND e.recurrence_rule IS NULL
                AND e.start_ms <= ?2 AND e.end_ms >= ?3
                ${revisionFilter}
             UNION ALL
             SELECT e.rev, e.updated_at FROM calendar_events e
              WHERE e.user_id = ?1 AND e.recurrence_rule IS NOT NULL AND e.start_ms <= ?2
                ${revisionFilter}
           )`,
      ).bind(
        this.userId, toMs, fromMs, ...(ownedIds ?? []),
      ).first<{ count: number; rev_sum: number; updated_at: number }>()
      count += Number(row?.count ?? 0)
      revSum += Number(row?.rev_sum ?? 0)
      maxUpdatedAt = Math.max(maxUpdatedAt, Number(row?.updated_at ?? 0))
    }
    if (wantsShared) {
      const sharedPairs = requestedShared.flatMap((id) => {
        const parsed = parseSharedCalendarId(id)
        return parsed ? [[parsed.ownerId, parsed.calendarId] as const] : []
      })
      const pairChunks = sharedPairs.length > 0 ? chunks(sharedPairs, 40) : [[]]
      const sharedRevisionRows = new Map<string, { rev: number; updatedAt: number }>()
      for (const pairChunk of pairChunks) {
        const sharedFilter = pairChunk.length > 0
          ? `AND (${pairChunk.map(() => '(m.user_id = ? AND m.calendar_id = ?)').join(' OR ')})`
          : requested === null ? '' : 'AND 0'
        const pairValues = pairChunk.flatMap(([ownerId, calendarId]) => [ownerId, calendarId])
        const { results } = await this.db.prepare(
          `SELECT e.user_id, e.id, e.rev, e.updated_at
             FROM calendar_events e
             JOIN calendar_event_calendars m
               ON m.user_id = e.user_id AND m.event_id = e.id
             JOIN calendar_members mem
               ON mem.owner_user_id = m.user_id AND mem.calendar_id = m.calendar_id
            WHERE mem.member_user_id = ? AND mem.status = 'accepted'
              AND ((e.start_ms <= ? AND e.end_ms >= ?) OR e.recurrence_rule IS NOT NULL)
              ${sharedFilter}
            GROUP BY e.user_id, e.id`,
        ).bind(
          this.userId, toMs, fromMs,
          ...pairValues,
        ).all<{ user_id: string; id: string; rev: number; updated_at: number }>()
        for (const row of results ?? []) {
          sharedRevisionRows.set(`${row.user_id}\u0000${row.id}`, {
            rev: Number(row.rev), updatedAt: Number(row.updated_at),
          })
        }
      }
      for (const row of sharedRevisionRows.values()) {
        count += 1
        revSum += row.rev
        maxUpdatedAt = Math.max(maxUpdatedAt, row.updatedAt)
      }
    }
    return { count, revSum, maxUpdatedAt }
  }

  /**
   * How much text one calendar holds, measured before its rows are read.
   *
   * `LENGTH(CAST(... AS BLOB))` counts UTF-8 bytes rather than characters, so the export route can
   * refuse a calendar that cannot fit in one file without first loading a hundred megabytes of
   * descriptions into the isolate.
   */
  async exportSizeFor(calendarId: string): Promise<{ events: number; storedBytes: number }> {
    const { results } = await this.db.prepare(
      `SELECT COUNT(*) AS events,
              COALESCE(SUM(
                LENGTH(CAST(e.title AS BLOB))
                + LENGTH(CAST(e.description AS BLOB))
                + LENGTH(CAST(e.meta_json AS BLOB))
                + LENGTH(COALESCE(CAST(e.conference_json AS BLOB), X''))
                + LENGTH(COALESCE(CAST(e.recurrence_rule AS BLOB), X''))
              ), 0) AS stored_bytes
         FROM calendar_events e
        WHERE e.user_id = ?
          AND EXISTS (
            SELECT 1 FROM calendar_event_calendars ec
             WHERE ec.user_id = e.user_id AND ec.event_id = e.id AND ec.calendar_id = ?
          )`,
    ).bind(this.userId, calendarId).all<{ events: number; stored_bytes: number }>()
    const row = results?.[0]
    return {
      events: Number(row?.events ?? 0),
      storedBytes: Number(row?.stored_bytes ?? 0),
    }
  }

  async listAllEvents(): Promise<CalendarEventDto[]> {
    const { results } = await this.db.prepare(
      `SELECT e.*, m.calendar_id AS membership_calendar_id
         FROM calendar_events e
         JOIN calendar_event_calendars m
           ON m.user_id = e.user_id AND m.event_id = e.id
        WHERE e.user_id = ?
        ORDER BY e.start_ms ASC, e.id ASC, m.position ASC, m.calendar_id ASC`,
    ).bind(this.userId).all<EventRow & { membership_calendar_id: string }>()
    const groups = new Map<string, { row: EventRow; calendarIds: string[] }>()
    for (const row of results ?? []) {
      const group = groups.get(row.id)
      if (group) group.calendarIds.push(row.membership_calendar_id)
      else groups.set(row.id, { row, calendarIds: [row.membership_calendar_id] })
    }
    return [...groups.values()].map(group => toEventDto(group.row, group.calendarIds))
  }

  async getEvent(id: string): Promise<CalendarEventDto | null> {
    const row = await this.eventRow(id)
    if (!row) return null
    const memberships = await this.membershipsFor([id])
    const ids = memberships.get(id) ?? []
    return ids.length > 0 ? toEventDto(row, ids) : null
  }

  async eventRow(id: string): Promise<EventRow | null> {
    return (await this.db.prepare(
      `SELECT * FROM calendar_events WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, id).first<EventRow>()) ?? null
  }

  async eventRowsByIds(ids: readonly string[]): Promise<EventRow[]> {
    const rows: EventRow[] = []
    for (const chunk of chunks(ids, SQL_CHUNK)) {
      const { results } = await this.db.prepare(
        `SELECT * FROM calendar_events
          WHERE user_id = ? AND id IN (${placeholders(chunk.length)})`,
      ).bind(this.userId, ...chunk).all<EventRow>()
      rows.push(...(results ?? []))
    }
    return rows
  }

  async membershipsFor(eventIds: readonly string[]): Promise<Map<string, string[]>> {
    const map = new Map<string, string[]>()
    for (const chunk of chunks(eventIds, SQL_CHUNK)) {
      const { results } = await this.db.prepare(
        `SELECT event_id, calendar_id FROM calendar_event_calendars
          WHERE user_id = ? AND event_id IN (${placeholders(chunk.length)})
          ORDER BY position ASC, calendar_id ASC`,
      ).bind(this.userId, ...chunk).all<{ event_id: string; calendar_id: string }>()
      for (const row of results ?? []) {
        const list = map.get(row.event_id)
        if (list) list.push(row.calendar_id)
        else map.set(row.event_id, [row.calendar_id])
      }
    }
    return map
  }

  async calendarAccess(ids: readonly string[]): Promise<Array<{ id: string; read_only: number }>> {
    const rows: Array<{ id: string; read_only: number }> = []
    for (const chunk of chunks(ids, SQL_CHUNK)) {
      const { results } = await this.db.prepare(
        `SELECT id, read_only FROM calendar_calendars
          WHERE user_id = ? AND id IN (${placeholders(chunk.length)})`,
      ).bind(this.userId, ...chunk).all<{ id: string; read_only: number }>()
      rows.push(...(results ?? []))
    }
    return rows
  }

  /**
   * Every named calendar must belong to this account. A client-facing write also refuses a set whose
   * calendars are all read-only (an imported/subscribed calendar), while import and sync paths may
   * write into one because the server, not the reader, owns that change.
   */
  async assertCalendarsForWrite(ids: readonly string[], allowReadOnly: boolean): Promise<void> {
    if (ids.length === 0) throw ApiError.badRequest('An event needs at least one calendar')
    if (ids.length > MAX_CALENDAR_IDS_PER_EVENT) {
      throw ApiError.badRequest(`An event may belong to at most ${MAX_CALENDAR_IDS_PER_EVENT} calendars`)
    }
    if (ids.some((id) => !isCalendarEntityId(id))) throw ApiError.badRequest('Invalid calendar id')
    const rows = await this.calendarAccess(ids)
    if (rows.length !== ids.length) throw ApiError.notFound('Calendar not found')
    if (!allowReadOnly && rows.some((row) => row.read_only === 1)) {
      throw ApiError.forbidden('The calendar is read-only')
    }
  }

  /** Whether this event can be written at all: every calendar it is in must be writable. */
  async assertEventWritable(eventId: string): Promise<void> {
    await this.assertEventsWritable([eventId])
  }

  /** Batch form of {@link assertEventWritable}: none of the events may sit in a read-only calendar. */
  async assertEventsWritable(eventIds: readonly string[]): Promise<void> {
    if (eventIds.length === 0) return
    const memberships = await this.membershipsFor(eventIds)
    const calendarIds = new Set<string>()
    for (const eventId of eventIds) {
      const ids = memberships.get(eventId) ?? []
      if (ids.length === 0) throw ApiError.notFound('Event calendar membership is missing')
      for (const id of ids) calendarIds.add(id)
    }
    const wanted = [...calendarIds]
    const rows = await this.calendarAccess(wanted)
    if (rows.length !== wanted.length) throw ApiError.notFound('Calendar not found')
    if (rows.some((row) => row.read_only === 1)) {
      throw ApiError.forbidden('The event belongs to a read-only calendar')
    }
  }

  /**
   * Fill the fields a write needs but the shared input shape leaves optional.
   *
   * Validation already supplies all of them; import/sync callers may not. The account's zone is read
   * only when a value without its own zone has to be placed on the timeline.
   */
  async fillTimeline(inputs: readonly CalendarEventWriteInput[]): Promise<TimelineEventWrite[]> {
    const needsZone = inputs.some((input) =>
      (input.startMs === undefined && input.start.timeZone === undefined)
      || (input.endMs === undefined && input.end.timeZone === undefined && input.start.timeZone === undefined))
    const zone = needsZone ? (await this.preferences()).timeZone : 'UTC'
    return inputs.map((input) => {
      const meta = { ...(input.meta ?? {}) }
      const hasLegacyAttendees = Object.prototype.hasOwnProperty.call(meta, 'attendees')
      const attendees = input.attendees === undefined
        ? (hasLegacyAttendees ? normalizeEventAttendees(meta.attendees) : undefined)
        : normalizeEventAttendees(input.attendees)
      delete meta.attendees
      const task = input.task === undefined || input.task === null
        ? null
        : {
            completed: input.task.completed === true,
            completedAt: input.task.completedAt ?? null,
            completedAtMs: (input.task as CalendarTaskWrite).completedAtMs
              ?? (input.task.completedAt
                ? temporalValueToEpochMs(input.task.completedAt, input.task.completedAt.timeZone ?? zone)
                : null),
            priority: input.task.priority ?? null,
          }
      const calendarIds = input.calendarIds
        ?? (input.calendarId === undefined ? [] : [input.calendarId])
      const metaRule = typeof meta.recurrenceRule === 'string' ? meta.recurrenceRule : null
      const startMs = input.startMs ?? temporalValueToEpochMs(input.start, input.start.timeZone ?? zone)
      const endMs = input.endMs ?? temporalValueToEpochMs(
        input.end,
        input.end.timeZone ?? input.start.timeZone ?? zone,
      )
      if (endMs < startMs) throw ApiError.badRequest('An event cannot end before it starts')
      const bothDates = input.start.type === 'date' && input.end.type === 'date'
      const allDay = input.allDay ?? bothDates
      if (allDay !== bothDates) {
        throw ApiError.badRequest('An all-day event must use date values for start and end')
      }
      return {
        ...input,
        description: input.description ?? '',
        kind: input.kind ?? 'event',
        task,
        conference: input.conference ?? null,
        startMs,
        endMs,
        allDay,
        calendarIds,
        meta,
        attendees,
        icon: input.icon ?? null,
        color: input.color ?? null,
        recurrenceRule: input.recurrenceRule === undefined ? metaRule : input.recurrenceRule,
        recurrenceParentId: input.recurrenceParentId ?? null,
        recurrenceId: input.recurrenceId ?? null,
        recurrenceCancelled: input.recurrenceCancelled === true,
        source: input.source ?? 'local',
        externalId: input.externalId ?? null,
      }
    })
  }

  async recurrenceOverrides(
    masterId: string,
  ): Promise<Array<{ id: string; recurrenceId: string | null; startMs: number }>> {
    const { results } = await this.db.prepare(
      `SELECT id, recurrence_id, start_ms FROM calendar_events
        WHERE user_id = ? AND recurrence_parent_id = ?`,
    ).bind(this.userId, masterId).all<{ id: string; recurrence_id: string | null; start_ms: number }>()
    return (results ?? []).map(row => ({
      id: row.id,
      recurrenceId: row.recurrence_id,
      startMs: Number(row.start_ms),
    }))
  }
}
