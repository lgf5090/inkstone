// @vitest-environment node
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import {
  HARD_SOURCE_LINES,
  SOFT_SOURCE_LINES,
  countSourceLines,
  isCheckedSource,
  scanSourceSizes,
} from '../scripts/lib/file-size-policy.mjs'

const ROOT = fileURLToPath(new URL('..', import.meta.url))

function lines(count: number): string {
  return `${Array.from({ length: count }, (_, index) => `line ${index + 1}`).join('\n')}\n`
}

describe('source file size policy', () => {
  it('counts lines consistently across newline styles and trailing newlines', () => {
    expect(countSourceLines('')).toBe(0)
    expect(countSourceLines('one')).toBe(1)
    expect(countSourceLines('one\n')).toBe(1)
    expect(countSourceLines('one\r\ntwo\r\n')).toBe(2)
    expect(countSourceLines('one\r\ntwo')).toBe(2)
  })

  it('guards hand-written source while exempting tests, locales and declarations', () => {
    expect(isCheckedSource('src/client/features/todos/store.ts')).toBe(true)
    expect(isCheckedSource('src/client/features/todos/TaskCard.tsx')).toBe(true)
    expect(isCheckedSource('src/client/features/todos/store.test.ts')).toBe(false)
    expect(isCheckedSource('src/client/features/todos/__tests__/helper.tsx')).toBe(false)
    expect(isCheckedSource('src/shared/locales/zh-CN.ts')).toBe(false)
    expect(isCheckedSource('src/worker/env.d.ts')).toBe(false)
  })

  it('fails strictly above the hard cap and tracks the soft budget', () => {
    const root = mkdtempSync(path.join(os.tmpdir(), 'inkstone-file-size-'))
    try {
      const files: Record<string, string> = {
        'src/at-cap.ts': lines(HARD_SOURCE_LINES),
        'src/over-cap.ts': lines(HARD_SOURCE_LINES + 1),
        'src/soft-budget.ts': lines(SOFT_SOURCE_LINES + 1),
        'src/small.ts': lines(10),
        'src/over-cap.test.ts': lines(HARD_SOURCE_LINES + 100),
        'src/shared/locales/en-US.ts': lines(HARD_SOURCE_LINES + 100),
        'src/types.d.ts': lines(HARD_SOURCE_LINES + 100),
      }
      for (const [relativePath, content] of Object.entries(files)) {
        const target = path.join(root, relativePath)
        mkdirSync(path.dirname(target), { recursive: true })
        writeFileSync(target, content)
      }

      const result = scanSourceSizes(root)
      expect(result.checkedCount).toBe(4)
      expect(result.violations).toEqual([{ path: 'src/over-cap.ts', lines: HARD_SOURCE_LINES + 1 }])
      expect(result.aboveSoftBudget.map((entry) => entry.path)).toEqual([
        'src/over-cap.ts',
        'src/at-cap.ts',
        'src/soft-budget.ts',
      ])
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('keeps the current source tree within the hard cap', () => {
    const result = scanSourceSizes(ROOT)
    expect(result.violations, 'split oversized source files by responsibility or domain').toEqual([])
  })
})