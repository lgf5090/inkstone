import { describe, expect, it } from 'vitest'
import { Temporal } from 'temporal-polyfill'
import type { CalendarDto, CalendarEventDto } from '@shared/calendar/model'
import {
  calendarSourceOf,
  canMutateEvent,
  deriveDarkColor,
  duplicateEventInput,
  duplicateEventMeta,
  eventCalendarIds,
  eventDateInZone,
  FULL_DAY_HOURS,
  isRecurrenceOccurrence,
  missingRangeEventIds,
  planEventSnapshot,
  toCalendarType,
  toDayFlowEvent,
  toEventInput,
  toEventUpdates,
  toPersistedCalendarEvent,
  toSearchEvent,
} from './model'

function eventDto(overrides: Partial<CalendarEventDto> = {}): CalendarEventDto {
  return {
    id: 'evt_work',
    title: 'Design review',
    description: 'Walk through the plan',
    kind: 'event',
    task: null,
    conference: null,
    start: { value: '2026-10-26T09:00:00+08:00[Asia/Shanghai]', type: 'zoned', timeZone: 'Asia/Shanghai' },
    end: { value: '2026-10-26T10:00:00+08:00[Asia/Shanghai]', type: 'zoned', timeZone: 'Asia/Shanghai' },
    allDay: false,
    calendarId: 'cal_work',
    calendarIds: ['cal_work'],
    meta: {},
    icon: null,
    color: null,
    recurrenceRule: null,
    recurrenceParentId: null,
    recurrenceId: null,
    recurrenceCancelled: false,
    rev: 3,
    source: 'local',
    externalId: null,
    ...overrides,
  }
}

function calendarDto(overrides: Partial<CalendarDto> = {}): CalendarDto {
  return {
    id: 'cal_work',
    name: 'Work',
    color: '#3e63dd',
    darkColor: '#8da4f7',
    icon: null,
    groupId: null,
    isDefault: true,
    isVisible: true,
    readOnly: false,
    source: 'local',
    subscriptionId: null,
    position: 0,
    rev: 2,
    ...overrides,
  }
}

