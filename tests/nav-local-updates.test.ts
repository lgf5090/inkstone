// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicUser } from '../src/shared/types'
import { DEFAULT_NAV_SETTINGS, type NavCategory, type NavLink } from '../src/shared/nav/model'
import { navApi } from '../src/client/features/nav/api'
import { useNavStore } from '../src/client/features/nav/nav-store'
import { useSession } from '../src/client/store/session'

const USER: PublicUser = {
  id: 'user-1', login: 'user-1', name: 'user-1', avatarUrl: '', role: 'member', createdAt: 0, username: 'user-1',
}

const CATEGORY: NavCategory = {
  id: 'cat-a', name: 'Tools', icon: 'folder', parentId: null,
  hasPassword: false, passwordMode: 'none', sortOrder: 0, createdAt: 1,
}

function link(id: string, overrides: Partial<NavLink> = {}): NavLink {
  return {
    id, title: id, url: `https://${id}.example/`, icon: null, description: null, categoryId: CATEGORY.id,
    tags: [], pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1, updatedAt: 1, ...overrides,
  }
}

describe('navigation local store updates', () => {
  beforeEach(() => {
    vi.restoreAllMocks()
    useSession.setState({ user: USER })
    useNavStore.setState({
      status: 'ready', error: null, categories: [CATEGORY], links: [link('link-a'), link('link-b', { sortOrder: 1 })],
      visits: {}, counts: { total: 600, byCategory: { [CATEGORY.id]: 600 } }, tags: [], settings: DEFAULT_NAV_SETTINGS,
      sync: 'idle', unlocks: {}, nextOffset: 500, loadingMore: false, loadMoreError: null,
      pinnedTotal: 10, normalTotal: 590, recentLinks: [], frequentLinks: [],
      selectedCategory: null, selectedSubcategory: null, query: '',
    })
  })

  it('keeps loaded pagination depth and selection when a link is updated locally', async () => {
    const bootstrap = vi.spyOn(navApi, 'bootstrap')
    const updated = link('link-a', { title: 'Updated', tags: ['tag'], pinned: true })
    vi.spyOn(navApi, 'updateLink').mockResolvedValue({ link: updated })

    await useNavStore.getState().updateLink('link-a', { title: 'Updated' })

    expect(bootstrap).not.toHaveBeenCalled()
    const state = useNavStore.getState()
    expect(state.links.find((item) => item.id === 'link-a')).toMatchObject({ title: 'Updated', pinned: true })
    expect(state.nextOffset).toBe(500)
    expect(state.pinnedTotal).toBe(11)
    expect(state.normalTotal).toBe(589)
    expect(state.tags).toEqual(['tag'])
  })

  it('applies creates, deletes and category renames without a bootstrap refresh', async () => {
    const bootstrap = vi.spyOn(navApi, 'bootstrap')
    const created = link('link-c', { sortOrder: 2 })
    vi.spyOn(navApi, 'createLink').mockResolvedValue({ link: created })
    vi.spyOn(navApi, 'deleteLink').mockResolvedValue({ ok: true })
    vi.spyOn(navApi, 'updateCategory').mockResolvedValue({ category: { ...CATEGORY, name: 'Renamed' } })
    vi.spyOn(navApi, 'orderCategories').mockResolvedValue({ ok: true })

    await useNavStore.getState().createLink({ title: 'link-c', url: created.url, categoryId: CATEGORY.id })
    expect(useNavStore.getState().links.map((item) => item.id)).toContain('link-c')
    expect(useNavStore.getState().counts.total).toBe(601)

    await useNavStore.getState().deleteLink('link-c')
    expect(useNavStore.getState().links.map((item) => item.id)).not.toContain('link-c')
    expect(useNavStore.getState().counts.total).toBe(600)
    expect(useNavStore.getState().nextOffset).toBe(499)

    await useNavStore.getState().updateCategory(CATEGORY.id, { name: 'Renamed' })
    expect(useNavStore.getState().categories[0]?.name).toBe('Renamed')

    await useNavStore.getState().reorderCategories(null, [CATEGORY.id])
    expect(bootstrap).not.toHaveBeenCalled()
  })

  it('moves loaded links and totals when a category is deleted locally', async () => {
    const child: NavCategory = { ...CATEGORY, id: 'cat-child', parentId: CATEGORY.id, sortOrder: 0 }
    useNavStore.setState({
      categories: [CATEGORY, child, { ...CATEGORY, id: 'cat-fallback', name: 'Inbox', sortOrder: 1 }],
      links: [link('link-a'), link('link-z', { categoryId: child.id })],
      counts: { total: 600, byCategory: { [CATEGORY.id]: 300, [child.id]: 200, 'cat-fallback': 100 } },
      selectedCategory: CATEGORY.id,
    })
    vi.spyOn(navApi, 'deleteCategory').mockResolvedValue({ ok: true })

    await useNavStore.getState().deleteCategory(CATEGORY.id, 'cat-fallback')

    const state = useNavStore.getState()
    expect(state.categories.map((category) => category.id)).toEqual(['cat-fallback'])
    expect(state.links.every((item) => item.categoryId === 'cat-fallback')).toBe(true)
    expect(state.counts.byCategory).toEqual({ 'cat-fallback': 600 })
    expect(state.selectedCategory).toBeNull()
  })
})