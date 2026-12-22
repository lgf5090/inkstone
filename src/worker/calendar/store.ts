import type { CalendarEventDto } from '@shared/calendar/model'
import { parseSharedCalendarId, sharedCalendarId } from '@shared/calendar/model'
import { SQL_CHUNK } from './calendar-store-types'
import { chunks, placeholders } from './calendar-store-helpers'


export * from './calendar-store-types'
export * from './calendar-store-helpers'

import { CalendarStoreDetails } from './calendar-store-details'

export class CalendarStore extends CalendarStoreDetails {
  /** Accepted memberships through which this account may see any of the named owner calendars. */
  async sharedVisibleCalendarIds(ownerId: string, calendarIds: readonly string[]): Promise<Set<string>> {
    const visible = new Set<string>()
    for (const chunk of chunks([...new Set(calendarIds)], SQL_CHUNK)) {
      if (chunk.length === 0) continue
      const { results } = await this.db.prepare(
        `SELECT c.id
           FROM calendar_members mem
           JOIN calendar_calendars c
             ON c.user_id = mem.owner_user_id AND c.id = mem.calendar_id
          WHERE mem.owner_user_id = ? AND mem.member_user_id = ? AND mem.status = 'accepted'
            AND c.id IN (${placeholders(chunk.length)})`,
      ).bind(ownerId, this.userId, ...chunk).all<{ id: string }>()
      for (const row of results ?? []) visible.add(row.id)
    }
    return visible
  }

  /**
   * Read one event through a shared calendar membership.
   *
   * The synthetic id names the owner and the event; the event's own memberships decide whether the
   * guest may see it, so a guessed id for an unshared calendar answers null instead of leaking rows.
   */
  async sharedEvent(id: string): Promise<{ ownerId: string; eventId: string; event: CalendarEventDto } | null> {
    const parsed = parseSharedCalendarId(id)
    if (!parsed) return null
    const owner = new CalendarStore(this.db, parsed.ownerId)
    const event = await owner.getEvent(parsed.calendarId)
    if (!event) return null
    const visible = await this.sharedVisibleCalendarIds(parsed.ownerId, event.calendarIds)
    const calendarIds = event.calendarIds.filter(calendarId => visible.has(calendarId))
    if (calendarIds.length === 0) return null
    const synthetic = calendarIds.map(calendarId => sharedCalendarId(parsed.ownerId, calendarId))
    return {
      ownerId: parsed.ownerId,
      eventId: event.id,
      event: { ...event, id, calendarId: synthetic[0] ?? '', calendarIds: synthetic },
    }
  }
}
