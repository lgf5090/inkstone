/** Database diagram DDL table and index statement generation and rebuild logic. */
import type { ParsedTable } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import {
  constraintSignature,
  serializeConstraint,
  type DiagramConstraint,
} from './constraints'
import {
  columnStructureSignature,
  type DiagramColumn,
  type DiagramIndex,
  type DiagramTable,
} from './diagram'
import type { DdlWarning } from './ddl'
import {
  extractSqlIdentifiers,
  parseCreateIndex,
  parseCreateTableDefinitions,
  rewriteSqlIdentifiers,
  tokenize,
  upper,
  type SqlIdentifierMaps,
} from './schema-parse'
import type { DiagramDdlManualCode, DiagramDdlManualReason, RebuildEntry } from './diagram-ddl-types'

export function addManualReason(
  reasons: DiagramDdlManualReason[],
  code: DiagramDdlManualCode,
  target: string,
  columns?: string[],
): void {
  if (reasons.some((reason) => reason.code === code && reason.target === target)) return
  reasons.push({ code, target, ...(columns?.length ? { columns } : {}) })
}

export function columnDefinition(column: DiagramColumn, inlinePrimaryKey: boolean): string {
  const name = column.name.trim()
  const parts = [quoteIdent(name), column.type.trim() || 'TEXT']

  if (column.generated) {
    parts.push(`GENERATED ALWAYS AS ${column.generated}`)
    if (column.notNull) parts.push('NOT NULL')
    if (column.unique) parts.push('UNIQUE')
    if (column.collate) parts.push(`COLLATE ${quoteIdent(column.collate)}`)
    if (column.check) parts.push(`CHECK ${column.check}`)
    return parts.join(' ')
  }

  if (column.pk && inlinePrimaryKey) parts.push('PRIMARY KEY')
  if (column.notNull) parts.push('NOT NULL')
  if (column.unique) parts.push('UNIQUE')
  if (column.default !== null && column.default !== '') parts.push(`DEFAULT ${column.default}`)
  if (column.collate) parts.push(`COLLATE ${quoteIdent(column.collate)}`)
  if (column.check) parts.push(`CHECK ${column.check}`)
  if (column.autoIncrement && column.pk && inlinePrimaryKey) parts.push('AUTOINCREMENT')
  return parts.join(' ')
}

export function tableOptions(table: DiagramTable): string {
  const values: string[] = []
  if (table.withoutRowid) values.push('WITHOUT ROWID')
  if (table.strict) values.push('STRICT')
  return values.length > 0 ? ` ${values.join(', ')}` : ''
}

export function primaryKeyColumns(table: DiagramTable): DiagramColumn[] {
  return table.columns
    .filter((column) => column.pk)
    .sort((left, right) => left.pkPosition - right.pkPosition)
}

export function tableBody(table: DiagramTable): string {
  const alive = table.columns.filter((column) => column.name.trim())
  const keyColumns = primaryKeyColumns(table)
  const inlinePrimaryKey = keyColumns.length === 1
  const definitions = alive.map((column) => columnDefinition(column, inlinePrimaryKey))
  if (keyColumns.length > 1) {
    definitions.push(`PRIMARY KEY (${keyColumns.map((column) => quoteIdent(column.name)).join(', ')})`)
  }
  for (const constraint of table.constraints) definitions.push(serializeConstraint(constraint))
  return definitions.join(',\n  ')
}

export function withSemicolon(sql: string): string {
  const trimmed = sql.trim()
  return trimmed.endsWith(';') ? trimmed : `${trimmed};`
}

export function indexStatements(
  table: DiagramTable,
  mapping: SqlIdentifierMaps = {},
  removed: string[] = [],
  warnings?: DdlWarning[],
): string[] {
  const statements: string[] = []
  for (const index of table.indexes) {
    const referenced = index.raw
      ? intersectRemoved(index.raw, removed)
      : intersectRemoved(index.columns.join(', '), removed)
    if (referenced.length > 0) {
      warnings?.push({ code: 'index_references_removed_column', target: index.name, columns: referenced })
      continue
    }
    if (index.raw) {
      statements.push(withSemicolon(rewriteSqlIdentifiers(index.raw, mapping)))
    } else if (index.columns.length > 0) {
      statements.push(
        `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${quoteIdent(index.name)} ` +
        `ON ${quoteIdent(table.name)} (${index.columns.map(quoteIdent).join(', ')});`,
      )
    }
  }
  return statements
}

