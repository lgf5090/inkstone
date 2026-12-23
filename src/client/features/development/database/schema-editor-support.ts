/** Schema editor helpers: tabs, signatures, indexes, and SQL object plans. */
import type { ParsedTable, SchemaModel } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { tableContentSignature, type DiagramIndex, type DiagramTable } from './diagram'
import { makeDiagramId, type RefAction } from './constraints'
import { type DiagramDdlPlan } from './diagram-ddl'
import type { StudioDriver } from './drivers'
import { extractSqlTableReferences, parseCreateIndex, parseSchemaDefinition } from './schema-parse'
export type EditorTab = 'fields' | 'indexes' | 'foreignKeys' | 'constraints' | 'sql'

export const TABS: EditorTab[] = ['fields', 'indexes', 'foreignKeys', 'constraints', 'sql']

export interface SchemaEditorProps {
  ensureWritable?: () => Promise<boolean>
  driver: StudioDriver
  table: ParsedTable | null
  schemaModel?: SchemaModel
  onSchemaChanged?: () => void
  onDirtyChange?: (dirty: boolean) => void
  onError: (message: string) => void
  onTableCreated?: (name: string) => void
}

export function editorSignature(table: DiagramTable): string {
  return JSON.stringify([table.name, tableContentSignature(table)])
}

export function indexesForSchema(schema: SchemaModel, tableName: string): DiagramIndex[] {
  return schema.indexes
    .filter((index) => index.table === tableName)
    .map((index) => ({
      id: makeDiagramId('index'),
      name: index.name,
      unique: index.unique,
      columns: [...index.columns],
      raw: index.sql,
      ...(index.sql && parseCreateIndex(index.sql)?.preserveRaw ? { preserveRaw: true, readOnly: true } : {}),
    }))
}

export function notify(message: string, tone: 'success' | 'danger' | 'warning'): void {
  useUi.getState().toast({ title: message, tone })
}

export function manualWarning(plan: DiagramDdlPlan): string {
  const reason = plan.manualReasons[0]
  if (!reason) return t('development.database.diagram.no_changes')
  if (reason.code === 'incomplete_schema') return t('development.database.app.schema_truncated')
  if (reason.code === 'remote_inbound_foreign_keys' || reason.code === 'foreign_keys_required') {
    return `${t('development.database.diagram.remote_warning')} ${reason.target}`
  }
  if (reason.code === 'unsupported_dependency') {
    return t('development.database.ddl.warning_dependents', {
      target: reason.target,
      columns: (reason.columns ?? []).join(', '),
    })
  }
  return t('development.database.ddl.warning_unknown_constraint', { target: reason.target })
}

export interface SqlObjectDraft {
  views: SchemaModel['views']
  triggers: SchemaModel['triggers']
}

export function cloneSqlObjects(schema: Pick<SchemaModel, 'views' | 'triggers'>): SqlObjectDraft {
  return {
    views: schema.views.map((view) => ({ ...view })),
    triggers: schema.triggers.map((trigger) => ({ ...trigger })),
  }
}

export function sqlObjectSignature(draft: SqlObjectDraft): string {
  return JSON.stringify([draft.views, draft.triggers])
}

export function withSemicolon(sql: string): string {
  return `${sql.trim().replace(/;+$/, '')};`
}

export function buildSqlObjectPlan(baseline: SqlObjectDraft, draft: SqlObjectDraft): DiagramDdlPlan {
  const statements: string[] = []
  const manualReasons: DiagramDdlPlan['manualReasons'] = []
  const baselineViews = new Map(baseline.views.map((view) => [view.name.toLowerCase(), view]))
  const baselineTriggers = new Map(baseline.triggers.map((trigger) => [trigger.name.toLowerCase(), trigger]))
  const draftViews = new Map(draft.views.map((view) => [view.name.toLowerCase(), view]))
  const draftTriggers = new Map(draft.triggers.map((trigger) => [trigger.name.toLowerCase(), trigger]))

  for (const view of baseline.views) {
    if (draftViews.has(view.name.toLowerCase())) continue
    const dependents = draft.views.filter((entry) => (
      entry.name.toLowerCase() !== view.name.toLowerCase()
      && extractSqlTableReferences(entry.sql, 'view').some((name) => name.toLowerCase() === view.name.toLowerCase())
    ))
    if (dependents.length > 0) {
      manualReasons.push({ code: 'unsupported_dependency', target: view.name, columns: dependents.map((entry) => entry.name) })
    } else {
      statements.push(`DROP VIEW ${quoteIdent(view.name)};`)
    }
  }
  for (const trigger of baseline.triggers) {
    if (!draftTriggers.has(trigger.name.toLowerCase())) statements.push(`DROP TRIGGER ${quoteIdent(trigger.name)};`)
  }
  for (const view of draft.views) {
    const parsed = parseSchemaDefinition(view.sql)
    const existing = baselineViews.get(view.name.toLowerCase())
    if (!parsed || parsed.kind !== 'view' || parsed.name.toLowerCase() !== view.name.toLowerCase()) {
      manualReasons.push({ code: 'unsupported_definition', target: view.name })
      continue
    }
    if (!existing || existing.sql.trim() !== view.sql.trim()) {
      if (existing) statements.push(`DROP VIEW ${quoteIdent(existing.name)};`)
      statements.push(withSemicolon(view.sql))
    }
  }
  for (const trigger of draft.triggers) {
    const parsed = parseSchemaDefinition(trigger.sql)
    const existing = baselineTriggers.get(trigger.name.toLowerCase())
    if (!parsed || parsed.kind !== 'trigger' || parsed.name.toLowerCase() !== trigger.name.toLowerCase()) {
      manualReasons.push({ code: 'unsupported_definition', target: trigger.name })
      continue
    }
    if (!existing || existing.sql.trim() !== trigger.sql.trim()) {
      if (existing) statements.push(`DROP TRIGGER ${quoteIdent(existing.name)};`)
      statements.push(withSemicolon(trigger.sql))
    }
  }
  return {
    statements,
    warnings: [],
    summary: { createdTables: 0, rebuiltTables: 0, droppedTables: 0, createdIndexes: 0, droppedIndexes: 0 },
    status: manualReasons.length > 0 ? 'manual' : 'ready',
    manualReasons,
  }
}

const REFERENCE_TARGET_PATTERN = /\bREFERENCES\s+(?:"((?:[^"]|"")*)"|`([^`]+)`|\[([^\]]+)\]|([A-Za-z_][\w$]*))/gi

export function foreignKeyReferencingTables(schema: Pick<SchemaModel, 'tables'>, tableName: string): string[] {
  const target = tableName.toLowerCase()
  const referencing: string[] = []
  for (const entry of schema.tables) {
    if (entry.name.toLowerCase() === target) continue
    for (const match of entry.sql.matchAll(REFERENCE_TARGET_PATTERN)) {
      const referenced = (match[1] ?? match[2] ?? match[3] ?? match[4] ?? '').replace(/""/g, '"')
      if (referenced.toLowerCase() === target) {
        referencing.push(entry.name)
        break
      }
    }
  }
  return referencing
}

export function describeActions(onUpdate: RefAction | undefined, onDelete: RefAction | undefined): string {
  const parts = [
    onUpdate && onUpdate !== 'NO ACTION' ? `ON UPDATE ${onUpdate}` : '',
    onDelete && onDelete !== 'NO ACTION' ? `ON DELETE ${onDelete}` : '',
  ].filter(Boolean)
  return parts.join(' · ')
}
