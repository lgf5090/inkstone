import { describe, expect, it } from 'vitest'
import { buildCursorPageSql, buildPasteUpdates, coerceEditValue, editControlForColumn, estimateColumnWidth, parseClipboardMatrix, parseEnumValues } from './grid-enhancements'

describe('grid enhancements', () => {
  it('parses TSV matrices and ignores trailing empty line', () => {
    expect(parseClipboardMatrix('a\tb\r\n1\t2\r\n')).toEqual([['a', 'b'], ['1', '2']])
  })

  it('builds bounded paste updates and skips read-only columns', () => {
    const updates = buildPasteUpdates({
      rowCount: 2,
      columns: ['id', 'name', 'blob_col'],
      readOnlyColumns: new Set(['blob_col']),
      startRow: 1,
      startCol: 0,
      matrix: [['9', 'x', 'ignored'], ['10', 'y', 'ignored']],
    })
    expect(updates).toEqual([
      { row: 1, col: 0, value: '9' },
      { row: 1, col: 1, value: 'x' },
    ])
  })

  it('estimates column width with min and max bounds', () => {
    expect(estimateColumnWidth('id', [1, 2])).toBe(72)
    expect(estimateColumnWidth('name', ['x'.repeat(100)])).toBe(420)
  })

  it('detects boolean and enum edit controls', () => {
    expect(editControlForColumn({ type: 'BOOLEAN' })?.kind).toBe('boolean')
    expect(coerceEditValue({ type: 'BOOLEAN' }, 'true')).toBe(1)
    expect(coerceEditValue({ type: 'BOOLEAN' }, '0')).toBe(0)
    expect(parseEnumValues("ENUM('draft','it''s done')")).toEqual(['draft', "it's done"])
    expect(parseEnumValues('TEXT', "CHECK (status IN ('open', 'closed'))")).toEqual(['open', 'closed'])
    expect(editControlForColumn({ type: 'TEXT', check: "CHECK (status IN ('a','b'))" })?.kind).toBe('enum')
    expect(editControlForColumn({ type: 'TEXT' })).toBeNull()
  })

  it('builds rowid and composite primary key cursor queries', () => {
    expect(buildCursorPageSql({
      table: 'users',
      columns: ['id', 'name'],
      pkColumns: ['id'],
      rowidAlias: 'rowid',
      rowidResultAlias: '__rowid',
      rowidValue: 10,
      limit: 51,
    })).toEqual({
      sql: 'SELECT "rowid" AS "__rowid", "id", "name" FROM "users" WHERE "rowid" > ? ORDER BY "rowid" ASC LIMIT ?',
      params: [10, 51],
      rowidMode: true,
    })
    const composite = buildCursorPageSql({
      table: 'members',
      columns: ['org_id', 'user_id', 'role'],
      pkColumns: ['org_id', 'user_id'],
      lastRow: [7, 41, 'admin'],
      limit: 51,
    })
    expect(composite?.rowidMode).toBe(false)
    expect(composite?.params).toEqual([7, 7, 41, 51])
    expect(composite?.sql).toContain('("org_id" > ?) OR ("org_id" = ? AND "user_id" > ?)')
    expect(buildCursorPageSql({ table: 't', columns: ['a'], pkColumns: [], lastRow: [1], limit: 10 })).toBeNull()
  })
})