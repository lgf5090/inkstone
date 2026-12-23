import { describe, expect, it } from 'vitest'
import type { QueryHistoryEntry } from '@shared/development/database/types'
import { formatByteSize, measureQueryResults, summarizeQueryHistory } from './query-stats'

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

  it('sums rows and bytes while ignoring missing or invalid metrics', () => {
    const summary = summarizeQueryHistory([
      { ...entry('a', 10), rows: 3, bytes: 1024 },
      { ...entry('b', 20), rows: 2, bytes: 512 },
      { ...entry('c', 5), rows: null, bytes: null },
    ])
    expect(summary.totalRows).toBe(5)
    expect(summary.totalBytes).toBe(1536)
  })
})

describe('query result metrics', () => {
  it('measures combined rows and JSON byte size', () => {
    const metrics = measureQueryResults([
      { columns: ['id'], rows: [{ id: 1 }, { id: 2 }] } as never,
      { columns: ['id'], rows: [] } as never,
    ])
    expect(metrics.rows).toBe(2)
    expect(metrics.bytes).toBe(new TextEncoder().encode(JSON.stringify([{ id: 1 }, { id: 2 }])).byteLength + new TextEncoder().encode('[]').byteLength)
  })

  it('formats byte sizes', () => {
    expect(formatByteSize(0)).toBe('0 B')
    expect(formatByteSize(512)).toBe('512 B')
    expect(formatByteSize(2048)).toBe('2.0 KB')
    expect(formatByteSize(2 * 1024 * 1024)).toBe('2.0 MB')
  })
})