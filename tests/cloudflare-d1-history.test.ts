import { beforeEach, describe, expect, it } from 'vitest'
import {
  clampHistoryLimit,
  filterHistory,
  historyScope,
  pushHistory,
  readHistory,
  writeHistory,
  type D1HistoryEntry,
} from '../src/client/features/cloudflare/screens/storage/d1-history'

const LEGACY_KEY = 'cloudflare:storage:d1-history'

function entry(sql: string, ts = 1): D1HistoryEntry {
  return { sql, ts }
}

beforeEach(() => {
  localStorage.clear()
})

describe('historyScope', () => {
  it('separates every account and database pair', () => {
    const keys = new Set([
      historyScope('acct-a', 'db-1'),
      historyScope('acct-a', 'db-2'),
      historyScope('acct-b', 'db-1'),
    ])
    expect(keys.size).toBe(3)
  })

  it('never falls back to the shared legacy key', () => {
    expect(historyScope('acct-a', 'db-1')).not.toBe(LEGACY_KEY)
  })
})

describe('readHistory / writeHistory', () => {
  it('does not leak SQL between databases of the same account', () => {
    const first = historyScope('acct-a', 'db-1')
    const second = historyScope('acct-a', 'db-2')
    writeHistory(first, [entry('SELECT * FROM users')], 50)
    expect(readHistory(first).map((item) => item.sql)).toEqual(['SELECT * FROM users'])
    expect(readHistory(second)).toEqual([])
  })

  it('does not leak SQL between accounts using the same database id', () => {
    const a = historyScope('acct-a', 'db-1')
    const b = historyScope('acct-b', 'db-1')
    writeHistory(a, [entry('SELECT 1')], 50)
    expect(readHistory(b)).toEqual([])
  })

  it('drops the shared pre-isolation history on read', () => {
    localStorage.setItem(LEGACY_KEY, JSON.stringify([entry('SELECT secret FROM old_shared')]))
    expect(readHistory(historyScope('acct-a', 'db-1'))).toEqual([])
    expect(localStorage.getItem(LEGACY_KEY)).toBeNull()
  })

  it('ignores malformed entries', () => {
    const scope = historyScope('acct-a', 'db-1')
    localStorage.setItem(scope, JSON.stringify([entry('SELECT 1'), { sql: 2 }, null]))
    expect(readHistory(scope)).toEqual([entry('SELECT 1')])
  })
})

describe('pushHistory', () => {
  it('moves a repeated statement to the front instead of duplicating it', () => {
    const next = pushHistory([entry('SELECT 2', 2), entry('SELECT 1', 1)], 'SELECT 1', 50)
    expect(next.map((item) => item.sql)).toEqual(['SELECT 1', 'SELECT 2'])
  })

  it('trims to the limit', () => {
    const existing = Array.from({ length: 5 }, (_, index) => entry(`SELECT ${index}`))
    const next = pushHistory(existing, 'SELECT 9', 5)
    expect(next).toHaveLength(5)
    expect(next[0]?.sql).toBe('SELECT 9')
    expect(next.at(-1)?.sql).toBe('SELECT 3')
  })
})

describe('clampHistoryLimit', () => {
  it('bounds the value and falls back for non-finite input', () => {
    expect(clampHistoryLimit(Number.NaN)).toBe(50)
    expect(clampHistoryLimit(1)).toBe(5)
    expect(clampHistoryLimit(10_000)).toBe(500)
    expect(clampHistoryLimit(12.6)).toBe(13)
  })
})

describe('filterHistory', () => {
  it('matches case-insensitively and returns a copy for an empty query', () => {
    const entries = [entry('SELECT * FROM Users')]
    expect(filterHistory(entries, 'from users')).toEqual(entries)
    const copy = filterHistory(entries, '')
    expect(copy).toEqual(entries)
    expect(copy).not.toBe(entries)
  })
})
