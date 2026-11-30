import { sqlLiteral } from './export-utils'
import { isDestructiveSql, quoteIdent, splitSqlStatements } from '@shared/development/database/sql-utils'
import { MAX_TRANSACTION_STATEMENTS } from '@shared/development/database/types'
import type { ParsedTable, QueryResult, SchemaModel, TableIndexInfo } from '@shared/development/database/types'
import { isAbortError, type StudioDriver, type StudioQueryOptions, type StudioStatement } from './drivers'
import { isKeyword, tokenize, upper, type Token } from './schema-parse'

const MAX_ROWS_PER_CHUNK = 50
const MAX_CHARS_PER_CHUNK = 120_000
const MAX_REPORTED_ERRORS = 5
export const PAGE_SIZE = 500
export const MAX_TOTAL_BYTES = 16 * 1024 * 1024
export const MAX_DUMP_STATEMENTS = 5_000

export interface DataOperationBudget {
  maxRowsPerTable: number
  maxTotalRows: number
  maxBytes: number
  maxStatements: number
}

export const DEFAULT_TRANSFER_BUDGET: Readonly<DataOperationBudget> = Object.freeze({
  maxRowsPerTable: 5_000,
  maxTotalRows: 50_000,
  maxBytes: MAX_TOTAL_BYTES,
  maxStatements: MAX_TRANSACTION_STATEMENTS,
})

export const DEFAULT_DUMP_BUDGET: Readonly<DataOperationBudget> = Object.freeze({
  maxRowsPerTable: 20_000,
  maxTotalRows: 100_000,
  maxBytes: MAX_TOTAL_BYTES,
  maxStatements: MAX_DUMP_STATEMENTS,
})

export class DataTransferCancelledError extends Error {
  constructor() {
    super('The data operation was cancelled.')
    this.name = 'DataTransferCancelledError'
  }
}

export function buildRowInsert(table: string, columns: string[], row: unknown[]): string {
  return `INSERT INTO ${quoteIdent(table)} (${columns.map(quoteIdent).join(', ')}) VALUES (${columns.map((_, index) => sqlLiteral(row[index])).join(', ')})`
}

export function buildInsertManySql(table: string, columns: string[], rows: unknown[][]): string {
  return `INSERT INTO ${quoteIdent(table)} (${columns.map(quoteIdent).join(', ')}) VALUES ${rows.map((row) => `(${columns.map((_, index) => sqlLiteral(row[index])).join(', ')})`).join(', ')}`
}

function rowSize(columns: number, row: unknown[]): number {
  let size = 3
  for (let index = 0; index < columns; index++) {
    const value = row[index]
    if (value === null || value === undefined) size += 5
    else if (typeof value === 'string') size += value.length + 4
    else if (typeof value === 'number' || typeof value === 'boolean') size += 16
    else size += 64
  }
  return size
}

export function chunkInsertRows(columns: string[], rows: unknown[][]): unknown[][][] {
  const chunks: unknown[][][] = []
  let current: unknown[][] = []
  let chars = 0
  for (const row of rows) {
    const size = rowSize(columns.length, row)
    if (current.length > 0 && (current.length >= MAX_ROWS_PER_CHUNK || chars + size > MAX_CHARS_PER_CHUNK)) {
      chunks.push(current)
      current = []
      chars = 0
    }
    current.push(row)
    chars += size
  }
  if (current.length > 0) chunks.push(current)
  return chunks
}

export function buildInsertStatements(
  table: string,
  columns: string[],
  rows: unknown[][],
): StudioStatement[] {
  return chunkInsertRows(columns, rows).map((chunk) => ({
    sql: buildInsertManySql(table, columns, chunk),
  }))
}

export interface InsertOutcome {
  inserted: number
  failed: number
  errors: string[]
}

