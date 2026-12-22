/** Calendar, group, invite and preference persistence methods. */
import type { CalendarDto, CalendarGroupDto, CalendarInviteDto, CalendarMetaDto, CalendarPreferences, CalendarSubscriptionDto } from '@shared/calendar/model'
import { defaultCalendarPreferences, MAX_CALENDARS, MAX_GROUPS, normalizeCalendarPreferences, sharedCalendarId } from '@shared/calendar/model'
import { ApiError } from '../lib/errors'
import { newId } from '../lib/id'
import { parseStoredJson } from '../lib/json'
import { attachmentCleanupTargetSql } from '../attachments/keys'
import { listCalendarConnections } from './connections'
import { listResources } from './resources'
import { listSchedulingLinkDtos } from './scheduling'
import { chunks, conflictFromWrite, placeholders, subscriptionHost, toCalendarDto, toGroupDto } from './calendar-store-helpers'
import { DEFAULT_CALENDAR_COLORS, MAX_BATCH_STATEMENTS, SQL_CHUNK } from './calendar-store-types'
import type { CalendarDeleteOptions, CalendarGroupWriteInput, CalendarPatchInput, CalendarRow, CalendarWriteInput, GroupRow, SharedCalendarRow, SubscriptionRow } from './calendar-store-types'
import { CalendarStoreBase } from './calendar-store-base'
export abstract class CalendarStoreCalendars extends CalendarStoreBase {

  // ------------------------------------------------------------- calendars

  /**
   * The account's calendars, creating the first one when it has none.
   *
   * The insert selects only when the account still owns no row, so two tabs opening the app at once
   * do not both create a "Calendar". The default flag is the palette's first pair; a later create
   * that asks to be default clears the old one in the same batch.
   */
  async ensureDefaultCalendar(name = 'Calendar'): Promise<CalendarDto[]> {
    const existing = await this.listCalendars()
    if (existing.length > 0) return existing
    const now = Date.now()
    const palette = DEFAULT_CALENDAR_COLORS[0]!
    await this.db.prepare(
      `INSERT INTO calendar_calendars (
         user_id, id, name, color, dark_color, icon, group_id, is_default, is_visible,
         read_only, source, subscription_id, position, created_at, updated_at, rev
       )
       SELECT ?1, ?2, ?3, ?4, ?5, NULL, NULL, 1, 1, 0, 'local', NULL, 0, ?6, ?6, 1
        WHERE NOT EXISTS (SELECT 1 FROM calendar_calendars WHERE user_id = ?1)`,
    ).bind(this.userId, newId(), name, palette.color, palette.darkColor, now).run()
    return this.listCalendars()
  }

  async listCalendars(): Promise<CalendarDto[]> {
    const { results } = await this.db.prepare(
      `SELECT id, name, color, dark_color, icon, group_id, is_default, is_visible, read_only,
              source, subscription_id, position, rev
         FROM calendar_calendars
        WHERE user_id = ?
        ORDER BY position ASC, created_at ASC, id ASC`,
    ).bind(this.userId).all<CalendarRow>()
    return (results ?? []).map(toCalendarDto)
  }

  /** Calendars another account accepted this account into, with a synthetic read-only id. */
  async listSharedCalendars(): Promise<CalendarDto[]> {
    const { results } = await this.db.prepare(
      `SELECT c.id, c.name, c.color, c.dark_color, c.icon, c.group_id, c.is_default, c.is_visible,
              c.read_only, c.source, c.subscription_id, c.position, c.rev,
              c.user_id AS owner_user_id, u.name AS owner_name, u.username AS owner_username,
              mem.role AS member_role
         FROM calendar_members mem
         JOIN calendar_calendars c
           ON c.user_id = mem.owner_user_id AND c.id = mem.calendar_id
         JOIN users u ON u.id = mem.owner_user_id
        WHERE mem.member_user_id = ? AND mem.status = 'accepted'
        ORDER BY mem.created_at ASC, c.position ASC, c.id ASC`,
    ).bind(this.userId).all<SharedCalendarRow>()
    return (results ?? []).map((row, index) => ({
      ...toCalendarDto(row),
      id: sharedCalendarId(row.owner_user_id, row.id),
      ownerName: row.owner_name || row.owner_username,
      sharedRole: row.member_role === 'writer' ? 'writer' : 'reader',
      isDefault: false,
      readOnly: row.member_role !== 'writer',
      position: 10_000 + index,
    }))
  }

