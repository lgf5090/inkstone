import { describe, expect, it } from 'vitest'
import { computeTextDiff, formatUnifiedPatch, hunkFirstChangedRowIndex, hunkRange, regexProblem, regexProblemCode, splitLines } from '../src/shared/tools/compare/engine'
import { DEFAULT_TEXT_OPTIONS, hasTextOptions, normalizeTextOptions, type TextCompareOptions } from '../src/shared/tools/compare/types'

const options = (patch: Partial<TextCompareOptions> = {}): TextCompareOptions => ({ ...DEFAULT_TEXT_OPTIONS, ...patch })

describe('splitLines', () => {
  it('keeps the carriage return when line endings are being compared', () => {
    expect(splitLines('a\r\nb', true)).toEqual(['a', 'b'])
    expect(splitLines('a\r\nb', false)).toEqual(['a\r', 'b'])
  })

  it('keeps a trailing empty line, the way an editor numbers it', () => {
    expect(splitLines('a\n', true)).toEqual(['a', ''])
  })
})

describe('computeTextDiff', () => {
  it('pairs a removed and an added line into one change', () => {
    const result = computeTextDiff('a\nb\nc', 'a\nB\nc', options())
    expect(result.stats).toEqual({ added: 0, removed: 0, changed: 1, changedBlocks: 1, same: 2 })
    expect(result.hunks).toHaveLength(1)
    expect(result.rows.find((row) => row.kind === 'changed')).toMatchObject({ leftNo: 2, rightNo: 2 })
  })

  it('reports an insertion without a change row', () => {
    const result = computeTextDiff('a\nc', 'a\nb\nc', options())
    expect(result.stats.added).toBe(1)
    expect(result.stats.changed).toBe(0)
    expect(result.rows.filter((row) => row.kind === 'added')).toHaveLength(1)
  })

  it('ignores case when asked', () => {
    const result = computeTextDiff('Alpha\nBeta', 'alpha\nbeta', options({ ignoreCase: true }))
    expect(result.hunks).toHaveLength(0)
    expect(result.stats.same).toBe(2)
    const strict = computeTextDiff('Alpha\nBeta', 'alpha\nbeta', options())
    expect(strict.stats.changed).toBe(2)
  })

  it('collapses whitespace when asked', () => {
    const result = computeTextDiff('a   b\tc', 'a b c', options({ ignoreWhitespace: true }))
    expect(result.hunks).toHaveLength(0)
    const strict = computeTextDiff('a   b\tc', 'a b c', options())
    expect(strict.stats.changed).toBe(1)
  })

  it('removes the ignore pattern before comparing', () => {
    const result = computeTextDiff('value #1\nend', 'value #2\nend', options({ ignoreRegex: '#\\d' }))
    expect(result.hunks).toHaveLength(0)
  })

  it('rejects an invalid ignore pattern instead of silently ignoring it', () => {
    expect(() => computeTextDiff('a', 'b', options({ ignoreRegex: '(' }))).toThrow(/expression/i)
    expect(regexProblem('(')).not.toBeNull()
    expect(regexProblem('#\\d')).toBeNull()
  })

  it('treats CRLF and LF as the same when ignoring line endings', () => {
    expect(computeTextDiff('a\r\nb', 'a\nb', options()).hunks).toHaveLength(0)
  })

  it('reports the line whose carriage return is now compared as changed', () => {
    const result = computeTextDiff('a\r\nb', 'a\nb', options({ ignoreLineEndings: false }))
    expect(result.stats.changed).toBe(1)
    expect(result.stats.same).toBe(1)
  })

  it('leaves changes outside the selected range out of the answer', () => {
    const left = 'one\ntwo\nthree\nfour\nfive'
    const right = 'one\nTWO\nthree\nfour\nfive'
    expect(computeTextDiff(left, right, options()).hunks).toHaveLength(1)
    const ranged = computeTextDiff(left, right, options({ leftRange: { from: 4, to: 5 }, rightRange: { from: 4, to: 5 } }))
    expect(ranged.hunks).toHaveLength(0)
    expect(ranged.stats.changed).toBe(0)
    expect(ranged.rows).toHaveLength(5)
  })

  it('reports the change character offsets against the original documents', () => {
    const result = computeTextDiff('x\ny', 'x\nY', options())
    expect(result.changes).toHaveLength(1)
    expect(result.changes[0]).toMatchObject({ fromA: 2, toA: 3, fromB: 2, toB: 3 })
  })

  it('offsets an insertion at the end of the document', () => {
    const result = computeTextDiff('a', 'a\nb', options())
    expect(result.changes).toHaveLength(1)
    expect(result.changes[0]).toMatchObject({ fromA: 1, toA: 1, fromB: 2, toB: 3 })
  })

  it('folds unchanged runs that are further apart than the context', () => {
    const left = ['a', ...Array.from({ length: 20 }, (_, index) => `same ${index}`), 'x'].join('\n')
    const right = ['A', ...Array.from({ length: 20 }, (_, index) => `same ${index}`), 'x'].join('\n')
    const result = computeTextDiff(left, right, options())
    expect(result.hunks).toHaveLength(1)
    expect(result.hunks[0]!.rows.some((row) => row.kind === 'same')).toBe(true)
  })
})

