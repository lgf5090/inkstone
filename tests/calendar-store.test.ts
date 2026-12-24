// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { CalendarStore, type CalendarEventWriteInput, type RecurrenceChangeWrite } from '../src/worker/calendar/store'
import { parseEventInput, parsePreferences } from '../src/worker/calendar/validation'
import { MAX_EVENTS_PER_QUERY, isCalendarEntityId, parseSharedCalendarId, type CalendarDto } from '../src/shared/calendar/model'
import { makeD1 } from './doubles/d1-sqlite'

const ALICE = 'user-alice'
const BOB = 'user-bob'

let sqlite: DatabaseSync
let db: D1Database
let store: CalendarStore
let calendar: CalendarDto

function eventInput(overrides: Record<string, unknown> = {}): CalendarEventWriteInput {
  return parseEventInput({
    title: 'Meeting',
    start: { value: '2026-10-26T09:00:00', type: 'datetime' },
    end: { value: '2026-10-26T10:00:00', type: 'datetime' },
    calendarId: calendar.id,
    ...overrides,
  }, { defaultTimeZone: 'UTC' })
}

function day(iso: string): number {
  return Date.parse(`${iso}T00:00:00Z`)
}

function count(sql: string, ...params: Array<string | number>): number {
  const row = sqlite.prepare(sql).get(...params) as { count: number }
  return Number(row.count)
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  db = makeD1(sqlite)
  store = new CalendarStore(db, ALICE)
  const calendars = await store.ensureDefaultCalendar()
  calendar = calendars[0]!
})

