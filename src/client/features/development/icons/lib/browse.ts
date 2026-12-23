import type { IconFormat, IconSmartView, IconSort, IconSortDirection } from '@shared/development/icons/types'
import { ICON_SEARCH_MAX_LENGTH } from '@shared/development/icons/limits'

export type IconViewMode = 'grid' | 'list' | 'table'
export type IconDensity = 'small' | 'medium' | 'large'
export type IconStyleFilter = '' | 'line' | 'fill' | 'duotone' | 'brand'
export type IconColorFilter = '' | 'mono' | 'multi'

export interface BrowseState {
  q: string
  sort: IconSort
  direction: IconSortDirection
  state: IconSmartView
  view: IconViewMode
  density: IconDensity
  pageSize: number
  collections: string[]
  formats: IconFormat[]
  tags: string[]
  style: IconStyleFilter
  colorMode: IconColorFilter
  sizeMin: string
  sizeMax: string
  from: string
  to: string
}

export const DEFAULT_BROWSE: BrowseState = {
  q: '',
  sort: 'created',
  direction: 'desc',
  state: 'all',
  view: 'grid',
  density: 'medium',
  pageSize: 60,
  collections: [],
  formats: [],
  tags: [],
  style: '',
  colorMode: '',
  sizeMin: '',
  sizeMax: '',
  from: '',
  to: '',
}

const STORAGE_KEY = 'inkstone.icons.browse.v2'
const VIEWS: readonly IconViewMode[] = ['grid', 'list', 'table']
const DENSITIES: readonly IconDensity[] = ['small', 'medium', 'large']
const SORTS: readonly IconSort[] = ['created', 'updated', 'name', 'used']
const DIRECTIONS: readonly IconSortDirection[] = ['asc', 'desc']
const STATES: readonly IconSmartView[] = ['all', 'favorites', 'pinned', 'recent', 'uncategorized']
const FORMATS: readonly IconFormat[] = ['svg', 'png', 'jpg', 'webp']
const STYLES: readonly IconStyleFilter[] = ['', 'line', 'fill', 'duotone', 'brand']
const COLORS: readonly IconColorFilter[] = ['', 'mono', 'multi']

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && allowed.includes(value as T) ? (value as T) : fallback
}

function list(value: unknown): string[] {
  const items = Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : typeof value === 'string' ? value.split(',') : []
  return items.map((part) => part.trim()).filter(Boolean)
}

function text(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.slice(0, maxLength) : ''
}

function numericText(value: unknown, max: number): string {
  if (typeof value !== 'string' && typeof value !== 'number') return ''
  const raw = String(value).trim()
  if (!/^\d+$/.test(raw)) return ''
  const parsed = Number(raw)
  return Number.isFinite(parsed) && parsed >= 0 && parsed <= max ? String(parsed) : ''
}

function dateText(value: unknown): string {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(`${value}T00:00:00`)) ? value : ''
}

function dayStart(value: string): number | undefined {
  if (!value) return undefined
  const time = Date.parse(`${value}T00:00:00`)
  return Number.isFinite(time) ? time : undefined
}

export function readBrowseState(): BrowseState {
  if (typeof window === 'undefined') return DEFAULT_BROWSE
  let stored: Partial<BrowseState> = {}
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (raw) {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) stored = parsed as Partial<BrowseState>
    }
  } catch {
    stored = {}
  }
  const params = new URLSearchParams(window.location.search)
  const has = (key: string): boolean => params.has(key)
  const value = (key: string, fallback: unknown): unknown => (has(key) ? params.get(key) ?? '' : fallback)
  const sizes = { min: 8192, max: 8192 }
  return {
    q: text(value('q', stored.q), ICON_SEARCH_MAX_LENGTH),
    sort: pick(value('sort', stored.sort), SORTS, 'created'),
    direction: pick(value('dir', stored.direction), DIRECTIONS, 'desc'),
    state: pick(value('state', stored.state), STATES, 'all'),
    view: pick(value('view', stored.view), VIEWS, 'grid'),
    density: pick(value('density', stored.density), DENSITIES, 'medium'),
    pageSize: String(value('page', stored.pageSize ?? 60)) === '120' ? 120 : 60,
    collections: list(value('collections', stored.collections)),
    formats: list(value('formats', stored.formats)).filter((format): format is IconFormat => FORMATS.includes(format as IconFormat)),
    tags: list(value('tags', stored.tags)),
    style: pick(value('style', stored.style), STYLES, ''),
    colorMode: pick(value('color', stored.colorMode), COLORS, ''),
    sizeMin: numericText(value('smin', stored.sizeMin), sizes.min),
    sizeMax: numericText(value('smax', stored.sizeMax), sizes.max),
    from: dateText(value('from', stored.from)),
    to: dateText(value('to', stored.to)),
  }
}

