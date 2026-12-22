/** Event creation, patching, deletion and recurrence update methods. */
import type { CalendarEventDto } from '@shared/calendar/model'
import { isCalendarEntityId, isCalendarSource, MAX_EVENTS_PER_BATCH, temporalValueToEpochMs } from '@shared/calendar/model'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { storedObject } from '../lib/json'
import { normalizeEventAttendees } from './attendees'
import { eventAttachmentDeleteStatements } from './attachments'
import { attachmentCleanupTargetSql } from '../attachments/keys'
import { asKind, asPriority, chunks, conflictFromWrite, partitionMetaDates, placeholders, readCompletedAt, readConferenceJson, readIcon, readMetaDates, shiftTemporal, splitRule, temporalFromRow, temporalKey, toEventDto } from './calendar-store-helpers'
import { EXTERNAL_MATCH_CHUNK, MAX_BATCH_STATEMENTS, SQL_CHUNK } from './calendar-store-types'
import type { CalendarEventPatchInput, CalendarEventWriteInput, CalendarTaskWrite, EventRow, RecurrenceChangeWrite, TimelineEventWrite } from './calendar-store-types'
import { CalendarStoreEventsBase } from './calendar-store-events-base'
export abstract class CalendarStoreEventsWrite extends CalendarStoreEventsBase {