export function createTableStatements(table: DiagramTable): { statements: string[]; warnings: DdlWarning[] } {
  const warnings: DdlWarning[] = []
  if (table.columns.filter((column) => column.name.trim()).length === 0) {
    warnings.push({ code: 'no_columns', target: table.name })
    return { statements: [], warnings }
  }
  const statements = [`CREATE TABLE ${quoteIdent(table.name)} (\n  ${tableBody(table)}\n)${tableOptions(table)};`]
  statements.push(...indexStatements(table))
  if (primaryKeyColumns(table).length === 0) warnings.push({ code: 'no_primary_key', target: table.name })
  for (const constraint of table.constraints) {
    if (constraint.kind === 'unknown') {
      warnings.push({ code: 'unknown_constraint_preserved', target: `${table.name}: ${constraint.raw}` })
    }
  }
  if (table.withoutRowid && primaryKeyColumns(table).length === 0) {
    warnings.push({ code: 'without_rowid_without_primary_key', target: table.name })
  }
  return { statements, warnings }
}

export function intersectRemoved(sql: string, removed: string[]): string[] {
  if (removed.length === 0) return []
  const removedByLower = new Map(removed.map((column) => [column.toLowerCase(), column]))
  const hits = new Set<string>()
  for (const identifier of extractSqlIdentifiers(sql)) {
    const match = removedByLower.get(identifier.toLowerCase())
    if (match) hits.add(match)
  }
  return [...hits]
}

export function constraintReferences(constraint: DiagramConstraint, columns: string[]): string[] {
  const source = constraint.kind === 'check'
    ? (constraint.expression ?? '')
    : [
        ...(constraint.columns ?? []),
        ...(constraint.uniqueColumns ?? []),
        ...(constraint.refColumns ?? []),
      ].join(', ')
  return intersectRemoved(source, columns)
}

export function hasUnsupportedDefinition(raw: string): boolean {
  const tokens = tokenize(raw)
  for (let index = 0; index < tokens.length; index++) {
    const keyword = upper(tokens[index])
    if (keyword === 'CONSTRAINT' || keyword === 'DEFERRABLE' || keyword === 'MATCH') return true
    if (keyword === 'ON' && upper(tokens[index + 1]) === 'CONFLICT') return true
    if (keyword === 'PRIMARY') {
      let next = index + 1
      if (upper(tokens[next]) === 'KEY') next++
      if (upper(tokens[next]) === 'ASC' || upper(tokens[next]) === 'DESC') return true
    }
  }
  return false
}

export const STRICT_COLUMN_TYPES = new Set(['INT', 'INTEGER', 'REAL', 'TEXT', 'BLOB', 'ANY'])

export function validateTableDefinition(table: DiagramTable, manualReasons: DiagramDdlManualReason[]): void {
  const keyColumns = primaryKeyColumns(table)
  for (const column of table.columns) {
    if (!column.name.trim()) continue
    const target = `${table.name}.${column.name}`
    if (column.generated && (column.pk || column.autoIncrement || (column.default ?? '').trim())) {
      addManualReason(manualReasons, 'unsupported_definition', target)
    }
    if (column.autoIncrement && (
      !column.pk
      || column.generated
      || column.type.trim().toUpperCase() !== 'INTEGER'
      || keyColumns.length !== 1
      || table.withoutRowid
    )) {
      addManualReason(manualReasons, 'unsupported_definition', target)
    }
    if (table.strict && !STRICT_COLUMN_TYPES.has(column.type.trim().toUpperCase())) {
      addManualReason(manualReasons, 'unsupported_definition', target)
    }
  }
  if (table.withoutRowid && keyColumns.length === 0) {
    addManualReason(manualReasons, 'unsupported_definition', table.name)
  }
}

