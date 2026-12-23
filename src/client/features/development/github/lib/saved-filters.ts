import type {
  GithubDiscoverCategory,
  GithubDiscoverChart,
  GithubOrder,
  GithubPlatformFilter,
  GithubSortKey,
  GithubStoreFilters,
  GithubTag,
  GithubViewId,
  SavedGithubRepo,
} from '@shared/development/github/types'
import { collectTagDescendants } from './tags'
import { computeRepoHealth, isRepoHealthLevel, type RepoHealthLevel } from './health'

export type RepoFilterRule =
  | { field: 'tag'; operator: 'has' | 'not_has'; value: string }
  | { field: 'language'; operator: 'is'; value: string }
  | { field: 'pinned'; operator: 'is'; value: boolean }
  | { field: 'favorited'; operator: 'is'; value: boolean }
  | { field: 'updated'; operator: 'within_days'; value: number }
  | { field: 'notes'; operator: 'has_text'; value: string }
  | { field: 'health'; operator: 'is'; value: RepoHealthLevel }

export interface SavedRepoFilter {
  id: string
  name: string
  query: string
  view: GithubViewId | null
  rules: RepoFilterRule[]
  createdAt: number
}

export interface SavedStoreSearch {
  id: string
  name: string
  query: string
  chart: GithubDiscoverChart
  platform: GithubPlatformFilter
  category: GithubDiscoverCategory
  topic: string
  sort: GithubSortKey
  order: GithubOrder
  filters: GithubStoreFilters
  createdAt: number
}

const DAY_MS = 86_400_000

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function parseRule(value: unknown): RepoFilterRule | null {
  if (!isRecord(value) || typeof value.field !== 'string' || typeof value.operator !== 'string') return null
  if (value.field === 'tag' && (value.operator === 'has' || value.operator === 'not_has') && typeof value.value === 'string' && value.value) {
    return { field: 'tag', operator: value.operator, value: value.value }
  }
  if (value.field === 'language' && value.operator === 'is' && typeof value.value === 'string' && value.value.trim()) {
    return { field: 'language', operator: 'is', value: value.value.trim().slice(0, 64) }
  }
  if ((value.field === 'pinned' || value.field === 'favorited') && value.operator === 'is' && typeof value.value === 'boolean') {
    return { field: value.field, operator: 'is', value: value.value }
  }
  if (value.field === 'updated' && value.operator === 'within_days' && typeof value.value === 'number' && Number.isFinite(value.value)) {
    return { field: 'updated', operator: 'within_days', value: Math.max(1, Math.min(3650, Math.round(value.value))) }
  }
  if (value.field === 'notes' && value.operator === 'has_text' && typeof value.value === 'string' && value.value.trim()) {
    return { field: 'notes', operator: 'has_text', value: value.value.trim().slice(0, 100) }
  }
  if (value.field === 'health' && value.operator === 'is' && isRepoHealthLevel(value.value)) {
    return { field: 'health', operator: 'is', value: value.value }
  }
  return null
}

export function parseSavedRepoFilters(value: unknown): SavedRepoFilter[] {
  if (!Array.isArray(value)) return []
  const filters: SavedRepoFilter[] = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string' || !entry.name.trim()) continue
    const rules = Array.isArray(entry.rules)
      ? entry.rules.map(parseRule).filter((rule): rule is RepoFilterRule => Boolean(rule)).slice(0, 8)
      : []
    filters.push({
      id: entry.id.slice(0, 100),
      name: entry.name.trim().slice(0, 80),
      query: typeof entry.query === 'string' ? entry.query.slice(0, 200) : '',
      view: typeof entry.view === 'string' && entry.view ? entry.view : null,
      rules,
      createdAt: typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) ? entry.createdAt : Date.now(),
    })
  }
  return filters.slice(0, 30)
}

const STORE_CHARTS: readonly GithubDiscoverChart[] = ['trending', 'releases', 'popular']
const STORE_PLATFORMS: readonly GithubPlatformFilter[] = ['all', 'android', 'windows', 'macos', 'linux']
const STORE_CATEGORIES: readonly GithubDiscoverCategory[] = ['all', 'ai', 'privacy', 'networking', 'media', 'social', 'reading', 'tools']
const STORE_SORTS: readonly GithubSortKey[] = ['stars', 'forks', 'updated', 'best-match']
const STORE_ORDERS: readonly GithubOrder[] = ['asc', 'desc']

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback
}

