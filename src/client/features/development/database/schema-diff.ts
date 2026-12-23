import { quoteIdent } from '@shared/development/database/sql-utils'
import type { ParsedReference } from '@shared/development/database/types'

export interface ShapeColumn {
  name: string
  type: string
  notNull: boolean
  pk: boolean
  pkPosition?: number
  definition?: string
  default?: string | null
  unique?: boolean
  references?: ParsedReference
  check?: string | null
  collate?: string | null
  generated?: string | null
  autoIncrement?: boolean
}

export interface TableShape {
  name: string
  columns: ShapeColumn[]
  sql: string
  constraints?: string[]
  withoutRowid?: boolean
  strict?: boolean
}

export interface ColumnChange {
  column: string
  from: string
  to: string
}

export interface TableDiff {
  table: string
  missingInTarget: boolean
  missingInSource: boolean
  addedColumns: ShapeColumn[]
  manualColumns: ShapeColumn[]
  removedColumns: string[]
  typeChanges: ColumnChange[]
  constraintChanges: ColumnChange[]
}

const CONSTANT_ADD_COLUMN_DEFAULT = /^(?:NULL|TRUE|FALSE|[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|0x[0-9a-f]+|'(?:[^']|'')*'|"(?:[^"]|"")*"|x'[0-9a-f]*')$/i

function requiresManualAddColumn(column: ShapeColumn): boolean {
  const defaultValue = column.default?.trim() ?? null
  const hasConstantDefault = defaultValue !== null && CONSTANT_ADD_COLUMN_DEFAULT.test(defaultValue)
  return Boolean(
    column.pk
    || column.unique
    || column.autoIncrement
    || (column.notNull && !hasConstantDefault)
    || (defaultValue !== null && !hasConstantDefault)
    || (column.references && defaultValue !== null && !/^NULL$/i.test(defaultValue))
    || /\bSTORED\s*$/i.test(column.generated ?? ''),
  )
}

function columnDefinition(column: ShapeColumn): string {
  const parts = [quoteIdent(column.name), column.type.trim() || 'TEXT']
  if (column.generated) parts.push(`GENERATED ALWAYS AS ${column.generated}`)
  if (column.pk) parts.push('PRIMARY KEY')
  if (column.autoIncrement) parts.push('AUTOINCREMENT')
  if (column.notNull) parts.push('NOT NULL')
  if (column.unique) parts.push('UNIQUE')
  if (column.default !== null && column.default !== undefined && column.default.trim()) parts.push(`DEFAULT ${column.default}`)
  if (column.collate) parts.push(`COLLATE ${quoteIdent(column.collate)}`)
  if (column.check) parts.push(`CHECK ${column.check}`)
  if (column.references) {
    const reference = column.references
    const table = reference.table.split('.').map(quoteIdent).join('.')
    const columns = reference.column?.split(',').map((name) => quoteIdent(name.trim())).join(', ')
    parts.push(`REFERENCES ${table}${columns ? ` (${columns})` : ''}`)
    if (reference.onUpdate) parts.push(`ON UPDATE ${reference.onUpdate}`)
    if (reference.onDelete) parts.push(`ON DELETE ${reference.onDelete}`)
  }
  return parts.join(' ')
}

function referenceDefinition(reference: ParsedReference | undefined): string {
  if (!reference) return 'no REFERENCES'
  const table = reference.table.split('.').map(quoteIdent).join('.')
  const columns = reference.column?.split(',').map((name) => quoteIdent(name.trim())).join(', ')
  return `REFERENCES ${table}${columns ? ` (${columns})` : ''}${reference.onUpdate ? ` ON UPDATE ${reference.onUpdate}` : ''}${reference.onDelete ? ` ON DELETE ${reference.onDelete}` : ''}`
}

function normalizedConstraintList(constraints: string[] | undefined): string {
  return (constraints ?? []).map((constraint) => constraint.replace(/\s+/g, ' ').trim()).join(' | ')
}

