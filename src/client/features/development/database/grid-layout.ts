import { readJsonPreference, writeJsonPreference } from './preferences'

const STORAGE_PREFIX = 'inkstone.development.database.grid.'
const HIDDEN_PREFIX = 'inkstone.development.database.grid.hidden.'

export const GRID_DEFAULT_COLUMN_WIDTH = 150
export const GRID_MIN_COLUMN_WIDTH = 60
export const GRID_MAX_COLUMN_WIDTH = 600

export interface GridLayoutState {
  widths: Record<number, number>
  pinned: Set<number>
}

interface StoredGridLayout {
  widths: Record<string, number>
  pinned: string[]
}

function optionValue(value: unknown, max: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null
  return Math.min(max, Math.max(GRID_MIN_COLUMN_WIDTH, Math.round(value)))
}

/** Layouts are keyed by column name so a schema change or column reorder keeps the widths. */
export function loadGridLayout(layoutKey: string, columns: string[]): GridLayoutState {
  const parsed = readJsonPreference<Partial<StoredGridLayout>>(`${STORAGE_PREFIX}${layoutKey}`, {})
  const widths: Record<number, number> = {}
  const pinned = new Set<number>()
  if (!parsed || typeof parsed !== 'object') return { widths, pinned }
  const storedWidths = parsed.widths && typeof parsed.widths === 'object' ? parsed.widths : {}
  for (const [name, value] of Object.entries(storedWidths)) {
    const index = columns.indexOf(name)
    const width = optionValue(value, GRID_MAX_COLUMN_WIDTH)
    if (index >= 0 && width !== null) widths[index] = width
  }
  if (Array.isArray(parsed.pinned)) {
    for (const name of parsed.pinned) {
      const index = columns.indexOf(name)
      if (index >= 0) pinned.add(index)
    }
  }
  return { widths, pinned }
}

export function saveGridLayout(
  layoutKey: string,
  columns: string[],
  widths: Record<number, number>,
  pinned: Set<number>,
): void {
  const storedWidths: Record<string, number> = {}
  for (const [index, width] of Object.entries(widths)) {
    const name = columns[Number(index)]
    const value = optionValue(width, GRID_MAX_COLUMN_WIDTH)
    if (name !== undefined && value !== null) storedWidths[name] = value
  }
  const storedPinned = columns.filter((_, index) => pinned.has(index))
  writeJsonPreference(`${STORAGE_PREFIX}${layoutKey}`, { widths: storedWidths, pinned: storedPinned })
}

/** Hidden columns are stored by name for the same reason as widths. */
export function loadHiddenColumns(layoutKey: string, columns: string[]): Set<number> {
  const stored = readJsonPreference<unknown>(`${HIDDEN_PREFIX}${layoutKey}`, [])
  const names = Array.isArray(stored) ? stored.filter((entry): entry is string => typeof entry === 'string') : []
  const hidden = new Set<number>()
  for (const name of names) {
    const index = columns.indexOf(name)
    if (index >= 0) hidden.add(index)
  }
  return hidden
}

export function saveHiddenColumns(layoutKey: string, columns: string[], hidden: Set<number>): void {
  writeJsonPreference(`${HIDDEN_PREFIX}${layoutKey}`, columns.filter((_, index) => hidden.has(index)))
}
