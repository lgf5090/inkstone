import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_NAV_SETTINGS, type NavBootstrap, type NavCategory, type NavLink } from '../src/shared/nav/model'
import type { PublicUser } from '../src/shared/types'
import { navApi } from '../src/client/features/nav/api'
import { useNavStore } from '../src/client/features/nav/nav-store'
import { useSession } from '../src/client/store/session'

const category: NavCategory = {
  id: 'a'.repeat(26),
  name: 'Library',
  icon: 'folder',
  parentId: null,
  hasPassword: false,
  passwordMode: 'none',
  sortOrder: 0,
  createdAt: 1,
}
const links: NavLink[] = Array.from({ length: 501 }, (_, index) => ({
  id: String(index).padStart(26, '0'),
  title: `Link ${index}`,
  url: `https://example.com/${index}`,
  icon: null,
  description: null,
  categoryId: category.id,
  tags: [],
  pinned: false,
  pinnedOrder: 0,
  sortOrder: index,
  createdAt: index + 1,
  updatedAt: index + 1,
}))

function bootstrap(offset: number): NavBootstrap {
  const page = links.slice(offset, offset + 500)
  return {
    categories: [category],
    links: page,
    visits: {},
    settings: DEFAULT_NAV_SETTINGS,
    webdav: { url: '', username: '', hasPassword: false },
    counts: { total: links.length, byCategory: { [category.id]: links.length } },
    serverTime: 1,
    nextOffset: offset + page.length < links.length ? offset + page.length : null,
    pinnedTotal: 0,
    normalTotal: links.length,
    recentLinks: [],
    frequentLinks: [],
  }
}

const USER: PublicUser = { id: 'user-1', login: 'user-1', username: 'user-1', name: 'user-1', avatarUrl: '', role: 'member', createdAt: 0 }

beforeEach(() => {
  vi.restoreAllMocks()
  useSession.setState({ user: USER })
  useNavStore.setState({ links: [], nextOffset: null, loadingMore: false, loadMoreError: null, unlocks: {} })
})

describe('navigation store pagination', () => {
  it('loads the next page once under concurrent requests and merges without duplicates', async () => {
    const request = vi.spyOn(navApi, 'bootstrap')
      .mockResolvedValueOnce(bootstrap(0))
      .mockResolvedValueOnce(bootstrap(500))
    await useNavStore.getState().load(true)
    expect(useNavStore.getState().links).toHaveLength(500)
    expect(useNavStore.getState().nextOffset).toBe(500)

    await Promise.all([useNavStore.getState().loadMore(), useNavStore.getState().loadMore()])
    expect(request).toHaveBeenCalledTimes(2)
    expect(useNavStore.getState().links).toHaveLength(501)
    expect(new Set(useNavStore.getState().links.map((link) => link.id)).size).toBe(501)
    expect(useNavStore.getState().nextOffset).toBeNull()
    expect(useNavStore.getState().loadingMore).toBe(false)
  })
})
