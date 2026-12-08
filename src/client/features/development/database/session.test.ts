// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest'
import { clearStudioSession, loadStudioSession, saveStudioSession } from './session'

afterEach(() => {
  localStorage.clear()
})

describe('studio session persistence', () => {
  it('round-trips tabs, drafts and the active index', () => {
    saveStudioSession('saved:c1', {
      tabs: [
        { kind: 'query', sql: 'select 1' },
        { kind: 'data', table: 'users' },
        { kind: 'schema', table: 'users' },
        { kind: 'erd' },
      ],
      activeIndex: 2,
    })
    expect(loadStudioSession('saved:c1')).toEqual({
      tabs: [
        { kind: 'query', sql: 'select 1' },
        { kind: 'data', table: 'users' },
        { kind: 'schema', table: 'users' },
        { kind: 'erd' },
      ],
      activeIndex: 2,
    })
  })

  it('drops unknown kinds and table tabs without a table', () => {
    localStorage.setItem('inkstone.development.database.session.saved:c1', JSON.stringify({
      tabs: [{ kind: 'unknown' }, { kind: 'data' }, { kind: 'query', sql: 'select 2' }],
      activeIndex: 99,
    }))
    expect(loadStudioSession('saved:c1')).toEqual({
      tabs: [{ kind: 'query', sql: 'select 2' }],
      activeIndex: 0,
    })
  })

  it('returns null for a missing or unreadable session and clears on demand', () => {
    expect(loadStudioSession('missing')).toBeNull()
    localStorage.setItem('inkstone.development.database.session.saved:c2', '{')
    expect(loadStudioSession('saved:c2')).toBeNull()
    saveStudioSession('saved:c3', { tabs: [{ kind: 'query' }], activeIndex: 0 })
    clearStudioSession('saved:c3')
    expect(loadStudioSession('saved:c3')).toBeNull()
  })
})
