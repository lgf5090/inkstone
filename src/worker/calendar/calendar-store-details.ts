/** Event reminders, attendees, search and statement builders. */
import type { CalendarEventDto, CalendarSearchResultDto, CalendarAttendeeDto } from '@shared/calendar/model'
import { isCalendarAttendeeStatus, isSharedCalendarId, parseSharedCalendarId, MAX_REMINDERS_PER_EVENT, MAX_REMINDER_MINUTES, sharedCalendarId } from '@shared/calendar/model'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { normalizeEventAttendees } from './attendees'
import { EVENT_WRITE_COLUMNS, chunks, placeholders, toEventDto } from './calendar-store-helpers'
import { SQL_CHUNK } from './calendar-store-types'
import type { EventRow, TimelineEventWrite } from './calendar-store-types'
import { CalendarStoreEvents } from './calendar-store-events'
export abstract class CalendarStoreDetails extends CalendarStoreEvents {

  /** Park a one-off "remind me again" for an event. Replaces an earlier snooze on the same row. */
  async snoozeEvent(id: string, minutes: number, occurrenceStartMs?: number): Promise<{ notifyAt: number }> {
    const event = await this.getEvent(id)
    if (!event) throw ApiError.notFound('Event not found')
    if (occurrenceStartMs !== undefined && !event.recurrenceRule) {
      throw ApiError.badRequest('Only a recurring event can snooze one occurrence')
    }
    const now = Date.now()
    const notifyAt = now + minutes * 60_000
    await this.db.batch([
      this.db.prepare(
        'DELETE FROM calendar_reminder_snoozes WHERE user_id = ?1 AND event_id = ?2',
      ).bind(this.userId, id),
      this.db.prepare(
        `INSERT INTO calendar_reminder_snoozes
          (user_id, id, event_id, occurrence_start_ms, notify_at, created_at)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)`,
      ).bind(this.userId, newId(), id, occurrenceStartMs ?? null, notifyAt, now),
    ])
    return { notifyAt }
  }

  /** Minutes-before-start reminders set on these events, ascending, missing events left out. */
  async eventReminders(eventIds: readonly string[]): Promise<Map<string, number[]>> {
    const found = new Map<string, number[]>()
    for (const chunk of chunks(eventIds, SQL_CHUNK)) {
      const { results } = await this.db.prepare(
        `SELECT event_id, minutes FROM calendar_event_reminders
          WHERE user_id = ? AND event_id IN (${placeholders(chunk.length)})
          ORDER BY event_id ASC, minutes ASC`,
      ).bind(this.userId, ...chunk).all<{ event_id: string; minutes: number }>()
      for (const row of results ?? []) {
        const list = found.get(row.event_id)
        if (list) list.push(Number(row.minutes))
        else found.set(row.event_id, [Number(row.minutes)])
      }
    }
    return found
  }

  /**
   * Replace one event's reminders.
   *
   * A reminder belongs to the row, so the write carries the row's revision: setting a reminder on an
   * event somebody else just moved has to fail like any other stale write rather than stomp it.
   */
  async setEventReminders(
    id: string,
    minutes: readonly number[],
    rev: number,
  ): Promise<{ event: CalendarEventDto; reminders: number[] }> {
    const row = await this.eventRow(id)
    if (!row) throw ApiError.notFound('Event not found')
    if (row.rev !== rev) throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
    await this.assertEventWritable(id)
    const unique = [...new Set(minutes.map((value) => Number(value)))].sort((left, right) => left - right)
    if (unique.length > MAX_REMINDERS_PER_EVENT) {
      throw ApiError.badRequest(`An event may carry at most ${MAX_REMINDERS_PER_EVENT} reminders`)
    }
    for (const value of unique) {
      if (!Number.isInteger(value) || value < 0 || value > MAX_REMINDER_MINUTES) {
        throw ApiError.badRequest('Reminder minutes must be whole numbers of a week or less')
      }
    }
    const now = Date.now()
    const outcomes = await this.db.batch([
      this.db.prepare(
        `DELETE FROM calendar_event_reminders
          WHERE user_id = ?1 AND event_id = ?2
            AND EXISTS (SELECT 1 FROM calendar_events WHERE user_id = ?1 AND id = ?2 AND rev = ?3)`,
      ).bind(this.userId, id, rev),
      ...unique.map((value) => this.db.prepare(
        `INSERT INTO calendar_event_reminders (user_id, event_id, minutes, created_at)
         SELECT ?1, ?2, ?3, ?4
          WHERE EXISTS (SELECT 1 FROM calendar_events WHERE user_id = ?1 AND id = ?2 AND rev = ?5)`,
      ).bind(this.userId, id, value, now, rev)),
      this.db.prepare(
        `UPDATE calendar_events SET rev = rev + 1, updated_at = ?3
          WHERE user_id = ?1 AND id = ?2 AND rev = ?4`,
      ).bind(this.userId, id, now, rev),
    ])
    const bumped = outcomes[outcomes.length - 1]
    if (!bumped?.meta.changes) {
      throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
    }
    const event = await this.getEvent(id)
    if (!event) throw new Error('Event reminder update did not persist')
    return { event, reminders: unique }
  }

