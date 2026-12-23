// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { EditorState } from '@codemirror/state'
import { Chunk } from '@codemirror/merge'
import { computeTextDiff } from '../src/shared/tools/compare/engine'
import { DEFAULT_TEXT_OPTIONS } from '../src/shared/tools/compare/types'
import { editorChanges, editorText, mapEditorOffsets } from '../src/client/features/tools/compare/lib/merge-changes'
import { applyHunkToSide } from '../src/client/features/tools/compare/lib/hunk-apply'
import { markdownFence, safeFilename } from '../src/client/features/tools/compare/lib/download'

describe('merge override coordinate mapping (T-25)', () => {
  it('normalises CRLF and maps content ends before the normalised newline', () => {
    const left = 'a\r\nb\r\n'
    expect(editorText(left)).toBe('a\nb\n')
    const map = mapEditorOffsets(left, [0, 2, 3, 5, 6])
    expect([...map.entries()]).toEqual([[0, 0], [2, 1], [3, 2], [5, 3], [6, 4]])
  })

  it('builds chunks from CRLF changes without throwing in CodeMirror', () => {
    const left = 'a\r\nb\r\n'
    const right = 'a\nb\n'
    const diff = computeTextDiff(left, right, { ...DEFAULT_TEXT_OPTIONS, ignoreLineEndings: false })
    const a = EditorState.create({ doc: left }).doc
    const b = EditorState.create({ doc: right }).doc
    const changes = editorChanges(left, right, diff.changes)
    expect(changes.length).toBeGreaterThan(0)
    const chunks = Chunk.build(a, b, { override: () => changes })
    expect(chunks.length).toBeGreaterThan(0)
    for (const change of changes) {
      expect(change.toA).toBeLessThanOrEqual(a.length)
      expect(change.toB).toBeLessThanOrEqual(b.length)
    }
  })
})

describe('hunk application and export helpers', () => {
  it('applies hunks in both directions and handles pure insertions and deletions', () => {
    const base = { ...DEFAULT_TEXT_OPTIONS, ignoreLineEndings: true }
    const insertion = computeTextDiff('a\nc\n', 'a\nb\nc\n', base)
    expect(insertion.hunks.length).toBe(1)
    expect(applyHunkToSide(insertion, 0, 'a\nc\n', 'right-to-left', true)).toBe('a\nb\nc\n')
    expect(applyHunkToSide(insertion, 0, 'a\nb\nc\n', 'left-to-right', true)).toBe('a\nc\n')

    const replacement = computeTextDiff('one\ntwo\nthree\n', 'one\nTWO\nthree\n', base)
    expect(applyHunkToSide(replacement, 0, 'one\nTWO\nthree\n', 'left-to-right', true)).toBe('one\ntwo\nthree\n')
    expect(applyHunkToSide(replacement, 0, 'one\ntwo\nthree\n', 'right-to-left', true)).toBe('one\nTWO\nthree\n')
    expect(applyHunkToSide(replacement, 5, 'one\ntwo\nthree\n', 'left-to-right', true)).toBeNull()
  })

  it('picks a longer markdown fence and sanitises download filenames', () => {
    const content = 'before\n```js\ninside\n```\nafter'
    const fenced = markdownFence(content, 'diff')
    expect(fenced.startsWith('````diff\n')).toBe(true)
    expect(fenced.endsWith('\n````')).toBe(true)
    expect(markdownFence('plain', 'txt').startsWith('```txt\n')).toBe(true)
    expect(safeFilename('a/b:c"*?.txt', 'fallback', '.txt')).toBe('a_b_c_.txt')
    expect(safeFilename('   ', 'fallback', '.patch')).toBe('fallback.patch')
    expect(safeFilename('report.md', 'fallback', '.md')).toBe('report.md')
  })
})