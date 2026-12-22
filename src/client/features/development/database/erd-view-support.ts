import type { ParsedTable, SchemaModel } from '@shared/development/database/types'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import type { DiagramDdlPlan } from './diagram-ddl'
import type { DiagramDraft } from './diagram'

export interface ErdMenuState {
  table: string
  x: number
  y: number
}

export interface RelationDrag {
  sourceTable: string
  sourceColumn: string
  startClientX: number
  startClientY: number
  screenX: number
  screenY: number
  currentX: number
  currentY: number
  moved: boolean
}

export const EMPTY_SCHEMA: SchemaModel = { tables: [], views: [], triggers: [], indexes: [] }

export function uniqueTableName(draft: DiagramDraft, base: string): string {
  const taken = new Set(draft.tables.map((table) => table.name.toLowerCase()))
  if (!taken.has(base.toLowerCase())) return base
  let index = 2
  while (taken.has(`${base}_${index}`.toLowerCase())) index += 1
  return `${base}_${index}`
}

export function tableSignature(schema: SchemaModel): string {
  return JSON.stringify([
    schema.tables.map((table) => [table.name, table.sql, table.columns.length]),
    schema.indexes.map((index) => [index.name, index.sql, index.table]),
    schema.views.map((view) => view.sql),
    schema.triggers.map((trigger) => trigger.sql),
  ])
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


export function withTables(tables: ParsedTable[]): SchemaModel {
  return { tables, views: [], triggers: [], indexes: EMPTY_SCHEMA.indexes }
}