describe('formatUnifiedPatch', () => {
  it('formats the rows the reader was shown', () => {
    const result = computeTextDiff('a\nb\nc', 'a\nB\nc', options())
    const patch = formatUnifiedPatch(result, 'left.txt', 'right.txt')
    expect(patch).toBe([
      '--- left.txt',
      '+++ right.txt',
      '@@ -1,3 +1,3 @@',
      ' a',
      '-b',
      '+B',
      ' c',
      '',
    ].join('\n'))
  })

  it('answers empty when nothing changed', () => {
    expect(formatUnifiedPatch(computeTextDiff('a', 'a', options()), 'l', 'r')).toBe('')
  })
})

describe('hunks and empty documents (T-04, T-05, T-09)', () => {
  it('places every kind of hunk with coherent side ranges', () => {
    const insertion = computeTextDiff('a\nc', 'a\nb\nc', options())
    expect(insertion.hunks).toHaveLength(1)
    expect(insertion.hunks[0]).toMatchObject({ leftStart: 2, leftEnd: 1, rightStart: 2, rightEnd: 2, rowStart: 0, rowEnd: 3 })
    expect(hunkRange(insertion.hunks[0]!, 'left')).toEqual({ from: 2, to: 1 })
    expect(hunkFirstChangedRowIndex(insertion, 0)).toBe(1)

    const deletion = computeTextDiff('a\nb\nc', 'a\nc', options())
    expect(deletion.hunks[0]).toMatchObject({ leftStart: 2, leftEnd: 2, rightStart: 2, rightEnd: 1 })

    const replacement = computeTextDiff('a\nb\nc', 'a\nB\nc', options())
    expect(replacement.hunks[0]).toMatchObject({ leftStart: 2, leftEnd: 2, rightStart: 2, rightEnd: 2 })

    const first = computeTextDiff('a', 'x\na', options())
    expect(first.hunks[0]).toMatchObject({ leftStart: 1, leftEnd: 0, rightStart: 1, rightEnd: 1 })

    const last = computeTextDiff('a', 'a\nb', options())
    expect(last.hunks[0]).toMatchObject({ leftStart: 2, leftEnd: 1, rightStart: 2, rightEnd: 2 })
  })

  it('treats an empty document as zero lines and compares it against a non-empty one', () => {
    const both = computeTextDiff('', '', options())
    expect(both.rows).toEqual([])
    expect(both.hunks).toEqual([])
    expect(both.stats).toEqual({ added: 0, removed: 0, changed: 0, changedBlocks: 0, same: 0 })

    const added = computeTextDiff('', 'a\nb', options())
    expect(added.stats.added).toBe(2)
    expect(added.rows.map((row) => [row.kind, row.leftNo, row.rightNo, row.leftText, row.rightText])).toEqual([
      ['added', null, 1, '', 'a'],
      ['added', null, 2, '', 'b'],
    ])

    const removed = computeTextDiff('a', '', options())
    expect(removed.stats.removed).toBe(1)
    expect(removed.rows).toEqual([{ kind: 'removed', leftNo: 1, rightNo: null, leftText: 'a', rightText: '' }])

    // A single empty line (from a trailing newline) is a different document from an empty file.
    expect(computeTextDiff('\n', '', options()).stats.removed).toBe(2)
  })

  it('keeps character changes when line endings are compared literally', () => {
    const result = computeTextDiff('a\r\nb', 'a\nb', options({ ignoreLineEndings: false }))
    expect(result.changes.length).toBeGreaterThan(0)
    expect(result.stats.changed).toBe(1)
  })

  it('refuses a document past the line ceiling instead of hanging', () => {
    const huge = Array.from({ length: 200_001 }, () => 'x').join('\n')
    expect(() => computeTextDiff(huge, '', options())).toThrow(/too-many-lines/i)
  })
})

