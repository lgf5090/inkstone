import { describe, expect, it } from 'vitest'
import { buildPasteUpdates, estimateColumnWidth, parseClipboardMatrix } from './grid-enhancements'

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
})