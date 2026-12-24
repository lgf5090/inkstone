import { DEFAULT_NAV_SETTINGS, type NavBatchResult, type NavBootstrap, type NavCategory, type NavCounts, type NavLink, type NavVisit } from '@shared/nav/model'
import type { NavBatchBody } from './nav-batch'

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

export function applyBootstrap(current: { links: NavLink[]; visits: Record<string, NavVisit> }, data: NavBootstrap, append = false) {
  const links = append
    ? [...new Map([...current.links, ...data.links].map((link) => [link.id, link])).values()]
    : data.links
  return {
    status: 'ready' as const,
    error: null,
    categories: data.categories,
    links,
    visits: { ...(append ? current.visits : {}), ...data.visits },
    counts: data.counts,
    tags: data.tags ?? [...new Set(links.flatMap((link) => link.tags))].sort(),
    settings: data.settings,
    nextOffset: data.nextOffset ?? null,
    loadMoreError: null,
    pinnedTotal: data.pinnedTotal ?? null,
    normalTotal: data.normalTotal ?? null,
    recentLinks: data.recentLinks ?? [],
    frequentLinks: data.frequentLinks ?? [],
  }
}

export interface NavBatchStateView {
  links: NavLink[]
  counts: NavCounts
  tags: string[]
  pinnedTotal: number | null
  normalTotal: number | null
  nextOffset: number | null
}

export function applyBatchResult(
  state: NavBatchStateView,
  body: NavBatchBody,
  result: NavBatchResult,
): Partial<NavBatchStateView> | null {
  const loaded = new Map(state.links.map((link) => [link.id, link]))
  if (body.action === 'delete' && 'deleted' in result) {
    const failed = new Set(result.failed)
    const removedIds = [...new Set(body.ids)].filter((id) => !failed.has(id))
    if (removedIds.length !== result.deleted || !removedIds.every((id) => loaded.has(id))) return null
    const removed = new Set(removedIds)
    const links = state.links.filter((link) => !removed.has(link.id))
    const byCategory = { ...state.counts.byCategory }
    let { pinnedTotal, normalTotal } = state
    for (const id of removedIds) {
      const link = loaded.get(id)!
      byCategory[link.categoryId] = Math.max(0, (byCategory[link.categoryId] ?? 1) - 1)
      if (link.pinned) pinnedTotal = pinnedTotal === null ? null : Math.max(0, pinnedTotal - 1)
      else normalTotal = normalTotal === null ? null : Math.max(0, normalTotal - 1)
    }
    return {
      links,
      counts: { total: Math.max(0, state.counts.total - removedIds.length), byCategory },
      tags: collectTags(links),
      pinnedTotal,
      normalTotal,
      ...(state.nextOffset !== null ? { nextOffset: Math.max(0, state.nextOffset - removedIds.length) } : {}),
    }
  }
  if (body.action === 'move' && 'moved' in result) {
    const target = body.fallbackCategoryId
    if (!target) return null
    const failed = new Set(result.failed)
    const movedIds = [...new Set(body.ids)].filter((id) => !failed.has(id))
    if (movedIds.length !== result.moved || !movedIds.every((id) => loaded.has(id))) return null
    const moved = new Set(movedIds)
    const movedLinks = movedIds.map((id) => loaded.get(id)!)
    const byCategory = { ...state.counts.byCategory }
    for (const link of movedLinks) {
      if (link.categoryId === target) continue
      byCategory[link.categoryId] = Math.max(0, (byCategory[link.categoryId] ?? 1) - 1)
      byCategory[target] = (byCategory[target] ?? 0) + 1
    }
    return {
      links: state.links.map((link) => {
        if (!moved.has(link.id) || link.categoryId === target) return link
        return { ...link, categoryId: target }
      }),
      counts: { total: state.counts.total, byCategory },
    }
  }
  if (body.action === 'tags' && 'tagged' in result) {
    if (state.nextOffset !== null) return null
    const tagged = new Set(result.tagged)
    if (!result.tagged.every((id) => loaded.has(id))) return null
    const tags = body.tags ?? []
    const links = state.links.map((link) => tagged.has(link.id) ? { ...link, tags: [...tags] } : link)
    return { links, tags: collectTags(links) }
  }
  if (body.action === 'rewrite' && 'updated' in result) {
    const urls = new Map(result.updated.map((item) => [item.id, item.url]))
    return {
      links: state.links.map((link) => {
        const url = urls.get(link.id)
        return url && url !== link.url ? { ...link, url } : link
      }),
    }
  }
  return null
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