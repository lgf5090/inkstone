import { strToU8, zipSync } from 'fflate'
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

export function toJsonLines(columns: string[], rows: unknown[][]): string {
  return rows.map((row) => JSON.stringify(jsonRowObject(columns, row))).join('\n') + (rows.length ? '\n' : '')
}

export function toJson(columns: string[], rows: unknown[][]): string {
  return JSON.stringify(rows.map((row) => jsonRowObject(columns, row)), null, 2)
}

function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

export function toXml(tableName: string, columns: string[], rows: unknown[][]): string {
  const root = tableName && /^[A-Za-z_][\w.-]*$/.test(tableName) ? tableName : 'table'
  const renderCell = (value: unknown): string => {
    if (value === null || value === undefined) return '<NULL/>'
    return `<value>${escapeXml(cellText(value, ''))}</value>`
  }
  const lines = ['<?xml version="1.0" encoding="UTF-8"?>', `<${root}>`]
  for (const row of rows) {
    lines.push('  <row>')
    columns.forEach((column, index) => {
      lines.push(`    <${root === 'column' ? 'field' : 'column'} name="${escapeXml(column)}">${renderCell(row[index])}</${root === 'column' ? 'field' : 'column'}>`)
    })
    lines.push('  </row>')
  }
  lines.push(`</${root}>`)
  return `${lines.join('\n')}\n`
}

export function toHtmlTable(tableName: string, columns: string[], rows: unknown[][]): string {
  const escape = (value: string) => escapeXml(value)
  const header = columns.map((column) => `<th>${escape(column)}</th>`).join('')
  const body = rows.map((row) => `<tr>${columns.map((_, index) => `<td>${escape(cellText(row[index], 'NULL'))}</td>`).join('')}</tr>`).join('\n')
  return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>${escape(tableName || 'table')}</title>\n<style>body{font-family:system-ui,sans-serif;margin:16px}table{border-collapse:collapse;width:100%}th,td{border:1px solid #d0d5dd;padding:4px 8px;text-align:left;font-size:12px}th{background:#f2f4f7}td{white-space:pre-wrap;word-break:break-word}</style>\n</head>\n<body>\n<table>\n<thead><tr>${header}</tr></thead>\n<tbody>\n${body}\n</tbody>\n</table>\n</body>\n</html>\n`
}

export function toXlsxBytes(columns: string[], rows: unknown[][]): Uint8Array<ArrayBuffer> {
  const columnName = (index: number): string => {
    let name = ''
    let value = index + 1
    while (value > 0) {
      const remainder = (value - 1) % 26
      name = String.fromCharCode(65 + remainder) + name
      value = Math.floor((value - 1) / 26)
    }
    return name
  }
  const cellXml = (value: unknown, ref: string): string => {
    if (value === null || value === undefined) return ''
    if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${ref}"><v>${value}</v></c>`
    if (typeof value === 'bigint') return `<c r="${ref}"><v>${value.toString()}</v></c>`
    const text = escapeXml(cellText(value, ''))
    return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${text}</t></is></c>`
  }
  const sheetRows = [`<row r="1">${columns.map((column, index) => cellXml(column, `${columnName(index)}1`)).join('')}</row>`]
  rows.forEach((row, rowIndex) => {
    const r = rowIndex + 2
    sheetRows.push(`<row r="${r}">${columns.map((_, index) => cellXml(row[index], `${columnName(index)}${r}`)).join('')}</row>`)
  })
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows.join('')}</sheetData></worksheet>`
  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`
  const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`
  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`
  return new Uint8Array(zipSync({
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(rels),
    'xl/workbook.xml': strToU8(workbook),
    'xl/_rels/workbook.xml.rels': strToU8(workbookRels),
    'xl/worksheets/sheet1.xml': strToU8(sheet),
  }))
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

export function exportMimeType(format: ExportFormat | 'delimited' | 'xlsx' | 'xml' | 'html' | 'jsonl' | 'markdown' | 'tsv'): string {
  switch (format) {
    case 'csv':
    case 'delimited':
      return 'text/csv'
    case 'tsv':
      return 'text/tab-separated-values'
    case 'json':
    case 'jsonl':
      return 'application/json'
    case 'sql':
      return 'application/sql'
    case 'xml':
      return 'application/xml'
    case 'html':
      return 'text/html'
    case 'markdown':
      return 'text/markdown'
    case 'xlsx':
      return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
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
