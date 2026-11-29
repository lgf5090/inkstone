import type { ParsedTable, SchemaModel } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import {
  constraintSignature,
  serializeConstraint,
  type DiagramConstraint,
} from './constraints'
import {
  columnStructureSignature,
  constraintsFromTable,
  findTable,
  isUniqueKey,
  parsedTableToDiagramTable,
  type DiagramColumn,
  type DiagramDraft,
  type DiagramIndex,
  type DiagramRelationship,
  type DiagramTable,
} from './diagram'
import type { DdlWarning, RebuildObjects } from './ddl'
import {
  extractSqlIdentifiers,
  extractSqlTableReferences,
  parseCreateIndex,
  parseCreateTableDefinitions,
  parseSchemaDefinition,
  rewriteSqlIdentifiers,
  tokenize,
  upper,
  type SqlIdentifierMaps,
} from './schema-parse'

export interface DiagramDdlSummary {
  createdTables: number
  rebuiltTables: number
  droppedTables: number
  createdIndexes: number
  droppedIndexes: number
}

export type DiagramDdlManualCode =
  | 'remote_inbound_foreign_keys'
  | 'foreign_keys_required'
  | 'unsupported_dependency'
  | 'unsupported_definition'
  | 'incomplete_schema'

export interface DiagramDdlManualReason {
  code: DiagramDdlManualCode
  target: string
  columns?: string[]
}

export interface DiagramDdlOptions {
  remote?: boolean
  foreignKeysOff?: boolean
}

export interface DiagramDdlPlan {
  statements: string[]
  warnings: DdlWarning[]
  summary: DiagramDdlSummary
  status: 'ready' | 'manual'
  manualReasons: DiagramDdlManualReason[]
}

interface RebuildEntry {
  original: ParsedTable
  originalDiagram: DiagramTable
  draft: DiagramTable
}

interface NativeRenameEntry {
  from: string
  to: string
  columns: Array<{ from: string; to: string }>
}

interface DependencyNode {
  kind: 'table' | 'view' | 'trigger' | 'index'
  name: string
  sql?: string
  owner?: string
}

interface DependencyGraph {
  nodes: Map<string, DependencyNode>
  dependencies: Map<string, Set<string>>
  dependents: Map<string, Set<string>>
}

