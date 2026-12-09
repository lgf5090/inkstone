import type { TableSortRule } from '@shared/development/database/types'
import { FILTER_OPERATORS, type FilterCondition } from './types'
import { readJsonPreference, writeJsonPreference } from './preferences'

const STORAGE_PREFIX = 'inkstone.development.database.table-view.'
const PAGE_SIZES = [50, 100, 200] as const

export interface TableViewState {
  filters: FilterCondition[]
  search: string
  sort: TableSortRule[]
  pageSize: number
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function readFilters(value: unknown, columns: readonly string[]): FilterCondition[] {
  if (!Array.isArray(value)) return []
  const known = new Set(columns)
  return value.flatMap((entry, index): FilterCondition[] => {
    if (!isRecord(entry)) return []
    const column = typeof entry.column === 'string' ? entry.column : ''
    const op = FILTER_OPERATORS.find((candidate) => candidate === entry.op)
    if (!known.has(column) || !op) return []
    const value = typeof entry.value === 'string' ? entry.value : ''
    return [{ id: `restored-${index}`, column, op, value }]
  })
}

function readSort(value: unknown, columns: readonly string[]): TableSortRule[] {
  if (!Array.isArray(value)) return []
  const known = new Set(columns)
  return value.flatMap((entry): TableSortRule[] => {
    if (!isRecord(entry)) return []
    const column = typeof entry.column === 'string' ? entry.column : ''
    if (!known.has(column)) return []
    const dir = entry.dir === 'DESC' ? 'DESC' : 'ASC'
    return [{ column, dir }]
  })
}

/** Restores the table view (filters, search, sort, page size) of one connection + table pair. */
export function loadTableViewState(key: string, columns: readonly string[]): TableViewState | null {
  const parsed = readJsonPreference<unknown>(`${STORAGE_PREFIX}${key}`, null)
  if (!isRecord(parsed)) return null
  const pageSize = PAGE_SIZES.find((candidate) => candidate === parsed.pageSize) ?? PAGE_SIZES[0]
  return {
    filters: readFilters(parsed.filters, columns),
    search: typeof parsed.search === 'string' ? parsed.search.slice(0, 500) : '',
    sort: readSort(parsed.sort, columns),
    pageSize,
  }
}

export function saveTableViewState(key: string, state: TableViewState): void {
  writeJsonPreference(`${STORAGE_PREFIX}${key}`, {
    filters: state.filters,
    search: state.search.slice(0, 500),
    sort: state.sort,
    pageSize: state.pageSize,
  })
}