export function validateRawIndex(index: DiagramIndex, table: DiagramTable, sourceTable = table.name): boolean {
  if (!index.raw) return index.columns.length > 0
  const parsed = parseCreateIndex(index.raw)
  const declarationTable = parsed?.declarationTable.toLowerCase()
  return Boolean(
    parsed
    && parsed.declarationName.toLowerCase() === index.name.toLowerCase()
    && (declarationTable === table.name.toLowerCase() || declarationTable === sourceTable.toLowerCase())
    && parsed.unique === index.unique,
  )
}

export function sqlStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

export function mapIdentifier(value: string, mapping: ReadonlyMap<string, string>): string {
  return mapping.get(value.toLowerCase()) ?? value
}

export function normalizeConstraint(
  constraint: DiagramConstraint,
  tables: ReadonlyMap<string, string>,
  columns: ReadonlyMap<string, string>,
  defaultTable?: string,
  columnMaps?: ReadonlyMap<string, ReadonlyMap<string, string>>,
): DiagramConstraint {
  const refTable = constraint.refTable ? mapIdentifier(constraint.refTable, tables) : undefined
  const referenceColumns = columnMaps?.get(refTable?.toLowerCase() ?? '') ?? columns
  const names = (values: string[] | undefined, mapping: ReadonlyMap<string, string>) => values?.map((value) => mapIdentifier(value, mapping))
  return {
    ...constraint,
    ...(names(constraint.columns, columns) ? { columns: names(constraint.columns, columns) } : {}),
    ...(names(constraint.refColumns, referenceColumns) ? { refColumns: names(constraint.refColumns, referenceColumns) } : {}),
    ...(names(constraint.uniqueColumns, columns) ? { uniqueColumns: names(constraint.uniqueColumns, columns) } : {}),
    ...(refTable ? { refTable } : {}),
    ...(constraint.expression
      ? {
          expression: rewriteSqlIdentifiers(constraint.expression, columnMaps
            ? { tables, columnMaps, defaultTable }
            : { tables, columns }),
        }
      : {}),
  }
}

export function normalizedConstraintSignature(
  constraint: DiagramConstraint,
  tables: ReadonlyMap<string, string>,
  columns: ReadonlyMap<string, string>,
  defaultTable?: string,
  columnMaps?: ReadonlyMap<string, ReadonlyMap<string, string>>,
): string {
  return constraintSignature(normalizeConstraint(constraint, tables, columns, defaultTable, columnMaps))
}

export function columnRenames(original: ParsedTable, draft: DiagramTable): Array<{ from: string; to: string }> {
  const originalNames = new Set(original.columns.map((column) => column.name.toLowerCase()))
  const renames: Array<{ from: string; to: string }> = []
  for (const column of draft.columns) {
    if (!column.sourceName || !originalNames.has(column.sourceName.toLowerCase())) continue
    if (column.sourceName !== column.name) renames.push({ from: column.sourceName, to: column.name })
  }
  return renames
}

export function structureMatches(
  original: DiagramTable,
  draft: DiagramTable,
  tables: ReadonlyMap<string, string>,
  columns: ReadonlyMap<string, string>,
): boolean {
  if (original.withoutRowid !== draft.withoutRowid || original.strict !== draft.strict) return false
  if (original.columns.length !== draft.columns.length) return false
  const originalByName = new Map(original.columns.map((column) => [column.name.toLowerCase(), column]))
  const seen = new Set<string>()
  for (const column of draft.columns) {
    const source = column.sourceName?.toLowerCase()
    const counterpart = source ? originalByName.get(source) : null
    if (!column.name.trim() || !counterpart || seen.has(source!)) return false
    seen.add(source!)
    if (JSON.stringify(columnStructureSignature(column)) !== JSON.stringify(columnStructureSignature(counterpart))) {
      return false
    }
  }
  const originalConstraints = original.constraints
    .map((constraint) => normalizedConstraintSignature(constraint, tables, columns))
    .sort()
  const draftConstraints = draft.constraints
    .map((constraint) => normalizedConstraintSignature(constraint, tables, columns))
    .sort()
  return JSON.stringify(originalConstraints) === JSON.stringify(draftConstraints)
}

