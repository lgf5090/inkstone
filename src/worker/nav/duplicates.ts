import { semanticUrlKey, type NavDuplicateGroup, type NavLink } from '@shared/nav/model'
import type { NavStore } from './store'
import { visibleLinks } from './selectors'

export async function navDuplicateGroups(nav: NavStore, unlocked: ReadonlySet<string>): Promise<NavDuplicateGroup[]> {
  const categories = await nav.categories()
  const groups = new Map<string, NavLink[]>()
  for (const link of visibleLinks(await nav.links(), categories, unlocked)) {
    const key = semanticUrlKey(link.url) ?? link.url
    const group = groups.get(key) ?? []
    group.push(link)
    groups.set(key, group)
  }
  return [...groups.entries()]
    .filter(([, links]) => links.length > 1)
    .map(([key, links]) => ({ key, links }))
}
