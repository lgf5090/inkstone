// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { loadTableViewState, saveTableViewState } from './table-view-state'

afterEach(() => {
  localStorage.clear()
})

describe('table view state', () => {
  it('round-trips filters, search, sort and page size', () => {
    saveTableViewState('c1:users', {
      filters: [{ id: 'f1', column: 'name', op: 'contains', value: 'ann' }],
      search: 'ann',
      sort: [{ column: 'id', dir: 'DESC' }],
      pageSize: 100,
    })
    expect(loadTableViewState('c1:users', ['id', 'name'])).toEqual({
      filters: [{ id: 'restored-0', column: 'name', op: 'contains', value: 'ann' }],
      search: 'ann',
      sort: [{ column: 'id', dir: 'DESC' }],
      pageSize: 100,
    })
  })

  it('drops filters and sorts that reference a missing column or an unknown operator', () => {
    localStorage.setItem('inkstone.development.database.table-view.c1:users', JSON.stringify({
      filters: [{ column: 'gone', op: 'equals', value: 'x' }, { column: 'name', op: 'nope', value: 'x' }, { column: 'name', op: 'equals', value: 'ok' }],
      sort: [{ column: 'gone', dir: 'ASC' }, { column: 'id', dir: 'DESC' }],
      pageSize: 999,
      search: 42,
    }))
    expect(loadTableViewState('c1:users', ['id', 'name'])).toEqual({
      filters: [{ id: 'restored-2', column: 'name', op: 'equals', value: 'ok' }],
      search: '',
      sort: [{ column: 'id', dir: 'DESC' }],
      pageSize: 50,
    })
  })

  it('returns null when nothing was saved', () => {
    expect(loadTableViewState('missing', ['id'])).toBeNull()
  })
})