  /** Which of an owner's calendars this account may write through a shared membership. */
  async sharedWriterCalendarIds(ownerId: string, calendarIds: readonly string[]): Promise<Set<string>> {
    const writable = new Set<string>()
    for (const chunk of chunks(calendarIds, SQL_CHUNK)) {
      const { results } = await this.db.prepare(
        `SELECT calendar_id FROM calendar_members
          WHERE owner_user_id = ? AND member_user_id = ? AND status = 'accepted' AND role = 'writer'
            AND calendar_id IN (${placeholders(chunk.length)})`,
      ).bind(ownerId, this.userId, ...chunk).all<{ calendar_id: string }>()
      for (const row of results ?? []) writable.add(row.calendar_id)
    }
    return writable
  }

  async listInvites(): Promise<CalendarInviteDto[]> {
    const { results } = await this.db.prepare(
      `SELECT mem.owner_user_id, mem.calendar_id, mem.role, mem.status, mem.created_at,
              c.name AS calendar_name, u.name AS owner_name, u.username AS owner_username
         FROM calendar_members mem
         JOIN calendar_calendars c
           ON c.user_id = mem.owner_user_id AND c.id = mem.calendar_id
         JOIN users u ON u.id = mem.owner_user_id
        WHERE mem.member_user_id = ? AND mem.status = 'pending'
        ORDER BY mem.created_at ASC`,
    ).bind(this.userId).all<{
      owner_user_id: string
      calendar_id: string
      role: string
      status: string
      created_at: number
      calendar_name: string
      owner_name: string | null
      owner_username: string
    }>()
    return (results ?? []).map(row => ({
      ownerId: row.owner_user_id,
      ownerName: row.owner_name || row.owner_username,
      calendarId: row.calendar_id,
      calendarName: row.calendar_name,
      role: row.role === 'writer' ? 'writer' : 'reader',
      status: 'pending',
      createdAt: Number(row.created_at),
    }))
  }

  async meta(defaultCalendarName?: string): Promise<CalendarMetaDto> {
    const [owned, groups, subscriptions, connections, preferences, preferencesInitialized, shared, invites, resources, schedulingLinks] = await Promise.all([
      this.ensureDefaultCalendar(defaultCalendarName),
      this.listGroups(),
      this.listSubscriptions(),
      listCalendarConnections(this.db, this.userId),
      this.preferences(),
      this.hasPreferences(),
      this.listSharedCalendars(),
      this.listInvites(),
      listResources(this.db, this.userId),
      listSchedulingLinkDtos(this.db, this.userId),
    ])
    return {
      calendars: [...owned, ...shared],
      groups,
      subscriptions,
      connections,
      preferences,
      preferencesInitialized,
      invites,
      resources,
      schedulingLinks,
    }
  }

  async hasPreferences(): Promise<boolean> {
    const row = await this.db.prepare(
      `SELECT 1 AS present FROM calendar_preferences WHERE user_id = ?1`,
    ).bind(this.userId).first<{ present: number }>()
    return Boolean(row)
  }

