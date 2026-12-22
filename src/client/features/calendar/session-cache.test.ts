// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { clearCalendarLocalData, clearCalendarSessionCaches } from './session-cache'
import { rangeFor, saveRange } from './range-cache'

beforeEach(() => localStorage.clear())

describe('calendar session cache cleanup', () => {
  it('removes only calendar snapshots and leaves other account data alone', () => {
    localStorage.setItem('inkstone.calendar.first-paint.v1:alice', '{}')
    localStorage.setItem('inkstone.calendar.range.v1:alice', '{}')
    localStorage.setItem('inkstone.calendar.outbox.v1:alice', '[{"private":true}]')
    localStorage.setItem('inkstone:calendar:outbox:alice', '[{"private":true}]')
    localStorage.setItem('inkstone:calendar:hidden-shared', '["shared:owner:calendar"]')
    localStorage.setItem('inkstone.ui', '{}')
    localStorage.setItem('inkstone.music.floating', '1')

    clearCalendarSessionCaches()

    expect(localStorage.getItem('inkstone.calendar.first-paint.v1:alice')).toBeNull()
    expect(localStorage.getItem('inkstone.calendar.range.v1:alice')).toBeNull()
    expect(localStorage.getItem('inkstone.calendar.outbox.v1:alice')).toBeNull()
    expect(localStorage.getItem('inkstone:calendar:outbox:alice')).toBeNull()
    expect(localStorage.getItem('inkstone:calendar:hidden-shared')).toBeNull()
    expect(localStorage.getItem('inkstone.ui')).toBe('{}')
    expect(localStorage.getItem('inkstone.music.floating')).toBe('1')
  })

  it('clears only one account calendar data without touching another account or global prefs', () => {
    const entry = {
      from: 1,
      to: 2,
      savedAt: 3,
      revision: { count: 0, revSum: 0, maxUpdatedAt: 0 },
      events: [],
      occurrences: [],
    }
    saveRange('alice', entry)
    saveRange('bob', entry)
    localStorage.setItem('inkstone.calendar.first-paint.v3:alice', '{}')
    localStorage.setItem('inkstone.calendar.first-paint.v3:bob', '{}')
    localStorage.setItem('inkstone.calendar.outbox.v1:alice', '[]')
    localStorage.setItem('inkstone.calendar.outbox.v1:bob', '[]')
    localStorage.setItem('inkstone.calendar.hidden-shared:alice', '[]')
    localStorage.setItem('inkstone:calendar:outbox:alice', '[]')
    localStorage.setItem('inkstone.calendar.tree-preferences.v1', '{}')

    clearCalendarLocalData('alice')

    expect(rangeFor('alice', 1, 2)).toBeNull()
    expect(rangeFor('bob', 1, 2)).not.toBeNull()
    expect(localStorage.getItem('inkstone.calendar.first-paint.v3:alice')).toBeNull()
    expect(localStorage.getItem('inkstone.calendar.first-paint.v3:bob')).toBe('{}')
    expect(localStorage.getItem('inkstone.calendar.outbox.v1:alice')).toBeNull()
    expect(localStorage.getItem('inkstone.calendar.outbox.v1:bob')).toBe('[]')
    expect(localStorage.getItem('inkstone.calendar.hidden-shared:alice')).toBeNull()
    expect(localStorage.getItem('inkstone:calendar:outbox:alice')).toBeNull()
    expect(localStorage.getItem('inkstone.calendar.tree-preferences.v1')).toBe('{}')
  })

  it('does nothing when storage is unavailable', () => {
    expect(() => clearCalendarSessionCaches(null)).not.toThrow()
    expect(() => clearCalendarLocalData('alice', null)).not.toThrow()
  })
})
