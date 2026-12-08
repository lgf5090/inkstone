import type {
  ParsedColumn,
  ParsedTable,
  RawSchemaObject,
  SchemaModel,
  TableDataOptions,
  TableIndexInfo,
} from '@shared/development/database/types'
import { MAX_QUERY_ROWS } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import type { StudioDriver } from './drivers'
import { isKeyword, parseCreateTable, parseIndexesFromSchema, tokenize, upper } from './schema-parse'
import { SQLITE_ROWID_ALIASES, type SqliteRowidAlias } from './row-ops'

const SQLITE_INTERNAL_OBJECTS = new Set([
  'sqlite_master',
  'sqlite_schema',
  'sqlite_temp_schema',
  'sqlite_sequence',
  'sqlite_stat1',
  'sqlite_stat2',
  'sqlite_stat3',
  'sqlite_stat4',
])
const D1_INTERNAL_OBJECTS = new Set([...SQLITE_INTERNAL_OBJECTS, '_cf_kv', '_cf_metadata'])

const TABLE_COLUMNS_SQL = `SELECT m.name AS table_name, x.name AS column_name, x.type AS column_type,
  x."notnull" AS column_not_null, x.dflt_value AS column_default, x.pk AS column_pk, x.hidden AS column_hidden
  FROM sqlite_master AS m JOIN pragma_table_xinfo(m.name) AS x
  WHERE m.type = 'table'
  ORDER BY m.name, x.cid`

function pragmaColumn(row: Record<string, unknown>): ParsedColumn {
  const hidden = Number(row.column_hidden ?? 0)
  const primaryKey = Number(row.column_pk ?? 0)
  return {
    name: String(row.column_name ?? ''),
    type: String(row.column_type ?? ''),
    notNull: Number(row.column_not_null ?? 0) === 1,
    pk: primaryKey > 0,
    pkPosition: primaryKey,
    default: row.column_default === null || row.column_default === undefined ? null : String(row.column_default),
    unique: false,
    generated: hidden === 2 || hidden === 3 ? 'GENERATED' : null,
    autoIncrement: false,
  }
}

function columnsFromRows(rows: unknown[][], columns: string[]): Map<string, ParsedColumn[]> {
  const tableIndex = columns.indexOf('table_name')
  if (tableIndex < 0) return new Map()
  const result = new Map<string, ParsedColumn[]>()
  for (const row of rows) {
    const record: Record<string, unknown> = {}
    columns.forEach((column, index) => { record[column] = row[index] })
    const table = String(row[tableIndex] ?? '')
    if (!table) continue
    const parsed = pragmaColumn(record)
    if (!parsed.name) continue
    const list = result.get(table)
    if (list) list.push(parsed)
    else result.set(table, [parsed])
  }
  return result
}

async function readColumnsByPragma(
  driver: StudioDriver,
  tables: readonly string[],
): Promise<Map<string, ParsedColumn[]>> {
  try {
    const result = await driver.query(TABLE_COLUMNS_SQL)
    return columnsFromRows(result.rows, result.columns)
  } catch (error) {
    console.warn('[inkstone] Bulk table column introspection failed; falling back to per-table queries', error)
  }
  const columns = new Map<string, ParsedColumn[]>()
  for (const table of tables) {
    try {
      const result = await driver.query('SELECT * FROM pragma_table_xinfo(?)', [table])
      const parsed = result.rows
        .map((row) => {
          const record: Record<string, unknown> = {}
          result.columns.forEach((column, index) => { record[column] = row[index] })
          return {
            name: String(record.name ?? ''),
            type: String(record.type ?? ''),
            notNull: Number(record.notnull ?? 0) === 1,
            pk: Number(record.pk ?? 0),
            default: record.dflt_value === null || record.dflt_value === undefined ? null : String(record.dflt_value),
            generated: Number(record.hidden ?? 0) === 2 || Number(record.hidden ?? 0) === 3 ? 'GENERATED' : null,
          }
        })
        .filter((column) => column.name)
        .map((column): ParsedColumn => ({
          name: column.name,
          type: column.type,
          notNull: column.notNull,
          pk: column.pk > 0,
          pkPosition: column.pk,
          default: column.default,
          unique: false,
          generated: column.generated,
          autoIncrement: false,
        }))
      if (parsed.length > 0) columns.set(table, parsed)
    } catch (error) {
      console.warn(`[inkstone] Table column introspection failed for ${table}`, error)
    }
  }
  return columns
}

function fallbackTable(object: RawSchemaObject, columns: ParsedColumn[] | undefined): ParsedTable {
  const sql = object.sql ?? ''
  return {
    name: object.name,
    sql,
    columns: columns ?? [],
    tableConstraints: [],
    withoutRowid: /\bWITHOUT\s+ROWID\b/i.test(sql),
    strict: /\bSTRICT\b/i.test(sql),
    unparsed: true,
  }
}