  async calendarRow(id: string): Promise<CalendarRow | null> {
    return (await this.db.prepare(
      `SELECT id, name, color, dark_color, icon, group_id, is_default, is_visible, read_only,
              source, subscription_id, position, rev
         FROM calendar_calendars WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, id).first<CalendarRow>()) ?? null
  }

  async calendarCount(): Promise<number> {
    const row = await this.db.prepare(
      `SELECT COUNT(*) AS count FROM calendar_calendars WHERE user_id = ?1`,
    ).bind(this.userId).first<{ count: number }>()
    return Number(row?.count ?? 0)
  }

  async assertGroupOwned(groupId: string | null | undefined): Promise<void> {
    if (!groupId) return
    const row = await this.db.prepare(
      `SELECT 1 AS present FROM calendar_groups WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, groupId).first<{ present: number }>()
    if (!row) throw ApiError.notFound('Calendar group not found')
  }

  async createCalendar(input: CalendarWriteInput): Promise<CalendarDto> {
    const count = await this.calendarCount()
    if (count >= MAX_CALENDARS) throw ApiError.badRequest(`An account may hold at most ${MAX_CALENDARS} calendars`)
    await this.assertGroupOwned(input.groupId)
    const palette = DEFAULT_CALENDAR_COLORS[count % DEFAULT_CALENDAR_COLORS.length]!
    const id = input.id ?? newId()
    const isDefault = input.isDefault === true || count === 0
    const positionRow = await this.db.prepare(
      `SELECT COALESCE(MAX(position), -1) + 1 AS next FROM calendar_calendars WHERE user_id = ?1`,
    ).bind(this.userId).first<{ next: number }>()
    const now = Date.now()
    const statements: D1PreparedStatement[] = []
    if (isDefault) {
      statements.push(this.db.prepare(
        `UPDATE calendar_calendars SET is_default = 0 WHERE user_id = ?1 AND is_default = 1`,
      ).bind(this.userId))
    }
    statements.push(this.db.prepare(
      `INSERT INTO calendar_calendars (
         user_id, id, name, color, dark_color, icon, group_id, is_default, is_visible,
         read_only, source, subscription_id, position, created_at, updated_at, rev
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 1)`,
    ).bind(
      this.userId,
      id,
      input.name,
      input.color ?? palette.color,
      input.darkColor ?? input.color ?? palette.darkColor,
      input.icon ?? null,
      input.groupId ?? null,
      isDefault ? 1 : 0,
      input.isVisible === false ? 0 : 1,
      input.readOnly === true ? 1 : 0,
      input.source ?? 'local',
      positionRow?.next ?? 0,
      now,
      now,
    ))
    statements.push(this.calendarSelectStatement(id))
    let outcomes: D1Result[]
    try {
      outcomes = await this.db.batch(statements)
    } catch (error) {
      conflictFromWrite(error, 'A calendar with that id already exists')
    }
    const row = (outcomes.at(-1) as D1Result<CalendarRow>).results?.[0]
    if (!row) throw new Error('Calendar create did not persist')
    return toCalendarDto(row)
  }

  async updateCalendar(id: string, patch: CalendarPatchInput): Promise<CalendarDto> {
    const existing = await this.calendarRow(id)
    if (!existing) throw ApiError.notFound('Calendar not found')
    if (existing.rev !== patch.rev) throw ApiError.conflict('The calendar changed elsewhere. Refresh and try again')
    if (patch.groupId !== undefined) await this.assertGroupOwned(patch.groupId)
    if (patch.isDefault === false && existing.is_default === 1) {
      throw ApiError.conflict('Another calendar must become the default first')
    }
    const assignments: string[] = ['rev = rev + 1', 'updated_at = ?']
    const values: unknown[] = [Date.now()]
    const set = (column: string, value: unknown) => {
      assignments.push(`${column} = ?`)
      values.push(value)
    }
    if (patch.name !== undefined) set('name', patch.name)
    if (patch.color !== undefined) set('color', patch.color)
    if (patch.darkColor !== undefined) set('dark_color', patch.darkColor)
    if (patch.icon !== undefined) set('icon', patch.icon)
    if (patch.groupId !== undefined) set('group_id', patch.groupId)
    if (patch.isVisible !== undefined) set('is_visible', patch.isVisible ? 1 : 0)
    if (patch.readOnly !== undefined) set('read_only', patch.readOnly ? 1 : 0)
    const makeDefault = patch.isDefault === true
    if (makeDefault) set('is_default', 1)
    const update = this.db.prepare(
      `UPDATE calendar_calendars SET ${assignments.join(', ')}
        WHERE user_id = ? AND id = ? AND rev = ?`,
    ).bind(...values, this.userId, id, patch.rev)
    const statements: D1PreparedStatement[] = []
    if (makeDefault && existing.is_default !== 1) {
      // Guarded by the same id and revision the update names, so a stale write cannot clear the
      // account's default on its way to failing.
      statements.push(this.db.prepare(
        `UPDATE calendar_calendars SET is_default = 0
          WHERE user_id = ?1 AND is_default = 1 AND id <> ?2
            AND EXISTS (SELECT 1 FROM calendar_calendars WHERE user_id = ?1 AND id = ?2 AND rev = ?3)`,
      ).bind(this.userId, id, patch.rev))
    }
    statements.push(update, this.calendarSelectStatement(id))
    const outcomes = await this.db.batch(statements)
    const updateIndex = statements.length - 2
    if (!outcomes[updateIndex]?.meta.changes) {
      throw ApiError.conflict('The calendar changed elsewhere. Refresh and try again')
    }
    const row = (outcomes.at(-1) as D1Result<CalendarRow>).results?.[0]
    if (!row) throw new Error('Calendar update did not persist')
    return toCalendarDto(row)
  }

  /**
   * Remove one calendar, either moving its events to a target or deleting the events only it held.
   *
   * The last calendar is never removed: every event needs a home and the client's empty state is the
   * create flow, not a calendar-less account. Removing the default hands the flag to the first
   * remaining calendar in the same batch.
   */
  async deleteCalendar(id: string, options: CalendarDeleteOptions): Promise<void> {
    const source = await this.calendarRow(id)
    if (!source) throw ApiError.notFound('Calendar not found')
    if (options.rev !== null && options.rev !== undefined && options.rev !== source.rev) {
      throw ApiError.conflict('The calendar changed elsewhere. Refresh and try again')
    }
    const calendars = await this.listCalendars()
    if (calendars.length <= 1 && options.allowLast !== true) throw ApiError.conflict('The last calendar cannot be deleted')
    let targetId: string | null = null
    if (options.mode === 'merge') {
      targetId = options.targetId ?? null
      if (!targetId) throw ApiError.badRequest('A merge target is required')
      if (targetId === id) throw ApiError.badRequest('A calendar cannot be merged into itself')
      if (!calendars.some((calendar) => calendar.id === targetId)) {
        throw ApiError.notFound('Calendar merge target not found')
      }
    }
    const remaining = calendars.filter((calendar) => calendar.id !== id)
    const nextDefault = source.is_default === 1
      ? remaining[0]?.id ?? null
      : calendars.find(calendar => calendar.isDefault)?.id ?? remaining[0]?.id ?? null
    const guarded = options.rev !== null && options.rev !== undefined
    const revision = options.rev ?? 0
    const revisionGuard = guarded
      ? 'AND EXISTS (SELECT 1 FROM calendar_calendars c WHERE c.user_id = ?1 AND c.id = ?2 AND c.rev = ?3)'
      : ''
    const revisionValues = guarded ? [revision] : []
    const statements: D1PreparedStatement[] = []
    if (options.mode === 'merge') {
      const mergeGuard = guarded
        ? 'AND EXISTS (SELECT 1 FROM calendar_calendars c WHERE c.user_id = ?1 AND c.id = ?2 AND c.rev = ?4)'
        : ''
      statements.push(this.db.prepare(
        `UPDATE calendar_events
            SET external_scope = ?3
          WHERE user_id = ?1 AND external_id IS NOT NULL AND external_scope = ?2
            AND id IN (
              SELECT event_id FROM calendar_event_calendars
               WHERE user_id = ?1 AND calendar_id = ?2 ${mergeGuard}
            )`,
      ).bind(this.userId, id, targetId, ...revisionValues))
      statements.push(this.db.prepare(
        `INSERT OR IGNORE INTO calendar_event_calendars (user_id, event_id, calendar_id, position)
         SELECT user_id, event_id, ?3, position
           FROM calendar_event_calendars
          WHERE user_id = ?1 AND calendar_id = ?2 ${mergeGuard}`,
      ).bind(this.userId, id, targetId, ...revisionValues))
      statements.push(this.db.prepare(
        `DELETE FROM calendar_event_calendars WHERE user_id = ?1 AND calendar_id = ?2 ${mergeGuard}`,
      ).bind(this.userId, id, ...revisionValues))
    } else {
      // The events this delete really removes: the ones that live in no other calendar. Every statement
      // below reads the same set, so a file cannot be reclaimed while an event that survives still shows it.
      const doomedEvents = `SELECT ec.event_id FROM calendar_event_calendars ec
             WHERE ec.user_id = ?1 AND ec.calendar_id = ?2
               ${revisionGuard}
               AND NOT EXISTS (
                 SELECT 1 FROM calendar_event_calendars other
                  WHERE other.user_id = ?1 AND other.event_id = ec.event_id AND other.calendar_id <> ?2
               )`
      // Files first — the cleanup queue is written while the links still name them — then the rows, the
      // links, and only then the events themselves.
      statements.push(this.db.prepare(
        `INSERT OR IGNORE INTO attachment_cleanup (object_key, user_id, created_at)
         SELECT ${attachmentCleanupTargetSql('a.storage', 'a.object_key')}, ?1, ${guarded ? '?4' : '?3'}
           FROM attachments a
           JOIN calendar_event_attachments l ON l.user_id = a.user_id AND l.attachment_id = a.id
          WHERE a.user_id = ?1 AND a.object_key IS NOT NULL AND a.scope = 'calendar'
            AND l.event_id IN (${doomedEvents})`,
      ).bind(this.userId, id, ...revisionValues, Date.now()))
      statements.push(this.db.prepare(
        `DELETE FROM attachments
          WHERE user_id = ?1 AND scope = 'calendar' AND id IN (
            SELECT l.attachment_id FROM calendar_event_attachments l WHERE l.user_id = ?1 AND l.event_id IN (${doomedEvents})
          )`,
      ).bind(this.userId, id, ...revisionValues))
      statements.push(this.db.prepare(
        `DELETE FROM calendar_event_attachments WHERE user_id = ?1 AND event_id IN (${doomedEvents})`,
      ).bind(this.userId, id, ...revisionValues))
      statements.push(this.db.prepare(
        `DELETE FROM calendar_events
          WHERE user_id = ?1 AND id IN (${doomedEvents})`,
      ).bind(this.userId, id, ...revisionValues))
      statements.push(this.db.prepare(
        `DELETE FROM calendar_event_attendees
          WHERE user_id = ?1 AND event_id IN (${doomedEvents})`,
      ).bind(this.userId, id, ...revisionValues))
      statements.push(this.db.prepare(
        `DELETE FROM calendar_event_reminders
          WHERE user_id = ?1 AND event_id IN (${doomedEvents})`,
      ).bind(this.userId, id, ...revisionValues))
      statements.push(this.db.prepare(
        `DELETE FROM calendar_reminder_snoozes
          WHERE user_id = ?1 AND event_id IN (${doomedEvents})`,
      ).bind(this.userId, id, ...revisionValues))
      statements.push(this.db.prepare(
        `DELETE FROM calendar_event_calendars WHERE user_id = ?1 AND calendar_id = ?2 ${revisionGuard}`,
      ).bind(this.userId, id, ...revisionValues))
    }
    statements.push(this.db.prepare(
      `DELETE FROM calendar_subscriptions WHERE user_id = ?1 AND calendar_id = ?2 ${revisionGuard}`,
    ).bind(this.userId, id, ...revisionValues))
    // A published link to a calendar that no longer exists must stop answering in the same statement
    // batch, so the delete cannot leave a public address behind.
    statements.push(this.db.prepare(
      `DELETE FROM calendar_shares WHERE user_id = ?1 AND calendar_id = ?2 ${revisionGuard}`,
    ).bind(this.userId, id, ...revisionValues))
    statements.push(this.db.prepare(
      `DELETE FROM calendar_members WHERE owner_user_id = ?1 AND calendar_id = ?2 ${revisionGuard}`,
    ).bind(this.userId, id, ...revisionValues))
    statements.push(this.db.prepare(
      `DELETE FROM calendar_resources WHERE user_id = ?1 AND calendar_id = ?2 ${revisionGuard}`,
    ).bind(this.userId, id, ...revisionValues))
    statements.push(this.db.prepare(
      `DELETE FROM calendar_scheduling_links WHERE user_id = ?1 AND calendar_id = ?2 ${revisionGuard}`,
    ).bind(this.userId, id, ...revisionValues))
    statements.push(this.db.prepare(
      `DELETE FROM calendar_provider_calendars WHERE user_id = ?1 AND local_calendar_id = ?2 ${revisionGuard}`,
    ).bind(this.userId, id, ...revisionValues))
    const deleteIndex = statements.length
    statements.push(guarded
      ? this.db.prepare(
        `DELETE FROM calendar_calendars WHERE user_id = ?1 AND id = ?2 AND rev = ?3`,
      ).bind(this.userId, id, revision)
      : this.db.prepare(
        `DELETE FROM calendar_calendars WHERE user_id = ?1 AND id = ?2`,
      ).bind(this.userId, id))
    if (nextDefault) {
      statements.push(this.db.prepare(
        `UPDATE calendar_calendars SET is_default = CASE WHEN id = ?2 THEN 1 ELSE 0 END
          WHERE user_id = ?1
            AND NOT EXISTS (SELECT 1 FROM calendar_calendars WHERE user_id = ?1 AND id = ?3)`,
      ).bind(this.userId, nextDefault, id))
    }
    const outcomes = await this.db.batch(statements)
    if (!outcomes[deleteIndex]?.meta.changes) {
      throw ApiError.conflict('The calendar changed elsewhere. Refresh and try again')
    }
  }

  /** Write the order the client dragged the calendars into; every live calendar must be named once. */
  async reorderCalendars(ids: readonly string[]): Promise<void> {
    const existing = await this.listCalendars()
    if (ids.length !== existing.length || new Set(ids).size !== ids.length) {
      throw ApiError.badRequest('The calendar order must name every calendar exactly once')
    }
    const known = new Set(existing.map((calendar) => calendar.id))
    if (ids.some((id) => !known.has(id))) {
      throw ApiError.badRequest('The calendar order names a calendar this account does not own')
    }
    const statements = ids.map((id, position) => this.db.prepare(
      `UPDATE calendar_calendars SET position = ?1, rev = rev + 1, updated_at = ?2
        WHERE user_id = ?3 AND id = ?4`,
    ).bind(position, Date.now(), this.userId, id))
    for (const chunk of chunks(statements, MAX_BATCH_STATEMENTS)) await this.db.batch(chunk)
  }

  calendarSelectStatement(id: string): D1PreparedStatement {
    return this.db.prepare(
      `SELECT id, name, color, dark_color, icon, group_id, is_default, is_visible, read_only,
              source, subscription_id, position, rev
         FROM calendar_calendars WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, id)
  }

  // ------------------------------------------------------------- groups

  async listGroups(): Promise<CalendarGroupDto[]> {
    const { results } = await this.db.prepare(
      `SELECT id, name, position FROM calendar_groups
        WHERE user_id = ?
        ORDER BY position ASC, created_at ASC, id ASC`,
    ).bind(this.userId).all<GroupRow>()
    return (results ?? []).map(toGroupDto)
  }

  async createGroup(input: CalendarGroupWriteInput): Promise<CalendarGroupDto> {
    const count = await this.db.prepare(
      `SELECT COUNT(*) AS count FROM calendar_groups WHERE user_id = ?1`,
    ).bind(this.userId).first<{ count: number }>()
    if (Number(count?.count ?? 0) >= MAX_GROUPS) {
      throw ApiError.badRequest(`An account may hold at most ${MAX_GROUPS} groups`)
    }
    const id = input.id ?? newId()
    const now = Date.now()
    const positionRow = await this.db.prepare(
      `SELECT COALESCE(MAX(position), -1) + 1 AS next FROM calendar_groups WHERE user_id = ?1`,
    ).bind(this.userId).first<{ next: number }>()
    const select = this.groupSelectStatement(id)
    try {
      const outcomes = await this.db.batch([
        this.db.prepare(
          `INSERT INTO calendar_groups (user_id, id, name, position, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        ).bind(this.userId, id, input.name, positionRow?.next ?? 0, now, now),
        select,
      ])
      const row = (outcomes.at(-1) as D1Result<GroupRow>).results?.[0]
      if (!row) throw new Error('Calendar group create did not persist')
      return toGroupDto(row)
    } catch (error) {
      conflictFromWrite(error, 'A group with that name already exists')
    }
  }

  async renameGroup(id: string, name: string): Promise<CalendarGroupDto> {
    const existing = await this.groupRow(id)
    if (!existing) throw ApiError.notFound('Calendar group not found')
    try {
      const outcomes = await this.db.batch([
        this.db.prepare(
          `UPDATE calendar_groups SET name = ?1, updated_at = ?2 WHERE user_id = ?3 AND id = ?4`,
        ).bind(name, Date.now(), this.userId, id),
        this.groupSelectStatement(id),
      ])
      const row = (outcomes.at(-1) as D1Result<GroupRow>).results?.[0]
      if (!row) throw new Error('Calendar group rename did not persist')
      return toGroupDto(row)
    } catch (error) {
      conflictFromWrite(error, 'A group with that name already exists')
    }
  }

  async deleteGroup(id: string): Promise<void> {
    const existing = await this.groupRow(id)
    if (!existing) throw ApiError.notFound('Calendar group not found')
    await this.db.batch([
      this.db.prepare(
        `UPDATE calendar_calendars SET group_id = NULL WHERE user_id = ?1 AND group_id = ?2`,
      ).bind(this.userId, id),
      this.db.prepare(
        `DELETE FROM calendar_groups WHERE user_id = ?1 AND id = ?2`,
      ).bind(this.userId, id),
    ])
  }

  async reorderGroups(ids: readonly string[]): Promise<void> {
    const existing = await this.listGroups()
    if (ids.length !== existing.length || new Set(ids).size !== ids.length) {
      throw ApiError.badRequest('The group order must name every group exactly once')
    }
    const known = new Set(existing.map((group) => group.id))
    if (ids.some((id) => !known.has(id))) {
      throw ApiError.badRequest('The group order names a group this account does not own')
    }
    const statements = ids.map((id, position) => this.db.prepare(
      `UPDATE calendar_groups SET position = ?1, updated_at = ?2 WHERE user_id = ?3 AND id = ?4`,
    ).bind(position, Date.now(), this.userId, id))
    for (const chunk of chunks(statements, MAX_BATCH_STATEMENTS)) await this.db.batch(chunk)
  }

  async groupRow(id: string): Promise<GroupRow | null> {
    return (await this.db.prepare(
      `SELECT id, name, position FROM calendar_groups WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, id).first<GroupRow>()) ?? null
  }

  groupSelectStatement(id: string): D1PreparedStatement {
    return this.db.prepare(
      `SELECT id, name, position FROM calendar_groups WHERE user_id = ?1 AND id = ?2`,
    ).bind(this.userId, id)
  }

  // ------------------------------------------------------------- preferences

  async preferences(): Promise<CalendarPreferences> {
    const row = await this.db.prepare(
      `SELECT preferences_json FROM calendar_preferences WHERE user_id = ?1`,
    ).bind(this.userId).first<{ preferences_json: string }>()
    return row ? normalizeCalendarPreferences(parseStoredJson(row.preferences_json)) : defaultCalendarPreferences()
  }

  async savePreferences(preferences: CalendarPreferences): Promise<CalendarPreferences> {
    const normalized = normalizeCalendarPreferences(preferences)
    await this.db.prepare(
      `INSERT INTO calendar_preferences (user_id, preferences_json, updated_at)
       VALUES (?1, ?2, ?3)
       ON CONFLICT(user_id) DO UPDATE SET
         preferences_json = excluded.preferences_json,
         updated_at = excluded.updated_at`,
    ).bind(this.userId, JSON.stringify(normalized), Date.now()).run()
    return normalized
  }

  // ------------------------------------------------------------- subscriptions and connections

  async listSubscriptions(): Promise<CalendarSubscriptionDto[]> {
    const { results } = await this.db.prepare(
      `SELECT id, calendar_id, kind, url, enabled, last_sync_at, last_error_code, created_at, updated_at
         FROM calendar_subscriptions WHERE user_id = ?1 ORDER BY created_at ASC, id ASC`,
    ).bind(this.userId).all<SubscriptionRow>()
    return (results ?? []).map((row) => ({
      id: row.id,
      calendarId: row.calendar_id,
      kind: row.kind === 'caldav' || row.kind === 'google' || row.kind === 'outlook' ? row.kind : 'ics',
      urlHost: subscriptionHost(row.url),
      enabled: row.enabled === 1,
      lastSyncAt: row.last_sync_at,
      lastErrorCode: row.last_error_code,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    }))
  }
}
