// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicUser } from '../src/shared/types'
import { DEFAULT_NAV_SETTINGS, type NavBootstrap, type NavCategory, type NavLink } from '../src/shared/nav/model'
import { NavApp } from '../src/client/features/nav/NavApp'
import { useNavStore } from '../src/client/features/nav/nav-store'
import { useSession } from '../src/client/store/session'
import { useUi } from '../src/client/store/ui'
import { navApi } from '../src/client/features/nav/api'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

const USER: PublicUser = {
  id: 'user-1', login: 'user-1', name: 'user-1', avatarUrl: '', role: 'member', createdAt: 0, username: 'user-1',
}
const CATEGORY: NavCategory = {
  id: 'cat-a', name: 'Tools', icon: 'folder', parentId: null,
  hasPassword: false, passwordMode: 'none', sortOrder: 0, createdAt: 1,
}
const CHILD: NavCategory = {
  id: 'cat-child', name: 'Sub', icon: 'star', parentId: 'cat-a',
  hasPassword: false, passwordMode: 'none', sortOrder: 0, createdAt: 1,
}

function link(index: number, pinned: boolean): NavLink {
  return {
    id: `${pinned ? 'pinned' : 'normal'}-${index}`, title: `${pinned ? 'Pinned' : 'Normal'} ${index}`,
    url: `https://example.com/${index}`, icon: null, description: null, categoryId: CATEGORY.id,
    tags: [], pinned, pinnedOrder: pinned ? index : 0, sortOrder: pinned ? 0 : index, createdAt: index + 1, updatedAt: index + 1,
  }
}

let rendered: RenderedElement | null = null

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

beforeAll(async () => {
  await initI18n()
})

beforeEach(() => {
  vi.restoreAllMocks()
  window.localStorage.clear()
  window.sessionStorage.clear()
  useSession.setState({ user: USER })
  useUi.setState({ toasts: [] })
  vi.spyOn(navApi, 'aiModels').mockResolvedValue({ models: [], selected: '', available: false, reason: 'no_model' })
  vi.spyOn(navApi, 'listApiTokens').mockResolvedValue({ tokens: [] })
  vi.spyOn(navApi, 'listCollections').mockResolvedValue({ collections: [] })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
})

describe('navigation remote search pagination', () => {
  it('hides the pinned load-more button once pinned results are fully loaded', async () => {
    const pinnedLinks = Array.from({ length: 21 }, (_, index) => link(index, true))
    const normalLinks = Array.from({ length: 7 }, (_, index) => link(index, false))
    const firstPage = [...pinnedLinks, ...normalLinks]
    const data: NavBootstrap = {
      categories: [CATEGORY], links: firstPage, visits: {}, settings: DEFAULT_NAV_SETTINGS,
      webdav: { url: '', username: '', hasPassword: false },
      counts: { total: 374, byCategory: { [CATEGORY.id]: 374 } }, serverTime: 1,
      nextOffset: 500, pinnedTotal: 21, normalTotal: 353,
    }
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue(data)
    vi.spyOn(navApi, 'search').mockResolvedValue({
      links: firstPage, total: 374, nextOffset: 500, pinnedTotal: 21, normalTotal: 353,
    })
    useNavStore.setState({
      status: 'ready', error: null, categories: [CATEGORY], links: firstPage, visits: {}, counts: data.counts,
      settings: data.settings, sync: 'idle', unlocks: {}, selectedCategory: null, selectedSubcategory: null, query: 'example',
      nextOffset: 500, loadingMore: false, loadMoreError: null, pinnedTotal: 21, normalTotal: 353, recentLinks: [], frequentLinks: [],
    })
    rendered = renderElement(<NavApp />)
    await flush()
    await flush()
    const buttonTexts = [...rendered.container.querySelectorAll('button')].map((button) => button.textContent?.trim() ?? '')
    expect(buttonTexts).toContain(t('nav.load_more', { shown: 7, total: 353 }))
    expect(buttonTexts).not.toContain(t('nav.load_more', { shown: 21, total: 21 }))
  })

  it('loads a selected category from the server when the library is paged', async () => {
    const firstPage = Array.from({ length: 3 }, (_, index) => link(index, false))
    const data: NavBootstrap = {
      categories: [CATEGORY], links: firstPage, visits: {}, settings: DEFAULT_NAV_SETTINGS,
      webdav: { url: '', username: '', hasPassword: false },
      counts: { total: 600, byCategory: { [CATEGORY.id]: 600 } }, serverTime: 1,
      nextOffset: 500, pinnedTotal: 0, normalTotal: 600,
    }
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue(data)
    const deepLinks = Array.from({ length: 7 }, (_, index) => ({ ...link(100 + index, false), title: `Server link ${index}` }))
    const search = vi.spyOn(navApi, 'search').mockResolvedValue({ links: deepLinks, total: 600, nextOffset: 7, pinnedTotal: 0, normalTotal: 600 })
    useNavStore.setState({
      status: 'ready', error: null, categories: [CATEGORY], links: firstPage, visits: {}, counts: data.counts,
      settings: data.settings, sync: 'idle', unlocks: {}, selectedCategory: CATEGORY.id, selectedSubcategory: null, query: '',
      nextOffset: 500, loadingMore: false, loadMoreError: null, pinnedTotal: 0, normalTotal: 600, recentLinks: [], frequentLinks: [],
    })
    rendered = renderElement(<NavApp />)
    await flush()
    await flush()
    expect(search).toHaveBeenCalledWith('', CATEGORY.id, true, 0, [], null)
    expect(rendered.container.textContent).toContain('Server link 0')
    expect(rendered.container.textContent).not.toContain('Normal 0')
    const buttonTexts = [...rendered.container.querySelectorAll('button')].map((button) => button.textContent?.trim() ?? '')
    expect(buttonTexts).toContain(t('nav.load_more', { shown: 7, total: 600 }))
  })

  it('clears link selection when the category scope changes', async () => {
    const rootLink = link(0, false)
    const childLink: NavLink = { ...link(1, false), id: 'child-link', title: 'Child link', categoryId: CHILD.id }
    const data: NavBootstrap = {
      categories: [CATEGORY, CHILD], links: [rootLink, childLink], visits: {}, settings: DEFAULT_NAV_SETTINGS,
      webdav: { url: '', username: '', hasPassword: false },
      counts: { total: 2, byCategory: { [CATEGORY.id]: 1, [CHILD.id]: 1 } }, serverTime: 1,
    }
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue(data)
    useNavStore.setState({
      status: 'ready', error: null, categories: data.categories, links: data.links, visits: {}, counts: data.counts,
      settings: data.settings, sync: 'idle', unlocks: {}, selectedCategory: CATEGORY.id, selectedSubcategory: null, query: '',
      nextOffset: null, loadingMore: false, loadMoreError: null, pinnedTotal: null, normalTotal: null, recentLinks: [], frequentLinks: [],
    })
    rendered = renderElement(<NavApp />)
    await flush()
    const checkbox = (): HTMLButtonElement => rendered!.container.querySelector<HTMLButtonElement>('button[role="checkbox"]')!
    expect(checkbox().getAttribute('aria-checked')).toBe('false')
    act(() => { checkbox().click() })
    expect(checkbox().getAttribute('aria-checked')).toBe('true')
    const scopeSelf = [...rendered.container.querySelectorAll<HTMLButtonElement>('button[role="radio"]')]
      .find((button) => button.textContent?.includes(t('nav.category.scope_self')))!
    act(() => { scopeSelf.click() })
    expect(checkbox().getAttribute('aria-checked')).toBe('false')
  })
})