export async function loadSchema(driver: StudioDriver): Promise<SchemaModel> {
  const result = await driver.query(
    'SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name',
  )
  const internalObjects = driver.type === 'd1' ? D1_INTERNAL_OBJECTS : SQLITE_INTERNAL_OBJECTS
  const objects: RawSchemaObject[] = result.rows
    .map((row) => ({
      type: String(row[0] ?? ''),
      name: String(row[1] ?? ''),
      tbl_name: String(row[2] ?? ''),
      sql: row[3] == null ? null : String(row[3]),
    }))
    .filter((object) => (
      !internalObjects.has(object.name.toLowerCase())
      && !internalObjects.has(object.tbl_name.toLowerCase())
    ))

  const tables: ParsedTable[] = []
  const unparsed: RawSchemaObject[] = []
  const views: { name: string; sql: string; table?: string }[] = []
  const triggers: { name: string; sql: string; table?: string }[] = []

  for (const object of objects) {
    if (object.type === 'table') {
      const parsed = object.sql ? parseCreateTable(object.sql) : null
      if (parsed) tables.push(parsed)
      else unparsed.push(object)
    } else if (object.type === 'view') {
      if (object.sql) views.push({ name: object.name, sql: object.sql, table: object.tbl_name })
    } else if (object.type === 'trigger') {
      if (object.sql) triggers.push({ name: object.name, sql: object.sql, table: object.tbl_name })
    }
  }

  // Virtual tables and `CREATE TABLE ... AS SELECT` have no column list for the DDL parser.
  // SQLite itself can describe them, so read the columns through pragmas instead of failing the
  // whole schema: one table the parser does not understand must not hide every other table.
  const pragmaColumns = unparsed.length > 0
    ? await readColumnsByPragma(driver, unparsed.map((object) => object.name))
    : new Map<string, ParsedColumn[]>()
  for (const object of unparsed) {
    tables.push(fallbackTable(object, pragmaColumns.get(object.name)))
  }

  const indexes: TableIndexInfo[] = parseIndexesFromSchema(objects)
  return {
    tables,
    views,
    triggers,
    indexes,
    ...(result.truncated ? { truncated: true } : {}),
    ...(unparsed.length > 0 ? { unparsedTables: unparsed.map((object) => object.name) } : {}),
  }
}

export function buildTableDataSql(
  table: string,
  options: TableDataOptions,
  knownColumns: string[],
): { sql: string; params: unknown[] } {
  const parts: string[] = [`SELECT * FROM ${quoteIdent(table)}`]
  const params: unknown[] = []

  if (options.whereSql) {
    parts.push(`WHERE ${options.whereSql}`)
    params.push(...(options.whereParams ?? []))
  }
  const rules = (options.sort ?? [])
    .filter((rule) => knownColumns.includes(rule.column))
    .map((rule) => `${quoteIdent(rule.column)} ${rule.dir === 'DESC' ? 'DESC' : 'ASC'}`)
  if (rules.length > 0) parts.push(`ORDER BY ${rules.join(', ')}`)

  const limit = Math.max(1, Math.min(Math.trunc(options.limit) || 1, MAX_QUERY_ROWS))
  const offset = Math.max(0, Math.trunc(options.offset) || 0)
  parts.push(`LIMIT ${limit} OFFSET ${offset}`)
  return { sql: parts.join(' '), params }
}

export function buildCountSql(
  table: string,
  whereSql?: string,
  whereParams: unknown[] = [],
): { sql: string; params: unknown[] } {
  const parts: string[] = [`SELECT COUNT(*) AS __cnt FROM ${quoteIdent(table)}`]
  if (whereSql) parts.push(`WHERE ${whereSql}`)
  return { sql: parts.join(' '), params: whereParams }
}

export function primaryKeyColumns(table: ParsedTable): string[] {
  return table.columns
    .filter((column) => column.pk)
    .sort((a, b) => a.pkPosition - b.pkPosition)
    .map((column) => column.name)
}

function isInlineIntegerRowidKey(table: ParsedTable, columnName: string): boolean {
  const column = table.columns.find((entry) => entry.name.toLowerCase() === columnName.toLowerCase())
  if (!column || column.type.trim().toUpperCase() !== 'INTEGER') return false
  const tokens = tokenize(table.sql)
  const primary = tokens.findIndex((token, index) => isKeyword(token, 'PRIMARY') && isKeyword(tokens[index + 1], 'KEY'))
  if (primary < 0) return false
  const next = tokens[primary + 2]
  if (next?.type === 'punct' && next.text === '(') return false
  return upper(next) !== 'DESC'
}

export function safePrimaryKeyColumns(table: ParsedTable): string[] {
  const keys = primaryKeyColumns(table)
  if (keys.length === 0) return []
  const columns = new Map(table.columns.map((column) => [column.name.toLowerCase(), column]))
  if (keys.some((key) => !columns.has(key.toLowerCase()))) return []
  if (table.withoutRowid || keys.every((key) => columns.get(key.toLowerCase())!.notNull)) return keys
  return keys.length === 1 && isInlineIntegerRowidKey(table, keys[0]!) ? keys : []
}

export function availableRowidAlias(table: ParsedTable): SqliteRowidAlias | null {
  if (table.withoutRowid || table.columns.length === 0) return null
  const names = new Set(table.columns.map((column) => column.name.toLowerCase()))
  return SQLITE_ROWID_ALIASES.find((alias) => !names.has(alias)) ?? null
}

export function internalRowidAlias(table: ParsedTable): string {
  const names = new Set(table.columns.map((column) => column.name.toLowerCase()))
  const base = '__inkstone_rowid__'
  let alias = base
  let suffix = 2
  while (names.has(alias)) alias = `${base}_${suffix++}`
  return alias
}

export function stableOrderBy(table: ParsedTable): string {
  const keys = primaryKeyColumns(table)
  if (keys.length > 0) return `ORDER BY ${keys.map(quoteIdent).join(', ')}`
  return table.withoutRowid ? '' : 'ORDER BY rowid'
}
