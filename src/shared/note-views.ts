/** Shared schema, validation and display helpers for saved note property views. */
import type { NotePropertyTableRow, NoteView, NoteViewConfig, NoteViewFilter, NoteViewFilterLeaf, NoteViewFilterOp, NoteViewSort } from './types-notes'

export const NOTE_VIEW_FILTER_OPS = [
  'eq', 'neq', 'contains', 'startsWith', 'gt', 'gte', 'lt', 'lte', 'isEmpty', 'notEmpty', 'dateBetween', 'tagHas',
] as const

export const NOTE_VIEW_LIMITS = {
  name: 120,
  viewsPerUser: 100,
  columns: 80,
  key: 128,
  value: 500,
  sort: 5,
  filterDepth: 8,
  filterNodes: 60,
  pageLimit: 100,
} as const

const FILTER_OP_SET = new Set<string>(NOTE_VIEW_FILTER_OPS)
const SORT_DIR_SET = new Set(['asc', 'desc'])

export type NoteViewValidation = { ok: true; config: NoteViewConfig } | { ok: false; error: string }

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function cleanKey(value: unknown, label: string): string {
  if (typeof value !== 'string') throw new Error(`${label} must be a string`)
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > NOTE_VIEW_LIMITS.key) throw new Error(`${label} is not valid`)
  return trimmed
}

function cleanSort(value: unknown): NoteViewSort[] {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > NOTE_VIEW_LIMITS.sort) throw new Error('sort is not valid')
  const seen = new Set<string>()
  const out: NoteViewSort[] = []
  for (const item of value) {
    if (!isRecord(item)) throw new Error('sort entry must be an object')
    const key = cleanKey(item.key, 'sort.key')
    const dir = item.dir
    if (typeof dir !== 'string' || !SORT_DIR_SET.has(dir)) throw new Error('sort.dir must be asc or desc')
    const lower = key.toLocaleLowerCase()
    if (seen.has(lower)) continue
    seen.add(lower)
    out.push({ key, dir: dir as 'asc' | 'desc' })
  }
  return out
}

function cleanFilterLeaf(node: Record<string, unknown>, counter: { count: number }): NoteViewFilterLeaf {
  counter.count += 1
  if (counter.count > NOTE_VIEW_LIMITS.filterNodes) throw new Error('filters contain too many nodes')
  const key = cleanKey(node.key, 'filter.key')
  if (typeof node.op !== 'string' || !FILTER_OP_SET.has(node.op)) throw new Error('filter.op is not valid')
  const op = node.op as NoteViewFilterOp
  const value = node.value
  if (op === 'isEmpty' || op === 'notEmpty') return { key, op }
  if (op === 'dateBetween') {
    if (!Array.isArray(value) || value.length !== 2) throw new Error('dateBetween needs a two-item value')
    const pair = value.map((entry): string | number => {
      if (typeof entry === 'number' && Number.isFinite(entry)) return entry
      if (typeof entry === 'string' && entry.trim()) return entry.trim().slice(0, 80)
      throw new Error('dateBetween needs date strings or timestamps')
    })
    return { key, op, value: pair }
  }
  if (op === 'contains' || op === 'startsWith' || op === 'tagHas') {
    if (typeof value !== 'string' || !value.trim() || value.length > NOTE_VIEW_LIMITS.value) {
      throw new Error(`${op} needs a non-empty string value`)
    }
    return { key, op, value: value.trim() }
  }
  if (typeof value === 'string') {
    if (value.length > NOTE_VIEW_LIMITS.value) throw new Error('filter value is too long')
    return { key, op, value }
  }
  if (typeof value === 'number' && Number.isFinite(value)) return { key, op, value }
  if (typeof value === 'boolean') return { key, op, value }
  throw new Error('filter value must be a string, number or boolean')
}

