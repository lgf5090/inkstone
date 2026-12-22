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

const renderCounts = vi.hoisted(() => ({ header: 0, search: 0, sidebar: 0, results: 0, modals: 0, bulk: 0, banners: 0 }))

vi.mock('../src/client/features/nav/NavHeader', async () => {
  const React = await import('react')
  const { useNavApp } = await import('../src/client/features/nav/NavAppContext')
  const { NavSearchForm } = await import('../src/client/features/nav/NavSearchForm')
  return {
    NavHeader: () => {
      renderCounts.header += 1
      useNavApp()
      return React.createElement(React.Profiler, { id: 'search', onRender: () => { renderCounts.search += 1 } }, React.createElement(NavSearchForm))
    },
  }
})
vi.mock('../src/client/features/nav/NavSidebar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/features/nav/NavSidebar')>()
  const React = await import('react')
  return { NavSidebar: () => React.createElement(React.Profiler, { id: 'sidebar', onRender: () => { renderCounts.sidebar += 1 } }, React.createElement(actual.NavSidebar)) }
})
vi.mock('../src/client/features/nav/NavResults', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/features/nav/NavResults')>()
  const React = await import('react')
  return { NavResults: () => React.createElement(React.Profiler, { id: 'results', onRender: () => { renderCounts.results += 1 } }, React.createElement(actual.NavResults)) }
})
vi.mock('../src/client/features/nav/NavModals', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/features/nav/NavModals')>()
  const React = await import('react')
  return { NavModals: () => React.createElement(React.Profiler, { id: 'modals', onRender: () => { renderCounts.modals += 1 } }, React.createElement(actual.NavModals)) }
})
vi.mock('../src/client/features/nav/NavBulkBar', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/features/nav/NavBulkBar')>()
  const React = await import('react')
  return { NavBulkBar: () => React.createElement(React.Profiler, { id: 'bulk', onRender: () => { renderCounts.bulk += 1 } }, React.createElement(actual.NavBulkBar)) }
})
vi.mock('../src/client/features/nav/NavStatusBanners', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/client/features/nav/NavStatusBanners')>()
  const React = await import('react')
  return { NavStatusBanners: () => React.createElement(React.Profiler, { id: 'banners', onRender: () => { renderCounts.banners += 1 } }, React.createElement(actual.NavStatusBanners)) }
})

const CATEGORY: NavCategory = {
  id: 'cat-a', name: 'Tools', icon: 'folder', parentId: null,
  hasPassword: false, passwordMode: 'none', sortOrder: 0, createdAt: 1,
}
const LINK: NavLink = {
  id: 'link-a', title: 'Example', url: 'https://example.com/', icon: null, description: null,
  categoryId: CATEGORY.id, tags: [], pinned: false, pinnedOrder: 0, sortOrder: 0, createdAt: 1, updatedAt: 1,
}
const USER: PublicUser = {
  id: 'user-1', login: 'user-1', name: 'user-1', avatarUrl: '', role: 'member', createdAt: 0, username: 'user-1',
}

let rendered: RenderedElement | null = null

async function flush(): Promise<void> {
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 0)) })
}

beforeAll(async () => { await initI18n() })

beforeEach(() => {
  vi.restoreAllMocks()
  for (const key of Object.keys(renderCounts) as Array<keyof typeof renderCounts>) renderCounts[key] = 0
  window.localStorage.clear()
  window.sessionStorage.clear()
  useSession.setState({ user: USER })
  useUi.setState({ toasts: [], chatDockOpen: false, assistantDockOpen: false })
  vi.spyOn(navApi, 'aiModels').mockResolvedValue({ models: [], selected: '', available: false, reason: 'no_model' })
  vi.spyOn(navApi, 'listApiTokens').mockResolvedValue({ tokens: [] })
  vi.spyOn(navApi, 'listCollections').mockResolvedValue({ collections: [] })
  const data: NavBootstrap = {
    categories: [CATEGORY], links: [LINK], visits: {}, settings: DEFAULT_NAV_SETTINGS,
    webdav: { url: '', username: '', hasPassword: false },
    counts: { total: 1, byCategory: { [CATEGORY.id]: 1 } }, serverTime: 1,
  }
  vi.spyOn(navApi, 'bootstrap').mockResolvedValue(data)
  useNavStore.setState({
    status: 'ready', error: null, categories: data.categories, links: [LINK], visits: {}, counts: data.counts,
    tags: [], settings: data.settings, sync: 'idle', unlocks: {}, selectedCategory: null, selectedSubcategory: null, query: '',
    nextOffset: null, loadingMore: false, loadMoreError: null, pinnedTotal: null, normalTotal: null, recentLinks: [], frequentLinks: [],
  })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
})

describe('navigation keystroke render scope', () => {
  it('only re-renders the search area and results list when typing a query', async () => {
    rendered = renderElement(<NavApp />)
    await flush()
    const input = document.querySelector<HTMLInputElement>(`input[aria-label="${t('nav.search.placeholder')}"]`)
    if (!input) throw new Error('No navigation search input')
    const baseline = { ...renderCounts }
    expect(baseline.search).toBeGreaterThan(0)
    expect(baseline.results).toBeGreaterThan(0)

    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'exam')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()

    expect(renderCounts.search).toBeGreaterThan(baseline.search)
    expect(renderCounts.results).toBeGreaterThan(baseline.results)
    expect(renderCounts.header).toBe(baseline.header)
    expect(renderCounts.sidebar).toBe(baseline.sidebar)
    expect(renderCounts.modals).toBe(baseline.modals)
    expect(renderCounts.bulk).toBe(baseline.bulk)
    expect(renderCounts.banners).toBe(baseline.banners)
  })
})