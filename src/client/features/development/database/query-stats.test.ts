import { describe, expect, it } from 'vitest'
import type { QueryHistoryEntry } from '@shared/development/database/types'
import { summarizeQueryHistory } from './query-stats'

function entry(id: string, durationMs: number, error: string | null = null): QueryHistoryEntry {
  return { id, connectionId: 'c1', query: `select ${id}`, executedAt: 1, durationMs, error }
}

describe('summarizeQueryHistory', () => {
  it('computes success rate, average duration and slow ranking', () => {
    const summary = summarizeQueryHistory([entry('a', 100), entry('b', 2400, 'boom'), entry('c', 1200), entry('d', 80)])
    expect(summary.total).toBe(4)
    expect(summary.failed).toBe(1)
    expect(summary.successRate).toBe(75)
    expect(summary.averageMs).toBe(945)
    expect(summary.slowCount).toBe(2)
    expect(summary.slowest.map((item) => item.id)).toEqual(['b', 'c'])
  })

  it('handles empty history', () => {
    expect(summarizeQueryHistory([])).toMatchObject({ total: 0, successRate: 100, averageMs: 0, slowCount: 0 })
  })
})