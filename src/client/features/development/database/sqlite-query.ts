import type { Database as SqlJsDatabase, SqlValue } from 'sql.js'
import { MAX_QUERY_BYTES, MAX_QUERY_ROWS, type QueryResult } from '@shared/development/database/types'
import { splitSqlStatements } from '@shared/development/database/sql-utils'
import { utf8ByteLength } from '@shared/text-utils'
import { assertRowsAffected } from './row-ops'
import { tokenize, upper } from './schema-parse'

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

export function affectsRows(sql: string): boolean {
  const tokens = tokenize(sql)
  if (ROW_CHANGING_VERBS.has(upper(tokens[0]))) return true
  if (upper(tokens[0]) !== 'WITH') return false
  let depth = 0
  for (const token of tokens) {
    if (token.type === 'punct' && token.text === '(') depth++
    else if (token.type === 'punct' && token.text === ')') depth = Math.max(0, depth - 1)
    else if (depth === 0 && ROW_CHANGING_VERBS.has(upper(token))) return true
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

export function bindParams(params: unknown[]): SqlValue[] {
  return params.map((value) => (value === undefined ? null : (value as SqlValue)))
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
  const started = Date.now()
  const statement = db.prepare(sql)
  try {
    if (params.length > 0) statement.bind(bindParams(params))
    const columns = statement.getColumnNames()
    const rows: unknown[][] = []
    let bytes = 0
    let truncated = false
    while (statement.step()) {
      if (rows.length >= MAX_QUERY_ROWS) {
        truncated = true
        break
      }
      const row = statement.get()
      const size = rowBytes(row)
      if (bytes + size > MAX_QUERY_BYTES) {
        truncated = true
        break
      }
      bytes += size
      rows.push(row)
    }
    const rowsAffected = affectsRows(sql) ? db.getRowsModified() : 0
    return {
      columns,
      rows,
      rowsAffected,
      durationMs: Date.now() - started,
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
  for (const statement of statements) assertSqliteStatement(statement.sql, true)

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
