import type { ExportFormat } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { blobBytes } from './blob-view'

export interface DelimitedOptions {
  delimiter?: string
  lineTerminator?: string
  encloser?: string
  nullText?: string
  includeHeader?: boolean
  bom?: boolean
  neutralizeFormulas?: boolean
}

const DEFAULT_ENCLOSER = '"'
const DEFAULT_LINE_TERMINATOR = '\n'
const FORMULA_PREFIX = /^[=+\-@\t\r]/

function hex(value: Uint8Array): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function cellText(value: unknown, nullText: string): string {
  if (value === null || value === undefined) return nullText
  const bytes = blobBytes(value)
  if (bytes) return `X'${hex(bytes)}'`
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'object') return JSON.stringify(value) ?? ''
  return String(value)
}

function quoteCell(
  text: string,
  delimiter: string,
  lineTerminator: string,
  encloser: string,
): string {
  const needsQuotes =
    text.includes(delimiter)
    || text.includes(encloser)
    || text.includes('\n')
    || text.includes('\r')
    || text.includes(lineTerminator)
    || text !== text.trim()
  if (!needsQuotes) return text
  return `${encloser}${text.split(encloser).join(`${encloser}${encloser}`)}${encloser}`
}

export function toDelimited(
  columns: string[],
  rows: unknown[][],
  options: DelimitedOptions = {},
): string {
  const delimiter = options.delimiter ?? ','
  const lineTerminator = options.lineTerminator ?? DEFAULT_LINE_TERMINATOR
  const encloser = options.encloser ?? DEFAULT_ENCLOSER
  const nullText = options.nullText ?? ''
  const includeHeader = options.includeHeader ?? true
  const neutralize = options.neutralizeFormulas ?? true
  if (!delimiter) throw new Error('A delimiter is required.')
  if (encloser.length !== 1) throw new Error('The encloser must be one character.')
  if (!lineTerminator) throw new Error('A line terminator is required.')

  const render = (value: unknown): string => {
    const text = cellText(value, nullText)
    const safe = neutralize && typeof value === 'string' && FORMULA_PREFIX.test(text) ? `'${text}` : text
    return quoteCell(safe, delimiter, lineTerminator, encloser)
  }

  const lines: string[] = []
  if (includeHeader) lines.push(columns.map(render).join(delimiter))
  for (const row of rows) {
    lines.push(columns.map((_, index) => render(row[index])).join(delimiter))
  }
  return `${options.bom ? '\uFEFF' : ''}${lines.join(lineTerminator)}`
}

export function projectColumns(
  columns: string[],
  rows: unknown[][],
  hidden: ReadonlySet<number>,
): { columns: string[]; rows: unknown[][] } {
  if (hidden.size === 0) return { columns, rows }
  const indexes = columns.map((_, index) => index).filter((index) => !hidden.has(index))
  return {
    columns: indexes.map((index) => columns[index]!),
    rows: rows.map((row) => indexes.map((index) => row[index])),
  }
}

export function toCsv(
  columns: string[],
  rows: unknown[][],
  options: Omit<DelimitedOptions, 'delimiter'> = {},
): string {
  return toDelimited(columns, rows, {
    lineTerminator: '\r\n',
    ...options,
    delimiter: ',',
    bom: options.bom ?? true,
  })
}

function jsonCell(value: unknown): unknown {
  if (value === undefined) return null
  if (typeof value === 'bigint') {
    const numeric = Number(value)
    return Number.isSafeInteger(numeric) ? numeric : value.toString()
  }
  const bytes = blobBytes(value)
  if (bytes) return `X'${hex(bytes)}'`
  return value
}

export function jsonRowObject(columns: string[], row: unknown[]): Record<string, unknown> {
  const object = Object.create(null) as Record<string, unknown>
  columns.forEach((column, index) => {
    object[column] = jsonCell(row[index])
  })
  return object
}

export function toJson(columns: string[], rows: unknown[][]): string {
  return JSON.stringify(rows.map((row) => jsonRowObject(columns, row)), null, 2)
}

export type ExportRowScope = 'page' | 'selected' | 'visible'