export function diffSchemas(source: TableShape[], target: TableShape[]): TableDiff[] {
  const targetByName = new Map(target.map((table) => [table.name, table]))
  const sourceNames = new Set(source.map((table) => table.name))
  const diffs: TableDiff[] = []
  for (const table of source) {
    const other = targetByName.get(table.name)
    if (!other) {
      diffs.push({ table: table.name, missingInTarget: true, missingInSource: false, addedColumns: [], manualColumns: [], removedColumns: [], typeChanges: [], constraintChanges: [] })
      continue
    }
    const targetColumns = new Map(other.columns.map((column) => [column.name, column]))
    const sourceColumns = new Set(table.columns.map((column) => column.name))
    const addedColumns = table.columns.filter((column) => !targetColumns.has(column.name))
    const manualColumns = addedColumns.filter(requiresManualAddColumn)
    const removedColumns = other.columns.filter((column) => !sourceColumns.has(column.name)).map((column) => column.name)
    const typeChanges: ColumnChange[] = []
    const constraintChanges: ColumnChange[] = []
    const tableConstraints = normalizedConstraintList(table.constraints)
    const otherTableConstraints = normalizedConstraintList(other.constraints)
    const tableOptions = `${table.withoutRowid ? 'WITHOUT ROWID' : ''}${table.strict ? ' STRICT' : ''}`
    const otherTableOptions = `${other.withoutRowid ? 'WITHOUT ROWID' : ''}${other.strict ? ' STRICT' : ''}`
    if (tableConstraints !== otherTableConstraints || tableOptions !== otherTableOptions) {
      constraintChanges.push({
        column: '(table)',
        from: `${otherTableConstraints} ${otherTableOptions}`.trim(),
        to: `${tableConstraints} ${tableOptions}`.trim(),
      })
    }
    for (const column of table.columns) {
      const counterpart = targetColumns.get(column.name)
      if (!counterpart) continue
      if (counterpart.type.trim().toUpperCase() !== column.type.trim().toUpperCase() && column.type) {
        typeChanges.push({ column: column.name, from: counterpart.type, to: column.type })
      }
      if (counterpart.notNull !== column.notNull) {
        constraintChanges.push({
          column: column.name,
          from: counterpart.notNull ? 'NOT NULL' : 'NULL',
          to: column.notNull ? 'NOT NULL' : 'NULL',
        })
      }
      if (counterpart.pk !== column.pk) {
        constraintChanges.push({
          column: column.name,
          from: counterpart.pk ? 'PK' : 'not PK',
          to: column.pk ? 'PK' : 'not PK',
        })
      } else if (column.pk && (counterpart.pkPosition ?? 0) !== (column.pkPosition ?? 0)) {
        constraintChanges.push({
          column: column.name,
          from: `PK position ${counterpart.pkPosition ?? 0}`,
          to: `PK position ${column.pkPosition ?? 0}`,
        })
      }
      if (counterpart.default?.trim() !== column.default?.trim()) {
        constraintChanges.push({
          column: column.name,
          from: counterpart.default?.trim() ? `DEFAULT ${counterpart.default.trim()}` : 'no DEFAULT',
          to: column.default?.trim() ? `DEFAULT ${column.default.trim()}` : 'no DEFAULT',
        })
      }
      if (Boolean(counterpart.unique) !== Boolean(column.unique)) {
        constraintChanges.push({
          column: column.name,
          from: counterpart.unique ? 'UNIQUE' : 'not UNIQUE',
          to: column.unique ? 'UNIQUE' : 'not UNIQUE',
        })
      }
      const referenceFrom = referenceDefinition(counterpart.references)
      const referenceTo = referenceDefinition(column.references)
      if (referenceFrom !== referenceTo) {
        constraintChanges.push({ column: column.name, from: referenceFrom, to: referenceTo })
      }
      if (counterpart.check?.trim() !== column.check?.trim()) {
        constraintChanges.push({
          column: column.name,
          from: counterpart.check?.trim() ? `CHECK ${counterpart.check.trim()}` : 'no CHECK',
          to: column.check?.trim() ? `CHECK ${column.check.trim()}` : 'no CHECK',
        })
      }
      if (counterpart.collate?.toUpperCase() !== column.collate?.toUpperCase()) {
        constraintChanges.push({
          column: column.name,
          from: counterpart.collate ? `COLLATE ${counterpart.collate}` : 'no COLLATE',
          to: column.collate ? `COLLATE ${column.collate}` : 'no COLLATE',
        })
      }
      if (counterpart.generated?.trim() !== column.generated?.trim()) {
        constraintChanges.push({
          column: column.name,
          from: counterpart.generated?.trim() ? `GENERATED ${counterpart.generated.trim()}` : 'not generated',
          to: column.generated?.trim() ? `GENERATED ${column.generated.trim()}` : 'not generated',
        })
      }
      if (Boolean(counterpart.autoIncrement) !== Boolean(column.autoIncrement)) {
        constraintChanges.push({
          column: column.name,
          from: counterpart.autoIncrement ? 'AUTOINCREMENT' : 'no AUTOINCREMENT',
          to: column.autoIncrement ? 'AUTOINCREMENT' : 'no AUTOINCREMENT',
        })
      }
    }
    if (addedColumns.length > 0 || removedColumns.length > 0 || typeChanges.length > 0 || constraintChanges.length > 0) {
      diffs.push({ table: table.name, missingInTarget: false, missingInSource: false, addedColumns, manualColumns, removedColumns, typeChanges, constraintChanges })
    }
  }
  for (const table of target) {
    if (!sourceNames.has(table.name)) {
      diffs.push({ table: table.name, missingInTarget: false, missingInSource: true, addedColumns: [], manualColumns: [], removedColumns: [], typeChanges: [], constraintChanges: [] })
    }
  }
  return diffs
}

