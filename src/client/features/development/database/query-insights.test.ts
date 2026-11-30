import { describe, expect, it } from 'vitest'
import type { QueryResult } from '@shared/development/database/types'
import { buildQueryInsights, DEFAULT_SLOW_QUERY_MS } from './query-insights'

function result(overrides: Partial<QueryResult> = {}): QueryResult {
  return {
    columns: ['id'],
    rows: [[1], [2]],
    durationMs: 12,
    ...overrides,
  }
}

describe('query insights', () => {
  it('summarizes duration, row counts, truncation and the slow-query threshold', () => {
    const insights = buildQueryInsights(result({
      durationMs: DEFAULT_SLOW_QUERY_MS,
      rowsAffected: 2,
      truncated: true,
      meta: { rowsRead: 20, rowsWritten: 2 },
    }), 'UPDATE t SET value = 1')

    expect(insights).toMatchObject({
      durationMs: DEFAULT_SLOW_QUERY_MS,
      rowsReturned: 2,
      rowsAffected: 2,
      rowsRead: 20,
      rowsWritten: 2,
      slow: true,
      truncated: true,
    })
    expect(buildQueryInsights(result({ durationMs: DEFAULT_SLOW_QUERY_MS - 1 }), 'SELECT 1').slow).toBe(false)
  })

  it('extracts scanned tables and ignores tables already searched by an index', () => {
    const insights = buildQueryInsights(result(), 'SELECT * FROM t JOIN u ON t.id = u.id WHERE t.id = 1', [
      { detail: 'SCAN t' },
      { detail: 'SCAN "main"."u"' },
      { detail: 'SEARCH v USING INDEX v_idx (id=?)' },
      { detail: 'USE TEMP B-TREE FOR ORDER BY' },
    ])

    expect(insights.scans).toEqual(['t', 'main.u'])
    expect(insights.tempBtrees).toBe(1)
    expect(insights.suggestions).toEqual([
      { table: 't', columns: ['id'] },
      { table: 'main.u', columns: ['id'] },
    ])
  })

  it('only extracts predicate columns outside literals and comments', () => {
    const sql = `
      SELECT * FROM t
      WHERE status = 'active = 1' /* ignored = 2 */ AND score >= 10
        AND note IS NOT NULL AND id IN (1, 2)
    `
    const insights = buildQueryInsights(result(), sql, [{ detail: 'SCAN t' }])

    expect(insights.suggestions).toEqual([{ table: 't', columns: ['status', 'score', 'id'] }])
  })

  it('does not suggest an index without a scan or usable predicate', () => {
    expect(buildQueryInsights(result(), 'SELECT * FROM t WHERE id = 1').suggestions).toEqual([])
    expect(buildQueryInsights(result(), 'SELECT * FROM t', [{ detail: 'SCAN t' }]).suggestions).toEqual([])
  })

  it('normalizes invalid timing and metadata instead of displaying NaN', () => {
    const insights = buildQueryInsights(result({ durationMs: Number.NaN, meta: { rowsRead: '20' } }), 'SELECT 1')
    expect(insights.durationMs).toBe(0)
    expect(insights.rowsRead).toBeNull()
  })
})