export function selectExportRows(
  rows: unknown[][],
  selectedRows: ReadonlySet<number>,
  scope: ExportRowScope,
  pageRows: readonly unknown[][] = rows,
): unknown[][] {
  if (scope === 'visible') return rows
  if (scope === 'page') return [...pageRows]
  return [...selectedRows]
    .filter((index) => Number.isSafeInteger(index) && index >= 0 && index < rows.length)
    .sort((left, right) => left - right)
    .map((index) => rows[index]!)
}

export function exportFilename(tableName: string, format: string, truncated: boolean): string {
  const partial = truncated ? '.partial' : ''
  return `${tableName || 'query_result'}${partial}.${format}`
}

function quoteString(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

export function sqlLiteral(value: unknown): string {
  if (value === null || value === undefined) return 'NULL'
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'NULL'
  if (typeof value === 'bigint') return value.toString()
  if (typeof value === 'boolean') return value ? '1' : '0'
  const bytes = blobBytes(value)
  if (bytes) return `X'${hex(bytes)}'`
  if (typeof value === 'object') return quoteString(JSON.stringify(value) ?? '')
  return quoteString(String(value))
}

export function toInsertSql(table: string, columns: string[], rows: unknown[][]): string {
  if (!table || columns.length === 0 || rows.length === 0) return ''
  const columnList = columns.map(quoteIdent).join(', ')
  return rows
    .map((row) => {
      const values = columns.map((_, index) => sqlLiteral(row[index])).join(', ')
      return `INSERT INTO ${quoteIdent(table)} (${columnList}) VALUES (${values});`
    })
    .join('\n')
}

export function toUpdateSql(
  table: string,
  columns: string[],
  row: unknown[],
  keys: ReadonlyArray<{ column: string; value: unknown }>,
): string | null {
  if (!table || columns.length === 0 || keys.length === 0) return null
  const keyNames = new Set(keys.map((key) => key.column))
  const targets = columns.filter((column) => !keyNames.has(column))
  const setColumns = targets.length > 0 ? targets : columns
  const assignments = setColumns
    .map((column) => `${quoteIdent(column)} = ${sqlLiteral(row[columns.indexOf(column)])}`)
    .join(', ')
  const condition = keys
    .map((key) => `${quoteIdent(key.column)} = ${sqlLiteral(key.value)}`)
    .join(' AND ')
  return `UPDATE ${quoteIdent(table)} SET ${assignments} WHERE ${condition};`
}

export function toMarkdown(columns: string[], rows: unknown[][]): string {
  const escape = (value: unknown) => cellText(value, '').replace(/\|/g, '\\|').replace(/\r?\n/g, ' ')
  const lines = [`| ${columns.map(escape).join(' | ')} |`, `| ${columns.map(() => '---').join(' | ')} |`]
  for (const row of rows) {
    lines.push(`| ${columns.map((_, index) => escape(row[index])).join(' | ')} |`)
  }
  return lines.join('\n')
}

export function toSchemaSql(model: {
  tables: { sql: string }[]
  indexes: { sql: string | null }[]
  views: { sql: string }[]
  triggers: { sql: string }[]
}): string {
  const statements = [
    ...model.tables.map((entry) => entry.sql),
    ...model.indexes.map((entry) => entry.sql ?? ''),
    ...model.views.map((entry) => entry.sql),
    ...model.triggers.map((entry) => entry.sql),
  ]
    .map((sql) => sql.trim().replace(/;+$/, ''))
    .filter((sql) => sql.length > 0)
  return statements.length ? `${statements.join(';\n\n')};\n` : ''
}

export function exportMimeType(format: ExportFormat): string {
  switch (format) {
    case 'csv':
      return 'text/csv'
    case 'json':
      return 'application/json'
    case 'sql':
      return 'application/sql'
    default:
      return 'text/plain'
  }
}

export function downloadBlob(filename: string, blob: Blob): void {
  if (typeof document === 'undefined') throw new Error('Downloads require a browser environment.')
  const url = URL.createObjectURL(blob)
  try {
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = filename
    anchor.rel = 'noopener'
    document.body.appendChild(anchor)
    try {
      anchor.click()
    } finally {
      anchor.remove()
    }
  } finally {
    URL.revokeObjectURL(url)
  }
}

export function downloadTextFile(filename: string, content: string, mime: string): void {
  downloadBlob(filename, new Blob([content], { type: `${mime};charset=utf-8` }))
}