export function parseSavedStoreSearches(value: unknown): SavedStoreSearch[] {
  if (!Array.isArray(value)) return []
  const searches: SavedStoreSearch[] = []
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || typeof entry.name !== 'string' || !entry.name.trim()) continue
    const rawFilters = isRecord(entry.filters) ? entry.filters : {}
    searches.push({
      id: entry.id.slice(0, 100),
      name: entry.name.trim().slice(0, 80),
      query: typeof entry.query === 'string' ? entry.query.slice(0, 200) : '',
      chart: oneOf(entry.chart, STORE_CHARTS, 'trending'),
      platform: oneOf(entry.platform, STORE_PLATFORMS, 'all'),
      category: oneOf(entry.category, STORE_CATEGORIES, 'all'),
      topic: typeof entry.topic === 'string' ? entry.topic.slice(0, 100) : '',
      sort: oneOf(entry.sort, STORE_SORTS, 'stars'),
      order: oneOf(entry.order, STORE_ORDERS, 'desc'),
      filters: {
        language: typeof rawFilters.language === 'string' ? rawFilters.language.slice(0, 64) : '',
        updated: oneOf(rawFilters.updated, ['any', 'week', 'month', 'year'] as const, 'any'),
        tracked: oneOf(rawFilters.tracked, ['any', 'tracked', 'untracked'] as const, 'any'),
        installerOnly: rawFilters.installerOnly === true,
        updateStatus: oneOf(rawFilters.updateStatus, ['any', 'available', 'latest'] as const, 'any'),
      },
      createdAt: typeof entry.createdAt === 'number' && Number.isFinite(entry.createdAt) ? entry.createdAt : Date.now(),
    })
  }
  return searches.slice(0, 30)
}

export function matchesRepoRules(
  repo: SavedGithubRepo,
  rules: readonly RepoFilterRule[],
  tags: readonly GithubTag[] = [],
  now = Date.now(),
): boolean {
  for (const rule of rules) {
    switch (rule.field) {
      case 'tag': {
        const ids = new Set(collectTagDescendants(tags, rule.value))
        const has = repo.tagIds.some((tagId) => ids.has(tagId))
        if (rule.operator === 'has' && !has) return false
        if (rule.operator === 'not_has' && has) return false
        break
      }
      case 'language': {
        if ((repo.data.language ?? '').toLowerCase() !== rule.value.toLowerCase()) return false
        break
      }
      case 'pinned':
        if (repo.pinned !== rule.value) return false
        break
      case 'favorited':
        if (repo.favorited !== rule.value) return false
        break
      case 'updated':
        if (repo.updatedAt < now - rule.value * DAY_MS) return false
        break
      case 'notes':
        if (!repo.notes.toLowerCase().includes(rule.value.toLowerCase())) return false
        break
      case 'health':
        if (computeRepoHealth(repo.data, now).level !== rule.value) return false
        break
    }
  }
  return true
}

export function buildRepoFilterRules(draft: {
  tagId: string
  language: string
  pinned: boolean
  favorited: boolean
  updatedDays: string
  notes: string
  health?: string
}): RepoFilterRule[] {
  const rules: RepoFilterRule[] = []
  if (draft.tagId) rules.push({ field: 'tag', operator: 'has', value: draft.tagId })
  if (draft.language.trim()) rules.push({ field: 'language', operator: 'is', value: draft.language.trim() })
  if (draft.pinned) rules.push({ field: 'pinned', operator: 'is', value: true })
  if (draft.favorited) rules.push({ field: 'favorited', operator: 'is', value: true })
  if (draft.updatedDays !== 'any') {
    const days = Number(draft.updatedDays)
    if (Number.isFinite(days) && days > 0) rules.push({ field: 'updated', operator: 'within_days', value: days })
  }
  if (draft.notes.trim()) rules.push({ field: 'notes', operator: 'has_text', value: draft.notes.trim() })
  if (isRepoHealthLevel(draft.health)) rules.push({ field: 'health', operator: 'is', value: draft.health })
  return rules
}