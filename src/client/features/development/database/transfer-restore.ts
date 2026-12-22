/** Database export, SQL/JSON restore, and statement execution. */

import { MAX_TOTAL_BYTES, buildInsertStatements, checkCancelled, createBudgetTracker, DEFAULT_DUMP_BUDGET, textEncoder, type DataOperationBudget } from './transfer-insert'
import { appendTableRows, autoIncrementTables, normalizedStatement, readSequenceRows, requireCompleteSchema, selectMigrationObjects, sequenceStatements } from './transfer-plan'
import { isDestructiveSql, quoteIdent, splitSqlStatements } from '@shared/development/database/sql-utils'
import { MAX_TRANSACTION_STATEMENTS } from '@shared/development/database/types'
import type { ParsedTable, QueryResult, SchemaModel } from '@shared/development/database/types'
import { isAbortError, type StudioDriver, type StudioQueryOptions, type StudioStatement } from './drivers'
import { tokenize, upper, type Token } from './schema-parse'

export interface DatabaseDumpOptions {
  includeStructure: boolean
  includeData: boolean
  includeObjects: boolean
  dropFirst: boolean
  budget?: Partial<DataOperationBudget>
  shouldCancel?: () => boolean
  onProgress?: (table: string, index: number, total: number) => void
}

export interface DatabaseDumpSummary {
  rows: number
  statements: number
  bytes: number
}

export interface DatabaseDumpPlan extends DatabaseDumpSummary {
  sql: string
}

export async function writeDatabaseDump(
  driver: Pick<StudioDriver, 'query'>,
  schema: SchemaModel,
  options: DatabaseDumpOptions,
  write: (chunk: string) => void | Promise<void>,
): Promise<DatabaseDumpSummary> {
  checkCancelled(options.shouldCancel)
  requireCompleteSchema(schema)
  if (!options.includeStructure && !options.includeData && !options.includeObjects) throw new Error('A dump must include structure, data, or objects.')
  const budget = createBudgetTracker(DEFAULT_DUMP_BUDGET, options.budget)
  const tables = schema.tables
  let bytes = 0
  const emit = async (sql: string, terminator = '\n\n'): Promise<void> => {
    checkCancelled(options.shouldCancel)
    budget.addStatement(sql)
    const chunk = `${sql}${terminator}`
    bytes += textEncoder.encode(chunk).byteLength
    if (bytes > budget.limits.maxBytes) {
      throw new Error(`Byte budget exceeded (${bytes}/${budget.limits.maxBytes}).`)
    }
    await write(chunk)
  }

  await emit('PRAGMA foreign_keys = OFF;')
  for (let index = 0; index < tables.length; index++) {
    checkCancelled(options.shouldCancel)
    const table = tables[index]!
    options.onProgress?.(table.name, index, tables.length)
    if (options.dropFirst) await emit(`DROP TABLE IF EXISTS ${quoteIdent(table.name)};`)
    if (options.includeStructure) {
      if (!table.sql.trim()) throw new Error(`No CREATE statement for table "${table.name}".`)
      await emit(`${normalizedStatement(table.sql)};`)
    }
    if (options.includeData) {
      await appendTableRows(driver, table, budget, async (sql) => { await emit(`${sql};`) }, options.shouldCancel)
    }
  }
  if (options.includeData) {
    const sequenceTables = autoIncrementTables(tables)
    const sequenceRows = await readSequenceRows(driver, sequenceTables, budget, options.shouldCancel)
    for (const sql of sequenceStatements(sequenceTables, sequenceRows)) await emit(`${sql};`)
  }
  if (options.includeStructure) {
    for (const index of schema.indexes) {
      if (!index.sql) continue
      if (!index.sql.trim()) throw new Error(`No CREATE statement for index "${index.name}".`)
      await emit(`${normalizedStatement(index.sql)};`)
    }
  }
  if (options.includeObjects) {
    const objects = selectMigrationObjects(schema, tables.map((table) => table.name))
    for (const view of objects.views) {
      if (!view.sql.trim()) throw new Error(`No CREATE statement for view "${view.name}".`)
      await emit(`${normalizedStatement(view.sql)};`)
    }
    for (const trigger of objects.triggers) {
      if (!trigger.sql.trim()) throw new Error(`No CREATE statement for trigger "${trigger.name}".`)
      await emit(`${normalizedStatement(trigger.sql)};`)
    }
  }
  await emit('PRAGMA foreign_keys = ON;', '\n')
  checkCancelled(options.shouldCancel)
  return { rows: budget.rows, statements: budget.statements, bytes }
}

