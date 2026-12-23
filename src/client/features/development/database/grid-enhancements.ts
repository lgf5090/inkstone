import { quoteIdent } from '@shared/development/database/sql-utils'

export interface PasteUpdate {
  row: number
  col: number
  value: unknown
}

export function parseClipboardMatrix(text: string, maxRows = 500, maxCols = 100): string[][] {
  const normalized = text.replace(/\r\n?/g, '\n')
  const lines = normalized.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines.slice(0, maxRows).map((line) => line.split('\t').slice(0, maxCols))
}

function pasteValue(raw: string): unknown {
  if (raw === 'NULL') return null
  return raw
}

export function buildPasteUpdates(input: {
  rowCount: number
  columns: string[]
  readOnlyColumns: ReadonlySet<string>
  startRow: number
  startCol: number
  matrix: string[][]
}): PasteUpdate[] {
  const { rowCount, columns, readOnlyColumns, startRow, startCol, matrix } = input
  const updates: PasteUpdate[] = []
  for (let r = 0; r < matrix.length; r += 1) {
    const row = startRow + r
    if (row < 0 || row >= rowCount) continue
    const cells = matrix[r] ?? []
    for (let c = 0; c < cells.length; c += 1) {
      const col = startCol + c
      if (col < 0 || col >= columns.length) continue
      const name = columns[col]
      if (!name || readOnlyColumns.has(name)) continue
      updates.push({ row, col, value: pasteValue(cells[c] ?? '') })
    }
  }
  return updates
}

export function estimateColumnWidth(header: string, values: unknown[], maxSamples = 500): number {
  let longest = header.length
  for (let index = 0; index < Math.min(values.length, maxSamples); index += 1) {
    const value = values[index]
    if (value === null || value === undefined) continue
    const text = typeof value === 'string' ? value : String(value)
    if (text.length > longest) longest = text.length
    if (longest >= 60) break
  }
  return Math.max(72, Math.min(420, Math.round(longest * 7.5) + 32))
}

function unquoteSqlLiteral(literal: string): string {
  const trimmed = literal.trim()
  if ((trimmed.startsWith("'") && trimmed.endsWith("'")) || (trimmed.startsWith('"') && trimmed.endsWith('"'))) {
    return trimmed.slice(1, -1).replace(/''/g, "'").replace(/""/g, '"')
  }
  return trimmed
}

export function parseEnumValues(type: string, check?: string | null): string[] {
  const typeMatch = type.match(/^enum\s*\((.*)\)$/i)
  const source = typeMatch?.[1] ?? (check ? check.match(/\bin\s*\(([^)]*)\)/i)?.[1] : undefined)
  if (!source) return []
  const values: string[] = []
  const pattern = /'((?:[^']|'')*)'|"((?:[^"]|"")*)"|([^,]+)/g
  for (const match of source.matchAll(pattern)) {
    const raw = match[1]?.replace(/''/g, "'") ?? match[2]?.replace(/""/g, '"') ?? match[3] ?? ''
    const value = unquoteSqlLiteral(raw)
    if (value.length > 0 && !values.includes(value)) values.push(value)
    if (values.length >= 50) break
  }
  return values
}

export type CellEditControl =
  | { kind: 'boolean'; options: Array<{ value: string; label: string }> }
  | { kind: 'enum'; options: Array<{ value: string; label: string }> }

export function editControlForColumn(column: { type: string; check?: string | null } | undefined): CellEditControl | null {
  if (!column) return null
  const type = column.type.trim().toLowerCase()
  if (/^(bool|boolean|bit)$/.test(type) || /^tinyint\s*\(\s*1\s*\)$/.test(type)) {
    return {
      kind: 'boolean',
      options: [
        { value: '1', label: 'true' },
        { value: '0', label: 'false' },
      ],
    }
  }
  const values = parseEnumValues(column.type, column.check)
  if (values.length > 0) {
    return { kind: 'enum', options: values.map((value) => ({ value, label: value })) }
  }
  return null
}

export function coerceEditValue(column: { type: string; check?: string | null } | undefined, value: string): unknown {
  const control = editControlForColumn(column)
  if (control?.kind === 'boolean') {
    if (value.toLowerCase() === 'true' || value === '1') return 1
    if (value.toLowerCase() === 'false' || value === '0') return 0
  }
  return value
}

export function buildCursorPageSql(input: {
  table: string
  columns: string[]
  pkColumns: string[]
  rowidAlias?: string | null
  rowidResultAlias?: string
  rowidValue?: unknown
  lastRow?: readonly unknown[]
  limit: number
}): { sql: string; params: unknown[]; rowidMode: boolean } | null {
  const table = quoteIdent(input.table)
  const columnSql = input.columns.map(quoteIdent).join(', ')
  if (input.rowidAlias && input.rowidResultAlias && input.rowidValue !== null && input.rowidValue !== undefined) {
    return {
      sql: `SELECT ${quoteIdent(input.rowidAlias)} AS ${quoteIdent(input.rowidResultAlias)}, ${columnSql} FROM ${table} WHERE ${quoteIdent(input.rowidAlias)} > ? ORDER BY ${quoteIdent(input.rowidAlias)} ASC LIMIT ?`,
      params: [input.rowidValue, input.limit],
      rowidMode: true,
    }
  }
  if (!input.lastRow || input.pkColumns.length === 0) return null
  const pkIndexes = input.pkColumns.map((name) => input.columns.indexOf(name))
  if (pkIndexes.some((index) => index < 0)) return null
  const pkValues = pkIndexes.map((index) => input.lastRow?.[index])
  if (pkValues.some((value) => value === null || value === undefined)) return null
  const clauses: string[] = []
  const params: unknown[] = []
  for (let index = 0; index < input.pkColumns.length; index += 1) {
    const parts = input.pkColumns.slice(0, index).map((name) => `${quoteIdent(name)} = ?`)
    parts.push(`${quoteIdent(input.pkColumns[index]!)} > ?`)
    clauses.push(`(${parts.join(' AND ')})`)
    params.push(...pkValues.slice(0, index), pkValues[index])
  }
  const order = input.pkColumns.map((name) => `${quoteIdent(name)} ASC`).join(', ')
  return {
    sql: `SELECT ${columnSql} FROM ${table} WHERE ${clauses.join(' OR ')} ORDER BY ${order} LIMIT ?`,
    params: [...params, input.limit],
    rowidMode: false,
  }
}