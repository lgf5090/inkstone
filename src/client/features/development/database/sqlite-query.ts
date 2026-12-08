import type { Database as SqlJsDatabase, SqlValue, Statement } from 'sql.js'
import {
  MAX_QUERY_BYTES,
  MAX_QUERY_ROWS,
  type QueryResult,
} from '@shared/development/database/types'
import {
  encodeDatabaseParams,
  normalizeDatabaseParams,
} from '@shared/development/database/schemas'
import { splitSqlStatements } from '@shared/development/database/sql-utils'
import { utf8ByteLength } from '@shared/text-utils'
import { assertRowsAffected } from './row-ops'
import { tokenize, upper, type Token } from './schema-parse'

const ROW_CHANGING_VERBS = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE'])
const TRANSACTION_CONTROL_VERBS = new Set(['BEGIN', 'COMMIT', 'END', 'ROLLBACK', 'SAVEPOINT', 'RELEASE'])
const TRANSACTION_PRAGMAS = new Set([
  'foreign_keys',
  'defer_foreign_keys',
  'journal_mode',
  'locking_mode',
  'synchronous',
  'read_uncommitted',
])

function isPunctuation(token: Token | undefined, text: string): boolean {
  return token?.type === 'punct' && token.text === text
}

function afterParenthesized(tokens: Token[], start: number): number {
  let depth = 0
  for (let index = start; index < tokens.length; index++) {
    if (isPunctuation(tokens[index], '(')) depth++
    else if (isPunctuation(tokens[index], ')')) {
      depth--
      if (depth === 0) return index + 1
    }
  }
  return tokens.length
}

export function affectsRows(sql: string): boolean {
  const tokens = tokenize(sql)
  if (ROW_CHANGING_VERBS.has(upper(tokens[0]))) return true
  if (upper(tokens[0]) !== 'WITH') return false

  let cursor = 1
  if (upper(tokens[cursor]) === 'RECURSIVE') cursor++
  while (cursor < tokens.length) {
    if (tokens[cursor]?.type !== 'ident') return false
    cursor++
    if (isPunctuation(tokens[cursor], '(')) cursor = afterParenthesized(tokens, cursor)
    if (upper(tokens[cursor]) !== 'AS') return false
    cursor++
    if (upper(tokens[cursor]) === 'NOT' && upper(tokens[cursor + 1]) === 'MATERIALIZED') cursor += 2
    else if (upper(tokens[cursor]) === 'MATERIALIZED') cursor++
    if (!isPunctuation(tokens[cursor], '(')) return false
    cursor = afterParenthesized(tokens, cursor)
    if (!isPunctuation(tokens[cursor], ',')) return ROW_CHANGING_VERBS.has(upper(tokens[cursor]))
    cursor++
  }
  return false
}

function stripLeadingComments(sql: string): string {
  let rest = sql.trimStart()
  while (rest.startsWith('--') || rest.startsWith('/*')) {
    if (rest.startsWith('--')) {
      const newline = rest.indexOf('\n')
      rest = newline < 0 ? '' : rest.slice(newline + 1).trimStart()
      continue
    }
    const end = rest.indexOf('*/', 2)
    if (end < 0) return ''
    rest = rest.slice(end + 2).trimStart()
  }
  return rest
}

export function assertSqliteStatement(sql: string, insideTransaction = false): void {
  const statements = splitSqlStatements(sql)
    .map(stripLeadingComments)
    .filter((statement) => statement.length > 0)
  if (statements.length !== 1) throw new Error('SQL must contain exactly one statement.')

  const tokens = tokenize(statements[0]!)
  const first = upper(tokens[0])
  if (!insideTransaction || !first) return
  if (TRANSACTION_CONTROL_VERBS.has(first)) {
    throw new Error(`Transaction control statement "${first}" is not allowed inside a local SQLite transaction.`)
  }
  if (first !== 'PRAGMA') return

  let nameIndex = 1
  if (tokens[nameIndex + 1]?.type === 'punct' && tokens[nameIndex + 1]?.text === '.') nameIndex += 2
  const name = tokens[nameIndex]?.text.toLowerCase()
  const assignsValue = tokens[nameIndex + 1]?.text === '='
    || (tokens[nameIndex + 1]?.type === 'punct' && tokens[nameIndex + 1]?.text === '(')
  if (name && assignsValue && TRANSACTION_PRAGMAS.has(name)) {
    throw new Error(`PRAGMA "${name}" cannot change transaction behavior inside a local SQLite transaction.`)
  }
}

