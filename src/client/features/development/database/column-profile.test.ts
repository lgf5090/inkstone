import { describe, expect, it } from 'vitest'
import { buildColumnProfileQueries, toColumnProfile } from './column-profile'

describe('column profile', () => {
  it('quotes identifiers and keeps MIN/MAX for non-BLOB columns', () => {
    const queries = buildColumnProfileQueries('order items', 'total amount', 'INTEGER')
    expect(queries.summary).toContain('FROM "order items"')
    expect(queries.summary).toContain('COUNT("total amount")')
    expect(queries.summary).toContain('MIN("total amount")')
    expect(queries.topValues).toContain('GROUP BY "total amount"')
    expect(queries.topValues).toContain('LIMIT 10')
  })

  it('skips MIN/MAX for BLOB columns', () => {
    const queries = buildColumnProfileQueries('files', 'payload', 'BLOB')
    expect(queries.summary).not.toContain('MIN(')
    expect(queries.summary).toContain('NULL, NULL')
  })

  it('computes null share and top values from the two result sets', () => {
    const profile = toColumnProfile([10, 8, 3, 1, 9], [[1, 5], [9, 3], [null, 0]])
    expect(profile).toEqual({
      total: 10,
      nonNull: 8,
      distinct: 3,
      min: 1,
      max: 9,
      nullPercent: 20,
      top: [{ value: 1, count: 5 }, { value: 9, count: 3 }, { value: null, count: 0 }],
    })
  })

  it('returns null when the summary is missing or malformed', () => {
    expect(toColumnProfile(undefined, [])).toBeNull()
    expect(toColumnProfile(['x', 3], [])).toBeNull()
    expect(toColumnProfile([0, 0, 0, null, null], [])).toMatchObject({ total: 0, nullPercent: 0 })
  })
})