export function primaryKeyUnchanged(original: ParsedTable, draft: DiagramTable, columns: ReadonlyMap<string, string>): boolean {
  const originalKey = original.columns
    .filter((column) => column.pk)
    .sort((left, right) => left.pkPosition - right.pkPosition)
    .map((column) => column.name.toLowerCase())
  const draftKey = primaryKeyColumns(draft)
    .map((column) => mapIdentifier(column.sourceName ?? column.name, columns).toLowerCase())
  return JSON.stringify(originalKey) === JSON.stringify(draftKey)
}

export function uniqueTemporaryName(base: string, used: Set<string>): string {
  let candidate = base
  let suffix = 2
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base}_${suffix}`
    suffix++
  }
  used.add(candidate.toLowerCase())
  return candidate
}

export function rebuildStatements(
  entry: RebuildEntry,
  currentName: string,
  tables: ReadonlyMap<string, string>,
  columns: ReadonlyMap<string, string>,
  columnMaps: ReadonlyMap<string, ReadonlyMap<string, string>>,
  used: Set<string>,
  manualReasons: DiagramDdlManualReason[],
): { statements: string[]; warnings: DdlWarning[] } {
  const { original, originalDiagram, draft } = entry
  const warnings: DdlWarning[] = []
  const mapping: SqlIdentifierMaps = { tables, columnMaps, defaultTable: original.name }
  const alive = draft.columns.filter((column) => column.name.trim())
  if (alive.length === 0) {
    warnings.push({ code: 'no_columns', target: draft.name })
    return { statements: [], warnings }
  }

  const originalColumns = new Map(original.columns.map((column) => [column.name.toLowerCase(), column]))
  const originalDiagramColumns = new Map(originalDiagram.columns.map((column) => [column.name.toLowerCase(), column]))
  const sourceNames = new Set(
    draft.columns
      .map((column) => column.sourceName?.toLowerCase())
      .filter((value): value is string => Boolean(value)),
  )
  const removed = original.columns
    .filter((column) => !sourceNames.has(column.name.toLowerCase()))
    .map((column) => column.name)
  for (const column of removed) warnings.push({ code: 'data_loss_drop_column', target: `${draft.name}.${column}` })

  const definitions = parseCreateTableDefinitions(original.sql)
  const originalConstraints = originalDiagram.constraints
    .map((constraint) => ({
      constraint,
      signature: normalizedConstraintSignature(constraint, tables, columns, original.name, columnMaps),
    }))
  const constraints: string[] = []
  for (const constraint of draft.constraints) {
    const normalized = normalizeConstraint(constraint, tables, columns, original.name, columnMaps)
    const referenced = constraintReferences(normalized, removed)
    if (referenced.length > 0) {
      warnings.push({
        code: 'constraint_references_removed_column',
        target: `${draft.name}: ${constraint.raw || serializeConstraint(constraint)}`,
        columns: referenced,
      })
      continue
    }
    if (constraint.kind === 'unknown') {
      manualReasons.push({ code: 'unsupported_definition', target: `${draft.name}: ${constraint.raw}` })
      continue
    }
    const signature = constraintSignature(normalized)
    const existing = originalConstraints.find((entry) => entry.signature === signature)
    if (existing?.constraint.raw) {
      constraints.push(rewriteSqlIdentifiers(existing.constraint.raw, mapping))
    } else if (constraint.raw && hasUnsupportedDefinition(constraint.raw)) {
      manualReasons.push({ code: 'unsupported_definition', target: `${draft.name}: ${constraint.raw}` })
    } else {
      constraints.push(serializeConstraint(normalized))
    }
  }

  const keyColumns = primaryKeyColumns(draft)
  const inlinePrimaryKey = keyColumns.length === 1
  validateTableDefinition(draft, manualReasons)
  const columnDefinitions: string[] = []
  for (const column of alive) {
    const originalColumn = originalColumns.get(column.sourceName?.toLowerCase() ?? '')
    const originalDiagramColumn = originalDiagramColumns.get(column.sourceName?.toLowerCase() ?? '')
    if (originalColumn && Boolean(originalColumn.generated) !== Boolean(column.generated)) {
      addManualReason(manualReasons, 'unsupported_definition', `${draft.name}.${column.name}`)
    }
    const unchanged = Boolean(
      originalColumn
      && originalDiagramColumn
      && JSON.stringify(columnStructureSignature(column)) === JSON.stringify(columnStructureSignature(originalDiagramColumn)),
    )
    const raw = column.definition
    if (raw && unchanged && !originalColumn?.references) {
      columnDefinitions.push(rewriteSqlIdentifiers(raw, mapping))
      continue
    }
    if (raw && !unchanged && hasUnsupportedDefinition(raw)) {
      manualReasons.push({ code: 'unsupported_definition', target: `${draft.name}.${column.name}` })
    } else if (raw && unchanged && originalColumn?.references && hasUnsupportedDefinition(raw)) {
      manualReasons.push({ code: 'unsupported_definition', target: `${draft.name}.${column.name}` })
    }
    columnDefinitions.push(columnDefinition(column, inlinePrimaryKey))
  }

  if (keyColumns.length > 1) {
    if (definitions?.primaryKey && primaryKeyUnchanged(original, draft, columns)) {
      columnDefinitions.push(rewriteSqlIdentifiers(definitions.primaryKey, mapping))
    } else if (definitions?.primaryKey && hasUnsupportedDefinition(definitions.primaryKey)) {
      manualReasons.push({ code: 'unsupported_definition', target: `${draft.name}: primary key` })
    } else {
      columnDefinitions.push(`PRIMARY KEY (${keyColumns.map((column) => quoteIdent(column.name)).join(', ')})`)
    }
  }
  columnDefinitions.push(...constraints)

  const temporary = quoteIdent(uniqueTemporaryName(`${draft.name}__rebuild`, used))
  const preserveSequence = original.columns.some((column) => column.autoIncrement)
    && draft.columns.some((column) => column.autoIncrement)
  const sequenceTable = preserveSequence
    ? quoteIdent(uniqueTemporaryName(`${draft.name}__sequence`, used))
    : null
  const statements: string[] = [
    `CREATE TABLE ${temporary} (\n  ${columnDefinitions.join(',\n  ')}\n)${tableOptions(draft)};`,
  ]
  if (sequenceTable) {
    statements.push(
      `CREATE TABLE ${sequenceTable} (seq INTEGER NOT NULL);`,
      `INSERT INTO ${sequenceTable} SELECT seq FROM sqlite_sequence WHERE name = ${sqlStringLiteral(currentName)};`,
    )
  }
  const copyColumns = alive.filter((column) => {
    const source = column.sourceName
    if (!source) return false
    return Boolean(originalColumns.get(source.toLowerCase())) && !originalColumns.get(source.toLowerCase())?.generated
  })
  if (copyColumns.length > 0) {
    const targets = copyColumns.map((column) => quoteIdent(column.name)).join(', ')
    const sources = copyColumns.map((column) => quoteIdent(column.name)).join(', ')
    statements.push(`INSERT INTO ${temporary} (${targets}) SELECT ${sources} FROM ${quoteIdent(currentName)};`)
  }
  statements.push(
    `DROP TABLE ${quoteIdent(currentName)};`,
    `ALTER TABLE ${temporary} RENAME TO ${quoteIdent(draft.name)};`,
  )
  if (sequenceTable) {
    statements.push(
      `UPDATE sqlite_sequence SET seq = MAX(seq, COALESCE((SELECT seq FROM ${sequenceTable}), seq)) WHERE name = ${sqlStringLiteral(draft.name)};`,
      `INSERT INTO sqlite_sequence (name, seq) SELECT ${sqlStringLiteral(draft.name)}, seq FROM ${sequenceTable} WHERE NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name = ${sqlStringLiteral(draft.name)});`,
      `DROP TABLE ${sequenceTable};`,
    )
  }
  statements.push(...indexStatements(draft, mapping, removed, warnings))

  if (keyColumns.length === 0) warnings.push({ code: 'no_primary_key', target: draft.name })
  if (draft.withoutRowid && keyColumns.length === 0) {
    warnings.push({ code: 'without_rowid_without_primary_key', target: draft.name })
  }
  return { statements, warnings }
}