const INT64_COLUMNS_META_KEY = 'int64Columns'
const MIN_SAFE_BIGINT = BigInt(Number.MIN_SAFE_INTEGER)
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER)

interface SqliteBoundParams {
  values: SqlValue[]
  int64Indexes: Set<number>
}

function sqliteBoundParams(params: readonly unknown[]): SqliteBoundParams {
  const int64Indexes = new Set<number>()
  const values = normalizeDatabaseParams(params).map((value, index) => {
    if (typeof value === 'bigint' || (typeof value === 'number' && Number.isSafeInteger(value))) {
      int64Indexes.add(index)
      return String(value)
    }
    if (typeof value === 'boolean') return value ? 1 : 0
    return value
  })
  return { values, int64Indexes }
}

export function bindParams(params: unknown[]): SqlValue[] {
  return sqliteBoundParams(params).values
}

/**
 * SQL.js binds bigint as TEXT and safe integers above 32 bits as REAL. Casting only integer placeholders
 * keeps decimal text exact while preserving INTEGER semantics for typeof(?), comparisons and RETURNING.
 */
function castInt64Params(sql: string, int64Indexes: ReadonlySet<number>): string {
  if (int64Indexes.size === 0) return sql
  const tokens = tokenize(sql)
  const namedIndexes = new Map<string, number>()
  const replacements: Array<{ start: number; end: number; text: string }> = []
  let maxIndex = 0

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]!
    const next = tokens[index + 1]
    let parameterIndex: number | null = null
    let raw = token.raw
    let end = token.end

    if (token.text === '?') {
      if (next?.type === 'number' && next.start === token.end && /^\d+$/.test(next.raw)) {
        parameterIndex = Number(next.raw)
        raw += next.raw
        end = next.end
        index++
      } else {
        parameterIndex = ++maxIndex
      }
    } else if (
      (token.text === ':' || token.text === '@' || token.text === '$')
      && next?.type === 'ident'
      && next.start === token.end
    ) {
      const name = token.raw + next.raw
      let namedIndex = namedIndexes.get(name)
      if (namedIndex === undefined) {
        namedIndex = ++maxIndex
        namedIndexes.set(name, namedIndex)
      }
      parameterIndex = namedIndex
      raw = name
      end = next.end
      index++
    }

    if (parameterIndex === null) continue
    maxIndex = Math.max(maxIndex, parameterIndex)
    if (int64Indexes.has(parameterIndex - 1)) {
      replacements.push({ start: token.start, end, text: `CAST(${raw} AS INTEGER)` })
    }
  }

  let rewritten = ''
  let offset = 0
  for (const replacement of replacements) {
    rewritten += sql.slice(offset, replacement.start) + replacement.text
    offset = replacement.end
  }
  return rewritten + sql.slice(offset)
}

interface SqlJsInt64Statement {
  get(params: null, config: { useBigInt: true }): Array<SqlValue | bigint>
}

function readSqliteRow(statement: Statement): {
  row: unknown[]
  int64Indexes: number[]
} {
  const values = (statement as unknown as SqlJsInt64Statement).get(null, { useBigInt: true })
  const int64Indexes: number[] = []
  const row = values.map((value, index) => {
    if (typeof value !== 'bigint') return value
    if (value >= MIN_SAFE_BIGINT && value <= MAX_SAFE_BIGINT) return Number(value)
    int64Indexes.push(index)
    return value.toString()
  })
  return { row, int64Indexes }
}

export function rowBytes(row: unknown[]): number {
  let total = 0
  for (const value of row) {
    if (value instanceof Uint8Array) total += value.byteLength
    else if (typeof value === 'string') total += utf8ByteLength(value) + 4
    else if (typeof value === 'number' || typeof value === 'bigint') total += 24
    else total += 8
  }
  return total
}