describe('calendar DTO mapping', () => {
  it('keeps each Temporal kind', () => {
    expect(toDayFlowEvent(eventDto()).start).toBeInstanceOf(Temporal.ZonedDateTime)

    const allDay = toDayFlowEvent(eventDto({
      allDay: true,
      start: { value: '2026-10-26', type: 'date' },
      end: { value: '2026-10-27', type: 'date' },
    }))
    expect(allDay.start).toBeInstanceOf(Temporal.PlainDate)
    expect(allDay.end).toBeInstanceOf(Temporal.PlainDate)

    const floating = toDayFlowEvent(eventDto({
      start: { value: '2026-10-26T09:00', type: 'datetime' },
      end: { value: '2026-10-26T10:00', type: 'datetime' },
    }))
    expect(floating.start).toBeInstanceOf(Temporal.PlainDateTime)
  })

  it('maps recurrence, task completion and multi-calendar membership', () => {
    const event = toDayFlowEvent(eventDto({
      calendarIds: ['cal_team', 'cal_work'],
      meta: { originalUid: 'uid-1' },
      recurrenceRule: 'FREQ=WEEKLY;BYDAY=MO',
      kind: 'task',
      task: {
        completed: true,
        completedAt: { value: '2026-10-25T18:00:00+08:00[Asia/Shanghai]', type: 'zoned', timeZone: 'Asia/Shanghai' },
        priority: 'high',
      },
    }))
    expect(event.meta?.recurrenceRule).toBe('FREQ=WEEKLY;BYDAY=MO')
    expect(event.meta?.originalUid).toBe('uid-1')
    expect(event.task?.completed).toBe(true)
    expect(event.task?.completedAt).toBeInstanceOf(Temporal.ZonedDateTime)
    expect(event.task?.priority).toBe('high')
    expect(eventCalendarIds(event).sort()).toEqual(['cal_team', 'cal_work'])
    expect(event.calendarIds).toContain('cal_work')
  })

  it('maps a date-only task completion to midnight in the calendar zone', () => {
    const event = toDayFlowEvent(eventDto({
      kind: 'task',
      task: { completed: true, completedAt: { value: '2026-10-25', type: 'date' } },
    }), 'America/New_York')
    expect(event.task?.completedAt?.toString()).toBe('2026-10-25T00:00:00-04:00[America/New_York]')
  })

  it('drops a conference URL the client cannot safely render', () => {
    const event = toDayFlowEvent(eventDto({
      conference: { provider: 'custom', joinUrl: 'javascript:alert(1)' },
    }))
    expect(event.conference).toBeUndefined()
  })

  it('serialises back to the API shape and strips render-only fields', () => {
    const event = toDayFlowEvent(eventDto({
      meta: { location: 'Room 4', _recurrenceKey: 'r1', day: 2, _recurrenceMasterId: 'master' },
      recurrenceRule: 'FREQ=DAILY',
      icon: true,
    }))
    const input = toEventInput(event, { fallbackTitle: 'Untitled', timeZone: 'Asia/Shanghai' })
    expect(input.id).toBe('evt_work')
    expect(input.calendarId).toBe('cal_work')
    expect(input.calendarIds).toEqual(['cal_work'])
    expect(input.recurrenceRule).toBe('FREQ=DAILY')
    expect(input.meta).toEqual({ location: 'Room 4', recurrenceRule: 'FREQ=DAILY' })
    expect(input.start).toEqual({ value: '2026-10-26T09:00:00+08:00[Asia/Shanghai]', type: 'zoned', timeZone: 'Asia/Shanghai' })
    expect(input.icon).toBe(true)
  })

  it('hides a series rule from DayFlow while exceptions exist and restores it on write', () => {
    const exdate = { value: '2026-10-27T09:00:00+08:00[Asia/Shanghai]', type: 'zoned' as const, timeZone: 'Asia/Shanghai' }
    const event = toDayFlowEvent(eventDto({
      recurrenceRule: 'FREQ=DAILY',
      meta: { exdates: [exdate] },
    }))
    expect(event.meta?.recurrenceRule).toBeUndefined()
    expect(event.meta?.seriesRule).toBe('FREQ=DAILY')
    const input = toEventInput(event, { fallbackTitle: 'Untitled', timeZone: 'Asia/Shanghai' })
    expect(input.recurrenceRule).toBe('FREQ=DAILY')
    expect(input.meta).toEqual({ exdates: [exdate] })
  })

  it('keeps a hidden series rule in in-memory updates without sending it as metadata', () => {
    const exdate = { value: '2026-10-27T09:00:00+08:00[Asia/Shanghai]', type: 'zoned' as const, timeZone: 'Asia/Shanghai' }
    const event = toDayFlowEvent(eventDto({
      recurrenceRule: 'FREQ=DAILY;COUNT=8',
      meta: { exdates: [exdate], location: 'Room 4' },
    }))
    const updates = toEventUpdates(event)

    expect(updates.meta).toEqual({ exdates: [exdate], location: 'Room 4', seriesRule: 'FREQ=DAILY;COUNT=8' })
    expect(toEventInput({ ...event, ...updates }, { fallbackTitle: 'Untitled', timeZone: 'Asia/Shanghai' })).toMatchObject({
      recurrenceRule: 'FREQ=DAILY;COUNT=8',
      meta: { exdates: [exdate], location: 'Room 4' },
    })
  })

  it('removes conference host controls, passwords and opaque metadata before persistence', () => {
    const dto = eventDto({
      conference: {
        provider: 'zoom',
        joinUrl: 'https://meet.example.com/join/123',
        meetingId: '123',
        hostUrl: 'https://meet.example.com/host/secret',
        password: 'secret-passcode',
        meta: { accessToken: 'secret-token' },
      },
    })
    const persisted = toPersistedCalendarEvent(dto)

    expect(persisted.conference).toEqual({
      provider: 'zoom',
      joinUrl: 'https://meet.example.com/join/123',
      meetingId: '123',
    })
    expect(JSON.stringify(persisted)).not.toContain('secret')
    expect(dto.conference?.password).toBe('secret-passcode')
  })

  it('falls back to an untitled title and clears incomplete task dates', () => {
    const event = toDayFlowEvent(eventDto({ title: '   ', kind: 'task', task: { completed: false, priority: 'low' } }))
    const input = toEventInput(event, { fallbackTitle: 'Untitled', timeZone: 'UTC' })
    expect(input.title).toBe('Untitled')
    expect(input.task).toEqual({ completed: false, priority: 'low' })
  })

  it('maps a calendar with light and dark colours and read-only metadata', () => {
    const calendar = toCalendarType(calendarDto({ readOnly: true, source: 'ics', isDefault: false }))
    expect(calendar.id).toBe('cal_work')
    expect(calendar.isVisible).toBe(true)
    expect(calendar.readOnly).toBe(true)
    expect(calendar.source).toBe('ics')
    expect(calendar.colors.eventColor).toBeTruthy()
    expect(calendar.darkColors?.eventColor).toBeTruthy()
  })

  it('derives a storable dark colour for palette entries whose dark event colour is rgba', () => {
    for (const color of ['#3b82f6', '#f59e0b']) {
      expect(deriveDarkColor(color)).toMatch(/^#[0-9a-f]{6}$/i)
    }
  })

  it('gives a search hit its calendar line colour', () => {
    const result = toSearchEvent({
      event: eventDto({ title: 'Search me' }),
      calendarName: 'Work',
      calendarColor: '#123456',
    })
    expect(result.title).toBe('Search me')
    expect(result.color).toBe('#123456')
  })

  it('keeps provider source and external identity when writing a remote event back', () => {
    const event = toDayFlowEvent(eventDto({
      source: 'caldav',
      meta: { caldav: { uid: 'uid-1@example.com', href: '/cal/1.ics' } },
    }))
    const input = toEventInput(event, { fallbackTitle: 'Untitled', timeZone: 'Asia/Shanghai' })
    expect(input.source).toBe('caldav')
    expect(input.externalId).toBe('uid-1@example.com')
    expect(calendarSourceOf('CalDAV')).toBe('caldav')
    expect(calendarSourceOf('Google')).toBe('google')
    expect(calendarSourceOf(undefined)).toBe('local')
  })

  it('projects zoned events onto the display timezone day', () => {
    const event = toDayFlowEvent(eventDto({
      start: { value: '2026-10-26T23:30:00-04:00[America/New_York]', type: 'zoned', timeZone: 'America/New_York' },
      end: { value: '2026-10-27T00:30:00-04:00[America/New_York]', type: 'zoned', timeZone: 'America/New_York' },
    }))
    expect(eventDateInZone(event.start, 'Asia/Shanghai').toString()).toBe('2026-10-27')
  })

  it('recognises a server-expanded occurrence by its id', () => {
    const occurrence = toDayFlowEvent(eventDto({
      id: 'evt_series::repeat-1793678400000',
      start: { value: '2026-11-03T12:00:00', type: 'datetime' },
      end: { value: '2026-11-03T13:00:00', type: 'datetime' },
    }))
    expect(isRecurrenceOccurrence(occurrence)).toBe(true)
    expect(isRecurrenceOccurrence(toDayFlowEvent(eventDto()))).toBe(false)
  })

  it('mirrors a complete range without deleting series, occurrences, outside events or pending writes', () => {
    const within = toDayFlowEvent(eventDto({ id: 'evt_within' }))
    const fetched = toDayFlowEvent(eventDto({ id: 'evt_fetched' }))
    const outside = toDayFlowEvent(eventDto({
      id: 'evt_outside',
      start: { value: '2026-11-05T09:00:00', type: 'datetime' },
      end: { value: '2026-11-05T10:00:00', type: 'datetime' },
    }))
    const series = toDayFlowEvent(eventDto({ id: 'evt_series', recurrenceRule: 'FREQ=WEEKLY' }))
    const occurrence = toDayFlowEvent(eventDto({ id: 'evt_series::repeat-2026-10-26' }))
    const pending = toDayFlowEvent(eventDto({ id: 'evt_pending' }))

    expect(missingRangeEventIds({
      events: [within, fetched, outside, series, occurrence, pending],
      fetched: new Set(['evt_fetched']),
      from: Date.parse('2026-10-01T00:00:00Z'),
      to: Date.parse('2026-11-01T00:00:00Z'),
      timeZone: 'Asia/Shanghai',
      hasPending: id => id === 'evt_pending',
    })).toEqual(['evt_within'])
  })
})

describe('event snapshot planning', () => {
  it('treats cached rows as paint without rewriting revisions or proving absence', () => {
    const cached = eventDto({ id: 'evt_work', rev: 2 })
    const current = { ...toDayFlowEvent(eventDto({ id: 'evt_work', rev: 9 }), 'UTC'), title: 'Newer local title' }
    const localOnly = toDayFlowEvent(eventDto({ id: 'evt_local' }), 'UTC')
    const plan = planEventSnapshot({
      dtos: [cached], existing: [current, localOnly], range: { from: 0, to: 100 },
      timeZone: 'UTC', truncated: false, mirror: false, updateRevisions: false,
      hasPending: () => false,
    })
    expect(plan.revisions).toEqual([])
    expect(plan.stale).toEqual([])
    expect(plan.update).toHaveLength(1)
  })

  it('uses a complete server answer as a revision and absence mirror', () => {
    const localOnly = toDayFlowEvent(eventDto({ id: 'evt_local' }), 'UTC')
    const plan = planEventSnapshot({
      dtos: [eventDto({ id: 'evt_work', rev: 9 })], existing: [localOnly], range: { from: Date.parse('2026-10-01T00:00:00Z'), to: Date.parse('2026-11-01T00:00:00Z') },
      timeZone: 'UTC', truncated: false, hasPending: () => false,
    })
    expect(plan.revisions).toEqual([['evt_work', 9]])
    expect(plan.stale).toContain('evt_local')
  })
})

describe('event duplication', () => {
  it('drops render keys and series state from the copied meta', () => {
    expect(duplicateEventMeta({
      place: 'Room A',
      recurrenceRule: 'FREQ=WEEKLY',
      seriesRule: 'FREQ=WEEKLY;COUNT=4',
      exdates: ['2026-11-02T09:00:00'],
      rdates: ['2026-11-09T09:00:00'],
      recurrenceId: '2026-10-26T09:00:00',
      _recurrenceMasterId: 'evt_work',
      _recurrenceKey: '2026-10-26T09:00:00',
      _originalStartHour: 9,
      _originalEndHour: 10,
      day: 3,
    })).toEqual({ place: 'Room A' })
  })

  it('builds a standalone create payload a day later with task, color and pending guests', () => {
    const input = duplicateEventInput(eventDto({
      title: '  ',
      kind: 'task',
      task: { completed: true, completedAt: { value: '2026-10-26T11:00:00', type: 'datetime' }, priority: 'high' },
      color: '#46a758',
      recurrenceRule: 'FREQ=WEEKLY',
      meta: { recurrenceRule: 'FREQ=WEEKLY', note: 'keep' },
    }), [
      { email: 'guest@example.com', name: 'Guest', status: 'accepted' },
    ], 'copy-id', 'Untitled event')

    expect(input).toMatchObject({
      id: 'copy-id',
      title: 'Untitled event',
      kind: 'task',
      task: { completed: true, priority: 'high' },
      color: '#46a758',
      recurrenceRule: null,
      meta: { note: 'keep' },
      attendees: [{ email: 'guest@example.com', name: 'Guest', status: 'needs-action' }],
    })
    expect(input.meta).not.toHaveProperty('recurrenceRule')
    expect(input.start).toEqual({ value: '2026-10-27T09:00:00+08:00[Asia/Shanghai]', type: 'zoned', timeZone: 'Asia/Shanghai' })
    expect(input.end).toEqual({ value: '2026-10-27T10:00:00+08:00[Asia/Shanghai]', type: 'zoned', timeZone: 'Asia/Shanghai' })
  })
})

describe('timed view hours', () => {
  it('always keeps the complete day visible', () => {
    expect(FULL_DAY_HOURS).toEqual({ firstHour: 0, lastHour: 24 })
  })
})

describe('event mutation rules', () => {
  it('requires every owning calendar to be writable', () => {
    const canMutate = (id: string): boolean => id !== 'readonly'
    expect(canMutateEvent(['writable'], canMutate)).toBe(true)
    expect(canMutateEvent(['writable', 'readonly'], canMutate)).toBe(false)
    expect(canMutateEvent(['readonly'], canMutate)).toBe(false)
    expect(canMutateEvent([], canMutate)).toBe(true)
  })
})
