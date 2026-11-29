import { quoteIdent } from '@shared/development/database/sql-utils'
import type { RowKeyNone, RowKeyPk, RowKeyRowid, SqlStatement } from './types'

export const SQLITE_ROWID_ALIASES = ['rowid', '_rowid_', 'oid'] as const
export type SqliteRowidAlias = (typeof SQLITE_ROWID_ALIASES)[number]

export interface RowidKey extends RowKeyRowid {
  alias: SqliteRowidAlias
}

export type RowKey = RowKeyPk | RowidKey | RowKeyNone

export interface RowKeyOptions {
  rowidAlias?: SqliteRowidAlias | null
}

export interface RowMutationStatement extends SqlStatement {
  expectedRowsAffected: 1
}

function binding(value: unknown): unknown {
  if (typeof value === 'bigint') return value.toString()
  return value === undefined ? null : value
}

function rowidValue(value: unknown): number | bigint | string | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'bigint' || typeof value === 'string') return value
  return null
}

function sameSqlValue(left: unknown, right: unknown): boolean {
  if (left instanceof Uint8Array && right instanceof Uint8Array) {
    if (left.byteLength !== right.byteLength) return false
    return left.every((value, index) => value === right[index])
  }
  return Object.is(left, right)
}

export function duplicatePrimaryKeyRows(
  rows: readonly unknown[][],
  columns: readonly string[],
  primaryKey: readonly string[],
): Set<number> {
  if (primaryKey.length === 0) return new Set()
  const positions = new Map<string, number>()
  columns.forEach((column, index) => {
    const key = column.toLowerCase()
    if (!positions.has(key)) positions.set(key, index)
  })
  const indexes = primaryKey.map((column) => positions.get(column.toLowerCase()))
  if (indexes.some((index) => index === undefined)) return new Set()

  const duplicates = new Set<number>()
  for (let left = 0; left < rows.length; left++) {
    for (let right = left + 1; right < rows.length; right++) {
      const matches = indexes.every((index) => sameSqlValue(rows[left]?.[index!], rows[right]?.[index!]))
      if (!matches) continue
      duplicates.add(left)
      duplicates.add(right)
    }
  }
  return duplicates
}

export function rowKeyOf(
  row: unknown[],
  columns: string[],
  primaryKey: string[],
  rowid?: unknown,
  options: RowKeyOptions = {},
): RowKey {
  if (primaryKey.length > 0) {
    const positions = new Map<string, number>()
    columns.forEach((column, index) => {
      const key = column.toLowerCase()
      if (!positions.has(key)) positions.set(key, index)
    })
    const values: Record<string, unknown> = {}
    let complete = true
    for (const column of primaryKey) {
      const index = positions.get(column.toLowerCase())
      if (index === undefined) {
        complete = false
        break
      }
      const value = row[index]
      if (value === null || value === undefined) {
        complete = false
        break
      }
      values[column] = value
    }
    if (complete) return { kind: 'pk', values }
  }

  const alias = options.rowidAlias === undefined ? 'rowid' : options.rowidAlias
  const normalized = rowidValue(rowid)
  if (alias !== null && normalized !== null) return { kind: 'rowid', rowid: normalized, alias }
  return { kind: 'none' }
}

function keyClause(key: RowKey): { sql: string; params: unknown[] } | null {
  if (key.kind === 'rowid') {
    return { sql: `${key.alias} = ?`, params: [binding(key.rowid)] }
  }
  if (key.kind === 'pk') {
    const entries = Object.entries(key.values)
    if (entries.length === 0) return null
    if (entries.some(([, value]) => value === null || value === undefined)) return null
    const clauses: string[] = []
    const params: unknown[] = []
    for (const [column, value] of entries) {
      clauses.push(`${quoteIdent(column)} = ?`)
      params.push(binding(value))
    }
    return { sql: clauses.join(' AND '), params }
  }
  return null
}

