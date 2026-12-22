/** Table order, migration objects, paginated queries, and transfer plan for database transfer. */
import { sqlLiteral } from './export-utils'
import { PAGE_SIZE, checkCancelled, createBudgetTracker, DEFAULT_TRANSFER_BUDGET, type DataOperationBudget, type BudgetTracker, buildInsertStatements } from './transfer-insert'
import { quoteIdent } from '@shared/development/database/sql-utils'

import type { ParsedTable, SchemaModel, TableIndexInfo } from '@shared/development/database/types'
import { type StudioDriver, type StudioStatement } from './drivers'
import { isKeyword, tokenize, type Token } from './schema-parse'

export function requireCompleteSchema(schema: SchemaModel): void {
  if (schema.truncated) throw new Error('Schema is truncated; a complete transfer or dump cannot be built.')
}

export function normalizedName(name: string): string {
  return name.toLowerCase()
}

export function stableTopology<T>(items: T[], nameOf: (item: T) => string, dependenciesOf: (item: T) => string[], cycleLabel = 'Dependency'): T[] {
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

export interface SchemaObject {
  name: string
  sql: string
  table?: string
}

export function collectCteNames(tokens: Token[]): Set<string> {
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

export function objectNameAt(tokens: Token[], start: number): string | null {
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

export function schemaObjectDependencies(object: SchemaObject, knownNames: Set<string>): Set<string> {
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

export interface PaginationKey {
  expressions: string[]
  resultColumns: string[]
  rowidAlias: string | null
}

export function paginationKey(table: ParsedTable): PaginationKey {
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

export interface TablePage {
  columns: string[]
  rows: unknown[][]
  cursor: unknown[]
  hasMore: boolean
}

export async function queryTablePage(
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

export function appendStatement(statements: StudioStatement[], budget: BudgetTracker, sql: string): void {
  budget.addStatement(sql)
  statements.push({ sql })
}

export async function appendTableRows(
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

export function autoIncrementTables(tables: ParsedTable[]): ParsedTable[] {
  return tables.filter((table) => table.columns.some((column) => column.autoIncrement))
}

export async function readSequenceRows(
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

export function sequenceStatements(tables: ParsedTable[], rows: unknown[][]): string[] {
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

export function selectedTables(schema: SchemaModel, names: string[]): ParsedTable[] {
  const uniqueNames = [...new Set(names)]
  const byName = new Map(schema.tables.map((table) => [normalizedName(table.name), table]))
  if (byName.size !== schema.tables.length) throw new Error('Schema contains duplicate table names.')
  return uniqueNames.map((name) => {
    const table = byName.get(normalizedName(name))
    if (!table) throw new Error(`Table "${name}" is missing from the schema.`)
    return table
  })
}

export function normalizedStatement(sql: string): string {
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