  /** Guest lists for a page of events, one query per chunk rather than one per event. */
  async eventAttendeesFor(eventIds: readonly string[]): Promise<Map<string, CalendarAttendeeDto[]>> {
    const found = new Map<string, CalendarAttendeeDto[]>()
    for (const chunk of chunks(eventIds, SQL_CHUNK)) {
      const { results } = await this.db.prepare(
        `SELECT event_id, email, name, status FROM calendar_event_attendees
          WHERE user_id = ? AND event_id IN (${placeholders(chunk.length)})
          ORDER BY event_id ASC, created_at ASC, email ASC`,
      ).bind(this.userId, ...chunk).all<{ event_id: string; email: string; name: string; status: string }>()
      for (const row of results ?? []) {
        const list = found.get(row.event_id) ?? []
        list.push({
          email: row.email,
          name: row.name,
          status: isCalendarAttendeeStatus(row.status) ? row.status : 'needs-action',
        })
        found.set(row.event_id, list)
      }
    }
    return found
  }

  /** The guest list of one event, in the order the reader wrote it. */
  async eventAttendees(eventId: string): Promise<CalendarAttendeeDto[]> {
    const { results } = await this.db.prepare(
      `SELECT email, name, status FROM calendar_event_attendees
        WHERE user_id = ? AND event_id = ?
        ORDER BY created_at ASC, email ASC`,
    ).bind(this.userId, eventId).all<{ email: string; name: string; status: string }>()
    return (results ?? []).map((row) => ({
      email: row.email,
      name: row.name,
      status: isCalendarAttendeeStatus(row.status) ? row.status : 'needs-action',
    }))
  }

  /** Replace one event's guest list. Same revision rule as the reminders: the row owns the list. */
  async setEventAttendees(
    id: string,
    attendees: readonly CalendarAttendeeDto[],
    rev: number,
  ): Promise<{ event: CalendarEventDto; attendees: CalendarAttendeeDto[] }> {
    const row = await this.eventRow(id)
    if (!row) throw ApiError.notFound('Event not found')
    await this.assertEventWritable(id)
    const now = Date.now()
    const normalized = normalizeEventAttendees(attendees)
    const statements = this.attendeeReplaceStatements(id, normalized, { id, rev })
    statements.push(this.db.prepare(
      `UPDATE calendar_events
          SET rev = rev + 1, updated_at = ?3,
              meta_json = CASE WHEN json_valid(meta_json) THEN json_remove(meta_json, '$.attendees') ELSE meta_json END
        WHERE user_id = ?1 AND id = ?2 AND rev = ?4`,
    ).bind(this.userId, id, now, rev))
    const outcomes = await this.db.batch(statements)
    if (!outcomes[outcomes.length - 1]?.meta.changes) {
      throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
    }
    const event = await this.getEvent(id)
    if (!event) throw new Error('Event attendee update did not persist')
    return { event, attendees: normalized }
  }