export async function buildDatabaseDump(
  driver: Pick<StudioDriver, 'query'>,
  schema: SchemaModel,
  options: DatabaseDumpOptions,
): Promise<DatabaseDumpPlan> {
  const parts: string[] = []
  const summary = await writeDatabaseDump(driver, schema, options, (chunk) => { parts.push(chunk) })
  return { sql: parts.join(''), ...summary }
}

export interface ImportBudget {
  maxBytes: number
  maxStatements: number
  maxRows: number
  maxColumns: number
}

export const DEFAULT_IMPORT_BUDGET: Readonly<ImportBudget> = Object.freeze({
  maxBytes: MAX_TOTAL_BYTES,
  maxStatements: 5_000,
  maxRows: 50_000,
  maxColumns: 200,
})

export function importBudget(overrides?: Partial<ImportBudget>): ImportBudget {
  const budget = { ...DEFAULT_IMPORT_BUDGET, ...overrides }
  for (const [name, value] of Object.entries(budget)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid import budget: ${name}`)
  }
  return budget
}

export function assertCompleteSqlText(text: string): void {
  let quote: "'" | '"' | '`' | ']' | null = null
  let lineComment = false
  let blockComment = false
  let depth = 0
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!
    const next = text[index + 1]
    if (lineComment) {
      if (char === '\n') lineComment = false
      continue
    }
    if (blockComment) {
      if (char === '*' && next === '/') {
        blockComment = false
        index++
      }
      continue
    }
    if (quote) {
      if (char !== quote) continue
      if (quote !== ']' && next === quote) {
        index++
        continue
      }
      quote = null
      continue
    }
    if (char === '-' && next === '-') {
      lineComment = true
      index++
      continue
    }
    if (char === '/' && next === '*') {
      blockComment = true
      index++
      continue
    }
    if (char === "'" || char === '"' || char === '`' || char === '[') {
      quote = char === '[' ? ']' : char
      continue
    }
    if (char === '(') depth++
    else if (char === ')') {
      depth--
      if (depth < 0) throw new Error('SQL contains an unmatched closing parenthesis.')
    }
  }
  if (quote) throw new Error('SQL contains an unterminated quoted value or identifier.')
  if (blockComment) throw new Error('SQL contains an unterminated block comment.')
  if (depth !== 0) throw new Error('SQL contains unbalanced parentheses.')
}

export interface SqlRestorePlan {
  statements: StudioStatement[]
  sourceIndexes: number[]
  dangerousIndexes: number[]
  bytes: number
}

export interface PreparedSqlRestore {
  statements: StudioStatement[]
  sourceIndexes: number[]
}

export function sqlTokens(statement: string): Token[] {
  return tokenize(statement)
}

export function isTransactionWrapper(statement: string): boolean {
  const first = upper(sqlTokens(statement)[0])
  return first === 'BEGIN' || first === 'COMMIT' || first === 'END'
}

export function isForeignKeyToggle(statement: string): boolean {
  const tokens = sqlTokens(statement)
  if (upper(tokens[0]) !== 'PRAGMA') return false
  const name = tokens[1]?.text.toLowerCase()
  return (name === 'foreign_keys' || (name === 'main' && tokens[2]?.text === '.' && tokens[3]?.text.toLowerCase() === 'foreign_keys'))
    && tokens.some((token) => token.text === '=')
}

export function isDangerousRestoreStatement(statement: string): boolean {
  if (isDestructiveSql(statement)) return true
  const first = upper(sqlTokens(statement)[0])
  return first === 'PRAGMA' || first === 'ATTACH' || first === 'DETACH'
    || first === 'VACUUM' || first === 'REINDEX' || first === 'ROLLBACK'
    || first === 'SAVEPOINT' || first === 'RELEASE'
}

