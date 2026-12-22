/** Database studio app types, tabs and sorting helpers. */
import { lazy } from 'react'
import { FileCode2, GitBranch, Pencil, Table2, Trash2 } from 'lucide-react'
import type { DatabaseConnectionView, SchemaModel } from '@shared/development/database/types'
import type { StudioTab, StudioTabKind } from './types'
export const EMPTY_SCHEMA: SchemaModel = { tables: [], views: [], triggers: [], indexes: [] }

export const ErdView = lazy(() => import('./ErdView').then((module) => ({ default: module.ErdView })))

export const NEW_LOCAL_NAME = 'untitled.sqlite'

export const DRAFT_DEBOUNCE_MS = 400

export type StudioTabState = StudioTab & { initialDirty?: boolean }

export let tabSeq = 0

export function nextTabId(): string {
  tabSeq += 1
  return `db-${Date.now()}-${tabSeq}`
}

export function queryTab(initialSql?: string, initialDirty = Boolean(initialSql)): StudioTabState {
  return { id: nextTabId(), kind: 'query', initialSql, initialDirty }
}

export function sortConnections(list: DatabaseConnectionView[]): DatabaseConnectionView[] {
  return list.toSorted((left, right) => {
    if (left.isPinned !== right.isPinned) return left.isPinned ? -1 : 1
    if (left.isFavorite !== right.isFavorite) return left.isFavorite ? -1 : 1
    if (left.sort !== right.sort) return left.sort - right.sort
    return left.id.localeCompare(right.id)
  })
}

export function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items
  const next = [...items]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item!)
  return next
}

export function tabKindIcon(kind: StudioTabKind) {
  if (kind === 'data') return <Table2 size={13} />
  if (kind === 'schema') return <Pencil size={13} />
  if (kind === 'tools') return <Trash2 size={13} />
  if (kind === 'erd') return <GitBranch size={13} />
  return <FileCode2 size={13} />
}
