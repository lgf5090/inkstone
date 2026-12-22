/** Database diagram DDL orchestration, validation, and definition change building. */
import type { ParsedTable, SchemaModel } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import type { DiagramConstraint } from './constraints'
import {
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
  parseSchemaDefinition,
  rewriteSqlIdentifiers,
  type SqlIdentifierMaps,
} from './schema-parse'
import type { DiagramDdlManualReason, DiagramDdlOptions, DiagramDdlPlan, DiagramDdlSummary, DependencyGraph, DependencyNode, NativeRenameEntry, RebuildEntry } from './diagram-ddl-types'
import { addManualReason, columnRenames, createTableStatements, intersectRemoved, rebuildStatements, structureMatches, uniqueTemporaryName, validateRawIndex, validateTableDefinition, withSemicolon } from './diagram-ddl-generation'

export type { DiagramDdlManualCode, DiagramDdlManualReason, DiagramDdlOptions, DiagramDdlPlan, DiagramDdlSummary } from './diagram-ddl-types'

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

