import type {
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

const INTERNAL_OBJECT = /^(?:sqlite_|_cf_)/i

export async function loadSchema(driver: StudioDriver): Promise<SchemaModel> {
  const result = await driver.query(
    'SELECT type, name, tbl_name, sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY type, name',
  )
  const objects: RawSchemaObject[] = result.rows
    .map((row) => ({
      type: String(row[0] ?? ''),
      name: String(row[1] ?? ''),
      tbl_name: String(row[2] ?? ''),
      sql: row[3] == null ? null : String(row[3]),
    }))
    .filter((object) => !INTERNAL_OBJECT.test(object.name) && !INTERNAL_OBJECT.test(object.tbl_name))

  const tables: ParsedTable[] = []
  const views: { name: string; sql: string; table?: string }[] = []
  const triggers: { name: string; sql: string; table?: string }[] = []

  for (const object of objects) {
    if (object.type === 'table') {
      const parsed = object.sql ? parseCreateTable(object.sql) : null
      tables.push(
        parsed ?? {
          name: object.name,
          sql: object.sql ?? '',
          columns: [],
          tableConstraints: [],
          withoutRowid: false,
          strict: false,
        },
      )
    } else if (object.type === 'view') {
      if (object.sql) views.push({ name: object.name, sql: object.sql, table: object.tbl_name })
    } else if (object.type === 'trigger') {
      if (object.sql) triggers.push({ name: object.name, sql: object.sql, table: object.tbl_name })
    }
  }

  const indexes: TableIndexInfo[] = parseIndexesFromSchema(objects)
  return { tables, views, triggers, indexes, ...(result.truncated ? { truncated: true } : {}) }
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
