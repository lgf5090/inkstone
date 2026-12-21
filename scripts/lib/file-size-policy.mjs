// Source-file size policy shared by the gate and its regression test.
import fs from 'node:fs'
import path from 'node:path'
import { walkSource } from './scratch-files.mjs'

/** Soft budget for hand-written source modules; split before a file reaches the hard cap. */
export const SOFT_SOURCE_LINES = 800

/** Hard ceiling enforced by `npm run file-size:check` for hand-written source modules. */
export const HARD_SOURCE_LINES = 1200

export function countSourceLines(text) {
  if (!text) return 0
  const lines = text.split(/\r\n|\r|\n/)
  if (lines[lines.length - 1] === '') lines.pop()
  return lines.length
}

export function isCheckedSource(relativePath) {
  const normalized = relativePath.replaceAll('\\', '/')
  if (!/\.tsx?$/.test(normalized) || normalized.endsWith('.d.ts')) return false
  if (/(^|\/)__tests__\//.test(normalized) || /\.(test|spec)\.(ts|tsx)$/.test(normalized)) return false
  if (normalized.startsWith('src/shared/locales/')) return false
  return true
}

export function scanSourceSizes(root, limit = HARD_SOURCE_LINES) {
  const checked = []
  const violations = []
  const aboveSoftBudget = []
  for (const file of walkSource(path.join(root, 'src'))) {
    const relativePath = path.relative(root, file).replaceAll(path.sep, '/')
    if (!isCheckedSource(relativePath)) continue
    checked.push(relativePath)
    const lines = countSourceLines(fs.readFileSync(file, 'utf8'))
    const entry = { path: relativePath, lines }
    if (lines > limit) violations.push(entry)
    if (lines > SOFT_SOURCE_LINES) aboveSoftBudget.push(entry)
  }
  const bySize = (a, b) => b.lines - a.lines || a.path.localeCompare(b.path)
  violations.sort(bySize)
  aboveSoftBudget.sort(bySize)
  return { checkedCount: checked.length, violations, aboveSoftBudget }
}