  async createEvent(incoming: CalendarEventWriteInput): Promise<CalendarEventDto> {
    if (incoming.id !== undefined && !isCalendarEntityId(incoming.id)) {
      throw ApiError.badRequest('Invalid event id')
    }
    const input = (await this.fillTimeline([incoming]))[0]!
    await this.assertCalendarsForWrite(input.calendarIds, false)
    const id = input.id ?? newId()
    const duplicate = await this.db.prepare(
      `SELECT 1 AS present FROM calendar_events WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, id).first<{ present: number }>()
    if (duplicate) throw ApiError.conflict('An event with that id already exists')
    const now = Date.now()
    const statements: D1PreparedStatement[] = [this.insertEventStatement(input, id, now, null)]
    statements.push(...this.membershipInsertStatements(id, input.calendarIds))
    statements.push(...this.attendeeReplaceStatements(id, input.attendees ?? []))
    try {
      await this.db.batch(statements)
    } catch (error) {
      conflictFromWrite(error, 'An event with that id or external id already exists')
    }
    const event = await this.getEvent(id)
    if (!event) throw new Error('Event create did not persist')
    return event
  }

  /**
   * Create or upsert up to 200 events as a small number of D1 batches.
   *
   * `batch_key` names every row this call created, so a failure in a later chunk can remove the rows
   * earlier chunks committed. Rows an upsert merely updated keep their old key and are never removed
   * by that cleanup.
   */
  async createEvents(
    inputs: readonly CalendarEventWriteInput[],
    mode: 'create' | 'upsert',
    options: { allowReadOnly?: boolean; requireRevision?: boolean; preserveAttendees?: boolean } = {},
  ): Promise<CalendarEventDto[]> {
    if (inputs.length === 0) throw ApiError.badRequest('A batch needs at least one event')
    if (inputs.length > MAX_EVENTS_PER_BATCH) {
      throw ApiError.badRequest(`A batch may hold at most ${MAX_EVENTS_PER_BATCH} events`)
    }
    if (inputs.some((input) => input.id !== undefined && !isCalendarEntityId(input.id))) {
      throw ApiError.badRequest('Invalid event id')
    }
    const timelineInputs = await this.fillTimeline(inputs)
    const calendarIds = [...new Set(timelineInputs.flatMap((input) => input.calendarIds))]
    // A provider sync writes its own remote events into a read-only calendar; a local edit must not.
    // Choosing the branch from each input's source/external identity keeps batch import from becoming
    // a general read-only bypass.
    const readOnlySources = timelineInputs.length > 0
      && timelineInputs.every((input) => input.source !== 'local' && input.externalId !== null)
    await this.assertCalendarsForWrite(calendarIds, options.allowReadOnly === true || readOnlySources)
    if (mode === 'upsert' && options.requireRevision === true
      && timelineInputs.some((input) => input.rev === undefined)) {
      throw ApiError.badRequest('Every upsert event must include the revision it replaces')
    }

    const existingIds = new Set<string>()
    for (const chunk of chunks(timelineInputs.map((input) => input.id).filter((id): id is string => Boolean(id)), SQL_CHUNK)) {
      const { results } = await this.db.prepare(
        `SELECT id FROM calendar_events WHERE user_id = ? AND id IN (${placeholders(chunk.length)})`,
      ).bind(this.userId, ...chunk).all<{ id: string }>()
      for (const row of results ?? []) existingIds.add(row.id)
    }
    if (mode === 'create') {
      const duplicate = timelineInputs.find((input) => input.id !== undefined && existingIds.has(input.id))
      if (duplicate) throw ApiError.conflict('An event with that id already exists')
    }

    const externalMatch = new Map<string, string>()
    const externalKey = (input: Pick<TimelineEventWrite, 'source' | 'externalId' | 'calendarIds'>): string =>
      `${input.source}\u0000${input.calendarIds[0] ?? ''}\u0000${input.externalId ?? ''}`
    const externalKeys = [...new Set(timelineInputs
      .filter((input) => input.externalId !== null)
      .map((input) => externalKey(input)))]
    for (const chunk of chunks(externalKeys, EXTERNAL_MATCH_CHUNK)) {
      const triples = chunk.map((key) => key.split('\u0000') as [string, string, string])
      const clauses = triples.map(() => '(calendar_source = ? AND external_scope = ? AND external_id = ?)').join(' OR ')
      const { results } = await this.db.prepare(
        `SELECT id, calendar_source, external_scope, external_id FROM calendar_events
          WHERE user_id = ? AND (${clauses})`,
      ).bind(this.userId, ...triples.flat()).all<{
        id: string
        calendar_source: string
        external_scope: string
        external_id: string
      }>()
      for (const row of results ?? []) {
        externalMatch.set(
          `${row.calendar_source}\u0000${row.external_scope}\u0000${row.external_id}`,
          row.id,
        )
      }
    }

    const batchKey = newId()
    const now = Date.now()
    const resolved: Array<{ input: TimelineEventWrite; id: string }> = timelineInputs.map((input) => {
      const matched = input.externalId === null
        ? undefined
        : externalMatch.get(externalKey(input))
      return { input, id: input.id ?? matched ?? newId() }
    })
    if (mode === 'upsert') {
      // An upsert by id may come from a client that does not carry the remote identity at all.
      // Keep the stored source/external id rather than turning a remote event into a local one.
      const existingRows = await this.eventRowsByIds(resolved.map((entry) => entry.id))
      const existingById = new Map(existingRows.map((row) => [row.id, row]))
      if (existingRows.length > 0 && options.allowReadOnly !== true && !readOnlySources) {
        // An upsert rewrites the whole row and replaces its memberships, so the calendars it is
        // leaving must be writable too — checking only the requested targets would let a client
        // pull an event out of a read-only calendar by overwriting it by id.
        await this.assertEventsWritable(existingRows.map((row) => row.id))
      }
      for (const entry of resolved) {
        const row = existingById.get(entry.id)
        if (!row) continue
        if (entry.input.rev !== undefined && entry.input.rev !== row.rev) {
          throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
        }
        entry.input = {
          ...entry.input,
          source: entry.input.source === 'local' && row.calendar_source !== 'local'
            ? (isCalendarSource(row.calendar_source) ? row.calendar_source : entry.input.source)
            : entry.input.source,
          externalId: entry.input.externalId ?? row.external_id,
        }
      }
    }

    const statements: D1PreparedStatement[][] = []
    const guardedUpdates = new Set<D1PreparedStatement>()
    for (const { input, id } of resolved) {
      const group: D1PreparedStatement[] = []
      const exists = existingIds.has(id) || externalMatch.get(externalKey(input)) === id
      if (exists && mode === 'upsert') {
        const update = this.upsertEventStatement(input, id, now)
        group.push(update)
        if (input.rev !== undefined) guardedUpdates.add(update)
        const replacedRev = input.rev === undefined ? undefined : input.rev + 1
        group.push(this.db.prepare(
          replacedRev === undefined
            ? `DELETE FROM calendar_event_calendars WHERE user_id = ?1 AND event_id = ?2`
            : `DELETE FROM calendar_event_calendars
                WHERE user_id = ?1 AND event_id = ?2
                  AND EXISTS (SELECT 1 FROM calendar_events
                               WHERE user_id = ?1 AND id = ?2 AND rev = ?3 AND updated_at = ?4)`,
        ).bind(this.userId, id, ...(replacedRev === undefined ? [] : [replacedRev, now])))
      } else {
        group.push(this.insertEventStatement(input, id, now, batchKey))
      }
      group.push(...this.membershipInsertStatements(
        id,
        input.calendarIds,
        exists && mode === 'upsert' && input.rev !== undefined ? input.rev + 1 : undefined,
      ))
      if (options.preserveAttendees !== true && (!exists || input.attendees !== undefined)) {
        group.push(...this.attendeeReplaceStatements(
          id,
          input.attendees ?? [],
          exists && mode === 'upsert' && input.rev !== undefined ? { id, rev: input.rev + 1 } : undefined,
        ))
      }
      statements.push(group)
    }

    try {
      // One event's statements stay together: a chunk boundary inside a membership rewrite would let
      // a later chunk fail after removing an existing event's rows.
      const chunksOfStatements: D1PreparedStatement[][] = []
      let current: D1PreparedStatement[] = []
      for (const group of statements) {
        if (current.length > 0 && current.length + group.length > MAX_BATCH_STATEMENTS) {
          chunksOfStatements.push(current)
          current = []
        }
        current.push(...group)
      }
      if (current.length > 0) chunksOfStatements.push(current)
      for (const chunk of chunksOfStatements) {
        const outcomes = await this.db.batch(chunk)
        if (outcomes.some((outcome, index) => guardedUpdates.has(chunk[index]!) && Number(outcome.meta.changes) !== 1)) {
          throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
        }
      }
    } catch (error) {
      // Best-effort cleanup: failing to remove the staging rows must not mask the write error that
      // sent us here, but it is worth a log line because a retry would collide with them.
      try {
        await this.db.batch([
          this.db.prepare(
            `DELETE FROM calendar_event_calendars
              WHERE user_id = ?1 AND event_id IN (
                SELECT id FROM calendar_events WHERE user_id = ?1 AND batch_key = ?2
              )`,
          ).bind(this.userId, batchKey),
          this.db.prepare(
            `DELETE FROM calendar_event_attendees
              WHERE user_id = ?1 AND event_id IN (
                SELECT id FROM calendar_events WHERE user_id = ?1 AND batch_key = ?2
              )`,
          ).bind(this.userId, batchKey),
          this.db.prepare(
            `DELETE FROM calendar_events WHERE user_id = ?1 AND batch_key = ?2`,
          ).bind(this.userId, batchKey),
        ])
      } catch (cleanupError) {
        console.error('[inkstone] Calendar batch cleanup failed:', cleanupError)
      }
      conflictFromWrite(error, 'An event with that id or external id already exists')
    }

    const rows = await this.eventRowsByIds(resolved.map((entry) => entry.id))
    const byId = new Map(rows.map((row) => [row.id, row]))
    const memberships = await this.membershipsFor(resolved.map((entry) => entry.id))
    return resolved.map(({ id }) => {
      const row = byId.get(id)
      if (!row) throw new Error('Event batch write did not persist')
      return toEventDto(row, memberships.get(id) ?? [])
    })
  }

  async mergeEventPatch(
    id: string,
    row: EventRow,
    patch: CalendarEventPatchInput,
  ): Promise<TimelineEventWrite> {
    const start = patch.start ?? temporalFromRow(row.start_value, row.start_type, row.time_zone)
    const end = patch.end ?? temporalFromRow(row.end_value, row.end_type, row.time_zone)
    const needsZone = (patch.start !== undefined && patch.startMs === undefined)
      || (patch.end !== undefined && patch.endMs === undefined)
    const zone = needsZone ? (await this.preferences()).timeZone : null
    const startMs = patch.start
      ? patch.startMs ?? temporalValueToEpochMs(patch.start, patch.start.timeZone ?? zone ?? 'UTC')
      : row.start_ms
    const endMs = patch.end
      ? patch.endMs ?? temporalValueToEpochMs(
        patch.end,
        patch.end.timeZone ?? patch.start?.timeZone ?? zone ?? 'UTC',
      )
      : row.end_ms
    const allDay = patch.allDay ?? row.all_day === 1
    if (allDay !== (start.type === 'date' && end.type === 'date')) {
      throw ApiError.badRequest('All-day events must use date values for start and end')
    }
    if (endMs < startMs) throw ApiError.badRequest('An event cannot end before it starts')

    let meta = { ...(patch.meta ?? storedObject(row.meta_json)) }
    const hasLegacyAttendees = Object.prototype.hasOwnProperty.call(meta, 'attendees')
    const attendees = patch.attendees === undefined
      ? (hasLegacyAttendees ? normalizeEventAttendees(meta.attendees) : undefined)
      : normalizeEventAttendees(patch.attendees)
    delete meta.attendees
    let recurrenceRule = row.recurrence_rule
    if (patch.recurrenceRule !== undefined) {
      recurrenceRule = patch.recurrenceRule
      meta = { ...meta }
      if (recurrenceRule) meta.recurrenceRule = recurrenceRule
      else delete meta.recurrenceRule
    } else if (patch.meta !== undefined) {
      const fromMeta = meta.recurrenceRule
      recurrenceRule = typeof fromMeta === 'string' ? fromMeta : null
    }

    const task = patch.task !== undefined
      ? patch.task
      : row.task_completed === null && row.task_completed_at_value === null && row.task_priority === null
        ? null
        : {
            completed: row.task_completed === 1,
            completedAt: readCompletedAt(row.task_completed_at_value),
            completedAtMs: row.task_completed_at ?? null,
            priority: asPriority(row.task_priority),
          } satisfies CalendarTaskWrite
    const conference = patch.conference !== undefined
      ? patch.conference
      : row.conference_json
        ? readConferenceJson(row.conference_json)
        : null
    const icon = patch.icon !== undefined ? patch.icon : readIcon(row.icon_json)
    const color = patch.color !== undefined ? patch.color : row.color
    const calendarIds = patch.calendarIds ?? (await this.membershipsFor([id])).get(id) ?? []
    if (patch.calendarIds) await this.assertCalendarsForWrite(patch.calendarIds, false)

    return {
      id,
      title: patch.title ?? row.title,
      description: patch.description ?? row.description,
      kind: patch.kind ?? asKind(row.kind),
      task,
      conference,
      start,
      end,
      startMs,
      endMs,
      allDay,
      calendarIds,
      meta,
      attendees,
      icon,
      color,
      recurrenceRule,
      recurrenceParentId: row.recurrence_parent_id,
      recurrenceId: row.recurrence_id,
      recurrenceCancelled: patch.recurrenceCancelled ?? row.recurrence_cancelled === 1,
      source: isCalendarSource(row.calendar_source) ? row.calendar_source : 'local',
      externalId: row.external_id,
    }
  }

  async updateEvent(id: string, patch: CalendarEventPatchInput): Promise<CalendarEventDto> {
    const row = await this.eventRow(id)
    if (!row) throw ApiError.notFound('Event not found')
    if (row.rev !== patch.rev) throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
    await this.assertEventWritable(id)
    const merged = await this.mergeEventPatch(id, row, patch)
    const now = Date.now()
    const nextRev = patch.rev + 1
    const statements: D1PreparedStatement[] = [this.updateEventStatement(merged, patch.rev, now)]
    if (patch.calendarIds) {
      statements.push(this.db.prepare(
        `DELETE FROM calendar_event_calendars
          WHERE user_id = ?1 AND event_id = ?2
            AND EXISTS (SELECT 1 FROM calendar_events WHERE user_id = ?1 AND id = ?2 AND rev = ?3)`,
      ).bind(this.userId, id, nextRev))
      statements.push(...this.membershipInsertStatements(id, patch.calendarIds, nextRev))
    }
    if (merged.attendees !== undefined) {
      statements.push(...this.attendeeReplaceStatements(id, merged.attendees, { id, rev: nextRev }))
    }
    const outcomes = await this.db.batch(statements)
    if (!outcomes[0]?.meta.changes) {
      throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
    }
    const event = await this.getEvent(id)
    if (!event) throw new Error('Event update did not persist')
    return event
  }

  async deleteEvent(id: string, rev: number): Promise<void> {
    const row = await this.eventRow(id)
    if (!row) throw ApiError.notFound('Event not found')
    if (row.rev !== rev) throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
    await this.assertEventWritable(id)
    const overrides = await this.recurrenceOverrides(id)
    for (const override of overrides) {
      const event = await this.getEvent(override.id)
      if (event) await this.deleteEvent(event.id, event.rev)
    }
    const outcomes = await this.db.batch(this.eventDeleteStatements(id, rev))
    // The event row is deleted last, so its outcome is the one that says whether the rev still held.
    if (!outcomes[outcomes.length - 1]?.meta.changes) {
      throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
    }
  }

  async removeEventMembershipsAndDeleteOrphans(
    calendarId: string,
    eventIds: readonly string[],
  ): Promise<number> {
    if (eventIds.length === 0) return 0
    let removed = 0
    for (const ids of chunks(eventIds, SQL_CHUNK)) {
      const eventParams = ids.map((_, index) => `?${index + 2}`).join(', ')
      const membershipParams = ids.map((_, index) => `?${index + 3}`).join(', ')
      const orphans = `SELECT e.id FROM calendar_events e
                        WHERE e.user_id = ?1 AND e.id IN (${eventParams})
                          AND NOT EXISTS (SELECT 1 FROM calendar_event_calendars m
                                           WHERE m.user_id = e.user_id AND m.event_id = e.id)`
      const nowParam = `?${ids.length + 2}`
      const outcomes = await this.db.batch([
        this.db.prepare(
          `DELETE FROM calendar_event_calendars
            WHERE user_id = ?1 AND calendar_id = ?2 AND event_id IN (${membershipParams})`,
        ).bind(this.userId, calendarId, ...ids),
        this.db.prepare(
          `DELETE FROM calendar_reminder_snoozes
            WHERE user_id = ?1 AND event_id IN (${orphans})`,
        ).bind(this.userId, ...ids),
        this.db.prepare(
          `DELETE FROM calendar_event_reminders
            WHERE user_id = ?1 AND event_id IN (${orphans})`,
        ).bind(this.userId, ...ids),
        this.db.prepare(
          `DELETE FROM calendar_event_attendees
            WHERE user_id = ?1 AND event_id IN (${orphans})`,
        ).bind(this.userId, ...ids),
        this.db.prepare(
          `INSERT OR IGNORE INTO attachment_cleanup (object_key, user_id, created_at)
           SELECT ${attachmentCleanupTargetSql('a.storage', 'a.object_key')}, ?1, ${nowParam}
             FROM attachments a
             JOIN calendar_event_attachments l ON l.user_id = a.user_id AND l.attachment_id = a.id
            WHERE l.user_id = ?1 AND l.event_id IN (${orphans}) AND a.object_key IS NOT NULL`,
        ).bind(this.userId, ...ids, Date.now()),
        this.db.prepare(
          `DELETE FROM attachments WHERE user_id = ?1 AND scope = 'calendar' AND id IN (
             SELECT attachment_id FROM calendar_event_attachments
              WHERE user_id = ?1 AND event_id IN (${orphans})
           )`,
        ).bind(this.userId, ...ids),
        this.db.prepare(
          `DELETE FROM calendar_event_attachments
            WHERE user_id = ?1 AND event_id IN (${orphans})`,
        ).bind(this.userId, ...ids),
        this.db.prepare(
          `DELETE FROM calendar_events WHERE user_id = ?1 AND id IN (${orphans})`,
        ).bind(this.userId, ...ids),
      ])
      removed += Number(outcomes.at(-1)?.meta.changes ?? 0)
    }
    return removed
  }

  /**
   * Apply an edit aimed at one occurrence of a series.
   *
   * "This" writes an override row and hides the master occurrence with EXDATE; "following" truncates
   * the master and starts a new series at the occurrence; "all" edits or deletes the master itself.
   */
  async applyRecurrenceChange(
    masterId: string,
    change: RecurrenceChangeWrite,
  ): Promise<{ masterId: string | null }> {
    const master = await this.getEvent(masterId)
    if (!master) throw ApiError.notFound('Event not found')
    if (!master.recurrenceRule) throw ApiError.badRequest('The event does not repeat')
    if (master.rev !== change.rev) throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
    await this.assertEventWritable(masterId)
    const row = await this.eventRow(masterId)
    if (!row) throw ApiError.notFound('Event not found')
    const masterAttendees = await this.eventAttendees(masterId)
    const zone = (await this.preferences()).timeZone
    const occurrenceStartMs = temporalValueToEpochMs(
      change.occurrenceStart,
      change.occurrenceStart.timeZone ?? zone,
    )
    const occurrenceEndMs = temporalValueToEpochMs(
      change.occurrenceEnd,
      change.occurrenceEnd.timeZone ?? change.occurrenceStart.timeZone ?? zone,
    )
    if (occurrenceEndMs < occurrenceStartMs) throw ApiError.badRequest('An event cannot end before it starts')
    const key = temporalKey(change.occurrenceStart)
    const now = Date.now()
    const masterStatement = async (patch: CalendarEventPatchInput): Promise<D1PreparedStatement> => {
      const merged = await this.mergeEventPatch(masterId, row, { ...patch, rev: change.rev })
      return this.updateEventStatement(merged, change.rev, now)
    }
    const deleteSeries = async (): Promise<{ masterId: null }> => {
      const outcomes = await this.db.batch([
        ...this.recurrenceOverrideDeleteStatements(masterId, change.rev, '', [], now),
        ...this.eventDeleteStatements(masterId, change.rev),
      ])
      if (!outcomes.at(-1)?.meta.changes) {
        throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
      }
      return { masterId: null }
    }

    if (change.scope === 'all') {
      if (change.action === 'cancel') return deleteSeries()
      const patch = { ...change.patch!, rev: change.rev }
      if (change.patch?.start && change.patch.startMs !== undefined) {
        patch.start = shiftTemporal(master.start, change.occurrenceStart, change.patch.start, zone)
        patch.startMs = temporalValueToEpochMs(patch.start, zone)
        patch.end = shiftTemporal(master.end, change.occurrenceStart, change.patch.start, zone)
        patch.endMs = temporalValueToEpochMs(patch.end, zone)
      }
      await this.updateEvent(masterId, patch)
      return { masterId }
    }

    if (change.scope === 'this') {
      const meta: Record<string, unknown> = { ...master.meta }
      const exdates = readMetaDates(meta, 'exdates')
      if (!exdates.some(value => temporalKey(value) === key)) exdates.push(change.occurrenceStart)
      meta.exdates = exdates
      const statements = this.recurrenceOverrideDeleteStatements(
        masterId, change.rev, 'AND recurrence_id = ?4', [key], now,
      )
      if (change.action === 'update') {
        const patch = change.patch!
        const exceptionMeta: Record<string, unknown> = { ...master.meta, recurrenceId: change.occurrenceStart }
        delete exceptionMeta.recurrenceRule
        delete exceptionMeta.exdates
        delete exceptionMeta.rdates
        const exceptionId = newId()
        const exception = (await this.fillTimeline([{
          title: patch.title ?? master.title,
          description: patch.description ?? master.description,
          kind: patch.kind ?? master.kind,
          task: master.task,
          conference: patch.conference !== undefined ? patch.conference : master.conference,
          start: patch.start ?? change.occurrenceStart,
          end: patch.end ?? change.occurrenceEnd,
          allDay: patch.allDay ?? change.occurrenceStart.type === 'date',
          calendarIds: master.calendarIds,
          meta: exceptionMeta,
          icon: master.icon,
          color: patch.color !== undefined ? patch.color : master.color,
          recurrenceParentId: masterId,
          recurrenceId: key,
          recurrenceRule: null,
          source: 'local',
        }]))[0]!
        statements.push(
          this.insertEventStatement(exception, exceptionId, now, null, { id: masterId, rev: change.rev }),
          ...this.membershipInsertStatements(exceptionId, exception.calendarIds, change.rev, masterId),
          ...this.attendeeReplaceStatements(
            exceptionId,
            patch.attendees ?? masterAttendees,
            { id: masterId, rev: change.rev },
          ),
        )
      }
      statements.push(await masterStatement({ rev: change.rev, meta, recurrenceRule: master.recurrenceRule }))
      const outcomes = await this.db.batch(statements)
      if (!outcomes.at(-1)?.meta.changes) {
        throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
      }
      return { masterId }
    }

    const rule = master.recurrenceRule.replace(/^RRULE:/i, '').trim()
    const split = splitRule(rule, master.start, change.occurrenceStart, zone)
    const partitioned = partitionMetaDates(master.meta, occurrenceStartMs, zone)
    if (change.action === 'cancel') {
      if (split.pastCount === 0) return deleteSeries()
      const outcomes = await this.db.batch([
        ...this.recurrenceOverrideDeleteStatements(
          masterId, change.rev, 'AND start_ms >= ?4', [occurrenceStartMs], now,
        ),
        await masterStatement({ rev: change.rev, recurrenceRule: split.past, meta: partitioned.past }),
      ])
      if (!outcomes.at(-1)?.meta.changes) {
        throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
      }
      return { masterId }
    }

    const patch = change.patch!
    if (split.pastCount === 0) {
      await this.updateEvent(masterId, { ...patch, rev: change.rev })
      return { masterId }
    }
    const seriesId = newId()
    const series = (await this.fillTimeline([{
      title: patch.title ?? master.title,
      description: patch.description ?? master.description,
      kind: patch.kind ?? master.kind,
      task: master.task,
      conference: patch.conference !== undefined ? patch.conference : master.conference,
      start: patch.start ?? change.occurrenceStart,
      end: patch.end ?? change.occurrenceEnd,
      allDay: patch.allDay ?? change.occurrenceStart.type === 'date',
      calendarIds: master.calendarIds,
      meta: partitioned.future,
      icon: master.icon,
      color: patch.color !== undefined ? patch.color : master.color,
      recurrenceRule: split.future,
      source: 'local',
    }]))[0]!
    const outcomes = await this.db.batch([
      this.db.prepare(
        `UPDATE calendar_events
            SET recurrence_parent_id = ?1, rev = rev + 1, updated_at = ?2
          WHERE user_id = ?3 AND recurrence_parent_id = ?4 AND start_ms >= ?5
            AND EXISTS (SELECT 1 FROM calendar_events WHERE user_id = ?3 AND id = ?4 AND rev = ?6)`,
      ).bind(seriesId, now, this.userId, masterId, occurrenceStartMs, change.rev),
      this.insertEventStatement(series, seriesId, now, null, { id: masterId, rev: change.rev }),
      ...this.membershipInsertStatements(seriesId, series.calendarIds, change.rev, masterId),
      ...this.attendeeReplaceStatements(
        seriesId,
        patch.attendees ?? masterAttendees,
        { id: masterId, rev: change.rev },
      ),
      await masterStatement({ rev: change.rev, recurrenceRule: split.past, meta: partitioned.past }),
    ])
    if (!outcomes.at(-1)?.meta.changes) {
      throw ApiError.conflict('The event changed elsewhere. Refresh and try again')
    }
    return { masterId: seriesId }
  }

  recurrenceOverrideDeleteStatements(
    masterId: string,
    masterRev: number,
    predicate: string,
    params: readonly (string | number)[],
    now: number,
  ): D1PreparedStatement[] {
    const targets = `SELECT id FROM calendar_events
                      WHERE user_id = ?1 AND recurrence_parent_id = ?2 ${predicate}`
    const guard = 'EXISTS (SELECT 1 FROM calendar_events WHERE user_id = ?1 AND id = ?2 AND rev = ?3)'
    const nowParam = `?${4 + params.length}`
    const values = [this.userId, masterId, masterRev, ...params]
    return [
      this.db.prepare(
        `DELETE FROM calendar_event_calendars
          WHERE user_id = ?1 AND event_id IN (${targets}) AND ${guard}`,
      ).bind(...values),
      this.db.prepare(
        `DELETE FROM calendar_reminder_snoozes
          WHERE user_id = ?1 AND event_id IN (${targets}) AND ${guard}`,
      ).bind(...values),
      this.db.prepare(
        `DELETE FROM calendar_event_reminders
          WHERE user_id = ?1 AND event_id IN (${targets}) AND ${guard}`,
      ).bind(...values),
      this.db.prepare(
        `DELETE FROM calendar_event_attendees
          WHERE user_id = ?1 AND event_id IN (${targets}) AND ${guard}`,
      ).bind(...values),
      this.db.prepare(
        `INSERT OR IGNORE INTO attachment_cleanup (object_key, user_id, created_at)
         SELECT ${attachmentCleanupTargetSql('a.storage', 'a.object_key')}, ?1, ${nowParam}
           FROM attachments a
           JOIN calendar_event_attachments l ON l.user_id = a.user_id AND l.attachment_id = a.id
          WHERE l.user_id = ?1 AND l.event_id IN (${targets})
            AND a.object_key IS NOT NULL AND ${guard}`,
      ).bind(...values, now),
      this.db.prepare(
        `DELETE FROM attachments WHERE user_id = ?1 AND scope = 'calendar' AND id IN (
           SELECT attachment_id FROM calendar_event_attachments
            WHERE user_id = ?1 AND event_id IN (${targets})
         ) AND ${guard}`,
      ).bind(...values),
      this.db.prepare(
        `DELETE FROM calendar_event_attachments
          WHERE user_id = ?1 AND event_id IN (${targets}) AND ${guard}`,
      ).bind(...values),
      this.db.prepare(
        `DELETE FROM calendar_events
          WHERE user_id = ?1 AND recurrence_parent_id = ?2 ${predicate} AND ${guard}`,
      ).bind(...values),
    ]
  }

  eventDeleteStatements(id: string, rev: number): D1PreparedStatement[] {
    const guard = 'EXISTS (SELECT 1 FROM calendar_events WHERE user_id = ?1 AND id = ?2 AND rev = ?3)'
    return [
      this.db.prepare(
        `DELETE FROM calendar_event_calendars WHERE user_id = ?1 AND event_id = ?2 AND ${guard}`,
      ).bind(this.userId, id, rev),
      this.db.prepare(
        `DELETE FROM calendar_reminder_snoozes WHERE user_id = ?1 AND event_id = ?2 AND ${guard}`,
      ).bind(this.userId, id, rev),
      this.db.prepare(
        `DELETE FROM calendar_event_reminders WHERE user_id = ?1 AND event_id = ?2 AND ${guard}`,
      ).bind(this.userId, id, rev),
      this.db.prepare(
        `DELETE FROM calendar_event_attendees WHERE user_id = ?1 AND event_id = ?2 AND ${guard}`,
      ).bind(this.userId, id, rev),
      ...eventAttachmentDeleteStatements(this.db, this.userId, id, rev),
      this.db.prepare(
        'DELETE FROM calendar_events WHERE user_id = ?1 AND id = ?2 AND rev = ?3',
      ).bind(this.userId, id, rev),
    ]
  }
}
