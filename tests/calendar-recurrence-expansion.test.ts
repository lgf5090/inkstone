// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { CalendarEventDto, TemporalValue } from '../src/shared/calendar/model'
import { expandRecurringEvents } from '../src/worker/calendar/ics'

function recurring(id: string, start: TemporalValue, rule: string, end: TemporalValue): CalendarEventDto {
  return {
    id,
    title: id,
    description: '',
    kind: 'event',
    task: null,
    conference: null,
    start,
    end,
    allDay: start.type === 'date',
    calendarId: 'cal-1',
    calendarIds: ['cal-1'],
    meta: { recurrenceRule: rule },
    icon: null,
    color: null,
    recurrenceRule: rule,
    recurrenceParentId: null,
    recurrenceId: null,
    recurrenceCancelled: false,
    rev: 1,
    source: 'local',
    externalId: null,
  }
}

function daily(id: string, startValue: string): CalendarEventDto {
  return recurring(
    id,
    { value: startValue, type: 'zoned', timeZone: 'UTC' },
    'FREQ=DAILY',
    { value: startValue.replace('T09:00:00', 'T10:00:00'), type: 'zoned', timeZone: 'UTC' },
  )
}

describe('recurrence expansion bounds', () => {
  it('fast-forwards old daily series for every event in the range', () => {
    const events = Array.from({ length: 10 }, (_, index) =>
      daily(`series-${index}`, '2020-01-01T09:00:00+00:00[UTC]'))
    const result = expandRecurringEvents(
      events,
      Date.parse('2026-06-01T00:00:00Z'),
      Date.parse('2026-06-07T23:59:59Z'),
      'UTC',
    )
    expect(result.truncated).toBe(false)
    expect(result.occurrences).toHaveLength(70)
    for (const event of events) {
      expect(result.occurrences.filter(item => item.id.startsWith(`${event.id}::repeat-`))).toHaveLength(7)
    }
  })

  it('returns a full year of daily occurrences without truncation', () => {
    const result = expandRecurringEvents(
      [daily('year', '2020-01-01T09:00:00+00:00[UTC]')],
      Date.parse('2026-01-01T00:00:00Z'),
      Date.parse('2026-12-31T23:59:59Z'),
      'UTC',
    )
    expect(result.truncated).toBe(false)
    expect(result.occurrences).toHaveLength(365)
  })

  it('keeps counting a bounded COUNT series from its real start', () => {
    const result = expandRecurringEvents(
      [recurring(
        'counted',
        { value: '2022-01-01T09:00:00+00:00[UTC]', type: 'zoned', timeZone: 'UTC' },
        'FREQ=DAILY;COUNT=5000',
        { value: '2022-01-01T10:00:00+00:00[UTC]', type: 'zoned', timeZone: 'UTC' },
      )],
      Date.parse('2026-06-01T00:00:00Z'),
      Date.parse('2026-06-07T23:59:59Z'),
      'UTC',
    )
    expect(result.truncated).toBe(false)
    expect(result.occurrences).toHaveLength(7)
  })

  it('preserves interval phase and local time when fast-forwarding', () => {
    const biweekly = recurring(
      'biweekly',
      { value: '2020-01-01T09:00:00+00:00[UTC]', type: 'zoned', timeZone: 'UTC' },
      'FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE',
      { value: '2020-01-01T10:00:00+00:00[UTC]', type: 'zoned', timeZone: 'UTC' },
    )
    const weekly = expandRecurringEvents(
      [biweekly],
      Date.parse('2026-01-01T00:00:00Z'),
      Date.parse('2026-02-15T23:59:59Z'),
      'UTC',
    )
    expect(weekly.occurrences.map(item => item.start.value)).toEqual([
      '2026-01-05T09:00:00+00:00[UTC]',
      '2026-01-07T09:00:00+00:00[UTC]',
      '2026-01-19T09:00:00+00:00[UTC]',
      '2026-01-21T09:00:00+00:00[UTC]',
      '2026-02-02T09:00:00+00:00[UTC]',
      '2026-02-04T09:00:00+00:00[UTC]',
    ])

    const zoned = recurring(
      'zoned-daily',
      { value: '2020-01-01T09:00:00-05:00[America/New_York]', type: 'zoned', timeZone: 'America/New_York' },
      'FREQ=DAILY',
      { value: '2020-01-01T10:00:00-05:00[America/New_York]', type: 'zoned', timeZone: 'America/New_York' },
    )
    const acrossDst = expandRecurringEvents(
      [zoned],
      Date.parse('2026-03-08T00:00:00Z'),
      Date.parse('2026-03-08T23:59:59Z'),
      'America/New_York',
    )
    expect(acrossDst.occurrences.map(item => item.start.value)).toEqual([
      '2026-03-08T09:00:00-04:00[America/New_York]',
    ])
  })

  it('isolates an abnormal rule so later events still expand', () => {
    const noisy = recurring(
      'noisy',
      { value: '2020-01-01T09:00:00+00:00[UTC]', type: 'zoned', timeZone: 'UTC' },
      'FREQ=SECONDLY;COUNT=100000',
      { value: '2020-01-01T09:00:01+00:00[UTC]', type: 'zoned', timeZone: 'UTC' },
    )
    const normal = daily('normal', '2020-01-01T09:00:00+00:00[UTC]')
    const result = expandRecurringEvents(
      [noisy, normal],
      Date.parse('2026-06-01T00:00:00Z'),
      Date.parse('2026-06-07T23:59:59Z'),
      'UTC',
    )
    expect(result.truncated).toBe(true)
    expect(result.occurrences.filter(item => item.id.startsWith('normal::repeat-'))).toHaveLength(7)
  })
})