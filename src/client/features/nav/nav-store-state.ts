import { DEFAULT_NAV_SETTINGS, type NavCategory, type NavLink } from '@shared/nav/model'

export interface NavTotals {
  pinnedTotal: number | null
  normalTotal: number | null
}

export function sortCategories(categories: NavCategory[]): NavCategory[] {
  return [...categories].sort((left, right) =>
    Number(Boolean(left.parentId)) - Number(Boolean(right.parentId))
      || left.sortOrder - right.sortOrder
      || left.createdAt - right.createdAt)
}

export function adjustTotals(state: NavTotals, pinnedBefore: boolean | null, pinnedAfter: boolean | null): NavTotals {
  const { pinnedTotal, normalTotal } = state
  let nextPinned = pinnedTotal
  let nextNormal = normalTotal
  if (pinnedBefore !== null && pinnedTotal !== null && normalTotal !== null) {
    if (pinnedBefore) nextPinned = Math.max(0, pinnedTotal - 1)
    else nextNormal = Math.max(0, normalTotal - 1)
  }
  if (pinnedAfter !== null && nextPinned !== null && nextNormal !== null) {
    if (pinnedAfter) nextPinned += 1
    else nextNormal += 1
  }
  return { pinnedTotal: nextPinned, normalTotal: nextNormal }
}

export function collectTags(links: NavLink[]): string[] {
  return [...new Set(links.flatMap((link) => link.tags))].sort((left, right) => left.localeCompare(right))
}

export function initialNavState() {
  return {
    status: 'loading' as const,
    error: null,
    categories: [] as NavCategory[],
    links: [] as NavLink[],
    visits: {},
    counts: { total: 0, byCategory: {} },
    tags: [] as string[],
    settings: DEFAULT_NAV_SETTINGS,
    sync: 'idle' as const,
    unlocks: {},
    nextOffset: null,
    loadingMore: false,
    loadMoreError: null,
    offlineDiscarded: 0,
    offlineDiscardError: null,
    pinnedTotal: null,
    normalTotal: null,
    recentLinks: [] as NavLink[],
    frequentLinks: [],
    selectedCategory: null,
    selectedSubcategory: null,
    query: '',
  }
}