export function writeBrowseState(state: BrowseState): void {
  if (typeof window === 'undefined') return
  const params = new URLSearchParams(window.location.search)
  const set = (key: string, value: string): void => {
    if (value) params.set(key, value)
    else params.delete(key)
  }
  set('q', state.q.slice(0, ICON_SEARCH_MAX_LENGTH))
  set('view', state.view)
  set('density', state.density)
  set('sort', state.sort)
  set('dir', state.direction === 'desc' ? '' : state.direction)
  set('state', state.state === 'all' ? '' : state.state)
  set('collections', state.collections.join(','))
  set('formats', state.formats.join(','))
  set('tags', state.tags.join(','))
  set('style', state.style)
  set('color', state.colorMode)
  set('smin', state.sizeMin)
  set('smax', state.sizeMax)
  set('from', state.from)
  set('to', state.to)
  set('page', state.pageSize === 60 ? '' : String(state.pageSize))
  const next = `${window.location.pathname}${params.toString() ? `?${params}` : ''}${window.location.hash}`
  window.history.replaceState(window.history.state, '', next)
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Private modes can refuse storage; the URL still carries the same selection.
  }
}

/** The API names a comma list for every multi-select and keeps the single-value keys for old links. */
export function browseQuery(state: BrowseState): Record<string, string | number | undefined> {
  const sizeMin = state.sizeMin && Number.isFinite(Number(state.sizeMin)) ? Number(state.sizeMin) : undefined
  const sizeMax = state.sizeMax && Number.isFinite(Number(state.sizeMax)) ? Number(state.sizeMax) : undefined
  return {
    limit: state.pageSize,
    q: state.q.slice(0, ICON_SEARCH_MAX_LENGTH) || undefined,
    sort: state.sort,
    direction: state.direction,
    state: state.state,
    collections: state.collections.length ? state.collections.join(',') : undefined,
    formats: state.formats.length ? state.formats.join(',') : undefined,
    tags: state.tags.length ? state.tags.join(',') : undefined,
    style: state.style || undefined,
    colorMode: state.colorMode || undefined,
    sizeMin: sizeMin !== undefined && sizeMin >= 0 ? sizeMin : undefined,
    sizeMax: sizeMax !== undefined && sizeMax >= 0 ? sizeMax : undefined,
    from: dayStart(state.from),
    to: state.to ? (dayStart(state.to) ?? 0) + 24 * 60 * 60 * 1000 - 1 : undefined,
  }
}

export function activeFilterCount(state: BrowseState): number {
  return (
    state.collections.length +
    state.formats.length +
    state.tags.length +
    (state.style ? 1 : 0) +
    (state.colorMode ? 1 : 0) +
    (state.sizeMin ? 1 : 0) +
    (state.sizeMax ? 1 : 0) +
    (state.from ? 1 : 0) +
    (state.to ? 1 : 0)
  )
}

export function clearFilters(state: BrowseState): BrowseState {
  return {
    ...state,
    q: '',
    state: 'all',
    collections: [],
    formats: [],
    tags: [],
    style: '',
    colorMode: '',
    sizeMin: '',
    sizeMax: '',
    from: '',
    to: '',
  }
}