export function parseSqlRestore(text: string, overrides?: Partial<ImportBudget>): SqlRestorePlan {
  const budget = importBudget(overrides)
  const source = text.replace(/^\uFEFF/, '')
  const bytes = textEncoder.encode(source).byteLength
  if (bytes > budget.maxBytes) throw new Error(`SQL import byte budget exceeded (${bytes}/${budget.maxBytes}).`)
  assertCompleteSqlText(source)
  const parsed = splitSqlStatements(source)
    .map((sql, sourceIndex) => ({ sql, sourceIndex }))
    .filter((statement) => sqlTokens(statement.sql).some((token) => token.type !== 'punct' || token.text !== ';'))
  const statements = parsed.map(({ sql }) => ({ sql }))
  const sourceIndexes = parsed.map(({ sourceIndex }) => sourceIndex)
  if (statements.length === 0) throw new Error('The SQL file has no statements to restore.')
  if (statements.length > budget.maxStatements) {
    throw new Error(`SQL import statement budget exceeded (${statements.length}/${budget.maxStatements}).`)
  }
  const dangerousIndexes = statements
    .map((statement, index) => isDangerousRestoreStatement(statement.sql) ? sourceIndexes[index]! : -1)
    .filter((index) => index >= 0)
  return { statements, sourceIndexes, dangerousIndexes, bytes }
}

export function prepareSqlRestoreStatements(plan: SqlRestorePlan): PreparedSqlRestore {
  const statements: StudioStatement[] = []
  const sourceIndexes: number[] = []
  for (let index = 0; index < plan.statements.length; index++) {
    const statement = plan.statements[index]!
    const first = upper(sqlTokens(statement.sql)[0])
    if (first === 'ROLLBACK' || first === 'SAVEPOINT' || first === 'RELEASE') {
      throw new Error(`${first} cannot be used by the restore wizard.`)
    }
    if (isTransactionWrapper(statement.sql) || isForeignKeyToggle(statement.sql)) continue
    statements.push(statement)
    sourceIndexes.push(plan.sourceIndexes[index] ?? index)
  }
  if (statements.length === 0) throw new Error('The SQL file has no statements to restore after removing transaction wrappers.')
  return { statements, sourceIndexes }
}

export type DataExecutionMode = 'transaction' | 'batch'

export interface DataStatementFailure {
  index: number | null
  sql: string
  message: string
}

export interface DataExecutionOutcome {
  mode: DataExecutionMode
  completed: number
  results: QueryResult[]
  failures: DataStatementFailure[]
  cancelled: boolean
  committed: boolean
}

export interface DataExecutionOptions {
  mode: DataExecutionMode
  signal?: AbortSignal
  shouldCancel?: () => boolean
  onProgress?: (done: number, total: number) => void
  confirmProduction?: boolean
  foreignKeysOff?: boolean
  sourceIndexes?: readonly number[]
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function errorStatementIndex(error: unknown): number | null {
  const direct = (error as { statementIndex?: unknown } | null)?.statementIndex
  const details = (error as { details?: { statementIndex?: unknown } | null } | null)?.details?.statementIndex
  const index = typeof direct === 'number' ? direct : details
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index + 1 : null
}

export function sourceStatementIndex(sourceIndexes: readonly number[] | undefined, preparedIndex: number, fallback: number): number {
  const sourceIndex = sourceIndexes?.[preparedIndex]
  return typeof sourceIndex === 'number' && Number.isSafeInteger(sourceIndex) && sourceIndex >= 0 ? sourceIndex + 1 : fallback
}

export async function executeDataStatements(
  driver: Pick<StudioDriver, 'query' | 'transaction'>,
  statements: readonly StudioStatement[],
  options: DataExecutionOptions,
): Promise<DataExecutionOutcome> {
  if (statements.length === 0) throw new Error('There are no statements to execute.')
  if (statements.some((statement) => !statement.sql.trim())) throw new Error('An empty SQL statement cannot be executed.')
  const maxStatements = options.mode === 'transaction' ? MAX_TRANSACTION_STATEMENTS : DEFAULT_IMPORT_BUDGET.maxStatements
  if (statements.length > maxStatements) {
    throw new Error(`This operation needs more than ${maxStatements} statements; split it into smaller imports.`)
  }
  const outcome: DataExecutionOutcome = {
    mode: options.mode,
    completed: 0,
    results: [],
    failures: [],
    cancelled: options.shouldCancel?.() === true || options.signal?.aborted === true,
    committed: false,
  }
  if (outcome.cancelled) {
    options.onProgress?.(0, statements.length)
    return outcome
  }
  const queryOptions: StudioQueryOptions = {
    confirmProduction: options.confirmProduction ?? true,
    ...(options.signal ? { signal: options.signal } : {}),
  }
  if (options.mode === 'transaction') {
    try {
      await driver.transaction([...statements], {
        ...queryOptions,
        ...(options.foreignKeysOff ? { foreignKeysOff: true } : {}),
      })
      outcome.completed = statements.length
      outcome.committed = true
      outcome.cancelled = options.shouldCancel?.() === true || options.signal?.aborted === true
      options.onProgress?.(outcome.completed, statements.length)
      return outcome
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) {
        outcome.cancelled = true
        options.onProgress?.(0, statements.length)
        return outcome
      }
      const preparedIndex = errorStatementIndex(error)
      const statement = preparedIndex === null ? undefined : statements[preparedIndex - 1]
      outcome.failures.push({
        index: preparedIndex === null ? null : sourceStatementIndex(options.sourceIndexes, preparedIndex - 1, preparedIndex),
        sql: statement?.sql ?? '',
        message: errorMessage(error),
      })
      options.onProgress?.(0, statements.length)
      return outcome
    }
  }

