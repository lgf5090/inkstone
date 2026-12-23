import type { TestResult } from '@shared/development/api-tester/types'

export type DataRow = Record<string, string>

export interface DataParseResult {
  rows: DataRow[]
  error: 'csv' | 'json' | null
}

export interface RunnerAttempt {
  nodeId: string
  name: string
  method?: string
  iteration: number
  /** One-based try number when a failed request is retried. */
  attempt?: number
  status: number
  durationMs: number
  error?: string
  tests?: { results: TestResult[]; error?: string }
}

/**
 * Splits CSV text into rows and cells following RFC 4180: a doubled quote is a literal quote, and a
 * quoted cell may contain commas and line breaks. A leading BOM is stripped so spreadsheet exports
 * do not turn the first header into `\uFEFFname`.
 */
export function parseCsvRows(input: string): string[][] {
  const text = input.replace(/^\uFEFF/, '')
  const rows: string[][] = []
  let row: string[] = []
  let cell = ''
  let quoted = false
  let cellQuoted = false
  const pushCell = () => {
    row.push(cellQuoted ? cell : cell.trim())
    cell = ''
    cellQuoted = false
  }
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index]
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"'
        index += 1
      } else if (character === '"') {
        quoted = false
      } else {
        cell += character
      }
      continue
    }
    if (character === '"') {
      quoted = true
      cellQuoted = true
    } else if (character === ',') {
      pushCell()
    } else if (character === '\n' || character === '\r') {
      if (character === '\r' && text[index + 1] === '\n') index += 1
      pushCell()
      rows.push(row)
      row = []
    } else {
      cell += character
    }
  }
  if (cell !== '' || cellQuoted || row.length > 0) {
    pushCell()
    rows.push(row)
  }
  return rows.filter((cells) => cells.some((entry) => entry !== ''))
}

/**
 * A pasted or chosen data file: a JSON array of objects, or CSV with a header row.
 *
 * Each row becomes the variables of one iteration, which is what makes a run "data driven" rather than
 * the same request repeated.
 */
export function parseDataRows(text: string): DataParseResult {
  const trimmed = text.replace(/^\uFEFF/, '').trim()
  if (!trimmed) return { rows: [], error: null }
  if (trimmed.startsWith('[') || trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown
      if (!Array.isArray(parsed)) return { rows: [], error: 'json' }
      const rows = parsed
        .filter((entry): entry is Record<string, unknown> => Boolean(entry) && typeof entry === 'object' && !Array.isArray(entry))
        .map((entry) => Object.fromEntries(
          Object.entries(entry).map(([key, value]) => [key, typeof value === 'string' ? value : JSON.stringify(value)]),
        ))
      return rows.length > 0 ? { rows, error: null } : { rows: [], error: 'json' }
    } catch {
      return { rows: [], error: 'json' }
    }
  }
  const table = parseCsvRows(text)
  if (table.length < 2) return { rows: [], error: 'csv' }
  const headers = table[0]!
  if (headers.length === 0 || headers.every((header) => !header)) return { rows: [], error: 'csv' }
  return {
    rows: table.slice(1).map((cells) => Object.fromEntries(headers.map((header, index) => [header, cells[index] ?? '']))),
    error: null,
  }
}

/** Whether one request attempt counts as passed: HTTP success, no transport error, no failing test. */
export function attemptPassed(attempt: Pick<RunnerAttempt, 'error' | 'status' | 'tests'>): boolean {
  if (attempt.error || attempt.status === 0 || attempt.status >= 400) return false
  if (!attempt.tests) return true
  return !attempt.tests.error && attempt.tests.results.every((test) => test.passed)
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** Builds a JUnit XML suite so CI systems can ingest the run without bespoke JSON parsing. */
export function buildJunitXml(folderName: string | null, attempts: readonly RunnerAttempt[]): string {
  const failures = attempts.filter((attempt) => !attemptPassed(attempt))
  const suiteName = escapeXml(folderName ?? 'api-tester')
  const lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<testsuites tests="${attempts.length}" failures="${failures.length}">`,
    `  <testsuite name="${suiteName}" tests="${attempts.length}" failures="${failures.length}">`,
  ]
  for (const attempt of attempts) {
    const retrySuffix = attempt.attempt && attempt.attempt > 1 ? ` #${attempt.attempt}` : ''
    const name = escapeXml(`${attempt.method ? `${attempt.method} ` : ''}${attempt.name} [${attempt.iteration}]${retrySuffix}`)
    const time = (attempt.durationMs / 1000).toFixed(3)
    if (attemptPassed(attempt)) {
      lines.push(`    <testcase name="${name}" time="${time}" />`)
      continue
    }
    const details = attempt.error
      ?? attempt.tests?.error
      ?? attempt.tests?.results.filter((test) => !test.passed).map((test) => `${test.name}: ${test.error ?? 'failed'}`).join('; ')
      ?? `HTTP ${attempt.status}`
    lines.push(`    <testcase name="${name}" time="${time}">`)
    lines.push(`      <failure message="${escapeXml(details)}">${escapeXml(details)}</failure>`)
    lines.push('    </testcase>')
  }
  lines.push('  </testsuite>', '</testsuites>')
  return `${lines.join('\n')}\n`
}