function columnDefinition(column: DiagramColumn, inlinePrimaryKey: boolean): string {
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

function tableOptions(table: DiagramTable): string {
  const values: string[] = []
  if (table.withoutRowid) values.push('WITHOUT ROWID')
  if (table.strict) values.push('STRICT')
  return values.length > 0 ? ` ${values.join(', ')}` : ''
}

function primaryKeyColumns(table: DiagramTable): DiagramColumn[] {
  return table.columns
    .filter((column) => column.pk)
    .sort((left, right) => left.pkPosition - right.pkPosition)
}

function tableBody(table: DiagramTable): string {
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

function withSemicolon(sql: string): string {
  const trimmed = sql.trim()
  return trimmed.endsWith(';') ? trimmed : `${trimmed};`
}

function indexStatements(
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

function createTableStatements(table: DiagramTable): { statements: string[]; warnings: DdlWarning[] } {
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

function intersectRemoved(sql: string, removed: string[]): string[] {
  if (removed.length === 0) return []
  const removedByLower = new Map(removed.map((column) => [column.toLowerCase(), column]))
  const hits = new Set<string>()
  for (const identifier of extractSqlIdentifiers(sql)) {
    const match = removedByLower.get(identifier.toLowerCase())
    if (match) hits.add(match)
  }
  return [...hits]
}

function constraintReferences(constraint: DiagramConstraint, columns: string[]): string[] {
  const source = constraint.kind === 'check'
    ? (constraint.expression ?? '')
    : [
        ...(constraint.columns ?? []),
        ...(constraint.uniqueColumns ?? []),
        ...(constraint.refColumns ?? []),
      ].join(', ')
  return intersectRemoved(source, columns)
}

function hasUnsupportedDefinition(raw: string): boolean {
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

const STRICT_COLUMN_TYPES = new Set(['INT', 'INTEGER', 'REAL', 'TEXT', 'BLOB', 'ANY'])

function validateTableDefinition(table: DiagramTable, manualReasons: DiagramDdlManualReason[]): void {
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

function validateRawIndex(index: DiagramIndex, table: DiagramTable, sourceTable = table.name): boolean {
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

function sqlStringLiteral(value: string): string {
  return `'${value.replace(/'/g, "''")}'`
}

function mapIdentifier(value: string, mapping: ReadonlyMap<string, string>): string {
  return mapping.get(value.toLowerCase()) ?? value
}

function normalizeConstraint(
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

function normalizedConstraintSignature(
  constraint: DiagramConstraint,
  tables: ReadonlyMap<string, string>,
  columns: ReadonlyMap<string, string>,
  defaultTable?: string,
  columnMaps?: ReadonlyMap<string, ReadonlyMap<string, string>>,
): string {
  return constraintSignature(normalizeConstraint(constraint, tables, columns, defaultTable, columnMaps))
}

function columnRenames(original: ParsedTable, draft: DiagramTable): Array<{ from: string; to: string }> {
  const originalNames = new Set(original.columns.map((column) => column.name.toLowerCase()))
  const renames: Array<{ from: string; to: string }> = []
  for (const column of draft.columns) {
    if (!column.sourceName || !originalNames.has(column.sourceName.toLowerCase())) continue
    if (column.sourceName !== column.name) renames.push({ from: column.sourceName, to: column.name })
  }
  return renames
}

function structureMatches(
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

function primaryKeyUnchanged(original: ParsedTable, draft: DiagramTable, columns: ReadonlyMap<string, string>): boolean {
  const originalKey = original.columns
    .filter((column) => column.pk)
    .sort((left, right) => left.pkPosition - right.pkPosition)
    .map((column) => column.name.toLowerCase())
  const draftKey = primaryKeyColumns(draft)
    .map((column) => mapIdentifier(column.sourceName ?? column.name, columns).toLowerCase())
  return JSON.stringify(originalKey) === JSON.stringify(draftKey)
}

function uniqueTemporaryName(base: string, used: Set<string>): string {
  let candidate = base
  let suffix = 2
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base}_${suffix}`
    suffix++
  }
  used.add(candidate.toLowerCase())
  return candidate
}

function rebuildStatements(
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

function affinity(type: string): string {
  const upperType = type.toUpperCase()
  if (upperType.includes('INT')) return 'INTEGER'
  if (upperType.includes('CHAR') || upperType.includes('CLOB') || upperType.includes('TEXT')) return 'TEXT'
  if (upperType.includes('BLOB') || upperType.trim() === '') return 'BLOB'
  if (upperType.includes('REAL') || upperType.includes('FLOA') || upperType.includes('DOUB')) return 'REAL'
  return 'NUMERIC'
}

function columnByName(table: DiagramTable | null, name: string): DiagramColumn | null {
  if (!table) return null
  return table.columns.find((column) => column.name.toLowerCase() === name.toLowerCase()) ?? null
}

function checkRelationships(draft: DiagramDraft, warnings: DdlWarning[]): void {
  for (const relationship of draft.relationships) {
    const start = findTable(draft, relationship.startTableId)
    const end = findTable(draft, relationship.endTableId)
    if (!start || !end) continue
    if (relationship.endColumns.length > 0) {
      if (!isUniqueKey(end, relationship.endColumns)) {
        warnings.push({
          code: 'fk_target_not_key',
          target: `${start.name} (${relationship.startColumns.join(', ')}) → ${end.name} (${relationship.endColumns.join(', ')})`,
        })
      }
      for (let index = 0; index < relationship.startColumns.length; index++) {
        const local = columnByName(start, relationship.startColumns[index] ?? '')
        const remoteName = relationship.endColumns[index]
        const remote = remoteName ? columnByName(end, remoteName) : null
        if (!local || !remote) continue
        if (affinity(local.type) !== affinity(remote.type)) {
          warnings.push({
            code: 'fk_type_mismatch',
            target: `${start.name}.${local.name} (${local.type}) → ${end.name}.${remote.name} (${remote.type})`,
          })
        }
      }
    }
  }

  const adjacency = new Map<string, string[]>()
  for (const relationship of draft.relationships) {
    if (!findTable(draft, relationship.startTableId) || !findTable(draft, relationship.endTableId)) continue
    const next = adjacency.get(relationship.startTableId)
    if (next) next.push(relationship.endTableId)
    else adjacency.set(relationship.startTableId, [relationship.endTableId])
  }
  const visiting = new Set<string>()
  const visited = new Set<string>()
  const seenEdges = new Set<string>()
  const visit = (tableId: string): void => {
    if (visiting.has(tableId) || visited.has(tableId)) return
    visiting.add(tableId)
    for (const target of adjacency.get(tableId) ?? []) {
      if (target === tableId) continue
      if (visiting.has(target)) {
        const edge = [tableId, target].sort().join('\u0000')
        if (!seenEdges.has(edge)) {
          seenEdges.add(edge)
          warnings.push({ code: 'fk_cycle', target: `${tableId} ↔ ${target}` })
        }
        continue
      }
      visit(target)
    }
    visiting.delete(tableId)
    visited.add(tableId)
  }
  for (const table of draft.tables) visit(table.id)
}

function originalIndexesFor(schema: SchemaModel, tableName: string): DiagramIndex[] {
  return schema.indexes
    .filter((index) => index.table?.toLowerCase() === tableName.toLowerCase())
    .map((index) => ({
      id: `orig-index:${index.name}`,
      name: index.name,
      unique: index.unique,
      columns: [...index.columns],
      raw: index.sql,
      ...(index.sql && parseCreateIndex(index.sql)?.preserveRaw ? { preserveRaw: true, readOnly: true } : {}),
    }))
}

function indexDefinition(index: DiagramIndex): string {
  return JSON.stringify([index.unique, index.columns.map((column) => column.toLowerCase()), index.raw ?? '', index.preserveRaw ?? false])
}

function indexDiffStatements(
  originalTable: DiagramTable,
  draftTable: DiagramTable,
  mapping: SqlIdentifierMaps,
): { statements: string[]; created: number; dropped: number } {
  const statements: string[] = []
  const originalByName = new Map(originalTable.indexes.map((index) => [index.name.toLowerCase(), index]))
  const draftByName = new Map(draftTable.indexes.map((index) => [index.name.toLowerCase(), index]))
  let created = 0
  let dropped = 0

  for (const index of draftTable.indexes) {
    const existing = originalByName.get(index.name.toLowerCase())
    if (existing && indexDefinition(existing) === indexDefinition(index)) continue
    if (existing) {
      statements.push(`DROP INDEX ${quoteIdent(existing.name)};`)
      dropped++
    }
    if (index.raw) statements.push(withSemicolon(rewriteSqlIdentifiers(index.raw, mapping)))
    else if (index.columns.length > 0) {
      statements.push(
        `CREATE ${index.unique ? 'UNIQUE ' : ''}INDEX ${quoteIdent(index.name)} ` +
        `ON ${quoteIdent(draftTable.name)} (${index.columns.map(quoteIdent).join(', ')});`,
      )
    }
    if (index.raw || index.columns.length > 0) created++
  }
  for (const index of originalTable.indexes) {
    if (draftByName.has(index.name.toLowerCase())) continue
    statements.push(`DROP INDEX ${quoteIdent(index.name)};`)
    dropped++
  }
  return { statements, created, dropped }
}

function createDependencyGraph(
  tables: ParsedTable[],
  views: ReadonlyArray<{ name: string; sql: string }>,
  triggers: ReadonlyArray<{ name: string; sql: string; table?: string }>,
  indexes: ReadonlyArray<{ name: string; sql: string | null; table?: string }>,
  originalDiagrams: ReadonlyMap<string, DiagramTable>,
): DependencyGraph {
  const graph: DependencyGraph = { nodes: new Map(), dependencies: new Map(), dependents: new Map() }
  const keyFor = (name: string): string => {
    const lower = name.toLowerCase()
    if (graph.nodes.has(lower)) return lower
    const lastPart = lower.split('.').at(-1) ?? lower
    return graph.nodes.has(lastPart) ? lastPart : lower
  }
  const addNode = (node: DependencyNode): string => {
    const key = node.name.toLowerCase()
    graph.nodes.set(key, node)
    graph.dependencies.set(key, new Set())
    graph.dependents.set(key, new Set())
    return key
  }
  const addDependency = (dependent: string, dependency: string): void => {
    const dependentKey = keyFor(dependent)
    const dependencyKey = keyFor(dependency)
    if (!graph.nodes.has(dependentKey) || !graph.nodes.has(dependencyKey)) return
    graph.dependencies.get(dependentKey)!.add(dependencyKey)
    graph.dependents.get(dependencyKey)!.add(dependentKey)
  }

  for (const table of tables) addNode({ kind: 'table', name: table.name, sql: table.sql })
  for (const view of views) addNode({ kind: 'view', name: view.name, sql: view.sql })
  for (const trigger of triggers) addNode({ kind: 'trigger', name: trigger.name, sql: trigger.sql, owner: trigger.table })
  for (const index of indexes) addNode({ kind: 'index', name: index.name, sql: index.sql ?? undefined })

  for (const table of tables) {
    const diagram = originalDiagrams.get(table.name.toLowerCase())
    for (const constraint of diagram?.constraints ?? constraintsFromTable(table)) {
      if (constraint.kind === 'foreign-key' && constraint.refTable) addDependency(table.name, constraint.refTable)
    }
  }
  for (const view of views) {
    for (const reference of extractSqlTableReferences(view.sql, 'view')) addDependency(view.name, reference)
  }
  for (const trigger of triggers) {
    for (const reference of extractSqlTableReferences(trigger.sql, 'trigger')) addDependency(trigger.name, reference)
  }
  for (const index of indexes) {
    if (index.table) addDependency(index.name, index.table)
  }
  return graph
}

function dependentClosure(graph: DependencyGraph, roots: string[]): Set<string> {
  const found = new Set<string>()
  const queue = [...roots]
  for (let index = 0; index < queue.length; index++) {
    const key = queue[index]!
    if (found.has(key)) continue
    found.add(key)
    for (const dependent of graph.dependents.get(key) ?? []) queue.push(dependent)
  }
  return found
}

function orderedViews(graph: DependencyGraph, views: Array<{ name: string; sql: string }>): Array<{ name: string; sql: string }> {
  const included = new Set(views.map((view) => view.name.toLowerCase()))
  const ordered: Array<{ name: string; sql: string }> = []
  const visited = new Set<string>()
  const visit = (view: { name: string; sql: string }): void => {
    const key = view.name.toLowerCase()
    if (visited.has(key)) return
    visited.add(key)
    for (const dependency of graph.dependencies.get(key) ?? []) {
      if (!included.has(dependency)) continue
      const dependencyView = views.find((candidate) => candidate.name.toLowerCase() === dependency)
      if (dependencyView) visit(dependencyView)
    }
    ordered.push(view)
  }
  for (const view of views) visit(view)
  return ordered
}

function addManualReason(
  reasons: DiagramDdlManualReason[],
  code: DiagramDdlManualCode,
  target: string,
  columns?: string[],
): void {
  if (reasons.some((reason) => reason.code === code && reason.target === target)) return
  reasons.push({ code, target, ...(columns?.length ? { columns } : {}) })
}

function nativeRenameStatements(entries: NativeRenameEntry[], used: Set<string>): string[] {
  if (entries.length === 0) return []
  const sources = new Set(entries.map((entry) => entry.from.toLowerCase()))
  const stage = entries.some((entry) => sources.has(entry.to.toLowerCase()))
  if (!stage) return entries.map((entry) => `ALTER TABLE ${quoteIdent(entry.from)} RENAME TO ${quoteIdent(entry.to)};`)

  const statements: string[] = []
  const staged = entries.map((entry, index) => ({
    entry,
    temporary: uniqueTemporaryName(`__inkstone_rename_${index + 1}`, used),
  }))
  for (const { entry, temporary } of staged) {
    statements.push(`ALTER TABLE ${quoteIdent(entry.from)} RENAME TO ${quoteIdent(temporary)};`)
  }
  for (const { entry, temporary } of staged) {
    statements.push(`ALTER TABLE ${quoteIdent(temporary)} RENAME TO ${quoteIdent(entry.to)};`)
  }
  return statements
}

function foreignKeyCheckStatements(remote: boolean, used: Set<string>): string[] {
  let hash = 2166136261
  for (const name of [...used].sort()) {
    for (const char of name) {
      hash ^= char.charCodeAt(0)
      hash = Math.imul(hash, 16777619)
    }
  }
  const temporary = quoteIdent(uniqueTemporaryName(`__inkstone_fk_check_${(hash >>> 0).toString(16)}`, used))
  const statements = ['PRAGMA foreign_key_check;']
  if (!remote) {
    statements.push(
      `CREATE TEMP TABLE ${temporary} (violations INTEGER NOT NULL CHECK (violations = 0));`,
      `INSERT INTO temp.${temporary} SELECT COUNT(*) FROM pragma_foreign_key_check;`,
      `DROP TABLE temp.${temporary};`,
    )
  }
  return statements
}

export function buildDiagramDdl(
  original: SchemaModel,
  draft: DiagramDraft,
  objects: RebuildObjects = {},
  options: DiagramDdlOptions = {},
): DiagramDdlPlan {
  const warnings: DdlWarning[] = []
  const manualReasons: DiagramDdlManualReason[] = []
  const summary: DiagramDdlSummary = {
    createdTables: 0,
    rebuiltTables: 0,
    droppedTables: 0,
    createdIndexes: 0,
    droppedIndexes: 0,
  }
  const views: SchemaModel['views'] = [...(objects.views ?? original.views)]
  const triggers: SchemaModel['triggers'] = [...(objects.triggers ?? original.triggers)]
  const indexes: Array<{ name: string; columns: string[]; sql: string | null; unique?: boolean; table?: string }> = [
    ...(objects.indexes ?? original.indexes),
  ]
  const originalByName = new Map(original.tables.map((table) => [table.name.toLowerCase(), table]))
  const originalDraftByName = new Map(
    original.tables.map((table) => [
      table.name.toLowerCase(),
      parsedTableToDiagramTable(table, originalIndexesFor(original, table.name)),
    ]),
  )
  const renameSource = new Map<string, string>()
  const oldToNew = new Map<string, string>()
  for (const entry of draft.renames ?? []) {
    renameSource.set(entry.to, entry.from)
    oldToNew.set(entry.from.toLowerCase(), entry.to)
  }

  const seenOriginal = new Set<string>()
  const created: DiagramTable[] = []
  const nativeRenames: NativeRenameEntry[] = []
  const rebuilt: RebuildEntry[] = []
  const indexDiffs: Array<{ original: DiagramTable; draft: DiagramTable }> = []
  const allColumnRenames = new Map<string, string>()
  const columnMapsByTable = new Map<string, ReadonlyMap<string, string>>()

  for (const table of draft.tables) {
    const sourceName = renameSource.get(table.id) ?? table.id
    const originalTable = originalByName.get(sourceName.toLowerCase())
    for (const index of table.indexes) {
      if (!validateRawIndex(index, table, sourceName)) {
        addManualReason(manualReasons, 'unsupported_definition', `${table.name}.${index.name}`)
      }
    }
    if (!originalTable) {
      validateTableDefinition(table, manualReasons)
      created.push(table)
      continue
    }
    seenOriginal.add(originalTable.name.toLowerCase())
    const originalDiagram = originalDraftByName.get(originalTable.name.toLowerCase())!
    const renames = columnRenames(originalTable, table)
    const columns = new Map(renames.map((rename) => [rename.from.toLowerCase(), rename.to]))
    columnMapsByTable.set(originalTable.name.toLowerCase(), columns)
    columnMapsByTable.set(table.name.toLowerCase(), columns)
    for (const [from, to] of columns) {
      const previous = allColumnRenames.get(from)
      if (previous && previous !== to) {
        allColumnRenames.set(from, `\u0000${from}`)
      } else if (!previous) {
        allColumnRenames.set(from, to)
      }
    }
    if (structureMatches(originalDiagram, table, oldToNew, columns)) {
      if (originalTable.name !== table.name || renames.length > 0) {
        nativeRenames.push({ from: originalTable.name, to: table.name, columns: renames })
      }
      indexDiffs.push({ original: originalDiagram, draft: table })
      continue
    }
    if (originalTable.name !== table.name) {
      nativeRenames.push({ from: originalTable.name, to: table.name, columns: [] })
    }
    rebuilt.push({ original: originalTable, originalDiagram, draft: table })
  }

  const dropped = original.tables.filter((table) => !seenOriginal.has(table.name.toLowerCase()))
  const droppedNames = new Set(dropped.map((table) => table.name.toLowerCase()))
  const graph = createDependencyGraph(
    original.tables,
    views,
    triggers,
    indexes,
    originalDraftByName,
  )
  const used = new Set<string>([
    ...original.tables.map((table) => table.name.toLowerCase()),
    ...draft.tables.map((table) => table.name.toLowerCase()),
    ...views.map((view) => view.name.toLowerCase()),
    ...triggers.map((trigger) => trigger.name.toLowerCase()),
    ...indexes.map((index) => index.name.toLowerCase()),
  ])

  if (original.truncated) addManualReason(manualReasons, 'incomplete_schema', original.tables[0]?.name ?? 'schema')
  for (const table of original.tables) {
    if (seenOriginal.has(table.name.toLowerCase()) && table.columns.length === 0) {
      addManualReason(manualReasons, 'unsupported_definition', table.name)
    }
  }
  for (const entry of nativeRenames) {
    const target = entry.to.toLowerCase()
    if (entry.from.toLowerCase() !== target && originalByName.has(target) && !oldToNew.has(target)) {
      addManualReason(manualReasons, 'unsupported_definition', `${entry.from} -> ${entry.to}`)
    }
  }

  const canDisableForeignKeys = options.foreignKeysOff !== false && !options.remote
  for (const entry of rebuilt) {
    const key = entry.original.name.toLowerCase()
    const inbound = [...dependentClosure(graph, [key])]
      .filter((dependent) => graph.nodes.get(dependent)?.kind === 'table')
      .filter((dependent) => dependent !== key || graph.dependencies.get(key)?.has(key))
      .map((dependent) => graph.nodes.get(dependent)!.name)
    if (inbound.length > 0 && !canDisableForeignKeys) {
      addManualReason(
        manualReasons,
        options.remote ? 'remote_inbound_foreign_keys' : 'foreign_keys_required',
        entry.original.name,
        inbound,
      )
    }
  }

  const changedRoots = [
    ...rebuilt.map((entry) => entry.original.name.toLowerCase()),
    ...dropped.map((table) => table.name.toLowerCase()),
  ]
  const affected = dependentClosure(graph, changedRoots)
  const affectedViews = views.filter((view) => affected.has(view.name.toLowerCase()))
  const affectedTriggers = triggers.filter((trigger) => affected.has(trigger.name.toLowerCase()))
  const removedByTable = new Map<string, string[]>()
  for (const entry of rebuilt) {
    const sources = new Set(entry.draft.columns.map((column) => column.sourceName?.toLowerCase()).filter(Boolean))
    removedByTable.set(
      entry.original.name.toLowerCase(),
      entry.original.columns
        .filter((column) => !sources.has(column.name.toLowerCase()))
        .map((column) => column.name),
    )
  }
  const allRemoved = [...removedByTable.values()].flat()
  for (const view of affectedViews) {
    const referenced = intersectRemoved(view.sql, allRemoved)
    if (referenced.length > 0) addManualReason(manualReasons, 'unsupported_dependency', view.name, referenced)
  }
  for (const trigger of affectedTriggers) {
    const referenced = intersectRemoved(trigger.sql, allRemoved)
    if (referenced.length > 0) addManualReason(manualReasons, 'unsupported_dependency', trigger.name, referenced)
  }

  for (const table of dropped) {
    const key = table.name.toLowerCase()
    const closure = dependentClosure(graph, [key])
    for (const view of affectedViews) {
      if (closure.has(view.name.toLowerCase())) addManualReason(manualReasons, 'unsupported_dependency', view.name, [table.name])
    }
    const dependents = [...closure]
      .filter((dependent) => graph.nodes.get(dependent)?.kind === 'table')
      .map((dependent) => graph.nodes.get(dependent)!.name)
    const remainingDependents = dependents.filter((name) => !droppedNames.has(name.toLowerCase()))
    if (remainingDependents.length > 0) {
      addManualReason(manualReasons, 'unsupported_dependency', table.name, remainingDependents)
    }
    for (const trigger of affectedTriggers) {
      if (trigger.table?.toLowerCase() !== key && closure.has(trigger.name.toLowerCase())) {
        addManualReason(manualReasons, 'unsupported_dependency', trigger.name, [table.name])
      }
    }
  }

  const ambiguousColumns = new Set(
    [...allColumnRenames]
      .filter(([, value]) => value.startsWith('\u0000'))
      .map(([name]) => name),
  )
  if (ambiguousColumns.size > 0) {
    for (const object of [...affectedViews, ...affectedTriggers]) {
      const referenced = extractSqlIdentifiers(object.sql)
      if (referenced.some((identifier) => ambiguousColumns.has(identifier.toLowerCase()))) {
        addManualReason(manualReasons, 'unsupported_definition', object.name)
      }
    }
  }

  const objectColumnMaps = new Map(columnMapsByTable)
  for (const view of orderedViews(graph, affectedViews)) {
    const merged = new Map<string, string>()
    let conflict = false
    for (const dependency of graph.dependencies.get(view.name.toLowerCase()) ?? []) {
      for (const [from, to] of objectColumnMaps.get(dependency) ?? []) {
        const existing = merged.get(from)
        if (existing && existing !== to) conflict = true
        else merged.set(from, to)
      }
    }
    if (conflict) addManualReason(manualReasons, 'unsupported_definition', view.name)
    objectColumnMaps.set(view.name.toLowerCase(), merged)
  }

  const rebuiltResults = rebuilt.map((entry) => rebuildStatements(
    entry,
    entry.draft.name,
    oldToNew,
    new Map([...allColumnRenames].filter(([, value]) => !value.startsWith('\u0000'))),
    objectColumnMaps,
    used,
    manualReasons,
  ))
  for (const result of rebuiltResults) warnings.push(...result.warnings)
  for (const table of created) {
    if (table.constraints.some((constraint) => constraint.kind === 'unknown')) {
      addManualReason(manualReasons, 'unsupported_definition', table.name)
    }
  }

  for (const table of created) {
    const result = createTableStatements(table)
    warnings.push(...result.warnings)
    summary.createdTables++
    summary.createdIndexes += table.indexes.length
  }
  for (const entry of rebuilt) {
    summary.rebuiltTables++
    summary.createdIndexes += entry.draft.indexes.length
  }
  for (const table of dropped) {
    warnings.push({ code: 'data_loss_drop_table', target: table.name })
    summary.droppedTables++
  }

  checkRelationships(draft, warnings)
  if (manualReasons.length > 0 || rebuiltResults.some((result) => result.statements.length === 0 && rebuilt.some((entry) => entry.draft.name))) {
    const emptyRebuild = rebuilt.find((entry) => entry.draft.columns.filter((column) => column.name.trim()).length === 0)
    if (emptyRebuild) warnings.push({ code: 'no_columns', target: emptyRebuild.draft.name })
    return { statements: [], warnings, summary, status: 'manual', manualReasons }
  }

  const body: string[] = []
  for (const trigger of affectedTriggers) body.push(`DROP TRIGGER ${quoteIdent(trigger.name)};`)
  const dropViews = orderedViews(graph, affectedViews).toReversed()
  for (const view of dropViews) body.push(`DROP VIEW ${quoteIdent(view.name)};`)

  body.push(...nativeRenameStatements(nativeRenames, used))
  for (const entry of nativeRenames) {
    for (const column of entry.columns) {
      body.push(`ALTER TABLE ${quoteIdent(entry.to)} RENAME COLUMN ${quoteIdent(column.from)} TO ${quoteIdent(column.to)};`)
    }
  }
  for (const entry of rebuilt) {
    for (const column of columnRenames(entry.original, entry.draft)) {
      body.push(`ALTER TABLE ${quoteIdent(entry.draft.name)} RENAME COLUMN ${quoteIdent(column.from)} TO ${quoteIdent(column.to)};`)
    }
  }

  const mapping: SqlIdentifierMaps = {
    tables: oldToNew,
    columnMaps: objectColumnMaps,
  }
  for (let index = 0; index < created.length; index++) {
    body.push(...createTableStatements(created[index]!).statements)
  }
  for (const result of rebuiltResults) body.push(...result.statements)
  for (const table of dropped) body.push(`DROP TABLE ${quoteIdent(table.name)};`)
  for (const entry of indexDiffs) {
    const result = indexDiffStatements(entry.original, entry.draft, { ...mapping, defaultTable: entry.draft.name })
    body.push(...result.statements)
    summary.createdIndexes += result.created
    summary.droppedIndexes += result.dropped
  }
  for (const view of orderedViews(graph, affectedViews)) {
    body.push(withSemicolon(rewriteSqlIdentifiers(view.sql, mapping)))
  }
  for (const trigger of affectedTriggers) {
    body.push(withSemicolon(rewriteSqlIdentifiers(trigger.sql, { ...mapping, defaultTable: trigger.table })))
  }

  if (body.length === 0) return { statements: [], warnings, summary, status: 'ready', manualReasons: [] }
  const statements = options.remote
    ? ['BEGIN;', ...body, ...foreignKeyCheckStatements(true, used), 'COMMIT;']
    : ['PRAGMA foreign_keys = OFF;', 'BEGIN;', ...body, ...foreignKeyCheckStatements(false, used), 'COMMIT;', 'PRAGMA foreign_keys = ON;']
  return { statements, warnings, summary, status: 'ready', manualReasons: [] }
}

export type SchemaDefinitionKind = 'view' | 'trigger'

function definitionDependents(original: SchemaModel, targetName: string): Array<{ name: string; sql: string }> {
  const target = targetName.toLowerCase()
  return [
    ...original.views.filter((view) => (
      view.name.toLowerCase() !== target
      && extractSqlTableReferences(view.sql, 'view').some((reference) => reference.toLowerCase() === target)
    )),
    ...original.triggers.filter((trigger) => (
      trigger.name.toLowerCase() !== target
      && extractSqlTableReferences(trigger.sql, 'trigger').some((reference) => reference.toLowerCase() === target)
    )),
  ]
}

export interface DefinitionDdlInput {
  kind: SchemaDefinitionKind
  previousName?: string
  name?: string
  sql?: string
}

export function buildDefinitionDdl(original: SchemaModel, input: DefinitionDdlInput): DiagramDdlPlan {
  const manualReasons: DiagramDdlManualReason[] = []
  const summary: DiagramDdlSummary = {
    createdTables: 0,
    rebuiltTables: 0,
    droppedTables: 0,
    createdIndexes: 0,
    droppedIndexes: 0,
  }
  if (original.truncated) {
    return {
      statements: [], warnings: [], summary, status: 'manual',
      manualReasons: [{ code: 'incomplete_schema', target: input.previousName ?? input.name ?? input.kind }],
    }
  }

  const definitions = input.kind === 'view' ? original.views : original.triggers
  const previous = input.previousName
    ? definitions.find((definition) => definition.name.toLowerCase() === input.previousName!.toLowerCase())
    : undefined
  if (input.previousName && !previous) {
    addManualReason(manualReasons, 'unsupported_definition', input.previousName)
  }

  if (input.sql === undefined) {
    if (!input.previousName || !previous) {
      addManualReason(manualReasons, 'unsupported_definition', input.previousName ?? input.kind)
      return { statements: [], warnings: [], summary, status: 'manual', manualReasons }
    }
    if (input.kind === 'view') {
      for (const dependent of definitionDependents(original, previous.name)) {
        addManualReason(manualReasons, 'unsupported_dependency', dependent.name, [previous.name])
      }
    }
    if (manualReasons.length > 0) return { statements: [], warnings: [], summary, status: 'manual', manualReasons }
    return {
      statements: ['BEGIN;', `DROP ${input.kind.toUpperCase()} ${quoteIdent(previous.name)};`, 'COMMIT;'],
      warnings: [], summary, status: 'ready', manualReasons: [],
    }
  }

  const parsed = parseSchemaDefinition(input.sql)
  const name = input.name?.trim() ?? ''
  if (!parsed || parsed.kind !== input.kind || !name || parsed.name.toLowerCase() !== name.toLowerCase()) {
    addManualReason(manualReasons, 'unsupported_definition', name || input.previousName || input.kind)
  }
  const conflict = definitions.find((definition) => (
    definition.name.toLowerCase() === name.toLowerCase()
    && definition.name.toLowerCase() !== previous?.name.toLowerCase()
  ))
  if (conflict) addManualReason(manualReasons, 'unsupported_definition', conflict.name)
  if (input.kind === 'view' && previous) {
    for (const dependent of definitionDependents(original, previous.name)) {
      addManualReason(manualReasons, 'unsupported_dependency', dependent.name, [previous.name])
    }
  }
  if (manualReasons.length > 0) return { statements: [], warnings: [], summary, status: 'manual', manualReasons }

  const statements = ['BEGIN;']
  if (previous) statements.push(`DROP ${input.kind.toUpperCase()} ${quoteIdent(previous.name)};`)
  statements.push(withSemicolon(input.sql), 'COMMIT;')
  return { statements, warnings: [], summary, status: 'ready', manualReasons: [] }
}

export function relationshipsForTable(draft: DiagramDraft, tableId: string): DiagramRelationship[] {
  return draft.relationships.filter(
    (relationship) => relationship.startTableId === tableId || relationship.endTableId === tableId,
  )
}

export function constraintForRelationship(
  table: DiagramTable,
  relationship: DiagramRelationship,
): DiagramConstraint | null {
  return table.constraints.find((constraint) => constraint.id === relationship.constraintId) ?? null
}

export function indexColumnsFromSql(sql: string | null): string[] {
  if (!sql) return []
  return parseCreateIndex(sql)?.columns ?? []
}