describe('the default calendar', () => {
  it('is created once with the expected shape', async () => {
    expect(calendar).toMatchObject({
      name: 'Calendar',
      isDefault: true,
      isVisible: true,
      readOnly: false,
      source: 'local',
      position: 0,
      rev: 1,
    })
    expect(calendar.color).toMatch(/^#[0-9a-f]{6}$/i)
    expect(calendar.darkColor).toMatch(/^#[0-9a-f]{6}$/i)
    expect(await store.ensureDefaultCalendar()).toHaveLength(1)
  })

  it('hands the default flag over when another create asks for it', async () => {
    const work = await store.createCalendar({ name: 'Work', isDefault: true })
    expect(work.isDefault).toBe(true)
    const calendars = await store.listCalendars()
    expect(calendars.find((entry) => entry.id === calendar.id)?.isDefault).toBe(false)
    expect(calendars.find((entry) => entry.id === work.id)?.isDefault).toBe(true)
  })

  it('allows internal cleanup to remove the only newly created calendar', async () => {
    await store.deleteCalendar(calendar.id, { mode: 'delete', allowLast: true })
    expect(await store.listCalendars()).toEqual([])
  })

  it('is reassigned when the default calendar is deleted', async () => {
    const work = await store.createCalendar({ name: 'Work', isDefault: true })
    await store.deleteCalendar(work.id, { mode: 'delete' })
    const calendars = await store.listCalendars()
    expect(calendars).toHaveLength(1)
    expect(calendars[0]?.id).toBe(calendar.id)
    expect(calendars[0]?.isDefault).toBe(true)
  })
})

describe('stored event metadata', () => {
  it('keeps a readable event and reports malformed completion and conference JSON', async () => {
    const created = await store.createEvent(eventInput({
      kind: 'task',
      task: { completed: true, completedAt: { value: '2026-10-26T10:00:00+00:00[UTC]', type: 'zoned', timeZone: 'UTC' } },
      conference: { joinUrl: 'https://meet.example.com/join' },
    }))
    sqlite.prepare('UPDATE calendar_events SET task_completed_at_value = ?, conference_json = ? WHERE user_id = ? AND id = ?')
      .run('{broken', '{broken', ALICE, created.id)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const event = await store.getEvent(created.id)
      expect(event?.title).toBe('Meeting')
      expect(event?.task?.completedAt ?? null).toBeNull()
      expect(event?.conference ?? null).toBeNull()
      expect(warn).toHaveBeenCalledTimes(2)
    } finally {
      warn.mockRestore()
    }
  })
})

describe('calendar CRUD', () => {
  it('creates, reads, updates and refuses a stale revision', async () => {
    const work = await store.createCalendar({ id: 'cal-work', name: 'Work', color: '#112233', darkColor: '#445566' })
    expect(work.id).toBe('cal-work')
    expect(work.color).toBe('#112233')

    const renamed = await store.updateCalendar(work.id, { rev: work.rev, name: 'Job' })
    expect(renamed.name).toBe('Job')
    expect(renamed.rev).toBe(work.rev + 1)

    await expect(store.updateCalendar(work.id, { rev: work.rev, name: 'Stale' }))
      .rejects.toMatchObject({ status: 409 })
    await expect(store.updateCalendar('missing', { rev: 1, name: 'Nope' }))
      .rejects.toMatchObject({ status: 404 })
  })

  it('refuses to delete the last calendar', async () => {
    await expect(store.deleteCalendar(calendar.id, { mode: 'delete' }))
      .rejects.toMatchObject({ status: 409 })
  })

  it('checks the revision a delete names', async () => {
    const work = await store.createCalendar({ name: 'Work' })
    await expect(store.deleteCalendar(work.id, { mode: 'delete', rev: work.rev + 1 }))
      .rejects.toMatchObject({ status: 409 })
    await store.deleteCalendar(work.id, { mode: 'delete', rev: work.rev })
    expect(await store.listCalendars()).toHaveLength(1)
  })

  it('leaves events and the default flag untouched when the revision changes before deletion', async () => {
    const work = await store.createCalendar({ name: 'Work', isDefault: true })
    const event = await store.createEvent(eventInput({ calendarId: work.id }))
    const batch = db.batch.bind(db)
    const mutableDb = db as unknown as { batch: typeof db.batch }
    let changed = false
    mutableDb.batch = async (statements) => {
      if (!changed) {
        changed = true
        sqlite.prepare('UPDATE calendar_calendars SET rev = rev + 1 WHERE user_id = ? AND id = ?')
          .run(ALICE, work.id)
      }
      return batch(statements)
    }

    await expect(store.deleteCalendar(work.id, { mode: 'delete', rev: work.rev }))
      .rejects.toMatchObject({ status: 409 })
    expect(await store.getEvent(event.id)).not.toBeNull()
    expect(count('SELECT COUNT(*) AS count FROM calendar_event_calendars WHERE user_id = ? AND event_id = ?', ALICE, event.id)).toBe(1)
    expect((await store.listCalendars()).find(entry => entry.id === work.id)?.isDefault).toBe(true)
  })

  it('removes members, resources, booking links and provider mappings with the calendar', async () => {
    const work = await store.createCalendar({ name: 'Work' })
    sqlite.prepare('INSERT INTO calendar_members (owner_user_id, calendar_id, member_user_id, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(ALICE, work.id, BOB, 'writer', 'accepted', 1, 1)
    sqlite.prepare('INSERT INTO calendar_resources (user_id, id, calendar_id, name, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(ALICE, 'resource-1', work.id, 'Room', 1, 1)
    sqlite.prepare(`INSERT INTO calendar_scheduling_links
      (user_id,id,calendar_id,slug,title,duration_minutes,days_json,start_hour,end_hour,enabled,created_at,updated_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`).run(ALICE, 'link-1', work.id, 'calendarfix1', 'Meeting', 30, '[1]', 9, 17, 1, 1, 1)
    sqlite.prepare(`INSERT INTO calendar_provider_calendars
      (user_id,connection_id,remote_calendar_id,local_calendar_id,created_at,updated_at)
      VALUES (?,?,?,?,?,?)`).run(ALICE, 'connection-1', 'remote-1', work.id, 1, 1)
    await store.deleteCalendar(work.id, { mode: 'delete', rev: work.rev })
    expect(count('SELECT COUNT(*) AS count FROM calendar_members WHERE owner_user_id = ? AND calendar_id = ?', ALICE, work.id)).toBe(0)
    expect(count('SELECT COUNT(*) AS count FROM calendar_resources WHERE user_id = ? AND calendar_id = ?', ALICE, work.id)).toBe(0)
    expect(count('SELECT COUNT(*) AS count FROM calendar_scheduling_links WHERE user_id = ? AND calendar_id = ?', ALICE, work.id)).toBe(0)
    expect(count('SELECT COUNT(*) AS count FROM calendar_provider_calendars WHERE user_id = ? AND local_calendar_id = ?', ALICE, work.id)).toBe(0)
  })

  it('reorders every calendar exactly once', async () => {
    const work = await store.createCalendar({ name: 'Work' })
    const home = await store.createCalendar({ name: 'Home' })
    await store.reorderCalendars([home.id, calendar.id, work.id])
    const ordered = await store.listCalendars()
    expect(ordered.map((entry) => entry.id)).toEqual([home.id, calendar.id, work.id])
    expect(ordered.map((entry) => entry.position)).toEqual([0, 1, 2])
    await expect(store.reorderCalendars([calendar.id])).rejects.toMatchObject({ status: 400 })
  })
})

describe('calendar groups', () => {
  it('creates, renames and refuses a duplicate without regard to case', async () => {
    const group = await store.createGroup({ name: 'Work' })
    expect(group.name).toBe('Work')
    await expect(store.createGroup({ name: 'work' })).rejects.toMatchObject({ status: 409 })

    const other = await store.createGroup({ name: 'Home' })
    await expect(store.renameGroup(other.id, 'WORK')).rejects.toMatchObject({ status: 409 })
    const renamed = await store.renameGroup(other.id, 'Personal')
    expect(renamed.name).toBe('Personal')
  })

  it('moves calendars to ungrouped when the group is deleted', async () => {
    const group = await store.createGroup({ name: 'Work' })
    const work = await store.createCalendar({ name: 'Work', groupId: group.id })
    expect(work.groupId).toBe(group.id)
    await store.deleteGroup(group.id)
    const calendars = await store.listCalendars()
    expect(calendars.find((entry) => entry.id === work.id)?.groupId).toBeNull()
    expect(await store.listGroups()).toHaveLength(0)
  })

  it('reorders groups', async () => {
    const work = await store.createGroup({ name: 'Work' })
    const home = await store.createGroup({ name: 'Home' })
    await store.reorderGroups([home.id, work.id])
    expect((await store.listGroups()).map((entry) => entry.id)).toEqual([home.id, work.id])
  })
})

describe('event round trips', () => {
  it('preserves every field the DTO carries', async () => {
    const created = await store.createEvent(eventInput({
      title: 'Design review',
      description: 'Bring the deck',
      icon: true,
      conference: { joinUrl: 'https://meet.google.com/abc-defg-hij', provider: 'google-meet' },
      meta: { location: 'Room 3', custom: { value: 1 } },
      task: {
        completed: true,
        completedAt: { value: '2026-10-26T08:00:00Z[UTC]', type: 'zoned', timeZone: 'UTC' },
        priority: 'high',
      },
      recurrenceRule: 'RRULE:FREQ=WEEKLY;BYDAY=MO',
    }))

    expect(created.title).toBe('Design review')
    expect(created.description).toBe('Bring the deck')
    expect(created.icon).toBe(true)
    expect(created.conference).toEqual({ joinUrl: 'https://meet.google.com/abc-defg-hij', provider: 'google-meet' })
    expect(created.meta).toEqual({ location: 'Room 3', custom: { value: 1 }, recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO' })
    expect(created.recurrenceRule).toBe('FREQ=WEEKLY;BYDAY=MO')
    expect(created.task).toEqual({
      completed: true,
      completedAt: { value: '2026-10-26T08:00:00+00:00[UTC]', type: 'zoned', timeZone: 'UTC' },
      priority: 'high',
    })
    expect(created.calendarId).toBe(calendar.id)
    expect(created.calendarIds).toEqual([calendar.id])
    expect(created.rev).toBe(1)
    expect(created.source).toBe('local')
    expect(await store.getEvent(created.id)).toEqual(created)
  })

  it('answers a task event without task columns as an unfinished task', async () => {
    sqlite.prepare(`INSERT INTO calendar_events
      (user_id, id, title, kind, start_value, start_type, start_ms, end_value, end_type, end_ms, created_at, updated_at)
      VALUES (?, ?, ?, 'task', ?, 'datetime', ?, ?, 'datetime', ?, ?, ?)`)
      .run(
        ALICE, 'legacy-task', 'Legacy task',
        '2026-10-26T09:00:00', Date.parse('2026-10-26T09:00:00Z'),
        '2026-10-26T10:00:00', Date.parse('2026-10-26T10:00:00Z'),
        1, 1,
      )
    sqlite.prepare(
      'INSERT INTO calendar_event_calendars (user_id, event_id, calendar_id, position) VALUES (?, ?, ?, 0)',
    ).run(ALICE, 'legacy-task', calendar.id)

    const created = await store.createEvent(eventInput({ title: 'Ship it', kind: 'task' }))
    expect(created.kind).toBe('task')
    expect(created.task).toEqual({ completed: false })
    expect(await store.getEvent(created.id)).toEqual(created)

    expect((await store.getEvent('legacy-task'))?.task).toEqual({ completed: false })
  })

  it('accepts an all-day event only with date values', async () => {
    const allDay = await store.createEvent(eventInput({
      title: 'Holiday',
      start: { value: '2026-10-26', type: 'date' },
      end: { value: '2026-10-27', type: 'date' },
    }))
    expect(allDay.allDay).toBe(true)
    expect(allDay.start).toEqual({ value: '2026-10-26', type: 'date' })

    expect(() => eventInput({
      start: { value: '2026-10-26', type: 'date' },
      end: { value: '2026-10-27', type: 'date' },
      allDay: false,
    })).toThrow()
  })

  it('keeps multi-calendar membership ordered by position', async () => {
    const second = await store.createCalendar({ id: 'cal-second', name: 'Second' })
    const created = await store.createEvent(eventInput({ calendarIds: [second.id, calendar.id] }))
    expect(created.calendarIds).toEqual([second.id, calendar.id])
    expect(created.calendarId).toBe(second.id)
    expect(count(
      `SELECT COUNT(*) AS count FROM calendar_event_calendars WHERE user_id = ? AND event_id = ?`,
      ALICE,
      created.id,
    )).toBe(2)
  })

  it('refuses a calendar this account does not own', async () => {
    const bobStore = new CalendarStore(db, BOB)
    await bobStore.ensureDefaultCalendar()
    await expect(bobStore.createEvent(parseEventInput({
      title: 'Stolen',
      start: { value: '2026-10-26T09:00:00', type: 'datetime' },
      end: { value: '2026-10-26T10:00:00', type: 'datetime' },
      calendarId: calendar.id,
    }, { defaultTimeZone: 'UTC' }))).rejects.toMatchObject({ status: 404 })
  })

  it('accepts remote ids and rejects generated occurrence ids', async () => {
    const remote = await store.createEvent(eventInput({
      id: 'caldav:event-1@example.com',
      title: 'Remote',
      source: 'caldav',
      externalId: 'event-1@example.com',
    }))
    expect(remote.id).toBe('caldav:event-1@example.com')
    expect(remote.source).toBe('caldav')
    expect(remote.externalId).toBe('event-1@example.com')

    expect(() => eventInput({ id: 'master::repeat-1' })).toThrow()
    expect(isCalendarEntityId('shared:owner:calendar')).toBe(false)
    expect(isCalendarEntityId(remote.id)).toBe(true)
    expect(parseSharedCalendarId(`shared:owner:${remote.id}`)).toEqual({ ownerId: 'owner', calendarId: remote.id })
  })
})

describe('event ranges and revisions', () => {
  it('returns overlapping events and every recurrence master', async () => {
    const inside = await store.createEvent(eventInput({ title: 'Inside' }))
    await store.createEvent(eventInput({
      title: 'Outside',
      start: { value: '2026-12-01T09:00:00', type: 'datetime' },
      end: { value: '2026-12-01T10:00:00', type: 'datetime' },
    }))
    const master = await store.createEvent(eventInput({
      title: 'Series',
      start: { value: '2020-01-06T09:00:00', type: 'datetime' },
      end: { value: '2020-01-06T10:00:00', type: 'datetime' },
      recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO',
    }))

    const page = await store.listEvents(day('2026-10-01'), day('2026-11-01'))
    expect(page.truncated).toBe(false)
    expect(page.events.map((event) => event.id).sort()).toEqual([inside.id, master.id].sort())
  })

  it('filters the range by calendar membership', async () => {
    const second = await store.createCalendar({ name: 'Second' })
    const first = await store.createEvent(eventInput({ title: 'First only' }))
    const both = await store.createEvent(eventInput({ title: 'Both', calendarIds: [calendar.id, second.id] }))
    const events = (await store.listEvents(day('2026-10-01'), day('2026-11-01'), [second.id])).events
    expect(events.map((event) => event.id)).toEqual([both.id])
    expect(events[0]?.calendarId).toBe(calendar.id)
    expect(first.id).not.toBe(both.id)
  })

  it('filters shared range rows and revisions by the requested synthetic calendar', async () => {
    const second = await store.createCalendar({ id: 'cal-second', name: 'Shared second' })
    const firstEvent = await store.createEvent(eventInput({ title: 'First only' }))
    await store.createEvent(eventInput({ title: 'Second only', calendarId: second.id }))
    sqlite.prepare(`INSERT INTO calendar_members
      (owner_user_id, calendar_id, member_user_id, role, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(ALICE, calendar.id, BOB, 'reader', 'accepted', 1, 1)
    sqlite.prepare(`INSERT INTO calendar_members
      (owner_user_id, calendar_id, member_user_id, role, status, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .run(ALICE, second.id, BOB, 'reader', 'accepted', 1, 1)

    const bob = new CalendarStore(db, BOB)
    const sharedFirst = `shared:${ALICE}:${calendar.id}`
    const page = await bob.listEvents(day('2026-10-01'), day('2026-11-01'), [sharedFirst])
    expect(page.events.map(event => event.id)).toEqual([`shared:${ALICE}:${firstEvent.id}`])
    expect(page.events[0]?.calendarId).toBe(sharedFirst)
    const revision = await bob.eventsRevision(day('2026-10-01'), day('2026-11-01'), [sharedFirst])
    expect(revision).toMatchObject({ count: 1, revSum: firstEvent.rev })
    expect((await bob.listEvents(day('2026-10-01'), day('2026-11-01'), ['shared:other:calendar'])).events)
      .toEqual([])
  })

  it('keeps ordinary range events ahead of a full page of recurrence masters', async () => {
    const masters = Array.from({ length: MAX_EVENTS_PER_QUERY + 1 }, (_, index) => eventInput({
      id: `old-master-${index}`,
      title: `Old master ${index}`,
      start: { value: '2020-01-06T09:00:00', type: 'datetime' },
      end: { value: '2020-01-06T10:00:00', type: 'datetime' },
      recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO',
    }))
    for (let index = 0; index < masters.length; index += 200) {
      await store.createEvents(masters.slice(index, index + 200), 'create')
    }
    const ordinary = await store.createEvent(eventInput({ title: 'Inside ordinary window' }))
    const page = await store.listEvents(day('2026-10-01'), day('2026-11-01'))
    expect(page.truncated).toBe(true)
    expect(page.events[0]?.id).toBe(ordinary.id)
    expect(page.events.some(event => event.id === ordinary.id)).toBe(true)
    expect(await store.eventsRevision(day('2026-10-01'), day('2026-11-01')))
      .toMatchObject({ count: MAX_EVENTS_PER_QUERY + 2, revSum: MAX_EVENTS_PER_QUERY + 2 })
  })

  it('keeps the split revision query inside the D1 bind ceiling', async () => {
    const strict = new CalendarStore(makeD1(sqlite, { maxBoundParameters: 100 }), ALICE)
    const ids = Array.from({ length: 90 }, (_, index) => `calendar-${index}`)
    expect(await strict.eventsRevision(day('2026-10-01'), day('2026-11-01'), ids))
      .toEqual({ count: 0, revSum: 0, maxUpdatedAt: 0 })
  })

  it('keeps shared range and search queries inside the D1 bind ceiling', async () => {
    sqlite.prepare(`INSERT INTO calendar_members
      (owner_user_id, calendar_id, member_user_id, role, status, created_at, updated_at)
      VALUES (?, ?, ?, 'reader', 'accepted', 1, 1)`)
      .run(ALICE, calendar.id, BOB)
    const strict = new CalendarStore(makeD1(sqlite, { maxBoundParameters: 100 }), BOB)
    const ids = Array.from({ length: 90 }, (_, index) => `shared:${ALICE}:calendar-${index}`)
    expect((await strict.listEvents(day('2026-10-01'), day('2026-11-01'), ids)).events).toEqual([])
    expect(await strict.eventsRevision(day('2026-10-01'), day('2026-11-01'), ids))
      .toEqual({ count: 0, revSum: 0, maxUpdatedAt: 0 })
    expect((await strict.searchEvents('', 50, { calendarIds: ids })).results).toEqual([])
  })

  it('bumps rev on update and refuses a stale revision', async () => {
    const created = await store.createEvent(eventInput())
    const updated = await store.updateEvent(created.id, { rev: created.rev, title: 'Renamed' })
    expect(updated.title).toBe('Renamed')
    expect(updated.rev).toBe(created.rev + 1)
    await expect(store.updateEvent(created.id, { rev: created.rev, title: 'Stale' }))
      .rejects.toMatchObject({ status: 409 })
  })

  it('replaces membership when the patch moves the event', async () => {
    const second = await store.createCalendar({ name: 'Second' })
    const created = await store.createEvent(eventInput())
    const moved = await store.updateEvent(created.id, { rev: created.rev, calendarIds: [second.id] })
    expect(moved.calendarId).toBe(second.id)
    expect(moved.calendarIds).toEqual([second.id])
    expect(count(
      `SELECT COUNT(*) AS count FROM calendar_event_calendars WHERE user_id = ? AND event_id = ?`,
      ALICE,
      created.id,
    )).toBe(1)
  })

  it('hard-deletes the event and its memberships, checking rev', async () => {
    const created = await store.createEvent(eventInput())
    await expect(store.deleteEvent(created.id, created.rev + 1)).rejects.toMatchObject({ status: 409 })
    expect(await store.getEvent(created.id)).not.toBeNull()
    await store.deleteEvent(created.id, created.rev)
    expect(await store.getEvent(created.id)).toBeNull()
    expect(count(
      `SELECT COUNT(*) AS count FROM calendar_event_calendars WHERE user_id = ? AND event_id = ?`,
      ALICE,
      created.id,
    )).toBe(0)
  })
})

describe('recurrence changes', () => {
  function change(rev: number): RecurrenceChangeWrite {
    return {
      rev,
      occurrenceStart: { value: '2026-10-27T09:00:00', type: 'datetime' },
      occurrenceEnd: { value: '2026-10-27T10:00:00', type: 'datetime' },
      scope: 'this',
      action: 'update',
      patch: { rev, title: 'Override' },
    }
  }

  it('refuses a stale master revision without creating an override', async () => {
    const master = await store.createEvent(eventInput({
      id: 'stale-master', recurrenceRule: 'FREQ=DAILY;COUNT=3',
    }))
    await store.updateEvent(master.id, { rev: master.rev, title: 'Changed elsewhere' })
    await expect(store.applyRecurrenceChange(master.id, change(master.rev)))
      .rejects.toMatchObject({ status: 409 })
    expect(count('SELECT COUNT(*) AS count FROM calendar_events WHERE user_id = ?', ALICE)).toBe(1)
    expect(await store.getEvent(master.id)).toMatchObject({ title: 'Changed elsewhere', rev: master.rev + 1 })
  })

  it('rolls back the override and EXDATE when the guarded master update fails', async () => {
    const master = await store.createEvent(eventInput({
      id: 'atomic-master', recurrenceRule: 'FREQ=DAILY;COUNT=3',
    }))
    sqlite.exec(`CREATE TRIGGER fail_recurrence_master
      BEFORE UPDATE ON calendar_events
      WHEN OLD.id = 'atomic-master' AND NEW.meta_json LIKE '%exdates%'
      BEGIN SELECT RAISE(ABORT, 'forced recurrence failure'); END`)
    await expect(store.applyRecurrenceChange(master.id, change(master.rev)))
      .rejects.toThrow('forced recurrence failure')
    expect(count('SELECT COUNT(*) AS count FROM calendar_events WHERE user_id = ?', ALICE)).toBe(1)
    expect(count('SELECT COUNT(*) AS count FROM calendar_event_calendars WHERE user_id = ?', ALICE)).toBe(1)
    expect(await store.getEvent(master.id)).toMatchObject({ title: master.title, rev: master.rev, meta: {} })
  })
})

describe('batch writes', () => {
  it('creates 200 events and rejects a larger batch', async () => {
    const inputs = Array.from({ length: 200 }, (_value, index) => eventInput({
      id: `batch-${index}`,
      title: `Batch ${index}`,
    }))
    const created = await store.createEvents(inputs, 'create')
    expect(created).toHaveLength(200)
    expect(count(`SELECT COUNT(*) AS count FROM calendar_events WHERE user_id = ?`, ALICE)).toBe(200)
    expect(count(`SELECT COUNT(*) AS count FROM calendar_event_calendars WHERE user_id = ?`, ALICE)).toBe(200)

    const tooMany = Array.from({ length: 201 }, (_value, index) => eventInput({ title: `Over ${index}` }))
    await expect(store.createEvents(tooMany, 'create')).rejects.toMatchObject({ status: 400 })
  })

  it('honors the revision on guarded upserts without rewriting memberships on a stale write', async () => {
    const created = await store.createEvent(eventInput({ id: 'guarded-upsert' }))
    const second = await store.createCalendar({ name: 'Second' })
    const updated = await store.createEvents([eventInput({
      id: created.id,
      title: 'Guarded',
      calendarIds: [second.id],
      rev: created.rev,
    })], 'upsert')
    expect(updated[0]).toMatchObject({ title: 'Guarded', rev: created.rev + 1, calendarIds: [second.id] })

    await expect(store.createEvents([eventInput({
      id: created.id,
      title: 'Stale',
      calendarIds: [calendar.id],
      rev: created.rev,
    })], 'upsert')).rejects.toMatchObject({ status: 409 })
    expect(await store.getEvent(created.id)).toMatchObject({
      title: 'Guarded', rev: created.rev + 1, calendarIds: [second.id],
    })
  })

  it('clears a mirrored recurrence rule when an input sends null explicitly', async () => {
    const legacy = eventInput({ title: 'Legacy', meta: { recurrenceRule: 'FREQ=DAILY' } })
    expect(legacy.recurrenceRule).toBe('FREQ=DAILY')

    const copy = eventInput({
      title: 'Standalone copy',
      recurrenceRule: null,
      meta: { recurrenceRule: 'FREQ=WEEKLY', exdates: ['2026-11-02T09:00:00'] },
    })
    expect(copy.recurrenceRule).toBeNull()
    expect(copy.meta?.recurrenceRule).toBeUndefined()
    const saved = await store.createEvent(copy)
    expect(saved.recurrenceRule).toBeNull()
    expect(saved.meta.recurrenceRule).toBeUndefined()
  })

  it('upserts by id and by external id', async () => {
    const created = await store.createEvent(eventInput({ id: 'remote-1', externalId: 'remote-1', source: 'caldav' }))
    const byId = await store.createEvents([eventInput({ id: created.id, title: 'By id' })], 'upsert')
    expect(byId[0]?.title).toBe('By id')
    expect(byId[0]?.rev).toBe(created.rev + 1)

    const byExternal = await store.createEvents([eventInput({
      title: 'By external',
      externalId: 'remote-1',
      source: 'caldav',
    })], 'upsert')
    expect(byExternal[0]?.id).toBe(created.id)
    expect(byExternal[0]?.title).toBe('By external')
    expect(byExternal[0]?.rev).toBe(created.rev + 2)
  })

  it('keeps internal provider sync writes and upserts available on read-only calendars', async () => {
    const readOnly = await store.createCalendar({ name: 'Provider feed', readOnly: true })
    const created = await store.createEvents([eventInput({
      calendarId: readOnly.id,
      source: 'caldav',
      externalId: 'remote-sync-1',
      title: 'First sync',
    })], 'create')
    expect(created[0]).toMatchObject({
      source: 'caldav',
      externalId: 'remote-sync-1',
      calendarIds: [readOnly.id],
      rev: 1,
    })

    const updated = await store.createEvents([eventInput({
      calendarId: readOnly.id,
      source: 'caldav',
      externalId: 'remote-sync-1',
      title: 'Second sync',
    })], 'upsert')
    expect(updated[0]).toMatchObject({
      id: created[0]!.id,
      source: 'caldav',
      externalId: 'remote-sync-1',
      calendarIds: [readOnly.id],
      title: 'Second sync',
      rev: 2,
    })
  })

  it('refuses a client upsert that overwrites an event held by a read-only calendar', async () => {
    const readOnly = await store.createCalendar({ name: 'Provider feed', readOnly: true })
    const synced = await store.createEvents([eventInput({
      calendarId: readOnly.id,
      source: 'caldav',
      externalId: 'remote-locked',
      title: 'Synced',
    })], 'create')
    const event = synced[0]!
    await expect(store.createEvents([eventInput({
      id: event.id,
      title: 'Hijacked',
      calendarIds: [calendar.id],
      rev: event.rev,
    })], 'upsert')).rejects.toMatchObject({ status: 403 })
    expect(await store.getEvent(event.id)).toMatchObject({
      title: 'Synced', calendarIds: [readOnly.id], rev: event.rev,
    })

    const mixed = await store.createEvents([eventInput({
      calendarIds: [calendar.id, readOnly.id],
      source: 'caldav',
      externalId: 'remote-mixed',
      title: 'Mixed',
    })], 'create')
    await expect(store.createEvents([eventInput({
      id: mixed[0]!.id,
      title: 'Hijacked mixed',
      calendarIds: [calendar.id],
      rev: mixed[0]!.rev,
    })], 'upsert')).rejects.toMatchObject({ status: 403 })
    expect(await store.getEvent(mixed[0]!.id)).toMatchObject({
      title: 'Mixed', calendarIds: [calendar.id, readOnly.id], rev: mixed[0]!.rev,
    })
  })

  it('scopes an external id to its calendar so two accounts cannot overwrite each other', async () => {
    const second = await store.createCalendar({ name: 'Second Google' })
    const firstEvent = await store.createEvent(eventInput({
      title: 'First account',
      externalId: 'same-event-id',
      source: 'google',
    }))
    const secondEvent = await store.createEvents([eventInput({
      title: 'Second account',
      calendarId: second.id,
      calendarIds: [second.id],
      externalId: 'same-event-id',
      source: 'google',
    })], 'upsert')

    expect(secondEvent[0]?.id).not.toBe(firstEvent.id)
    expect(secondEvent[0]?.calendarIds).toEqual([second.id])
    expect((await store.getEvent(firstEvent.id))?.title).toBe('First account')
    expect((await store.getEvent(firstEvent.id))?.calendarIds).toEqual([calendar.id])
  })
})

describe('calendar merge and delete semantics', () => {
  it('moves memberships on merge and removes the source', async () => {
    const second = await store.createCalendar({ name: 'Second' })
    const onlyFirst = await store.createEvent(eventInput({ title: 'Only first' }))
    const both = await store.createEvent(eventInput({ title: 'Both', calendarIds: [calendar.id, second.id] }))

    await store.deleteCalendar(calendar.id, { mode: 'merge', targetId: second.id })
    expect(await store.listCalendars()).toHaveLength(1)
    const first = await store.getEvent(onlyFirst.id)
    const shared = await store.getEvent(both.id)
    expect(first?.calendarIds).toEqual([second.id])
    expect(shared?.calendarIds).toEqual([second.id])
  })

  it('moves external scope onto the merge target', async () => {
    const second = await store.createCalendar({ name: 'Second' })
    const remote = await store.createEvent(eventInput({
      title: 'Synced',
      externalId: 'provider-event-1',
      source: 'google',
    }))

    await store.deleteCalendar(calendar.id, { mode: 'merge', targetId: second.id })
    const row = sqlite.prepare('SELECT external_scope FROM calendar_events WHERE id = ?').get(remote.id) as { external_scope: string }
    expect(row.external_scope).toBe(second.id)
  })

  it('deletes only the events the removed calendar alone held', async () => {
    const second = await store.createCalendar({ name: 'Second' })
    const onlyFirst = await store.createEvent(eventInput({ title: 'Only first' }))
    const both = await store.createEvent(eventInput({ title: 'Both', calendarIds: [calendar.id, second.id] }))
    await store.snoozeEvent(onlyFirst.id, 5)
    await store.snoozeEvent(both.id, 5)

    await store.deleteCalendar(calendar.id, { mode: 'delete' })
    expect(await store.getEvent(onlyFirst.id)).toBeNull()
    const shared = await store.getEvent(both.id)
    expect(shared?.calendarIds).toEqual([second.id])
    expect((await store.listCalendars())[0]?.isDefault).toBe(true)
    expect(sqlite.prepare('SELECT event_id FROM calendar_reminder_snoozes').all())
      .toEqual([{ event_id: both.id }])
  })
})

describe('search', () => {
  it('matches title and description and reports truncation', async () => {
    await store.createEvent(eventInput({ title: 'Design review', description: 'deck and notes' }))
    await store.createEvent(eventInput({ title: 'Lunch', description: 'design chat' }))
    const answer = await store.searchEvents('design', 20)
    expect(answer.results.map((entry) => entry.event.title).sort()).toEqual(['Design review', 'Lunch'])
    expect(answer.results[0]?.calendarName).toBe('Calendar')
    expect(answer.truncated).toBe(false)

    const limited = await store.searchEvents('design', 1)
    expect(limited.results).toHaveLength(1)
    expect(limited.truncated).toBe(true)
  })

  it('filters by calendar, start range and kind', async () => {
    const second = await store.createCalendar({ name: 'Second' })
    const home = await store.createEvent(eventInput({ title: 'Home event' }))
    const other = await store.createEvent(eventInput({
      title: 'Second event',
      calendarIds: [second.id],
      calendarId: second.id,
    }))
    const later = await store.createEvent(eventInput({
      title: 'Later event',
      start: { value: '2026-11-15T09:00:00', type: 'datetime' },
      end: { value: '2026-11-15T10:00:00', type: 'datetime' },
    }))
    const task = await store.createEvent(eventInput({ title: 'Task event', kind: 'task' }))

    expect((await store.searchEvents('', 50, { calendarIds: [second.id] })).results.map(entry => entry.event.id))
      .toEqual([other.id])
    expect((await store.searchEvents('', 50, {
      fromMs: Date.parse('2026-11-01T00:00:00Z'),
      toMs: Date.parse('2026-11-30T23:59:59Z'),
    })).results.map(entry => entry.event.id)).toEqual([later.id])
    expect((await store.searchEvents('', 50, { kind: 'task' })).results.map(entry => entry.event.id))
      .toEqual([task.id])
    expect(home.id).not.toBe(other.id)
  })

  it('searches accepted shared calendars and returns synthetic ids', async () => {
    const sharedCalendar = await store.createCalendar({ id: 'shared-search-calendar', name: 'Shared search' })
    const created = await store.createEvent(eventInput({
      title: 'Shared design review', calendarId: sharedCalendar.id,
    }))
    sqlite.prepare(`INSERT INTO calendar_members
      (owner_user_id, calendar_id, member_user_id, role, status, created_at, updated_at)
      VALUES (?, ?, ?, 'reader', 'accepted', 1, 1)`)
      .run(ALICE, sharedCalendar.id, BOB)
    const bob = new CalendarStore(db, BOB)
    const answer = await bob.searchEvents('design', 20)
    expect(answer.results).toHaveLength(1)
    expect(answer.results[0]).toMatchObject({
      event: { id: `shared:${ALICE}:${created.id}`, title: 'Shared design review' },
      calendarName: 'Shared search',
    })
    expect((await bob.listEvents(day('2026-10-01'), day('2026-11-01'))).events.map(event => event.id))
      .toEqual([`shared:${ALICE}:${created.id}`])
  })

  it('searches location values without matching JSON keys and keeps FTS current', async () => {
    const created = await store.createEvent(eventInput({
      title: 'Original title', meta: { location: 'Room 3', custom: 'recurrence' },
    }))
    expect((await store.searchEvents('', 50, { location: 'recurrence' })).results).toEqual([])
    expect((await store.searchEvents('', 50, { location: 'Room' })).results).toHaveLength(1)
    expect((await store.searchEvents('original', 50)).results).toHaveLength(1)
    await store.updateEvent(created.id, { rev: created.rev, title: 'Renamed title' })
    expect((await store.searchEvents('original', 50)).results).toEqual([])
    expect((await store.searchEvents('renamed', 50)).results).toHaveLength(1)
    await store.deleteEvent(created.id, created.rev + 1)
    expect((await store.searchEvents('renamed', 50)).results).toEqual([])
  })

  it('treats percent and underscore as literals', async () => {
    await store.createEvent(eventInput({ title: '100% done' }))
    await store.createEvent(eventInput({ title: '100x done' }))
    await store.createEvent(eventInput({ title: 'under_score' }))
    await store.createEvent(eventInput({ title: 'underXscore' }))

    expect((await store.searchEvents('100%', 50)).results.map((entry) => entry.event.title)).toEqual(['100% done'])
    expect((await store.searchEvents('under_', 50)).results.map((entry) => entry.event.title)).toEqual(['under_score'])
  })
})

describe('account isolation', () => {
  it('refuses writes when an event membership points at a missing calendar', async () => {
    const created = await store.createEvent(eventInput())
    sqlite.prepare('DELETE FROM calendar_calendars WHERE user_id = ? AND id = ?').run(ALICE, calendar.id)
    await expect(store.updateEvent(created.id, { rev: created.rev, title: 'Must not land' }))
      .rejects.toMatchObject({ status: 404 })
    expect(sqlite.prepare('SELECT title FROM calendar_events WHERE user_id = ? AND id = ?').get(ALICE, created.id))
      .toEqual({ title: 'Meeting' })
  })

  it('never lets another account read, change or delete an event', async () => {
    const created = await store.createEvent(eventInput({ title: 'Private' }))
    const bobStore = new CalendarStore(db, BOB)
    await bobStore.ensureDefaultCalendar()

    expect(await bobStore.getEvent(created.id)).toBeNull()
    expect((await bobStore.listEvents(day('2026-10-01'), day('2026-11-01'))).events).toEqual([])
    await expect(bobStore.updateEvent(created.id, { rev: created.rev, title: 'Stolen' }))
      .rejects.toMatchObject({ status: 404 })
    await expect(bobStore.deleteEvent(created.id, created.rev)).rejects.toMatchObject({ status: 404 })
  })
})

describe('preferences', () => {
  it('answers defaults before anything was saved and reads back a strict full shape', async () => {
    const defaults = await store.preferences()
    expect(defaults.defaultView).toBe('week')
    expect(defaults.weekStart).toBe(1)

    const saved = await store.savePreferences(parsePreferences({ weekStart: 0, timeZone: 'UTC', defaultView: 'month' }))
    expect(saved.weekStart).toBe(0)
    expect(saved.defaultView).toBe('month')
    expect((await store.preferences()).timeZone).toBe('UTC')

    expect(() => parsePreferences({ weekStart: 7 })).toThrow()
    expect(() => parsePreferences({ notASetting: true })).toThrow()
    expect(() => parsePreferences({ yearViewMode: 'timeline' })).toThrow()
    expect(() => parsePreferences({ yearHeatmapLevels: 2 })).toThrow()
    expect(() => parsePreferences({ agendaDays: 0 })).toThrow()
    expect(() => parsePreferences({ eventReminderMinutes: 7 })).toThrow()

    const views = parsePreferences({
      yearViewMode: 'fixed-week',
      yearShowTimedEvents: true,
      yearHeatmapLevels: 6,
      agendaDays: 21,
      agendaShowEmptyDays: false,
      eventReminderMinutes: 10,
    })
    expect(views).toMatchObject({
      yearViewMode: 'fixed-week',
      yearShowTimedEvents: true,
      yearHeatmapLevels: 6,
      agendaDays: 21,
      agendaShowEmptyDays: false,
      eventReminderMinutes: 10,
    })
  })
})

describe('validation at the boundary', () => {
  it('refuses secret-looking meta and non-https conference links', () => {
    expect(() => eventInput({ meta: { refreshToken: 'x' } })).toThrow()
    expect(() => eventInput({ conference: { joinUrl: 'http://meet.example.com/x' } })).toThrow()
    expect(() => eventInput({ conference: { joinUrl: 'javascript:alert(1)' } })).toThrow()
  })

  it('refuses a recurrence without a supported frequency', () => {
    expect(() => eventInput({ recurrenceRule: 'FREQ=HOURLY' })).toThrow()
  })

  it('places a zoned event in the account zone when the client sends an unknown one', () => {
    const input = parseEventInput({
      title: 'Meeting',
      start: { value: '2026-10-26T09:00:00', type: 'zoned', timeZone: 'Mars/Olympus' },
      end: { value: '2026-10-26T10:00:00', type: 'zoned', timeZone: 'Mars/Olympus' },
      calendarId: calendar.id,
    }, { defaultTimeZone: 'Asia/Shanghai' })
    expect(input.start.timeZone).toBe('Asia/Shanghai')
    expect(input.end.timeZone).toBe('Asia/Shanghai')
  })
})