function cleanFilter(node: unknown, depth: number, counter: { count: number }): NoteViewFilter {
  if (depth > NOTE_VIEW_LIMITS.filterDepth) throw new Error('filters are nested too deeply')
  if (!isRecord(node)) throw new Error('filter must be an object')
  if (Array.isArray(node.and) || Array.isArray(node.or)) {
    const operator = Array.isArray(node.and) ? 'and' : 'or'
    const list = node[operator] as unknown[]
    if (list.length === 0 || list.length > NOTE_VIEW_LIMITS.filterNodes) throw new Error(`${operator} must not be empty`)
    return { [operator]: list.map((child) => cleanFilter(child, depth + 1, counter)) } as NoteViewFilter
  }
  if (node.not !== undefined) {
    return { not: cleanFilter(node.not, depth + 1, counter) }
  }
  return cleanFilterLeaf(node, counter)
}

export function validateNoteViewConfig(raw: unknown): NoteViewValidation {
  try {
    if (!isRecord(raw)) return { ok: false, error: 'config must be an object' }
    const allowed = new Set(['columns', 'filters', 'sort', 'groupBy'])
    for (const key of Object.keys(raw)) {
      if (!allowed.has(key)) return { ok: false, error: `Unknown config field: ${key}` }
    }
    if (!Array.isArray(raw.columns)) return { ok: false, error: 'columns must be an array' }
    if (raw.columns.length > NOTE_VIEW_LIMITS.columns) return { ok: false, error: 'Too many columns' }
    const columns: string[] = []
    const seen = new Set<string>()
    for (const entry of raw.columns) {
      const key = cleanKey(entry, 'columns entry')
      const lower = key.toLocaleLowerCase()
      if (seen.has(lower)) continue
      seen.add(lower)
      columns.push(key)
    }
    const config: NoteViewConfig = { columns }
    if (raw.filters !== undefined && raw.filters !== null) {
      config.filters = cleanFilter(raw.filters, 0, { count: 0 })
    }
    const sort = cleanSort(raw.sort)
    if (sort.length) config.sort = sort
    if (raw.groupBy !== undefined && raw.groupBy !== null) {
      if (!isRecord(raw.groupBy)) return { ok: false, error: 'groupBy must be an object' }
      const key = cleanKey(raw.groupBy.key, 'groupBy.key')
      const dir = raw.groupBy.dir ?? 'asc'
      if (typeof dir !== 'string' || !SORT_DIR_SET.has(dir)) return { ok: false, error: 'groupBy.dir must be asc or desc' }
      config.groupBy = { key, dir: dir as 'asc' | 'desc' }
    }
    return { ok: true, config }
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error) }
  }
}

export function noteViewConfigWithRows(current: NoteViewConfig, rows: readonly NotePropertyTableRow[]): NoteViewConfig {
  if (current.columns.length > 0) return current
  const counts = new Map<string, number>()
  for (const row of rows) {
    for (const key of Object.keys(row.properties)) counts.set(key, (counts.get(key) ?? 0) + 1)
  }
  return {
    ...current,
    columns: [...counts.entries()]
      .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
      .slice(0, NOTE_VIEW_LIMITS.columns)
      .map(([key]) => key),
  }
}

export function noteViewTitle(view: Pick<NoteView, 'name'>): string {
  return view.name.trim()
}

function isFilterLeaf(filter: NoteViewFilter): filter is NoteViewFilterLeaf {
  return 'key' in filter && 'op' in filter
}

export function filterLeafSummary(filter: NoteViewFilter): string {
  if (!isFilterLeaf(filter)) {
    if (filter.and) return filter.and.map(filterLeafSummary).join(' AND ')
    if (filter.or) return `(${filter.or.map(filterLeafSummary).join(' OR ')})`
    if (filter.not) return `NOT (${filterLeafSummary(filter.not)})`
    return ''
  }
  return `${filter.key} ${filter.op}${filter.value !== undefined ? ` ${String(filter.value)}` : ''}`
}