export function buildUpdate(
  table: string,
  key: RowKey,
  changes: ReadonlyArray<readonly [string, unknown]>,
): RowMutationStatement | null {
  if (!table || key.kind === 'none') return null
  const merged = new Map<string, unknown>()
  for (const [column, value] of changes) {
    if (column) merged.set(column, binding(value))
  }
  if (merged.size === 0) return null
  const where = keyClause(key)
  if (!where) return null

  const assignments: string[] = []
  const params: unknown[] = []
  for (const [column, value] of merged) {
    assignments.push(`${quoteIdent(column)} = ?`)
    params.push(value)
  }
  params.push(...where.params)
  return {
    sql: `UPDATE ${quoteIdent(table)} SET ${assignments.join(', ')} WHERE ${where.sql}`,
    params,
    expectedRowsAffected: 1,
  }
}

export function buildInsert(
  table: string,
  values: ReadonlyArray<readonly [string, unknown]>,
): SqlStatement | null {
  if (!table) return null
  if (values.length === 0) {
    return { sql: `INSERT INTO ${quoteIdent(table)} DEFAULT VALUES`, params: [] }
  }
  return {
    sql: `INSERT INTO ${quoteIdent(table)} (${values.map(([column]) => quoteIdent(column)).join(', ')}) VALUES (${values.map(() => '?').join(', ')})`,
    params: values.map(([, value]) => binding(value)),
  }
}

export function buildDelete(table: string, key: RowKey): RowMutationStatement | null {
  if (!table || key.kind === 'none') return null
  const where = keyClause(key)
  if (!where) return null
  return {
    sql: `DELETE FROM ${quoteIdent(table)} WHERE ${where.sql}`,
    params: where.params,
    expectedRowsAffected: 1,
  }
}

export function assertRowsAffected(actual: number | undefined, expected = 1): void {
  if (actual === expected) return
  throw new Error(`Expected ${expected} affected row(s), received ${actual ?? 'unknown'}.`)
}

// Remote transactions commit before their per-statement metadata reaches the client. This companion
// statement turns SQLite's CHANGES() result into an in-transaction error, preserving server-side rollback.
const ROW_COUNT_ASSERTION_SQL = 'SELECT ABS(-9223372036854775808) WHERE CHANGES() <> 1'

export function buildRowsAffectedAssertion(): SqlStatement {
  return { sql: ROW_COUNT_ASSERTION_SQL, params: [] }
}

export type TemporalKind = 'date' | 'time' | 'datetime'

export function temporalKind(declaredType: string | undefined): TemporalKind | null {
  const type = (declaredType ?? '').toUpperCase()
  if (type.includes('DATETIME') || type.includes('TIMESTAMP')) return 'datetime'
  if (/\bDATE\b/.test(type)) return 'date'
  if (/\bTIME\b/.test(type)) return 'time'
  return null
}

export function toTemporalInput(value: string, kind: TemporalKind): string {
  const text = value.trim().replace(' ', 'T')
  if (kind === 'datetime') {
    const match = text.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})/)
    return match ? `${match[1]}T${match[2]}` : ''
  }
  if (kind === 'date') {
    const match = text.match(/^(\d{4}-\d{2}-\d{2})/)
    return match ? match[1]! : ''
  }
  const match = text.match(/^(\d{2}:\d{2})/)
  return match ? match[1]! : ''
}

export function fromTemporalInput(value: string, kind: TemporalKind): string {
  const text = value.trim()
  if (!text) return ''
  if (kind === 'datetime') {
    const match = text.match(/^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?/)
    return match ? `${match[1]} ${match[2]}:${match[3] ?? '00'}` : text
  }
  if (kind === 'time') {
    const match = text.match(/^(\d{2}:\d{2})(?::(\d{2}))?/)
    return match ? `${match[1]}:${match[2] ?? '00'}` : text
  }
  return text
}