export function runSqliteQuery(db: SqlJsDatabase, sql: string, params: unknown[] = []): QueryResult {
  assertSqliteStatement(sql)
  const bound = sqliteBoundParams(params)
  const started = Date.now()
  const statement = db.prepare(castInt64Params(sql, bound.int64Indexes))
  try {
    if (bound.values.length > 0) statement.bind(bound.values)
    const columns = statement.getColumnNames()
    const rows: unknown[][] = []
    const int64Columns = new Set<number>()
    let bytes = 0
    let truncated = false
    while (statement.step()) {
      if (rows.length >= MAX_QUERY_ROWS) {
        truncated = true
        break
      }
      const decoded = readSqliteRow(statement)
      const size = rowBytes(decoded.row)
      if (bytes + size > MAX_QUERY_BYTES) {
        truncated = true
        break
      }
      bytes += size
      rows.push(decoded.row)
      for (const index of decoded.int64Indexes) int64Columns.add(index)
    }
    const rowsAffected = affectsRows(sql) ? db.getRowsModified() : 0
    return {
      columns,
      rows,
      rowsAffected,
      durationMs: Date.now() - started,
      ...(int64Columns.size > 0 || (truncated && affectsRows(sql) && /\breturning\b/i.test(sql))
        ? {
            meta: {
              ...(int64Columns.size > 0 ? { [INT64_COLUMNS_META_KEY]: [...int64Columns] } : {}),
              // The step loop stopped at the result cap, so getRowsModified() may not cover every row
              // a RETURNING statement would have changed.
              ...(truncated && affectsRows(sql) && /\breturning\b/i.test(sql) ? { rowsAffectedTruncated: true } : {}),
            },
          }
        : {}),
      ...(truncated ? { truncated: true } : {}),
    }
  } finally {
    statement.free()
  }
}

export interface SqliteTransactionStatement {
  sql: string
  params?: unknown[]
  expectedRowsAffected?: number
}

export interface SqliteTransactionOptions {
  foreignKeysOff?: boolean
}

export async function runSqliteTransaction(
  db: SqlJsDatabase,
  statements: readonly SqliteTransactionStatement[],
  options: SqliteTransactionOptions = {},
): Promise<void> {
  for (const statement of statements) {
    assertSqliteStatement(statement.sql, true)
    encodeDatabaseParams(statement.params ?? [])
  }

  const restoreForeignKeys = options.foreignKeysOff === true
  const originalForeignKeys = restoreForeignKeys && runSqliteQuery(db, 'PRAGMA foreign_keys').rows[0]?.[0] === 1
  let foreignKeysChanged = false
  let transactionOpen = false
  let committed = false
  let failed = false
  let failure: unknown

  try {
    if (restoreForeignKeys && originalForeignKeys) {
      db.exec('PRAGMA foreign_keys = OFF')
      foreignKeysChanged = true
    }
    db.exec('BEGIN')
    transactionOpen = true
    for (const statement of statements) {
      const result = runSqliteQuery(db, statement.sql, statement.params ?? [])
      if (statement.expectedRowsAffected !== undefined) {
        assertRowsAffected(result.rowsAffected, statement.expectedRowsAffected)
      }
    }
    db.exec('COMMIT')
    transactionOpen = false
    committed = true
  } catch (error) {
    failed = true
    failure = error
    if (transactionOpen) {
      try {
        db.exec('ROLLBACK')
        transactionOpen = false
      } catch (rollbackError) {
        failure = new AggregateError(
          [error, rollbackError],
          'The local SQLite transaction failed and its rollback also failed.',
        )
      }
    }
  } finally {
    if (foreignKeysChanged) {
      try {
        db.exec(`PRAGMA foreign_keys = ${originalForeignKeys ? 'ON' : 'OFF'}`)
      } catch (error) {
        const restoreError = new Error(
          committed
            ? 'The local SQLite transaction committed, but its foreign_keys state could not be restored.'
            : 'The local SQLite transaction failed, and its foreign_keys state could not be restored.',
          { cause: error },
        )
        if (failed) throw new AggregateError([failure, restoreError], 'Local SQLite transaction cleanup failed.')
        throw restoreError
      }
    }
  }

  if (failed) throw failure
}