  /**
   * Title and description search across owned and accepted shared calendars.
   *
   * Plain word queries use FTS5 prefix matching; punctuation keeps the escaped LIKE behavior so `%`
   * and `_` remain literal. `truncated` is answered by fetching one row past the limit for each scope.
   */
  async searchEvents(
    q: string,
    limit: number,
    filters: {
      calendarIds?: readonly string[]
      fromMs?: number
      toMs?: number
      kind?: 'event' | 'task'
      attendee?: string
      location?: string
      recurring?: boolean
      taskStatus?: 'open' | 'done'
    } = {},
  ): Promise<{ results: CalendarSearchResultDto[]; truncated: boolean }> {
    const max = Math.min(Math.max(1, limit), 50)
    const requested = filters.calendarIds
    const ownedIds = requested?.filter(id => !isSharedCalendarId(id)) ?? []
    const sharedPairs = (requested?.filter(isSharedCalendarId) ?? []).flatMap((id) => {
      const parsed = parseSharedCalendarId(id)
      return parsed ? [[parsed.ownerId, parsed.calendarId] as const] : []
    })
    const wantsOwned = requested === undefined || ownedIds.length > 0
    const wantsShared = requested === undefined || sharedPairs.length > 0
    const ftsQuery = q && /^[\p{L}\p{N}\s]+$/u.test(q)
      ? q.split(/\s+/).filter(Boolean).map(token => `"${token.replaceAll('"', '""')}"*`).join(' AND ')
      : null
    const ftsJoin = ftsQuery ? 'JOIN calendar_events_fts ON calendar_events_fts.rowid = e.rowid' : ''
    const conditions: string[] = []
    const binds: Array<string | number> = []
    if (ftsQuery) {
      conditions.push('calendar_events_fts MATCH ?')
      binds.push(ftsQuery)
    } else if (q) {
      const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`
      conditions.push("(e.title LIKE ? ESCAPE '\\' OR e.description LIKE ? ESCAPE '\\')")
      binds.push(pattern, pattern)
    }
    if (filters.kind) {
      conditions.push('e.kind = ?')
      binds.push(filters.kind)
    }
    if (filters.attendee) {
      const pattern = `%${filters.attendee.replace(/[\\%_]/g, '\\$&')}%`
      conditions.push(`EXISTS (
        SELECT 1 FROM calendar_event_attendees a
         WHERE a.user_id = e.user_id AND a.event_id = e.id
           AND (a.email LIKE ? ESCAPE '\\' OR a.name LIKE ? ESCAPE '\\')
      )`)
      binds.push(pattern, pattern)
    }
    if (filters.location) {
      const pattern = `%${filters.location.replace(/[\\%_]/g, '\\$&')}%`
      conditions.push(`CASE WHEN json_valid(e.meta_json) THEN json_extract(e.meta_json, '$.location') END LIKE ? ESCAPE '\\'`)
      binds.push(pattern)
    }
    if (filters.recurring === true) conditions.push('e.recurrence_rule IS NOT NULL')
    if (filters.recurring === false) conditions.push('e.recurrence_rule IS NULL')
    if (filters.taskStatus === 'done') conditions.push("(e.kind = 'task' AND e.task_completed = 1)")
    if (filters.taskStatus === 'open') conditions.push("(e.kind = 'task' AND e.task_completed = 0)")
    if (filters.fromMs !== undefined) {
      conditions.push('e.start_ms >= ?')
      binds.push(filters.fromMs)
    }
    if (filters.toMs !== undefined) {
      conditions.push('e.start_ms <= ?')
      binds.push(filters.toMs)
    }
    const now = Date.now()
    const entries = new Map<string, { row: EventRow; ownerId: string; shared: boolean }>()
    const collect = (rows: EventRow[] | null | undefined, shared: boolean): void => {
      for (const row of rows ?? []) {
        const ownerId = shared ? row.user_id : this.userId
        const key = shared ? sharedCalendarId(ownerId, row.id) : row.id
        if (!entries.has(key)) entries.set(key, { row, ownerId, shared })
      }
    }
    if (wantsOwned) {
      const calendarFilter = requested === undefined
        ? '1=1'
        : ownedIds.length > 0
          ? `EXISTS (SELECT 1 FROM calendar_event_calendars m
                          WHERE m.user_id = e.user_id AND m.event_id = e.id
                            AND m.calendar_id IN (${placeholders(ownedIds.length)}))`
          : '0=1'
      const { results } = await this.db.prepare(
        `SELECT DISTINCT e.* FROM calendar_events e ${ftsJoin}
          WHERE ${[...conditions, 'e.user_id = ?', calendarFilter].join(' AND ')}
          ORDER BY CASE WHEN e.start_ms >= ? THEN 0 ELSE 1 END, ABS(e.start_ms - ?) ASC, e.start_ms ASC, e.id ASC
          LIMIT ?`,
      ).bind(...binds, this.userId, ...ownedIds, now, now, max + 1).all<EventRow>()
      collect(results, false)
    }
    if (wantsShared) {
      const pairChunks = sharedPairs.length > 0 ? chunks(sharedPairs, 40) : [[]]
      for (const pairChunk of pairChunks) {
        const sharedFilter = pairChunk.length > 0
          ? `(${pairChunk.map(() => '(c.user_id = ? AND m.calendar_id = ?)').join(' OR ')})`
          : requested === undefined ? '1=1' : '0=1'
        const pairValues = pairChunk.flatMap(([ownerId, calendarId]) => [ownerId, calendarId])
        const { results } = await this.db.prepare(
          `SELECT DISTINCT e.* FROM calendar_events e
             JOIN calendar_event_calendars m ON m.user_id = e.user_id AND m.event_id = e.id
             JOIN calendar_calendars c ON c.user_id = m.user_id AND c.id = m.calendar_id
             JOIN calendar_members mem ON mem.owner_user_id = c.user_id AND mem.calendar_id = c.id
             ${ftsJoin}
            WHERE ${[...conditions, "mem.member_user_id = ?", "mem.status = 'accepted'", sharedFilter].join(' AND ')}
            ORDER BY CASE WHEN e.start_ms >= ? THEN 0 ELSE 1 END, ABS(e.start_ms - ?) ASC, e.start_ms ASC, e.id ASC
            LIMIT ?`,
        ).bind(...binds, this.userId, ...pairValues, now, now, max + 1).all<EventRow>()
        collect(results, true)
      }
    }
    const ordered = [...entries.values()].sort((left, right) => {
      const leftFuture = left.row.start_ms >= now ? 0 : 1
      const rightFuture = right.row.start_ms >= now ? 0 : 1
      return leftFuture - rightFuture
        || Math.abs(left.row.start_ms - now) - Math.abs(right.row.start_ms - now)
        || left.row.start_ms - right.row.start_ms
        || left.row.id.localeCompare(right.row.id)
    })
    const truncated = ordered.length > max
    const page = ordered.slice(0, max)
    const ownedRows = page.filter(entry => !entry.shared)
    const ownedMemberships = await this.membershipsFor(ownedRows.map(entry => entry.row.id))
    const sharedIdsByOwner = new Map<string, string[]>()
    for (const entry of page) {
      if (!entry.shared) continue
      const ids = sharedIdsByOwner.get(entry.ownerId) ?? []
      ids.push(entry.row.id)
      sharedIdsByOwner.set(entry.ownerId, ids)
    }
    const sharedMemberships = new Map<string, string[]>()
    for (const [ownerId, ids] of sharedIdsByOwner) {
      for (const chunk of chunks(ids, SQL_CHUNK)) {
        const { results } = await this.db.prepare(
          `SELECT m.event_id, m.calendar_id FROM calendar_event_calendars m
             JOIN calendar_members mem ON mem.owner_user_id = m.user_id AND mem.calendar_id = m.calendar_id
            WHERE m.user_id = ? AND mem.member_user_id = ? AND mem.status = 'accepted'
              AND m.event_id IN (${placeholders(chunk.length)})
            ORDER BY m.position ASC, m.calendar_id ASC`,
        ).bind(ownerId, this.userId, ...chunk).all<{ event_id: string; calendar_id: string }>()
        for (const row of results ?? []) {
          if (requested !== undefined && !sharedPairs.some(([owner, calendarId]) => owner === ownerId && calendarId === row.calendar_id)) continue
          const key = sharedCalendarId(ownerId, row.event_id)
          const calendarIds = sharedMemberships.get(key) ?? []
          if (!calendarIds.includes(row.calendar_id)) calendarIds.push(row.calendar_id)
          sharedMemberships.set(key, calendarIds)
        }
      }
    }
    const calendarRefs = new Map<string, Set<string>>()
    for (const entry of page) {
      const rawIds = entry.shared
        ? sharedMemberships.get(sharedCalendarId(entry.ownerId, entry.row.id)) ?? []
        : ownedMemberships.get(entry.row.id) ?? []
      const refs = calendarRefs.get(entry.ownerId) ?? new Set<string>()
      for (const id of rawIds) refs.add(id)
      calendarRefs.set(entry.ownerId, refs)
    }
    const calendars = new Map<string, { name: string; color: string }>()
    for (const [ownerId, ids] of calendarRefs) {
      for (const chunk of chunks([...ids], SQL_CHUNK)) {
        const { results: found } = await this.db.prepare(
          `SELECT id, name, color FROM calendar_calendars
            WHERE user_id = ? AND id IN (${placeholders(chunk.length)})`,
        ).bind(ownerId, ...chunk).all<{ id: string; name: string; color: string }>()
        for (const row of found ?? []) calendars.set(`${ownerId}\u0000${row.id}`, { name: row.name, color: row.color })
      }
    }
    const answers: CalendarSearchResultDto[] = []
    for (const entry of page) {
      const rawIds = entry.shared
        ? sharedMemberships.get(sharedCalendarId(entry.ownerId, entry.row.id)) ?? []
        : ownedMemberships.get(entry.row.id) ?? []
      const calendar = rawIds.length > 0 ? calendars.get(`${entry.ownerId}\u0000${rawIds[0]}`) : undefined
      if (!calendar) continue
      const ids = entry.shared ? rawIds.map(id => sharedCalendarId(entry.ownerId, id)) : rawIds
      const event = toEventDto(entry.row, ids)
      answers.push({
        event: entry.shared ? { ...event, id: sharedCalendarId(entry.ownerId, entry.row.id), calendarId: ids[0] ?? '' } : event,
        calendarName: calendar.name,
        calendarColor: calendar.color,
      })
    }
    return { results: answers, truncated }
  }

  // ------------------------------------------------------------- statements

  eventWriteValues(input: TimelineEventWrite): unknown[] {
    return [
      input.title,
      input.description,
      input.kind,
      input.task ? (input.task.completed ? 1 : 0) : null,
      input.task?.completedAtMs ?? null,
      input.task?.completedAt ? JSON.stringify(input.task.completedAt) : null,
      input.task?.priority ?? null,
      input.conference ? JSON.stringify(input.conference) : null,
      input.start.value,
      input.start.type,
      input.start.timeZone ?? null,
      input.startMs,
      input.end.value,
      input.end.type,
      input.endMs,
      input.allDay ? 1 : 0,
      input.icon === null ? null : JSON.stringify(input.icon),
      input.color,
      JSON.stringify(input.meta),
      input.recurrenceRule,
      input.recurrenceParentId,
      input.recurrenceId,
      input.recurrenceCancelled ? 1 : 0,
      input.source,
      input.calendarIds[0] ?? '',
      input.externalId,
    ]
  }

  insertEventStatement(
    input: TimelineEventWrite,
    id: string,
    now: number,
    batchKey: string | null,
    guard?: { id: string; rev: number },
  ): D1PreparedStatement {
    const values = placeholders(EVENT_WRITE_COLUMNS.length)
    const target = guard
      ? `SELECT ?, ?, ${values}, ?, ?, ?, 1
           WHERE EXISTS (SELECT 1 FROM calendar_events WHERE user_id = ? AND id = ? AND rev = ?)`
      : `VALUES (?, ?, ${values}, ?, ?, ?, 1)`
    return this.db.prepare(
      `INSERT INTO calendar_events (
         user_id, id, ${EVENT_WRITE_COLUMNS.join(', ')}, batch_key, created_at, updated_at, rev
       ) ${target}`,
    ).bind(
      this.userId, id, ...this.eventWriteValues(input), batchKey, now, now,
      ...(guard ? [this.userId, guard.id, guard.rev] : []),
    )
  }

  upsertEventStatement(input: TimelineEventWrite, id: string, now: number): D1PreparedStatement {
    const updates = EVENT_WRITE_COLUMNS.map((column) => `${column} = excluded.${column}`).join(', ')
    const revGuard = input.rev === undefined ? '' : 'WHERE calendar_events.rev = ?'
    return this.db.prepare(
      `INSERT INTO calendar_events (
         user_id, id, ${EVENT_WRITE_COLUMNS.join(', ')}, batch_key, created_at, updated_at, rev
       ) VALUES (?, ?, ${placeholders(EVENT_WRITE_COLUMNS.length)}, NULL, ?, ?, 1)
       ON CONFLICT(user_id, id) DO UPDATE SET
         ${updates}, updated_at = excluded.updated_at, rev = calendar_events.rev + 1
         ${revGuard}`,
    ).bind(this.userId, id, ...this.eventWriteValues(input), now, now, ...(input.rev === undefined ? [] : [input.rev]))
  }

  updateEventStatement(input: TimelineEventWrite, rev: number, now: number): D1PreparedStatement {
    const assignments = EVENT_WRITE_COLUMNS.map((column) => `${column} = ?`).join(', ')
    return this.db.prepare(
      `UPDATE calendar_events SET ${assignments}, updated_at = ?, rev = rev + 1
        WHERE user_id = ? AND id = ? AND rev = ?`,
    ).bind(...this.eventWriteValues(input), now, this.userId, input.id!, rev)
  }

  attendeeReplaceStatements(
    eventId: string,
    attendees: readonly CalendarAttendeeDto[],
    guard?: { id: string; rev: number },
  ): D1PreparedStatement[] {
    const now = Date.now()
    const guardedDelete = guard
      ? `AND EXISTS (SELECT 1 FROM calendar_events WHERE user_id = ?1 AND id = ?4 AND rev = ?3)`
      : ''
    const deleteStatement = this.db.prepare(
      `DELETE FROM calendar_event_attendees WHERE user_id = ?1 AND event_id = ?2 ${guardedDelete}`,
    ).bind(this.userId, eventId, ...(guard ? [guard.rev, guard.id] : []))
    const insertStatement = guard
      ? this.db.prepare(
        `INSERT INTO calendar_event_attendees (user_id, event_id, email, name, status, created_at)
         SELECT ?1, ?2, json_extract(guest.value, '$.email'), json_extract(guest.value, '$.name'),
                json_extract(guest.value, '$.status'), ?3 + guest.key
           FROM json_each(?4) AS guest
          WHERE EXISTS (SELECT 1 FROM calendar_events WHERE user_id = ?1 AND id = ?6 AND rev = ?5)`,
      ).bind(this.userId, eventId, now, JSON.stringify(attendees), guard.rev, guard.id)
      : this.db.prepare(
        `INSERT INTO calendar_event_attendees (user_id, event_id, email, name, status, created_at)
         SELECT ?1, ?2, json_extract(guest.value, '$.email'), json_extract(guest.value, '$.name'),
                json_extract(guest.value, '$.status'), ?3 + guest.key
           FROM json_each(?4) AS guest`,
      ).bind(this.userId, eventId, now, JSON.stringify(attendees))
    return [deleteStatement, insertStatement]
  }

  membershipInsertStatements(
    eventId: string,
    calendarIds: readonly string[],
    rev?: number,
    guardEventId = eventId,
  ): D1PreparedStatement[] {
    return calendarIds.map((calendarId, position) => rev === undefined
      ? this.db.prepare(
        `INSERT INTO calendar_event_calendars (user_id, event_id, calendar_id, position)
         VALUES (?, ?, ?, ?)`,
      ).bind(this.userId, eventId, calendarId, position)
      : this.db.prepare(
        `INSERT INTO calendar_event_calendars (user_id, event_id, calendar_id, position)
         SELECT ?, ?, ?, ?
          WHERE EXISTS (SELECT 1 FROM calendar_events WHERE user_id = ? AND id = ? AND rev = ?)`,
      ).bind(this.userId, eventId, calendarId, position, this.userId, guardEventId, rev))
  }
}
