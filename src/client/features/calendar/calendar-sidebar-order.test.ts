import { describe, expect, it } from 'vitest'
import type { CalendarType } from '@dayflow/react'
import { dropCalendarIndexes, moveCalendarIndexes } from './calendar-sidebar-order'

function calendar(id: string): CalendarType {
  return { id, name: id, color: '#112233' } as unknown as CalendarType
}

function groupOf(value: CalendarType): string | null {
  return value.id === 'grouped' ? 'team' : null
}

describe('calendar sidebar owned ordering', () => {
  it('moves an ungrouped owned calendar past a shared neighbour', () => {
    const calendars = [calendar('a'), calendar('shared:owner:row'), calendar('b'), calendar('grouped')]
    expect(moveCalendarIndexes(calendars, groupOf, 'a', 1)).toEqual([0, 2])
    expect(moveCalendarIndexes(calendars, groupOf, 'b', -1)).toEqual([2, 0])
    expect(moveCalendarIndexes(calendars, groupOf, 'a', -1)).toBeNull()
    expect(moveCalendarIndexes(calendars, groupOf, 'b', 1)).toBeNull()
    expect(moveCalendarIndexes(calendars, groupOf, 'shared:owner:row', 1)).toBeNull()
  })

  it('ignores shared calendars when dropping a dragged owned calendar', () => {
    const calendars = [calendar('a'), calendar('shared:owner:row'), calendar('b')]
    expect(dropCalendarIndexes(calendars, groupOf, 'a', 'b')).toEqual([0, 2])
    expect(dropCalendarIndexes(calendars, groupOf, 'a', 'shared:owner:row')).toBeNull()
    expect(dropCalendarIndexes(calendars, groupOf, 'shared:owner:row', 'b')).toBeNull()
    expect(dropCalendarIndexes(calendars, groupOf, 'a', 'a')).toBeNull()
  })
})