  for (let index = 0; index < statements.length; index++) {
    if (options.shouldCancel?.() || options.signal?.aborted) {
      outcome.cancelled = true
      break
    }
    const statement = statements[index]!
    try {
      outcome.results.push(await driver.query(statement.sql, statement.params, queryOptions))
      outcome.completed++
    } catch (error) {
      if (isAbortError(error) || options.signal?.aborted) {
        outcome.cancelled = true
        break
      }
      outcome.failures.push({ index: sourceStatementIndex(options.sourceIndexes, index, index + 1), sql: statement.sql, message: errorMessage(error) })
      break
    }
    options.onProgress?.(outcome.completed, statements.length)
  }
  return outcome
}

export type JsonImportFormat = 'json' | 'ndjson'

export interface ParsedJsonImport {
  format: JsonImportFormat
  columns: string[]
  rows: unknown[][]
  bytes: number
}

export function jsonObject(value: unknown, location: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${location} must be a JSON object.`)
  }
  return value as Record<string, unknown>
}

export function parseJsonImport(text: string, format: JsonImportFormat, overrides?: Partial<ImportBudget>): ParsedJsonImport {
  const budget = importBudget(overrides)
  const source = text.replace(/^\uFEFF/, '')
  const bytes = textEncoder.encode(source).byteLength
  if (bytes > budget.maxBytes) throw new Error(`JSON import byte budget exceeded (${bytes}/${budget.maxBytes}).`)
  let values: unknown[]
  if (format === 'json') {
    let parsed: unknown
    try {
      parsed = JSON.parse(source)
    } catch (error) {
      throw new Error(`Invalid JSON: ${errorMessage(error)}`)
    }
    if (!Array.isArray(parsed)) throw new Error('JSON import must contain an array of objects.')
    values = parsed
  } else {
    values = []
    const lines = source.split(/\r?\n/)
    for (let index = 0; index < lines.length; index++) {
      const line = lines[index]!.trim()
      if (!line) continue
      if (values.length >= budget.maxRows) throw new Error(`JSON import row budget exceeded (${budget.maxRows}/${budget.maxRows}).`)
      try {
        values.push(JSON.parse(line))
      } catch (error) {
        throw new Error(`Invalid NDJSON at line ${index + 1}: ${errorMessage(error)}`)
      }
    }
  }
  if (values.length === 0) throw new Error('The import file has no rows.')
  if (values.length > budget.maxRows) throw new Error(`JSON import row budget exceeded (${values.length}/${budget.maxRows}).`)
  const first = jsonObject(values[0], 'Row 1')
  const columns = Object.keys(first)
  if (columns.length === 0) throw new Error('JSON rows must contain at least one column.')
  if (columns.length > budget.maxColumns) throw new Error(`JSON import column budget exceeded (${columns.length}/${budget.maxColumns}).`)
  if (columns.some((column) => column.length === 0)) throw new Error('JSON column names cannot be empty.')
  const rows = values.map((value, index) => {
    const object = jsonObject(value, `Row ${index + 1}`)
    const keys = Object.keys(object)
    if (keys.length !== columns.length || keys.some((key) => !Object.prototype.hasOwnProperty.call(first, key))) {
      throw new Error(`JSON row ${index + 1} has different columns from the first row.`)
    }
    return columns.map((column) => object[column])
  })
  return { format, columns, rows, bytes }
}

export type SqliteAffinity = 'integer' | 'real' | 'text' | 'blob' | 'any'

export function sqliteAffinity(type: string): SqliteAffinity {
  const normalized = type.toUpperCase()
  if (normalized.includes('INT')) return 'integer'
  if (normalized.includes('CHAR') || normalized.includes('CLOB') || normalized.includes('TEXT')) return 'text'
  if (normalized.includes('BLOB')) return 'blob'
  if (normalized.length === 0) return 'any'
  if (normalized.includes('REAL') || normalized.includes('FLOA') || normalized.includes('DOUB')) return 'real'
  return 'any'
}

export function safeInteger(value: number): boolean {
  return Number.isSafeInteger(value)
}

export function numericString(value: string): number | null {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function mapJsonValue(value: unknown, column: ParsedTable['columns'][number], rowIndex: number): unknown {
  if (value === null) {
    if (column.notNull) throw new Error(`Row ${rowIndex + 1}: target column "${column.name}" is NOT NULL.`)
    return null
  }
  const affinity = sqliteAffinity(column.type)
  if (affinity === 'integer') {
    if (typeof value === 'boolean') return value ? 1 : 0
    if (typeof value === 'number' && safeInteger(value)) return value
    if (typeof value === 'string' && /^[+-]?\d+$/.test(value.trim()) && safeInteger(Number(value))) return Number(value)
  } else if (affinity === 'real') {
    if (typeof value === 'boolean') return value ? 1 : 0
    if (typeof value === 'number' && Number.isFinite(value)) return value
    if (typeof value === 'string') {
      const parsed = numericString(value)
      if (parsed !== null) return parsed
    }
  } else if (affinity === 'blob') {
    if (typeof value === 'string') {
      const hex = /^X'([0-9a-fA-F]*)'$/.exec(value)
      if (hex && hex[1]!.length % 2 === 0) return Uint8Array.from(hex[1]!.match(/../g) ?? [], (byte) => Number.parseInt(byte, 16))
    }
    if (Array.isArray(value) && value.every((byte) => Number.isInteger(byte) && byte >= 0 && byte <= 255)) {
      return Uint8Array.from(value)
    }
  } else {
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') return value
    return JSON.stringify(value)
  }
  throw new Error(`Row ${rowIndex + 1}: value cannot be mapped to target column "${column.name}" (${column.type || 'BLOB'}).`)
}

export function buildJsonImportStatements(
  table: ParsedTable,
  parsed: ParsedJsonImport,
  mappings: readonly string[],
): StudioStatement[] {
  if (parsed.rows.length === 0 || parsed.columns.length === 0) throw new Error('The import has no rows or columns.')
  if (mappings.length !== parsed.columns.length) throw new Error('Every JSON column must have a target mapping.')
  const byName = new Map(table.columns.map((column) => [column.name, column]))
  const targets: Array<{ sourceIndex: number; column: ParsedTable['columns'][number] }> = []
  const used = new Set<string>()
  mappings.forEach((target, sourceIndex) => {
    if (!target) return
    const column = byName.get(target)
    if (!column) throw new Error(`Target column "${target}" does not exist on table "${table.name}".`)
    if (column.generated) throw new Error(`Generated target column "${target}" cannot be imported.`)
    const normalized = target.toLowerCase()
    if (used.has(normalized)) throw new Error(`Target column "${target}" is used more than once.`)
    used.add(normalized)
    targets.push({ sourceIndex, column })
  })
  if (targets.length === 0) throw new Error('Map at least one column to a target column.')
  const rows = parsed.rows.map((row, rowIndex) => targets.map(({ sourceIndex, column }) => mapJsonValue(row[sourceIndex], column, rowIndex)))
  const statements = buildInsertStatements(table.name, targets.map(({ column }) => column.name), rows)
    .map((statement) => ({ sql: `${statement.sql};` }))
  const budget = importBudget()
  if (parsed.rows.length > budget.maxRows) throw new Error(`JSON import row budget exceeded (${parsed.rows.length}/${budget.maxRows}).`)
  if (statements.length > budget.maxStatements) throw new Error(`JSON import statement budget exceeded (${statements.length}/${budget.maxStatements}).`)
  const bytes = statements.reduce((total, statement) => total + textEncoder.encode(statement.sql).byteLength, 0)
  if (bytes > budget.maxBytes) throw new Error(`JSON import byte budget exceeded (${bytes}/${budget.maxBytes}).`)
  return statements
}
