import { quoteIdent } from '@shared/development/database/sql-utils'
import { sqlLiteral } from './export-utils'

export interface DataDiffInput {
  table: string
  keyColumns: string[]
  sourceColumns: string[]
  sourceRows: unknown[][]
  targetColumns: string[]
  targetRows: unknown[][]
}

export interface DataDiffResult {
  inserts: string[]
  updates: string[]
  deletes: string[]
  unchanged?: number
}

export interface DataDiffOptions {
  allowDeletes?: boolean
}

function keyOf(row: unknown[], indexes: number[]): string {
  return indexes.map((index) => JSON.stringify(row[index] ?? null)).join('|')
}

function assertUniqueKeys(rows: unknown[][], indexes: number[], side: string): void {
  const seen = new Set<string>()
  for (const row of rows) {
    const key = keyOf(row, indexes)
    if (seen.has(key)) throw new Error(`Compare key columns must uniquely identify every ${side} row.`)
    seen.add(key)
  }
}

function snapshotClause(row: unknown[], columns: string[]): string {
  return columns.map((column, index) => {
    const value = row[index]
    return value === null || value === undefined
      ? `${quoteIdent(column)} IS NULL`
      : `${quoteIdent(column)} = ${sqlLiteral(value)} COLLATE BINARY`
  }).join(' AND ')
}

export function diffRows(input: DataDiffInput, options: DataDiffOptions = {}): DataDiffResult {
  const allowDeletes = options.allowDeletes ?? true
  const sourceKeyIndexes = input.keyColumns.map((column) => input.sourceColumns.indexOf(column))
  const targetKeyIndexes = input.keyColumns.map((column) => input.targetColumns.indexOf(column))
  if (input.keyColumns.length === 0 || sourceKeyIndexes.some((index) => index < 0) || targetKeyIndexes.some((index) => index < 0)) {
    throw new Error('Compare key columns are missing from the source or target data.')
  }
  assertUniqueKeys(input.sourceRows, sourceKeyIndexes, 'source')
  assertUniqueKeys(input.targetRows, targetKeyIndexes, 'target')
  const targetIndexByColumn = new Map(input.targetColumns.map((column, index) => [column, index]))
  const sharedColumns = input.sourceColumns
    .map((column, index) => ({ column, index }))
    .filter(({ column }) => targetIndexByColumn.has(column))

  const targetByKey = new Map<string, unknown[]>()
  for (const row of input.targetRows) targetByKey.set(keyOf(row, targetKeyIndexes), row)

  const inserts: string[] = []
  const updates: string[] = []
  const deletes: string[] = []
  const seen = new Set<string>()
  let unchanged = 0

  for (const row of input.sourceRows) {
    const key = keyOf(row, sourceKeyIndexes)
    seen.add(key)
    const existing = targetByKey.get(key)
    if (!existing) {
      inserts.push(`INSERT INTO ${quoteIdent(input.table)} (${sharedColumns.map(({ column }) => quoteIdent(column)).join(', ')}) VALUES (${sharedColumns.map(({ index }) => sqlLiteral(row[index])).join(', ')});`)
      continue
    }
    const changes = sharedColumns
      .filter(({ column }) => !input.keyColumns.includes(column))
      .filter(({ column, index }) => JSON.stringify(row[index] ?? null) !== JSON.stringify(existing[targetIndexByColumn.get(column)!] ?? null))
      .map(({ column, index }) => `${quoteIdent(column)} = ${sqlLiteral(row[index])}`)
    if (changes.length > 0) {
      updates.push(`UPDATE ${quoteIdent(input.table)} SET ${changes.join(', ')} WHERE ${snapshotClause(existing, input.targetColumns)};`)
    } else if (sharedColumns.length > 0) {
      unchanged += 1
    }
  }

  for (const row of input.targetRows) {
    if (allowDeletes && !seen.has(keyOf(row, targetKeyIndexes))) {
      deletes.push(`DELETE FROM ${quoteIdent(input.table)} WHERE ${snapshotClause(row, input.targetColumns)};`)
    }
  }

  return { inserts, updates, deletes, unchanged }
}
