// Enforces the source-file size ceiling in AGENTS.md.
// Hand-written TS/TSX files under src have an 800-line soft budget and a 1200-line hard cap.
// Tests, locale dictionaries and declaration files are exempt because their size follows
// case count, translation data or generated types rather than module responsibility.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { HARD_SOURCE_LINES, SOFT_SOURCE_LINES, scanSourceSizes } from './lib/file-size-policy.mjs'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const { checkedCount, violations, aboveSoftBudget } = scanSourceSizes(root)

if (violations.length) {
  console.error(`file size check failed (${violations.length} files over ${HARD_SOURCE_LINES} lines):`)
  for (const { path: file, lines } of violations) {
    console.error(`  ${file}: ${lines} lines — split by responsibility or domain before growing`)
  }
  console.error('See the file-size rule in AGENTS.md and README.md.')
  process.exit(1)
}

console.log(
  `file size check passed: ${checkedCount} source files within ${HARD_SOURCE_LINES} lines ` +
  `(${aboveSoftBudget.length} above the ${SOFT_SOURCE_LINES}-line soft budget)`,
)
if (aboveSoftBudget.length) {
  console.log(`Files above the ${SOFT_SOURCE_LINES}-line soft budget:`)
  for (const entry of aboveSoftBudget) {
    console.log(`  ${entry.path}: ${entry.lines} lines`)
  }
}