export async function insertRowsInChunks(
  driver: Pick<StudioDriver, 'query'>,
  table: string,
  columns: string[],
  rows: unknown[][],
  onProgress?: (done: number) => void,
  options?: StudioQueryOptions,
): Promise<InsertOutcome> {
  const outcome: InsertOutcome = { inserted: 0, failed: 0, errors: [] }
  if (rows.length === 0 || columns.length === 0) return outcome
  for (const chunk of chunkInsertRows(columns, rows)) {
    try {
      await driver.query(buildInsertManySql(table, columns, chunk), undefined, options)
      outcome.inserted += chunk.length
    } catch (error) {
      outcome.failed += chunk.length
      if (outcome.errors.length < MAX_REPORTED_ERRORS) {
        outcome.errors.push(error instanceof Error ? error.message : String(error))
      }
    }
    onProgress?.(outcome.inserted + outcome.failed)
  }
  return outcome
}

interface BudgetTracker {
  limits: DataOperationBudget
  rows: number
  bytes: number
  statements: number
  addRows(count: number): void
  addStatement(sql: string): void
}

const textEncoder = new TextEncoder()

function createBudgetTracker(defaults: Readonly<DataOperationBudget>, overrides?: Partial<DataOperationBudget>): BudgetTracker {
  const limits = { ...defaults, ...overrides }
  for (const [name, value] of Object.entries(limits)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid data operation budget: ${name}`)
  }
  const tracker: BudgetTracker = {
    limits,
    rows: 0,
    bytes: 0,
    statements: 0,
    addRows(count) {
      tracker.rows += count
      if (tracker.rows > limits.maxTotalRows) {
        throw new Error(`Total row budget exceeded (${tracker.rows}/${limits.maxTotalRows}).`)
      }
    },
    addStatement(sql) {
      tracker.statements += 1
      tracker.bytes += textEncoder.encode(sql).byteLength
      if (tracker.statements > limits.maxStatements) {
        throw new Error(`Statement budget exceeded (${tracker.statements}/${limits.maxStatements}).`)
      }
      if (tracker.bytes > limits.maxBytes) {
        throw new Error(`Byte budget exceeded (${tracker.bytes}/${limits.maxBytes}).`)
      }
    },
  }
  return tracker
}

function checkCancelled(shouldCancel?: () => boolean): void {
  if (shouldCancel?.()) throw new DataTransferCancelledError()
}

function requireCompleteSchema(schema: SchemaModel): void {
  if (schema.truncated) throw new Error('Schema is truncated; a complete transfer or dump cannot be built.')
}

function normalizedName(name: string): string {
  return name.toLowerCase()
}

function stableTopology<T>(items: T[], nameOf: (item: T) => string, dependenciesOf: (item: T) => string[], cycleLabel = 'Dependency'): T[] {
  const byName = new Map(items.map((item) => [normalizedName(nameOf(item)), item]))
  if (byName.size !== items.length) throw new Error('Schema contains duplicate object names.')
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const ordered: T[] = []
  const visit = (item: T): void => {
    const name = normalizedName(nameOf(item))
    if (visited.has(name)) return
    if (visiting.has(name)) throw new Error(`${cycleLabel} cycle detected involving "${nameOf(item)}".`)
    visiting.add(name)
    for (const dependency of dependenciesOf(item)) {
      const parent = byName.get(normalizedName(dependency))
      if (parent && normalizedName(nameOf(parent)) !== name) visit(parent)
    }
    visiting.delete(name)
    visited.add(name)
    ordered.push(item)
  }
  for (const item of items) visit(item)
  return ordered
}

export function orderTablesByForeignKeys(tables: ParsedTable[]): ParsedTable[] {
  return stableTopology(
    tables,
    (table) => table.name,
    (table) => table.columns.flatMap((column) => column.references ? [column.references.table] : []),
    'Foreign-key',
  )
}

interface SchemaObject {
  name: string
  sql: string
  table?: string
}

function collectCteNames(tokens: Token[]): Set<string> {
  const names = new Set<string>()
  for (let index = 0; index < tokens.length; index++) {
    if (!isKeyword(tokens[index], 'WITH')) continue
    let cursor = index + 1
    if (isKeyword(tokens[cursor], 'RECURSIVE')) cursor++
    while (tokens[cursor]?.type === 'ident') {
      names.add(normalizedName(tokens[cursor]!.text))
      cursor++
      if (tokens[cursor]?.text === '(') {
        let depth = 0
        do {
          if (tokens[cursor]?.text === '(') depth++
          if (tokens[cursor]?.text === ')') depth--
          cursor++
        } while (cursor < tokens.length && depth > 0)
      }
      if (!isKeyword(tokens[cursor], 'AS') || tokens[cursor + 1]?.text !== '(') break
      cursor += 2
      let depth = 0
      do {
        if (tokens[cursor]?.text === '(') depth++
        if (tokens[cursor]?.text === ')') depth--
        cursor++
      } while (cursor < tokens.length && depth > 0)
      if (tokens[cursor]?.text !== ',') break
      cursor++
    }
  }
  return names
}

function objectNameAt(tokens: Token[], start: number): string | null {
  let cursor = start
  if (isKeyword(tokens[cursor], 'OR') && tokens[cursor + 1]?.type === 'ident') cursor += 2
  if (tokens[cursor]?.type !== 'ident') return null
  let name = tokens[cursor]!.text
  while (tokens[cursor + 1]?.text === '.' && tokens[cursor + 2]?.type === 'ident') {
    name = tokens[cursor + 2]!.text
    cursor += 2
  }
  return name
}

function schemaObjectDependencies(object: SchemaObject, knownNames: Set<string>): Set<string> {
  const tokens = tokenize(object.sql)
  const cteNames = collectCteNames(tokens)
  const dependencies = new Set<string>()
  if (object.table) {
    const owner = normalizedName(object.table)
    if (knownNames.has(owner)) dependencies.add(owner)
  }
  for (let index = 0; index < tokens.length; index++) {
    const keyword = isKeyword(tokens[index], 'FROM')
      || isKeyword(tokens[index], 'JOIN')
      || isKeyword(tokens[index], 'INTO')
      || isKeyword(tokens[index], 'UPDATE')
      || isKeyword(tokens[index], 'REFERENCES')
    if (!keyword) continue
    const name = objectNameAt(tokens, index + 1)
    if (!name) continue
    const normalized = normalizedName(name)
    if (knownNames.has(normalized) && !cteNames.has(normalized)) dependencies.add(normalized)
  }
  return dependencies
}

export interface MigrationObjects {
  indexes: TableIndexInfo[]
  views: SchemaModel['views']
  triggers: SchemaModel['triggers']
}

export function selectMigrationObjects(schema: SchemaModel, tableNames: string[]): MigrationObjects {
  const selectedTables = new Set(tableNames.map(normalizedName))
  const selectedObjects = new Set(selectedTables)
  const knownNames = new Set([...schema.tables, ...schema.views].map((object) => normalizedName(object.name)))
  const viewDependencies = new Map(schema.views.map((view) => [normalizedName(view.name), schemaObjectDependencies(view, knownNames)]))
  const allTablesSelected = schema.tables.every((table) => selectedTables.has(normalizedName(table.name)))
  if (allTablesSelected) {
    for (const view of schema.views) selectedObjects.add(normalizedName(view.name))
  } else {
    let changed = true
    while (changed) {
      changed = false
      for (const view of schema.views) {
        const name = normalizedName(view.name)
        if (selectedObjects.has(name)) continue
        const dependencies = viewDependencies.get(name) ?? new Set<string>()
        if ([...dependencies].some((dependency) => selectedObjects.has(dependency))) {
          selectedObjects.add(name)
          changed = true
        }
      }
    }
  }

  const views = stableTopology(
    schema.views.filter((view) => selectedObjects.has(normalizedName(view.name))),
    (view) => view.name,
    (view) => [...(viewDependencies.get(normalizedName(view.name)) ?? [])],
  )
  const triggers = stableTopology(
    schema.triggers.filter((trigger) => {
      if (trigger.table) return selectedObjects.has(normalizedName(trigger.table))
      return [...schemaObjectDependencies(trigger, knownNames)].some((dependency) => selectedObjects.has(dependency))
    }),
    (trigger) => trigger.name,
    (trigger) => [...schemaObjectDependencies(trigger, knownNames)],
  )
  return {
    indexes: schema.indexes.filter((index) => index.table && selectedTables.has(normalizedName(index.table)) && index.sql),
    views,
    triggers,
  }
}

interface PaginationKey {
  expressions: string[]
  resultColumns: string[]
  rowidAlias: string | null
}

function paginationKey(table: ParsedTable): PaginationKey {
  const primaryKey = table.columns
    .filter((column) => column.pk)
    .sort((a, b) => a.pkPosition - b.pkPosition)
  if (primaryKey.length > 0 && (table.withoutRowid || primaryKey.every((column) => column.notNull))) {
    return {
      expressions: primaryKey.map((column) => quoteIdent(column.name)),
      resultColumns: primaryKey.map((column) => column.name),
      rowidAlias: null,
    }
  }
  if (table.withoutRowid) throw new Error(`Table "${table.name}" has no usable primary key for keyset pagination.`)
  const columnNames = new Set(table.columns.map((column) => normalizedName(column.name)))
  const rowidAlias = ['rowid', '_rowid_', 'oid'].find((name) => !columnNames.has(name))
  if (!rowidAlias) throw new Error(`Table "${table.name}" has no unique pagination key.`)
  return { expressions: [quoteIdent(rowidAlias)], resultColumns: [rowidAlias], rowidAlias }
}

export interface KeysetPageSql {
  sql: string
  params: unknown[]
  cursorColumns: string[]
  rowidAlias: string | null
}

export function buildKeysetPageSql(table: ParsedTable, cursor?: unknown[], pageSize = PAGE_SIZE): KeysetPageSql {
  if (!Number.isSafeInteger(pageSize) || pageSize <= 0) throw new Error('Page size must be a positive integer.')
  const key = paginationKey(table)
  const params: unknown[] = []
  let where = ''
  if (cursor) {
    if (cursor.length !== key.expressions.length) throw new Error(`Invalid keyset cursor for table "${table.name}".`)
    if (key.rowidAlias) {
      where = ` WHERE ${key.expressions[0]} > ?`
      params.push(cursor[0])
    } else {
      const branches = key.expressions.map((expression, index) => {
        const prefix = key.expressions.slice(0, index).map((previous, prefixIndex) => {
          params.push(cursor[prefixIndex])
          return `${previous} IS ?`
        })
        params.push(cursor[index])
        return `(${[...prefix, `${expression} > ?`].join(' AND ')})`
      })
      where = ` WHERE ${branches.join(' OR ')}`
    }
  }
  const selection = key.rowidAlias
    ? `SELECT *, ${quoteIdent(key.rowidAlias)} AS ${quoteIdent(key.rowidAlias)}`
    : 'SELECT *'
  return {
    sql: `${selection} FROM ${quoteIdent(table.name)}${where} ORDER BY ${key.expressions.join(', ')} LIMIT ${pageSize}`,
    params,
    cursorColumns: key.resultColumns,
    rowidAlias: key.rowidAlias,
  }
}

interface TablePage {
  columns: string[]
  rows: unknown[][]
  cursor: unknown[]
  hasMore: boolean
}

async function queryTablePage(
  driver: Pick<StudioDriver, 'query'>,
  table: ParsedTable,
  cursor: unknown[] | undefined,
  expectedColumns: string[] | undefined,
  shouldCancel?: () => boolean,
): Promise<TablePage> {
  checkCancelled(shouldCancel)
  const page = buildKeysetPageSql(table, cursor)
  const result = await driver.query(page.sql, page.params)
  checkCancelled(shouldCancel)
  if (result.truncated) throw new Error(`Result for table "${table.name}" was truncated; the data operation cannot complete.`)
  if (result.rows.length > PAGE_SIZE) throw new Error(`Result for table "${table.name}" exceeded the requested page size.`)
  const cursorIndexes = page.cursorColumns.map((column) => result.columns.indexOf(column))
  if (cursorIndexes.some((index) => index < 0)) throw new Error(`Table "${table.name}" did not return its pagination key.`)
  for (const row of result.rows) {
    if (row.length !== result.columns.length) throw new Error(`Incomplete row returned for table "${table.name}".`)
  }
  const rowidIndex = page.rowidAlias ? result.columns.indexOf(page.rowidAlias) : -1
  const dataIndexes = result.columns.map((_, index) => index).filter((index) => index !== rowidIndex)
  const columns = dataIndexes.map((index) => result.columns[index]!)
  if (expectedColumns && (expectedColumns.length !== columns.length || expectedColumns.some((column, index) => column !== columns[index]))) {
    throw new Error(`Columns for table "${table.name}" changed during pagination.`)
  }
  if (columns.length === 0) throw new Error(`Table "${table.name}" has no transferable columns.`)
  const rows = result.rows.map((row) => dataIndexes.map((index) => row[index]))
  const last = result.rows.at(-1)
  return {
    columns,
    rows,
    cursor: last ? cursorIndexes.map((index) => last[index]) : [],
    hasMore: result.rows.length === PAGE_SIZE,
  }
}

function appendStatement(statements: StudioStatement[], budget: BudgetTracker, sql: string): void {
  budget.addStatement(sql)
  statements.push({ sql })
}

async function appendTableRows(
  driver: Pick<StudioDriver, 'query'>,
  table: ParsedTable,
  budget: BudgetTracker,
  append: (sql: string) => void | Promise<void>,
  shouldCancel?: () => boolean,
): Promise<number> {
  let cursor: unknown[] | undefined
  let expectedColumns: string[] | undefined
  let previousCursor: string | undefined
  let written = 0
  for (;;) {
    const page = await queryTablePage(driver, table, cursor, expectedColumns, shouldCancel)
    if (written + page.rows.length > budget.limits.maxRowsPerTable) {
      throw new Error(`Row budget exceeded for table "${table.name}" (${budget.limits.maxRowsPerTable} rows).`)
    }
    budget.addRows(page.rows.length)
    for (const statement of buildInsertStatements(table.name, page.columns, page.rows)) await append(statement.sql)
    written += page.rows.length
    if (!page.hasMore) return written
    const signature = page.cursor.map((value) => sqlLiteral(value)).join(',')
    if (previousCursor === signature) throw new Error(`Pagination key for table "${table.name}" did not advance.`)
    previousCursor = signature
    cursor = page.cursor
    expectedColumns = page.columns
  }
}

function autoIncrementTables(tables: ParsedTable[]): ParsedTable[] {
  return tables.filter((table) => table.columns.some((column) => column.autoIncrement))
}

async function readSequenceRows(
  driver: Pick<StudioDriver, 'query'>,
  tables: ParsedTable[],
  budget: BudgetTracker,
  shouldCancel?: () => boolean,
): Promise<unknown[][]> {
  if (tables.length === 0) return []
  const names = tables.map((table) => table.name)
  const selectedNames = new Set(names.map(normalizedName))
  const placeholders = names.map(() => '?').join(', ')
  const rows: unknown[][] = []
  let cursor: string | undefined
  for (;;) {
    checkCancelled(shouldCancel)
    const conditions = [`"name" IN (${placeholders})`]
    const params: unknown[] = [...names]
    if (cursor !== undefined) {
      conditions.push('"name" > ?')
      params.push(cursor)
    }
    const result = await driver.query(
      `SELECT "name", "seq" FROM "sqlite_sequence" WHERE ${conditions.join(' AND ')} ORDER BY "name" LIMIT ${PAGE_SIZE}`,
      params,
    )
    checkCancelled(shouldCancel)
    if (result.truncated) throw new Error('Result for sqlite_sequence was truncated; the data operation cannot complete.')
    if (result.rows.length > PAGE_SIZE) throw new Error('Result for sqlite_sequence exceeded the requested page size.')
    const nameIndex = result.columns.indexOf('name')
    const seqIndex = result.columns.indexOf('seq')
    if (nameIndex < 0 || seqIndex < 0) throw new Error('sqlite_sequence did not return its name and seq columns.')
    for (const row of result.rows) {
      if (row.length !== 2 || typeof row[nameIndex] !== 'string' || !selectedNames.has(normalizedName(row[nameIndex]!))) {
        throw new Error('Incomplete row returned for sqlite_sequence.')
      }
    }
    budget.addRows(result.rows.length)
    rows.push(...result.rows)
    if (result.rows.length < PAGE_SIZE) return rows
    const nextCursor = result.rows.at(-1)?.[nameIndex]
    if (typeof nextCursor !== 'string' || nextCursor === cursor) throw new Error('sqlite_sequence pagination did not advance.')
    cursor = nextCursor
  }
}

function sequenceStatements(tables: ParsedTable[], rows: unknown[][]): string[] {
  if (tables.length === 0) return []
  const names = tables.map((table) => table.name)
  const selectedNames = new Set(names.map(normalizedName))
  return [
    `DELETE FROM ${quoteIdent('sqlite_sequence')} WHERE ${quoteIdent('name')} IN (${names.map(sqlLiteral).join(', ')})`,
    ...rows.map((row) => {
      const name = row[0]
      if (typeof name !== 'string' || !selectedNames.has(normalizedName(name))) throw new Error('Unexpected sqlite_sequence row.')
      return `INSERT INTO ${quoteIdent('sqlite_sequence')} (${quoteIdent('name')}, ${quoteIdent('seq')}) VALUES (${sqlLiteral(name)}, ${sqlLiteral(row[1])})`
    }),
  ]
}

export interface TransferPlanOptions {
  includeStructure: boolean
  includeData: boolean
  budget?: Partial<DataOperationBudget>
  shouldCancel?: () => boolean
  onProgress?: (table: string, index: number, total: number) => void
}

export interface TransferPlan {
  statements: StudioStatement[]
  rowsByTable: Map<string, number>
  tableOrder: string[]
}

function selectedTables(schema: SchemaModel, names: string[]): ParsedTable[] {
  const uniqueNames = [...new Set(names)]
  const byName = new Map(schema.tables.map((table) => [normalizedName(table.name), table]))
  if (byName.size !== schema.tables.length) throw new Error('Schema contains duplicate table names.')
  return uniqueNames.map((name) => {
    const table = byName.get(normalizedName(name))
    if (!table) throw new Error(`Table "${name}" is missing from the schema.`)
    return table
  })
}

function normalizedStatement(sql: string): string {
  return sql.trim().replace(/;+$/, '')
}

export async function buildTransferPlan(
  driver: Pick<StudioDriver, 'query'>,
  schema: SchemaModel,
  tableNames: string[],
  options: TransferPlanOptions,
): Promise<TransferPlan> {
  checkCancelled(options.shouldCancel)
  requireCompleteSchema(schema)
  if (!options.includeStructure && !options.includeData) throw new Error('A transfer must include structure or data.')
  const budget = createBudgetTracker(DEFAULT_TRANSFER_BUDGET, options.budget)
  const selected = selectedTables(schema, tableNames)
  const tables = options.includeData ? orderTablesByForeignKeys(selected) : selected
  const statements: StudioStatement[] = []
  const rowsByTable = new Map<string, number>()

  if (options.includeStructure) {
    for (let index = 0; index < tables.length; index++) {
      checkCancelled(options.shouldCancel)
      const table = tables[index]!
      if (!options.includeData) options.onProgress?.(table.name, index, tables.length)
      if (!table.sql.trim()) throw new Error(`No CREATE statement for table "${table.name}"; structure cannot be transferred.`)
      appendStatement(statements, budget, normalizedStatement(table.sql))
    }
  }
  if (options.includeData) {
    for (let index = 0; index < tables.length; index++) {
      checkCancelled(options.shouldCancel)
      const table = tables[index]!
      options.onProgress?.(table.name, index, tables.length)
      const rows = await appendTableRows(driver, table, budget, (sql) => appendStatement(statements, budget, sql), options.shouldCancel)
      rowsByTable.set(table.name, rows)
    }
    const sequenceTables = autoIncrementTables(tables)
    const sequenceRows = await readSequenceRows(driver, sequenceTables, budget, options.shouldCancel)
    for (const sql of sequenceStatements(sequenceTables, sequenceRows)) appendStatement(statements, budget, sql)
  }
  if (options.includeStructure) {
    const objects = selectMigrationObjects(schema, tables.map((table) => table.name))
    for (const index of objects.indexes) {
      if (!index.sql?.trim()) throw new Error(`No CREATE statement for index "${index.name}".`)
      appendStatement(statements, budget, normalizedStatement(index.sql))
    }
    for (const view of objects.views) {
      if (!view.sql.trim()) throw new Error(`No CREATE statement for view "${view.name}".`)
      appendStatement(statements, budget, normalizedStatement(view.sql))
    }
    for (const trigger of objects.triggers) {
      if (!trigger.sql.trim()) throw new Error(`No CREATE statement for trigger "${trigger.name}".`)
      appendStatement(statements, budget, normalizedStatement(trigger.sql))
    }
  }
  checkCancelled(options.shouldCancel)
  return { statements, rowsByTable, tableOrder: tables.map((table) => table.name) }
}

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

function importBudget(overrides?: Partial<ImportBudget>): ImportBudget {
  const budget = { ...DEFAULT_IMPORT_BUDGET, ...overrides }
  for (const [name, value] of Object.entries(budget)) {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error(`Invalid import budget: ${name}`)
  }
  return budget
}

function assertCompleteSqlText(text: string): void {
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

function sqlTokens(statement: string): Token[] {
  return tokenize(statement)
}

function isTransactionWrapper(statement: string): boolean {
  const first = upper(sqlTokens(statement)[0])
  return first === 'BEGIN' || first === 'COMMIT' || first === 'END'
}

function isForeignKeyToggle(statement: string): boolean {
  const tokens = sqlTokens(statement)
  if (upper(tokens[0]) !== 'PRAGMA') return false
  const name = tokens[1]?.text.toLowerCase()
  return (name === 'foreign_keys' || (name === 'main' && tokens[2]?.text === '.' && tokens[3]?.text.toLowerCase() === 'foreign_keys'))
    && tokens.some((token) => token.text === '=')
}

function isDangerousRestoreStatement(statement: string): boolean {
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

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function errorStatementIndex(error: unknown): number | null {
  const direct = (error as { statementIndex?: unknown } | null)?.statementIndex
  const details = (error as { details?: { statementIndex?: unknown } | null } | null)?.details?.statementIndex
  const index = typeof direct === 'number' ? direct : details
  return typeof index === 'number' && Number.isInteger(index) && index >= 0 ? index + 1 : null
}

function sourceStatementIndex(sourceIndexes: readonly number[] | undefined, preparedIndex: number, fallback: number): number {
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

function jsonObject(value: unknown, location: string): Record<string, unknown> {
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

type SqliteAffinity = 'integer' | 'real' | 'text' | 'blob' | 'any'

function sqliteAffinity(type: string): SqliteAffinity {
  const normalized = type.toUpperCase()
  if (normalized.includes('INT')) return 'integer'
  if (normalized.includes('CHAR') || normalized.includes('CLOB') || normalized.includes('TEXT')) return 'text'
  if (normalized.includes('BLOB')) return 'blob'
  if (normalized.length === 0) return 'any'
  if (normalized.includes('REAL') || normalized.includes('FLOA') || normalized.includes('DOUB')) return 'real'
  return 'any'
}

function safeInteger(value: number): boolean {
  return Number.isSafeInteger(value)
}

function numericString(value: string): number | null {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

function mapJsonValue(value: unknown, column: ParsedTable['columns'][number], rowIndex: number): unknown {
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
