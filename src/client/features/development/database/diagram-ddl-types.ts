/** Database diagram DDL plan, summary, and reason types. */
import type { ParsedTable } from '@shared/development/database/types'
import type { DiagramTable } from './diagram'
import type { DdlWarning } from './ddl'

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

export interface RebuildEntry {
  original: ParsedTable
  originalDiagram: DiagramTable
  draft: DiagramTable
}

export interface NativeRenameEntry {
  from: string
  to: string
  columns: Array<{ from: string; to: string }>
}

export interface DependencyNode {
  kind: 'table' | 'view' | 'trigger' | 'index'
  name: string
  sql?: string
  owner?: string
}

export interface DependencyGraph {
  nodes: Map<string, DependencyNode>
  dependencies: Map<string, Set<string>>
  dependents: Map<string, Set<string>>
}