export function schemaStatements(diffs: TableDiff[], source: TableShape[]): string[] {
  const sourceByName = new Map(source.map((table) => [table.name, table]))
  const statements: string[] = []
  for (const diff of diffs) {
    const table = sourceByName.get(diff.table)
    if (!table) continue
    if (diff.missingInTarget && table.sql.trim()) {
      statements.push(`${table.sql.trim().replace(/;+$/, '')};`)
    }
    const manualNames = new Set(diff.manualColumns.map((column) => column.name))
    for (const column of diff.addedColumns) {
      if (manualNames.has(column.name)) continue
      const definition = column.definition?.trim() || columnDefinition(column)
      statements.push(`ALTER TABLE ${quoteIdent(table.name)} ADD COLUMN ${definition};`)
    }
  }
  return statements
}

export interface SchemaObjectShape {
  name: string
  sql: string | null
}

export interface SchemaObjectShapes {
  views: SchemaObjectShape[]
  triggers: SchemaObjectShape[]
  indexes: SchemaObjectShape[]
}

export interface ObjectDiffEntry {
  kind: 'INDEX' | 'VIEW' | 'TRIGGER'
  name: string
  change: 'added' | 'changed'
}

function normalizeObjectSql(sql: string | null): string {
  if (!sql) return ''
  return sql.trim().replace(/;+$/, '').replace(/\s+/g, ' ').toUpperCase()
}

function changedObjectStatements(
  kind: 'INDEX' | 'VIEW' | 'TRIGGER',
  source: SchemaObjectShape[],
  target: SchemaObjectShape[],
  entries: ObjectDiffEntry[],
): string[] {
  const statements: string[] = []
  for (const object of source) {
    if (!object.sql) continue
    const sql = `${object.sql.trim().replace(/;+$/, '')};`
    const existing = target.find((entry) => entry.name === object.name)
    if (!existing) {
      statements.push(sql)
      entries.push({ kind, name: object.name, change: 'added' })
      continue
    }
    if (normalizeObjectSql(existing.sql) !== normalizeObjectSql(object.sql)) {
      statements.push(`DROP ${kind} IF EXISTS ${quoteIdent(object.name)};`, sql)
      entries.push({ kind, name: object.name, change: 'changed' })
    }
  }
  return statements
}

export function objectDiffEntries(source: SchemaObjectShapes, target: SchemaObjectShapes): ObjectDiffEntry[] {
  const entries: ObjectDiffEntry[] = []
  changedObjectStatements('INDEX', source.indexes, target.indexes, entries)
  changedObjectStatements('VIEW', source.views, target.views, entries)
  changedObjectStatements('TRIGGER', source.triggers, target.triggers, entries)
  return entries
}

export function objectDiffStatements(source: SchemaObjectShapes, target: SchemaObjectShapes): string[] {
  const entries: ObjectDiffEntry[] = []
  return [
    ...changedObjectStatements('INDEX', source.indexes, target.indexes, entries),
    ...changedObjectStatements('VIEW', source.views, target.views, entries),
    ...changedObjectStatements('TRIGGER', source.triggers, target.triggers, entries),
  ]
}
