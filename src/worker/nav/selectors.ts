import type { NavCategory, NavCounts, NavLink } from '@shared/nav/model'
import { patternSafety } from '@shared/regex-safety'

export interface NavLinkRow {
  id: string
  user_id: string
  title: string
  url: string
  icon: string | null
  description: string | null
  category_id: string
  pinned: number
  pinned_order: number
  sort_order: number
  created_at: number
  updated_at: number
}

export function rowToLink(row: NavLinkRow): NavLink {
  return {
    id: row.id,
    title: row.title,
    url: row.url,
    icon: row.icon,
    description: row.description,
    categoryId: row.category_id,
    tags: [],
    pinned: Boolean(row.pinned),
    pinnedOrder: row.pinned_order,
    sortOrder: row.sort_order,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function navSearchMatcher(query: string): (link: NavLink) => boolean {
  const text = query.trim()
  const syntax = /^\/(.+)\/([a-z]*)$/s.exec(text)
  if (syntax) {
    if (patternSafety(syntax[1]!, 160)) return () => false
    let flags = 'i'
    for (const flag of syntax[2]!) if ('imsu'.includes(flag) && !flags.includes(flag)) flags += flag
    try {
      const pattern = new RegExp(syntax[1]!, `${flags}g`)
      return (link) => [link.title, link.description ?? '', link.url].some((subject) => {
        pattern.lastIndex = 0
        return pattern.test(subject)
      })
    } catch {
      return () => false
    }
  }
  const needle = text.toLowerCase()
  return (link) => [link.title, link.description ?? '', link.url].some((subject) => {
    const haystack = subject.toLowerCase()
    if (haystack.includes(needle)) return true
    let cursor = 0
    for (const char of needle) {
      if (char === ' ') continue
      const found = haystack.indexOf(char, cursor)
      if (found < 0) return false
      cursor = found + 1
    }
    return true
  })
}

export function navSearchRank(link: NavLink, query: string): number {
  const needle = query.trim().toLowerCase()
  const title = link.title.toLowerCase()
  if (!needle || title === needle) return 0
  if (title.startsWith(needle)) return 1
  if (title.includes(needle)) return 2
  if ((link.description ?? '').toLowerCase().includes(needle)) return 3
  return 4
}

export function hiddenCategories(categories: readonly NavCategory[], unlocked: ReadonlySet<string>): Set<string> {
  const locked = new Set(categories
    .filter((category) => category.hasPassword && !unlocked.has(category.id))
    .map((category) => category.id))
  const hidden = new Set<string>()
  if (!locked.size) return hidden
  const byId = new Map(categories.map((category) => [category.id, category]))
  for (const category of categories) {
    // Walk the whole parent chain rather than one hop: a category is hidden when *any* ancestor is locked.
    // The one-level rule is enforced on every write path, but a tree that predates it — or one built by a
    // bulk import — must not silently leak a grandchild's links behind a locked root.
    let node: NavCategory | undefined = category
    const visited = new Set<string>()
    while (node) {
      if (locked.has(node.id)) {
        hidden.add(category.id)
        break
      }
      if (node.parentId === null || visited.has(node.id)) break
      visited.add(node.id)
      node = byId.get(node.parentId)
    }
  }
  return hidden
}

/**
 * The rows a lock hides *behind* it: any category with a locked, still-locked-out ancestor.
 *
 * Unlike `hiddenCategories`, the locked folder itself is not in here — the reader has to see it to know
 * what to unlock — but everything filed under it is exactly what its password is for, so its name, icon
 * and parent id stay on the server instead of riding along in the bootstrap payload.
 */
export function categoriesBehindLock(categories: readonly NavCategory[], unlocked: ReadonlySet<string>): Set<string> {
  const locked = new Set(categories
    .filter((category) => category.hasPassword && !unlocked.has(category.id))
    .map((category) => category.id))
  const behind = new Set<string>()
  if (!locked.size) return behind
  const byId = new Map(categories.map((category) => [category.id, category]))
  for (const category of categories) {
    let parentId = category.parentId
    const visited = new Set<string>()
    while (parentId !== null && parentId !== undefined) {
      if (locked.has(parentId)) {
        behind.add(category.id)
        break
      }
      if (visited.has(parentId)) break
      visited.add(parentId)
      parentId = byId.get(parentId)?.parentId ?? null
    }
  }
  return behind
}

export function visibleLinks(links: readonly NavLink[], categories: readonly NavCategory[], unlocked: ReadonlySet<string>): NavLink[] {
  const locked = hiddenCategories(categories, unlocked)
  if (!locked.size) return [...links]
  return links.filter((link) => !locked.has(link.categoryId))
}

/** Per-category totals over the links a reader may actually see; a hidden folder gets no entry at all. */
export function countVisibleLinks(links: readonly NavLink[]): NavCounts {
  const byCategory: Record<string, number> = {}
  for (const link of links) byCategory[link.categoryId] = (byCategory[link.categoryId] ?? 0) + 1
  return { total: links.length, byCategory }
}