describe('regex safety and patch formatting (T-06, T-07)', () => {
  it('refuses catastrophic patterns and accepts ordinary ones', () => {
    for (const bad of ['(a+)+$', '(a|aa)+$', '(.*)*x']) {
      expect(regexProblem(bad)).toMatch(/complex|invalid/i)
      expect(regexProblemCode(bad)).not.toBeNull()
      expect(() => computeTextDiff('a', 'b', options({ ignoreRegex: bad }))).toThrow(/too complex/i)
    }
    for (const good of ['\\s+', 'foo|bar', '[0-9]+']) {
      expect(regexProblem(good)).toBeNull()
      expect(regexProblemCode(good)).toBeNull()
    }
    expect(regexProblem('(')).toMatch(/invalid/i)
    expect(regexProblemCode('(')).toBe('syntax')
  })

  it('leaves lines longer than the regex line ceiling untouched', () => {
    const long = 'a'.repeat(5_000)
    expect(computeTextDiff(`${long}#1`, `${long}#2`, options({ ignoreRegex: '#\\d' })).stats.changed).toBe(1)
    expect(computeTextDiff('x#1', 'x#2', options({ ignoreRegex: '#\\d' })).stats.changed).toBe(0)
  })

  it('prints a valid unified patch for CRLF, missing final newline and empty documents', () => {
    const emptyToText = formatUnifiedPatch(computeTextDiff('', 'a\nb', options()), 'l', 'r')
    expect(emptyToText).toContain('@@ -0,0 +1,2 @@')
    expect(emptyToText).toContain('+a\n+b')

    const noFinalNewline = formatUnifiedPatch(computeTextDiff('a', 'a\nb', options()), 'l', 'r')
    expect(noFinalNewline.endsWith('\n')).toBe(true)
    expect(noFinalNewline).toContain('+b')

    const crlf = formatUnifiedPatch(computeTextDiff('a\r\nb', 'a\r\nB', options({ ignoreLineEndings: false })), 'l', 'r')
    expect(crlf).toContain(' a\r\n')
    expect(crlf).toContain('-b\n+B')
  })
})

describe('option normalization (T-12)', () => {
  it('merges a partial patch without erasing defaults or unknown values', () => {
    expect(normalizeTextOptions({ ignoreWhitespace: true, ignoreCase: false })).toEqual({
      ...DEFAULT_TEXT_OPTIONS,
      ignoreWhitespace: true,
    })
    expect(normalizeTextOptions({ ignoreLineEndings: false }).ignoreLineEndings).toBe(false)
    expect(normalizeTextOptions({ ignoreRegex: 'x'.repeat(400) }).ignoreRegex).toHaveLength(256)
  })

  it('sanitizes ranges without collapsing them to nonsense', () => {
    expect(normalizeTextOptions({ leftRange: { from: 10, to: 2 } }).leftRange).toEqual({ from: 10, to: 10 })
    expect(normalizeTextOptions({ rightRange: { from: -3, to: 4 } }).rightRange).toEqual({ from: 1, to: 4 })
    expect(normalizeTextOptions({ rightRange: { from: Number.NaN, to: 4 } }).rightRange).toBeNull()
    expect(normalizeTextOptions({ leftRange: null }).leftRange).toBeNull()
  })

  it('considers disabled line-ending folding as an active text option', () => {
    expect(hasTextOptions({ ...DEFAULT_TEXT_OPTIONS })).toBe(false)
    expect(hasTextOptions({ ...DEFAULT_TEXT_OPTIONS, ignoreLineEndings: false })).toBe(true)
  })
})
