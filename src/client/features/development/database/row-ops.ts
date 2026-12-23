import { quoteIdent } from '@shared/development/database/sql-utils'
import { normalizeDatabaseParam } from '@shared/development/database/schemas'
import { MAX_QUERY_ROWS, type QueryResult } from '@shared/development/database/types'
import { t } from '../../../lib/i18n'
import type { StudioDriver } from './drivers'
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

export type RowSnapshot = ReadonlyArray<readonly [string, unknown]>

export class RowMutationConflictError extends Error {
  constructor() {
    super(t('development.database.error.row_conflict'))
    this.name = 'RowMutationConflictError'
  }
}

function binding(value: unknown) {
  return normalizeDatabaseParam(value)
}

function rowidValue(value: unknown): number | bigint | string | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'bigint' || typeof value === 'string') return value
  return null
}

function primaryKeyValueKey(value: unknown, identities: Map<unknown, number>): string {
  if (value === null) return 'null'
  if (value === undefined) return 'undefined'
  if (value instanceof Uint8Array) return `bytes:${Array.from(value).join('.')}`
  switch (typeof value) {
    case 'string':
      return `string:${value}`
    case 'number':
      return `number:${Object.is(value, -0) ? '-0' : String(value)}`
    case 'bigint':
      return `bigint:${value}`
    case 'boolean':
      return `boolean:${value}`
    default: {
      let identity = identities.get(value)
      if (identity === undefined) {
        identity = identities.size
        identities.set(value, identity)
      }
      return `identity:${identity}`
    }
  }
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
  const firstRows = new Map<string, number>()
  const identities = new Map<unknown, number>()
  for (let row = 0; row < rows.length; row++) {
    const key = JSON.stringify(indexes.map((index) => primaryKeyValueKey(rows[row]?.[index!], identities)))
    const first = firstRows.get(key)
    if (first === undefined) {
      firstRows.set(key, row)
      continue
    }
    duplicates.add(first)
    duplicates.add(row)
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

function mutationWhere(key: RowKey, snapshot: RowSnapshot): { sql: string; params: unknown[] } | null {
  const where = keyClause(key)
  if (!where) return null
  const keyColumns = new Set(key.kind === 'pk' ? Object.keys(key.values).map((column) => column.toLowerCase()) : [])
  const seen = new Set<string>()
  const clauses = [where.sql]
  const params = [...where.params]
  for (const [column, value] of snapshot) {
    const normalized = column.toLowerCase()
    if (!column || keyColumns.has(normalized) || seen.has(normalized)) continue
    seen.add(normalized)
    clauses.push(`${quoteIdent(column)} IS ?`)
    params.push(binding(value))
  }
  return { sql: clauses.join(' AND '), params }
}

export function buildUpdate(
  table: string,
  key: RowKey,
  changes: ReadonlyArray<readonly [string, unknown]>,
  snapshot: RowSnapshot = [],
): RowMutationStatement | null {
  if (!table || key.kind === 'none') return null
  const merged = new Map<string, unknown>()
  for (const [column, value] of changes) {
    if (column) merged.set(column, binding(value))
  }
  if (merged.size === 0) return null
  const where = mutationWhere(key, snapshot)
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

export function buildDelete(table: string, key: RowKey, snapshot: RowSnapshot = []): RowMutationStatement | null {
  if (!table || key.kind === 'none') return null
  const where = mutationWhere(key, snapshot)
  if (!where) return null
  return {
    sql: `DELETE FROM ${quoteIdent(table)} WHERE ${where.sql}`,
    params: where.params,
    expectedRowsAffected: 1,
  }
}

export function assertRowsAffected(actual: number | undefined, expected = 1): void {
  if (actual === expected) return
  if (actual === 0) throw new RowMutationConflictError()
  if (actual === undefined) throw new Error(t('development.database.error.row_count_unknown', { expected }))
  throw new Error(t('development.database.error.row_count_mismatch', { expected, actual }))
}

export function asRowMutationConflict(error: unknown): RowMutationConflictError | null {
  if (error instanceof RowMutationConflictError) return error
  if (error instanceof Error && /integer overflow|the row changed since it was loaded/i.test(error.message)) return new RowMutationConflictError()
  return null
}

export interface ForeignKeyReferenceRequest {
  table: string
  column: string
  columns: readonly string[]
  row?: readonly unknown[] | null
}

export interface ForeignKeyReferenceRows {
  direction: 'parent' | 'child'
  table: string
  columns: string[]
  rows: unknown[][]
}

export interface ChildReferenceCount {
  table: string
  count: number
}

/** Collapses the reference query into the child tables a delete is about to touch. */
export function summarizeChildReferences(references: readonly ForeignKeyReferenceRows[]): ChildReferenceCount[] {
  const counts = new Map<string, number>()
  for (const reference of references) {
    if (reference.direction !== 'child' || reference.rows.length === 0) continue
    counts.set(reference.table, (counts.get(reference.table) ?? 0) + reference.rows.length)
  }
  return [...counts.entries()].map(([table, count]) => ({ table, count }))
}

interface ForeignKeyMetadata {
  id: number
  seq: number
  childTable: string
  parentTable: string
  from: string
  to: string | null
}

const FOREIGN_KEY_LIST_SQL = 'SELECT id, seq, "table", "from", "to" FROM pragma_foreign_key_list(?) ORDER BY id, seq'
const FOREIGN_KEYS_REFERENCING_SQL = `SELECT m.name AS child_table, f.id, f.seq, f."table", f."from", f."to"
  FROM sqlite_master AS m JOIN pragma_foreign_key_list(m.name) AS f
  WHERE m.type = 'table' AND lower(f."table") = lower(?)
  ORDER BY m.name, f.id, f.seq`
const TABLE_PRIMARY_KEY_SQL = 'SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk'

function parseForeignKeys(result: QueryResult, incoming: boolean, currentTable: string): ForeignKeyMetadata[] {
  return result.rows.map((row) => ({
    id: Number(row[incoming ? 1 : 0] ?? 0),
    seq: Number(row[incoming ? 2 : 1] ?? 0),
    childTable: incoming ? String(row[0] ?? '') : currentTable,
    parentTable: String(row[incoming ? 3 : 2] ?? ''),
    from: String(row[incoming ? 4 : 3] ?? ''),
    to: row[incoming ? 5 : 4] == null ? null : String(row[incoming ? 5 : 4]),
  }))
}

function groupForeignKeys(entries: ForeignKeyMetadata[], keyOf: (entry: ForeignKeyMetadata) => string): ForeignKeyMetadata[][] {
  const groups = new Map<string, ForeignKeyMetadata[]>()
  for (const entry of entries) {
    const key = keyOf(entry)
    const group = groups.get(key)
    if (group) group.push(entry)
    else groups.set(key, [entry])
  }
  return [...groups.values()].map((group) => group.sort((left, right) => left.seq - right.seq))
}

function referencedColumns(group: ForeignKeyMetadata[], primaryKey: readonly string[]): string[] {
  return group.map((entry) => {
    const column = entry.to ?? primaryKey[entry.seq]
    if (!column) throw new Error(t('development.database.error.fk_missing_primary', { table: entry.childTable, column: entry.from }))
    return column
  })
}

function valueAt(row: readonly unknown[], columns: readonly string[], column: string): unknown {
  const index = columns.findIndex((entry) => entry.toLowerCase() === column.toLowerCase())
  if (index < 0) throw new Error(t('development.database.error.fk_missing_column', { column }))
  return row[index]
}

function buildReferenceRowsSql(table: string, pairs: ReadonlyArray<readonly [string, unknown]> | null): SqlStatement {
  const where = pairs?.length ? ` WHERE ${pairs.map(([column]) => `${quoteIdent(column)} IS ?`).join(' AND ')}` : ''
  const params = pairs ? pairs.map(([, value]) => binding(value)) : []
  params.push(MAX_QUERY_ROWS)
  return { sql: `SELECT * FROM ${quoteIdent(table)}${where} LIMIT ?`, params }
}

export async function loadForeignKeyReferenceRows(
  driver: StudioDriver,
  request: ForeignKeyReferenceRequest,
): Promise<ForeignKeyReferenceRows[]> {
  const query = async (sql: string, params: unknown[], context: string): Promise<QueryResult> => {
    try {
      return await driver.query(sql, params)
    } catch (cause) {
      throw new Error(t('development.database.error.query_context', { context, detail: cause instanceof Error ? cause.message : String(cause) }), { cause })
    }
  }
  const primaryKeyCache = new Map<string, string[]>()
  const primaryKeyFor = async (table: string): Promise<string[]> => {
    const cacheKey = table.toLowerCase()
    const cached = primaryKeyCache.get(cacheKey)
    if (cached) return cached
    const result = await query(TABLE_PRIMARY_KEY_SQL, [table], t('development.database.error.primary_key_read_failed', { table }))
    const columns = result.rows.map((row) => String(row[0] ?? '')).filter(Boolean)
    primaryKeyCache.set(cacheKey, columns)
    return columns
  }

  const outgoing = parseForeignKeys(await query(FOREIGN_KEY_LIST_SQL, [request.table], t('development.database.error.foreign_keys_read_failed', { table: request.table })), false, request.table)
    .filter((entry) => entry.from.toLowerCase() === request.column.toLowerCase())
  const incoming = parseForeignKeys(await query(FOREIGN_KEYS_REFERENCING_SQL, [request.table], t('development.database.error.references_read_failed', { table: request.table })), true, request.table)
  const references: ForeignKeyReferenceRows[] = []

  for (const group of groupForeignKeys(outgoing, (entry) => String(entry.id))) {
    const parentTable = group[0]!.parentTable
    const primaryKey = group.some((entry) => entry.to === null) ? await primaryKeyFor(parentTable) : []
    const targets = referencedColumns(group, primaryKey)
    const pairs = request.row == null ? null : targets.map((target, index) => [target, valueAt(request.row!, request.columns, group[index]!.from)] as const)
    const statement = buildReferenceRowsSql(parentTable, pairs)
    const result = await query(statement.sql, statement.params, t('development.database.error.parent_rows_read_failed', { table: parentTable }))
    references.push({ direction: 'parent', table: parentTable, columns: result.columns, rows: result.rows })
  }

  const currentPrimaryKey = incoming.some((entry) => entry.to === null) ? await primaryKeyFor(request.table) : []
  for (const group of groupForeignKeys(incoming, (entry) => `${entry.childTable.toLowerCase()}\u0000${entry.id}`)) {
    const targets = referencedColumns(group, currentPrimaryKey)
    if (!targets.some((target) => target.toLowerCase() === request.column.toLowerCase())) continue
    const childTable = group[0]!.childTable
    const sources = group.map((entry) => entry.from)
    const pairs = request.row == null ? null : sources.map((source, index) => [source, valueAt(request.row!, request.columns, targets[index]!)] as const)
    const statement = buildReferenceRowsSql(childTable, pairs)
    const result = await query(statement.sql, statement.params, t('development.database.error.child_rows_read_failed', { table: childTable }))
    references.push({ direction: 'child', table: childTable, columns: result.columns, rows: result.rows })
  }

  return references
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
