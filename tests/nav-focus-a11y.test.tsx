// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { PublicUser } from '../src/shared/types'
import { DEFAULT_NAV_SETTINGS, type NavBootstrap, type NavCategory, type NavLink } from '../src/shared/nav/model'
import { NavApp } from '../src/client/features/nav/NavApp'
import { NavLinkEditor } from '../src/client/features/nav/NavLinkEditor'
import { IconPicker } from '../src/client/features/nav/IconPicker'
import { NavSettingsModal } from '../src/client/features/nav/NavSettings'
import { ConfirmHost } from '../src/client/components/overlay'
import { useNavStore } from '../src/client/features/nav/nav-store'
import { useSession } from '../src/client/store/session'
import { useUi } from '../src/client/store/ui'
import { navApi } from '../src/client/features/nav/api'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement, type RenderedElement } from '../src/client/lib/test-render'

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
const originalReorderLinks = useNavStore.getState().reorderLinks

let rendered: RenderedElement | null = null

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function click(element: Element): void {
  act(() => {
    ;(element as HTMLElement).click()
  })
}

function dialog(): HTMLElement {
  const node = document.querySelector<HTMLElement>('[role="dialog"]')
  if (!node) throw new Error('No dialog is open')
  return node
}

function buttonByLabel(label: string, root: Element | Document = dialog()): HTMLButtonElement {
  const button = [...root.querySelectorAll<HTMLButtonElement>('button[aria-label]')]
    .find((item) => item.getAttribute('aria-label') === label)
  if (!button) throw new Error(`No button labelled "${label}"`)
  return button
}

function buttonByText(text: string, root: Element | Document = dialog()): HTMLButtonElement {
  const button = [...root.querySelectorAll<HTMLButtonElement>('button')]
    .find((item) => item.textContent?.trim() === text)
  if (!button) throw new Error(`No button labelled "${text}"`)
  return button
}

function setInputValue(input: HTMLInputElement, value: string): void {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void; reject: (reason: unknown) => void } {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function mountNavApp(links: NavLink[], selectedCategory: string | null = null): void {
  const data: NavBootstrap = {
    categories: [CATEGORY], links, visits: {}, settings: DEFAULT_NAV_SETTINGS,
    webdav: { url: '', username: '', hasPassword: false },
    counts: { total: links.length, byCategory: { [CATEGORY.id]: links.length } }, serverTime: 1,
  }
  useNavStore.setState({
    status: 'ready', error: null, categories: data.categories, links, visits: {}, counts: data.counts,
    settings: data.settings, sync: 'idle', unlocks: {}, selectedCategory, selectedSubcategory: null, query: '',
    nextOffset: null, loadingMore: false, loadMoreError: null, pinnedTotal: null, normalTotal: null, recentLinks: [], frequentLinks: [],
  })
  vi.spyOn(navApi, 'bootstrap').mockResolvedValue(data)
  rendered = renderElement(<NavApp />)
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
  useNavStore.setState({
    status: 'ready', error: null, categories: [CATEGORY], links: [LINK], visits: {},
    counts: { total: 1, byCategory: { [CATEGORY.id]: 1 } },
    tags: [],
    settings: DEFAULT_NAV_SETTINGS,
    sync: 'idle', unlocks: {}, selectedCategory: null, selectedSubcategory: null, query: '',
    nextOffset: null, loadingMore: false, loadMoreError: null, pinnedTotal: null, normalTotal: null, recentLinks: [], frequentLinks: [],
    reorderLinks: originalReorderLinks,
  })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
})

describe('navigation focus and accessible names', () => {
  it('separates the empty category filter message from the all-links row', async () => {
    mountNavApp([LINK])
    await flush()
    const filter = document.querySelector<HTMLInputElement>(`input[aria-label="${t('nav.category.filter')}"]`)
    if (!filter) throw new Error('No category filter')
    setInputValue(filter, 'nothing-here')
    await flush()
    const empty = [...document.querySelectorAll('p')].find((node) => node.textContent === t('nav.category.no_match'))
    expect(empty?.className).toContain('mt-2')
  })

  it('resizes the sidebar with the keyboard and persists the chosen width', async () => {
    mountNavApp([LINK])
    await flush()
    const separator = document.querySelector<HTMLElement>(`[role="separator"][aria-label="${t('nav.sidebar.resize')}"]`)
    if (!separator) throw new Error('No sidebar resize separator')
    expect(separator.getAttribute('aria-valuenow')).toBe('228')
    act(() => separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true })))
    await flush()
    expect(separator.getAttribute('aria-valuenow')).toBe('236')
    expect(window.localStorage.getItem('inkstone.nav.sidebarWidth.user-1')).toBe('236')
    act(() => separator.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true })))
    await flush()
    expect(separator.getAttribute('aria-valuenow')).toBe('360')
  })

  it('can scope a root category to its own links when it has children', async () => {
    const child: NavCategory = { ...CATEGORY, id: 'cat-child', name: 'Child', parentId: CATEGORY.id }
    const childLink: NavLink = { ...LINK, id: 'link-child', title: 'Child link', categoryId: child.id }
    const data: NavBootstrap = {
      categories: [CATEGORY, child], links: [LINK, childLink], visits: {}, settings: DEFAULT_NAV_SETTINGS,
      webdav: { url: '', username: '', hasPassword: false }, counts: { total: 2, byCategory: { [CATEGORY.id]: 1, [child.id]: 1 } }, serverTime: 1,
    }
    useNavStore.setState({ status: 'ready', error: null, categories: data.categories, links: data.links, visits: {}, counts: data.counts, settings: data.settings, sync: 'idle', unlocks: {}, selectedCategory: null, selectedSubcategory: null, query: '' })
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue(data)
    rendered = renderElement(<NavApp />)
    await flush()
    const toolsButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim().startsWith('Tools'))
    if (!toolsButton) throw new Error('No Tools category button')
    act(() => toolsButton.click())
    await flush()
    const ownOnly = [...document.querySelectorAll<HTMLElement>('[role="radio"]')].find((radio) => radio.textContent?.trim() === t('nav.category.scope_self'))
    if (!ownOnly) throw new Error('No own-only scope control')
    act(() => ownOnly.click())
    await flush()
    expect(document.body.textContent).toContain('Example')
    expect(document.body.textContent).not.toContain('Child link')
  })

  it('loads another server search page from the visible load-more control', async () => {
    const first = { ...LINK, id: 'remote-first', title: 'Remote first' }
    const second = { ...LINK, id: 'remote-second', title: 'Remote second' }
    const data: NavBootstrap = {
      categories: [CATEGORY], links: [LINK], visits: {}, settings: DEFAULT_NAV_SETTINGS,
      webdav: { url: '', username: '', hasPassword: false },
      counts: { total: 2, byCategory: { [CATEGORY.id]: 2 } }, serverTime: 1,
      nextOffset: 500, pinnedTotal: 0, normalTotal: 2, recentLinks: [], frequentLinks: [],
    }
    useNavStore.setState({
      status: 'ready', error: null, categories: data.categories, links: data.links, visits: {}, counts: data.counts,
      settings: data.settings, sync: 'idle', unlocks: {}, selectedCategory: null, selectedSubcategory: null, query: '',
      nextOffset: 500, loadingMore: false, pinnedTotal: 0, normalTotal: 2, recentLinks: [], frequentLinks: [],
    })
    vi.spyOn(navApi, 'bootstrap').mockResolvedValue(data)
    const search = vi.spyOn(navApi, 'search')
      .mockResolvedValueOnce({ links: [first], total: 2, nextOffset: 500, pinnedTotal: 0, normalTotal: 2 })
      .mockResolvedValueOnce({ links: [second], total: 2, nextOffset: null, pinnedTotal: 0, normalTotal: 2 })
    rendered = renderElement(<NavApp />)
    await flush()

    const input = document.querySelector<HTMLInputElement>(`input[aria-label="${t('nav.search.placeholder')}"]`)
    if (!input) throw new Error('No navigation search input')
    setInputValue(input, 'Remote')
    await flush()
    await flush()
    expect(document.body.textContent).toContain('Remote first')
    expect(document.body.textContent).not.toContain('Remote second')

    const more = [...document.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => button.textContent?.includes(t('nav.load_more', { shown: 1, total: 2 })))
    if (!more) throw new Error('No search load-more button')
    click(more)
    await flush()
    expect(search).toHaveBeenLastCalledWith('Remote', null, false, 500, [], null)
    expect(document.body.textContent).toContain('Remote second')
  })

  it('shows a visible retry when loading another bookmark page fails', async () => {
    mountNavApp([LINK])
    await flush()
    act(() => useNavStore.setState({ nextOffset: 500, normalTotal: 2 }))
    vi.mocked(navApi.bootstrap).mockRejectedValueOnce(new Error('page failed'))
    await act(async () => { await useNavStore.getState().loadMore() })
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(t('nav.load_more_failed'))

    vi.mocked(navApi.bootstrap).mockResolvedValueOnce({
      categories: [CATEGORY], links: [LINK], visits: {}, settings: DEFAULT_NAV_SETTINGS,
      webdav: { url: '', username: '', hasPassword: false }, counts: { total: 1, byCategory: { [CATEGORY.id]: 1 } },
      serverTime: 1, nextOffset: null, normalTotal: 1,
    })
    click(buttonByText(t('nav.retry'), document))
    await flush()
    expect(document.querySelector('[role="alert"]')?.textContent ?? '').not.toContain(t('nav.load_more_failed'))
  })

  it('offers keyboard-selectable link and category search suggestions', async () => {
    mountNavApp([LINK])
    await flush()
    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!
    setInputValue(search, 'Exam')
    await flush()
    const option = document.querySelector<HTMLElement>('[role="option"]')
    expect(option?.textContent).toContain('Example')
    act(() => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    act(() => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    expect(search.value).toBe('Example')

    setInputValue(search, 'Tools')
    await flush()
    expect(document.querySelector('[role="option"]')?.textContent).toContain('Tools')
    act(() => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    act(() => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })))
    expect(search.value).toBe('')
    expect(useNavStore.getState().selectedCategory).toBe(CATEGORY.id)

    act(() => search.focus())
    setInputValue(search, 'Exam')
    await flush()
    expect(document.querySelector('#nav-search-suggestions')).toBeTruthy()
    act(() => search.blur())
    await flush()
    expect(document.querySelector('#nav-search-suggestions')).toBeNull()

    act(() => search.focus())
    setInputValue(search, 'Exam')
    await flush()
    act(() => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    await flush()
    expect(document.querySelector('#nav-search-suggestions')).toBeNull()

    act(() => search.focus())
    setInputValue(search, 'Exam')
    await flush()
    act(() => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })))
    await flush()
    expect(document.querySelector('#nav-search-suggestions')).toBeNull()
    expect(search.getAttribute('aria-activedescendant')).toBeNull()

    act(() => search.focus())
    setInputValue(search, 'Exam')
    await flush()
    act(() => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })))
    await flush()
    expect(document.querySelector('#nav-search-suggestions')).toBeNull()
    expect(search.value).toBe('Exam')
    act(() => search.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })))
    await flush()
    expect(document.querySelector('#nav-search-suggestions')).toBeTruthy()
    expect(search.getAttribute('aria-activedescendant')).toBeTruthy()
  })

  it('routes a bang query to the named external engine even in internal mode', async () => {
    mountNavApp([LINK])
    await flush()
    const open = vi.spyOn(window, 'open').mockReturnValue(null)
    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!
    setInputValue(search, '!bing cloudflare docs')
    await act(async () => {
      search.closest('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
    })
    expect(open).toHaveBeenCalledWith('https://www.bing.com/search?q=cloudflare%20docs', '_blank', 'noopener,noreferrer')
  })

  it('shows link tags and filters the grid by the selected tag', async () => {
    const tagged = { ...LINK, tags: ['work'], health: { level: 'broken' as const, status: 404, checkedAt: Date.now() } }
    const other = { ...LINK, id: 'link-other-tag', title: 'Other tag', tags: ['personal'] }
    useNavStore.setState({ tags: ['personal', 'work'] })
    mountNavApp([tagged, other])
    await flush()
    expect(document.body.textContent).toContain('work')
    expect(document.body.textContent).toContain(t('nav.health.broken'))
    const filter = document.querySelector(`select[aria-label="${t('nav.tags.filter')}"]`) as HTMLSelectElement | null
    if (!filter) throw new Error('No tag filter')
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
      setter.call(filter, 'work')
      filter.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await flush()
    expect(document.body.textContent).toContain('Example')
    expect(document.body.textContent).not.toContain('Other tag')
  })

  it('applies bulk tags to selected cards through the batch endpoint', async () => {
    const batch = vi.spyOn(navApi, 'batch').mockResolvedValue({ tagged: [LINK.id], failed: [] })
    mountNavApp([LINK])
    await flush()
    click(buttonByLabel(`${t('nav.select')} ${LINK.title}`, document))
    const toolbar = document.querySelector(`section[aria-label="${t('nav.bulk.title')}"]`)
    expect(toolbar?.closest('main')).toBeNull()
    expect(toolbar?.querySelector('[role="status"]')?.textContent).toContain('1')
    const tags = document.querySelector<HTMLInputElement>(`input[aria-label="${t('nav.bulk.tags')}"]`)!
    setInputValue(tags, 'bulk, work')
    click(buttonByText(t('nav.bulk.tag'), document))
    await flush()
    expect(batch).toHaveBeenCalledWith({ action: 'tags', ids: [LINK.id], tags: ['bulk', 'work'] }, [])
  })

  it('keeps failed bulk items selected and reports the partial result', async () => {
    vi.spyOn(navApi, 'batch').mockResolvedValue({ tagged: [], failed: [LINK.id] })
    mountNavApp([LINK])
    await flush()
    click(buttonByLabel(`${t('nav.select')} ${LINK.title}`, document))
    const tags = document.querySelector<HTMLInputElement>(`input[aria-label="${t('nav.bulk.tags')}"]`)!
    setInputValue(tags, 'bulk')
    click(buttonByText(t('nav.bulk.tag'), document))
    await flush()
    expect(buttonByLabel(`${t('nav.select')} ${LINK.title}`, document).getAttribute('aria-checked')).toBe('true')
    expect(useUi.getState().toasts.map((toast) => toast.title)).toContain(t('nav.bulk.partial', { succeeded: 0, failed: 1 }))
  })

  it('marks the card menu as a coarse-pointer nav surface', async () => {
    mountNavApp([LINK])
    await flush()
    click(buttonByLabel(t('nav.more'), document))
    await flush()
    const menu = document.querySelector('[role="menu"]')
    expect(menu?.classList.contains('nav-surface')).toBe(true)
  })

  it('drops a dragged card onto a sidebar category', async () => {
    const update = vi.spyOn(navApi, 'updateLink').mockResolvedValue({ link: LINK })
    mountNavApp([LINK])
    await flush()
    const card = document.querySelector('article')!
    const dataTransfer = { setData: vi.fn(), effectAllowed: '', dropEffect: '' }
    const dragStart = new Event('dragstart', { bubbles: true })
    Object.defineProperty(dragStart, 'dataTransfer', { value: dataTransfer })
    act(() => card.dispatchEvent(dragStart))
    const categoryButton = [...document.querySelectorAll<HTMLButtonElement>('button')].find((button) => button.textContent?.trim().startsWith('Tools'))!
    const drop = new Event('drop', { bubbles: true, cancelable: true })
    Object.defineProperty(drop, 'dataTransfer', { value: dataTransfer })
    act(() => categoryButton.parentElement!.dispatchEvent(drop))
    await flush()
    expect(update).toHaveBeenCalledWith(LINK.id, { categoryId: CATEGORY.id }, [])
  })

  it('honors the current-tab and new-tab open policy on cards', async () => {
    mountNavApp([LINK])
    await flush()
    const anchor = () => document.querySelector<HTMLAnchorElement>(`a[href="${LINK.url}"]`)!
    expect(anchor().target).toBe('_blank')
    act(() => useNavStore.setState((state) => ({ settings: { ...state.settings, display: { ...state.settings.display, openInNewTab: false } } })))
    await flush()
    expect(anchor().target).toBe('')
  })

  it('puts the caret in the title field when the link editor opens', async () => {
    rendered = renderElement(
      <>
        <NavLinkEditor open link={null} onClose={() => {}} />
        <ConfirmHost />
      </>,
    )
    await flush()
    await flush()

    const active = document.activeElement as HTMLElement | null
    expect(active?.tagName).toBe('INPUT')
    // The overlay picks the `[data-autofocus]` target; React's own `autoFocus` was being overwritten by it,
    // which left keyboard users starting on the dialog's close button.
    expect(active?.hasAttribute('data-autofocus')).toBe(true)
    expect(active?.getAttribute('aria-label')).not.toBe(t('nav.close'))
  })

  it('ignores a manual icon response after the URL changes', async () => {
    useNavStore.setState((state) => ({
      settings: { ...state.settings, display: { ...state.settings.display, autoFetchIcon: false } },
    }))
    const pending = deferred<Awaited<ReturnType<typeof navApi.captureIcon>>>()
    const capture = vi.spyOn(navApi, 'captureIcon').mockReturnValue(pending.promise)
    vi.spyOn(navApi, 'cacheFavicon').mockResolvedValue({ ok: true })
    rendered = renderElement(<NavLinkEditor open link={null} initial={{ title: 'A', url: 'https://a.example/' }} onClose={() => {}} />)
    await flush()
    await flush()

    click(buttonByLabel(t('nav.link.icon_fetch')))
    await flush()
    expect(capture).toHaveBeenCalledWith('https://a.example/favicon.ico')
    const url = [...dialog().querySelectorAll<HTMLInputElement>('input')]
      .find((input) => input.placeholder === 'https://example.com')!
    setInputValue(url, 'https://b.example/')
    await flush()

    act(() => pending.resolve({ icon: { id: 'old', url: '/api/nav/icons/old.png', width: null, height: null } }))
    await flush()

    const icon = [...dialog().querySelectorAll<HTMLInputElement>('input')]
      .find((input) => input.placeholder === 'https://example.com/icon.png')!
    expect(icon.value).toBe('')
    expect(buttonByLabel(t('nav.link.icon_fetch')).disabled).toBe(false)
    expect(useUi.getState().toasts.map((item) => item.title)).not.toContain(t('nav.link.icon_detected'))
  })

  it('clears upload busy state and ignores a response after close and reopen', async () => {
    useNavStore.setState((state) => ({
      settings: { ...state.settings, display: { ...state.settings.display, autoFetchIcon: false } },
    }))
    const pending = deferred<Awaited<ReturnType<typeof navApi.uploadIcon>>>()
    vi.spyOn(navApi, 'uploadIcon').mockReturnValue(pending.promise)
    rendered = renderElement(<NavLinkEditor open link={null} initial={{ title: 'A', url: 'https://a.example/' }} onClose={() => {}} />)
    await flush()
    await flush()

    const fileInput = dialog().querySelector<HTMLInputElement>('input[type="file"]')!
    const file = new File(['png'], 'icon.png', { type: 'image/png' })
    Object.defineProperty(fileInput, 'files', { configurable: true, value: [file] })
    act(() => fileInput.dispatchEvent(new Event('change', { bubbles: true })))
    await flush()
    expect(buttonByLabel(t('nav.link.icon_upload')).disabled).toBe(true)

    rendered.rerender(<NavLinkEditor open={false} link={null} initial={{ title: 'A', url: 'https://a.example/' }} onClose={() => {}} />)
    await flush()
    rendered.rerender(<NavLinkEditor open link={null} initial={{ title: 'B', url: 'https://b.example/' }} onClose={() => {}} />)
    await flush()
    await flush()
    expect(buttonByLabel(t('nav.link.icon_upload')).disabled).toBe(false)

    act(() => pending.resolve({ icon: { id: 'old', url: '/api/nav/icons/old.png', width: null, height: null } }))
    await flush()
    const icon = [...dialog().querySelectorAll<HTMLInputElement>('input')]
      .find((input) => input.placeholder === 'https://example.com/icon.png')!
    expect(icon.value).toBe('')
    expect(useUi.getState().toasts.map((item) => item.title)).not.toContain(t('nav.link.icon_uploaded'))
  })

  it('fills title, description and proxied icon from page metadata', async () => {
    vi.spyOn(navApi, 'fetchMetadata').mockResolvedValue({ title: 'Fetched title', description: 'Fetched description', icon: 'https://example.com/icon.png' })
    vi.spyOn(navApi, 'captureIcon').mockResolvedValue({ icon: { id: 'a'.repeat(26), url: '/api/nav/icons/' + 'a'.repeat(26), width: 32, height: 32 } })
    rendered = renderElement(<NavLinkEditor open link={null} initial={{ title: '', url: 'https://example.com/' }} onClose={() => {}} />)
    await flush()
    click(buttonByText(t('nav.link.metadata_fetch')))
    await flush()
    await flush()
    const fields = [...dialog().querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')]
    expect(fields.some((field) => field.value === 'Fetched title')).toBe(true)
    expect(fields.some((field) => field.value === 'Fetched description')).toBe(true)
    expect(fields.some((field) => field.value === '/api/nav/icons/' + 'a'.repeat(26))).toBe(true)
    expect(navApi.captureIcon).toHaveBeenCalledWith('https://example.com/icon.png')
  })

  it('ignores an AI response after the URL changes', async () => {
    useNavStore.setState((state) => ({
      settings: { ...state.settings, display: { ...state.settings.display, autoFetchIcon: false } },
    }))
    vi.spyOn(navApi, 'aiModels').mockResolvedValue({ models: [], selected: '', available: true, reason: null })
    const pending = deferred<Awaited<ReturnType<typeof navApi.aiSuggest>>>()
    const suggest = vi.spyOn(navApi, 'aiSuggest').mockReturnValue(pending.promise)
    rendered = renderElement(<NavLinkEditor open link={null} initial={{ title: 'A', url: 'https://a.example/' }} onClose={() => {}} />)
    await flush()
    await flush()

    click(buttonByText(t('nav.link.ai_fill')))
    await flush()
    expect(suggest).toHaveBeenCalledWith({ title: 'A', url: 'https://a.example/' })
    const url = [...dialog().querySelectorAll<HTMLInputElement>('input')]
      .find((input) => input.placeholder === 'https://example.com')!
    setInputValue(url, 'https://b.example/')
    await flush()

    act(() => pending.resolve({ description: 'old description', categoryId: 'cat-old' }))
    await flush()
    expect(dialog().querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('')
    const select = dialog().querySelector('select') as HTMLSelectElement | null
    expect(select?.value).toBe(CATEGORY.id)
  })

  it('associates the description textarea with its visible field label', async () => {
    rendered = renderElement(<NavLinkEditor open link={null} onClose={() => {}} />)
    await flush()
    await flush()

    const description = dialog().querySelector<HTMLTextAreaElement>('textarea')!
    const labelledBy = description.getAttribute('aria-labelledby')
    expect(labelledBy).toBeTruthy()
    expect(dialog().querySelector(`#${CSS.escape(labelledBy!)}`)?.textContent).toBe(t('nav.link.description'))
  })

  it('keeps what the reader typed when the store refreshes behind the dialog', async () => {
    rendered = renderElement(
      <>
        <NavLinkEditor open link={null} onClose={() => {}} />
        <ConfirmHost />
      </>,
    )
    await flush()
    await flush()

    const title = dialog().querySelector<HTMLInputElement>('input')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(title, '半张没写完的标题')
      title.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()

    // A nav write from the assistant re-fetches the bootstrap, which replaces `categories` wholesale.
    act(() => {
      useNavStore.setState({ categories: [{ ...CATEGORY, name: 'Tools renamed' }, { ...CATEGORY, id: 'cat-b', name: 'New' }] })
    })
    await flush()
    await flush()

    expect((dialog().querySelector<HTMLInputElement>('input') as HTMLInputElement).value).toBe('半张没写完的标题')
  })

  it('pulls the caret back into the dialog when a busy button drops it to the document', async () => {
    rendered = renderElement(
      <>
        <NavLinkEditor open link={null} onClose={() => {}} />
        <ConfirmHost />
      </>,
    )
    await flush()
    await flush()

    const field = dialog().querySelector<HTMLInputElement>('input[data-autofocus]')
    expect(document.activeElement).toBe(field)

    // Chromium drops the caret from a focused button the moment it becomes `disabled`, and every
    // primary Button renders `disabled` while `loading` — so a submit spent the whole request with
    // focus on <body>, outside the panel the Tab guard watches. Simulate that drop and require the
    // trap to hand the caret back rather than leave the dialog unreachable.
    act(() => { field?.blur() })
    await flush()

    expect(document.activeElement).not.toBe(document.body)
    expect((document.activeElement as HTMLElement).closest('[role="dialog"]')).not.toBeNull()
  })

  it('asks the server before adding a duplicate link outside the loaded pages', async () => {
    vi.spyOn(navApi, 'aiModels').mockResolvedValue({ models: [], selected: '', available: false, reason: 'no_model' })
    const duplicate = vi.spyOn(navApi, 'findDuplicateLink').mockResolvedValue({
      link: { id: 'remote-duplicate', title: 'Remote duplicate', url: 'https://example.com/existing' },
    })
    const create = vi.spyOn(navApi, 'createLink').mockResolvedValue({
      link: { ...LINK, id: 'new-link', title: 'New link', url: 'https://example.com/existing' },
    })
    rendered = renderElement(
      <>
        <NavLinkEditor open link={null} initial={{ title: 'New link', url: 'https://example.com/existing' }} onClose={() => {}} />
        <ConfirmHost />
      </>,
    )
    await flush()
    await flush()

    click(buttonByText(t('nav.save'), document))
    await flush()
    await flush()
    expect(duplicate).toHaveBeenCalledWith('https://example.com/existing')
    expect(document.body.textContent).toContain('Remote duplicate')
    expect(create).not.toHaveBeenCalled()

    click(buttonByText(t('nav.add'), document))
    await flush()
    await flush()
    expect(create).toHaveBeenCalled()
  })

  it('leaves the typed icon alone when the preview cannot load', async () => {
    rendered = renderElement(
      <>
        <NavLinkEditor open link={null} onClose={() => {}} />
        <ConfirmHost />
      </>,
    )
    await flush()
    await flush()

    const favicon = vi.spyOn(navApi, 'favicon').mockResolvedValue({ icon: '/api/nav/icons/broken-icon.png' })
    const fields = [...dialog().querySelectorAll<HTMLInputElement>('input')]
    const urlField = fields.find((field) => field.placeholder === 'https://example.com')!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(urlField, 'https://slow.example.com/')
      urlField.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await vi.waitFor(() => expect(favicon).toHaveBeenCalled())
    await flush()

    const iconField = [...dialog().querySelectorAll<HTMLInputElement>('input')].find((field) => field.value === '/api/nav/icons/broken-icon.png')
    expect(iconField, 'the auto-fetched icon should be in the field').toBeTruthy()
    // Clearing the value on error is what turned one failed image into an endless refetch loop, so the
    // signal has to come from the preview element itself.
    const preview = [...dialog().querySelectorAll<HTMLImageElement>('img')].find((image) => image.src.includes('broken-icon.png'))
    expect(preview, 'the preview should be painting the fetched icon').toBeTruthy()
    act(() => {
      preview!.dispatchEvent(new Event('error'))
    })
    await flush()
    await flush()

    const after = [...dialog().querySelectorAll<HTMLInputElement>('input')].find((field) => field.value === '/api/nav/icons/broken-icon.png')
    expect(after, 'a broken preview must not erase the value').toBeTruthy()
    expect(favicon.mock.calls.length).toBeLessThanOrEqual(2)

    // Keeping the value is only half of it: the reader has to be told the address failed, otherwise the
    // field looks accepted and the preview quietly shows an initial.
    const message = [...dialog().querySelectorAll('[role="status"]')].map((node) => node.textContent)
    expect(message.join(' '), 'a refused preview must say so').toContain(t('nav.link.icon_broken').slice(0, 12))
    const described = [...dialog().querySelectorAll('[aria-describedby]')]
      .flatMap((node) => node.getAttribute('aria-describedby')!.split(/\s+/))
      .map((id) => dialog().querySelector(`#${id}`)?.textContent ?? '')
    expect(described.join(' '), 'the message must be attached to the field it describes').toContain(t('nav.link.icon_broken').slice(0, 12))

    // A verdict about one address must not stay hanging on the next one.
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(after!, 'https://another.example.com/logo.png')
      after!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()
    expect([...dialog().querySelectorAll('[role="status"]')].map((node) => node.textContent).join(' '))
      .not.toContain(t('nav.link.icon_broken').slice(0, 12))
  })

  it('offers a bookmarklet and a navigation system-share address', async () => {
    rendered = renderElement(<NavSettingsModal open onClose={() => {}} />)
    await flush()
    const shareTab = [...dialog().querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === t('nav.settings.share'),
    )
    if (!shareTab) throw new Error('No share settings tab')
    click(shareTab)
    const values = [...dialog().querySelectorAll<HTMLInputElement>('input')].map((input) => input.value)
    expect(values.some((value) => value.includes('/nav?add_url=') && value.startsWith('javascript:'))).toBe(true)
    expect(values).toContain(`${window.location.origin}/share-target?target=nav`)
    const panel = dialog().querySelector('#nav-settings-panel')
    const activeTab = dialog().querySelector('[role="tab"][aria-selected="true"]')
    expect(panel?.getAttribute('role')).toBe('tabpanel')
    expect(activeTab?.getAttribute('aria-controls')).toBe('nav-settings-panel')
    expect(panel?.getAttribute('aria-labelledby')).toBe(activeTab?.id)
  })

  it('saves dirty display settings even after switching to a non-editing tab', async () => {
    const saveSettings = vi.spyOn(navApi, 'saveSettings').mockResolvedValue({ value: null } as never)
    rendered = renderElement(<NavSettingsModal open onClose={() => {}} />)
    await flush()
    const title = dialog().querySelector<HTMLInputElement>('input')
    if (!title) throw new Error('No navigation title input')
    setInputValue(title, 'Saved from another tab')
    const shareTab = [...dialog().querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === t('nav.settings.share'),
    )
    click(shareTab!)
    click(buttonByText(t('nav.save')))
    await flush()
    expect(saveSettings).toHaveBeenCalledWith('display', expect.objectContaining({ navTitle: 'Saved from another tab' }))
    expect(saveSettings).not.toHaveBeenCalledWith('ai', expect.anything())
  })

  it('shows an AI model loading failure instead of an empty model list', async () => {
    vi.mocked(navApi.aiModels).mockRejectedValueOnce(new Error('models unavailable'))
    rendered = renderElement(<NavSettingsModal open onClose={() => {}} />)
    await flush()
    const aiTab = [...dialog().querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === t('nav.settings.ai'),
    )
    if (!aiTab) throw new Error('No AI settings tab')
    click(aiTab)
    await flush()
    expect(dialog().querySelector('[role="alert"]')?.textContent).toContain('models unavailable')
    expect(dialog().textContent).not.toContain(t('nav.settings.no_model'))
  })

  it('names the search-source enable box for what it does and ties its error to the field', async () => {
    rendered = renderElement(
      <>
        <NavSettingsModal open onClose={() => {}} />
        <ConfirmHost />
      </>,
    )
    await flush()
    await flush()

    const searchTab = [...dialog().querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === t('nav.settings.search'),
    )
    expect(searchTab, 'the settings dialog should expose its search tab').toBeTruthy()
    click(searchTab!)
    await flush()

    const boxes = [...dialog().querySelectorAll<HTMLElement>('[role="checkbox"]')]
    const names = boxes.map((box) => box.getAttribute('aria-label') ?? '')
    // The enable box used to borrow the name of the text field beside it, so a reader heard "Source name"
    // twice in a row — once for a box, once for a box that is not a box.
    expect(names).toContain(t('nav.settings.source_enabled'))
    expect(names).not.toContain(t('nav.settings.source_name'))

    const urlFields = [...dialog().querySelectorAll<HTMLInputElement>('input')].filter((input) => input.value.includes('{query}'))
    expect(urlFields.length).toBeGreaterThan(0)
    const broken = urlFields[0]!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(broken, 'not a url')
      broken.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()
    expect(broken.getAttribute('aria-invalid')).toBe('true')
    const describedBy = broken.getAttribute('aria-describedby')
    expect(describedBy).toBeTruthy()
    const error = dialog().querySelector(`#${CSS.escape(describedBy!)}`)
    expect(error?.textContent).toBe(t('nav.settings.source_url_error'))
  })

  it('says why a half-filled search source stops the save', async () => {
    const saveSettings = vi.spyOn(navApi, 'saveSettings').mockResolvedValue({ value: null } as never)
    rendered = renderElement(
      <>
        <NavSettingsModal open onClose={() => {}} />
        <ConfirmHost />
      </>,
    )
    await flush()
    await flush()

    const searchTab = [...dialog().querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (tab) => tab.textContent?.trim() === t('nav.settings.search'),
    )
    click(searchTab!)
    await flush()
    const add = [...dialog().querySelectorAll<HTMLElement>('button')].find(
      (button) => button.textContent?.trim() === t('nav.settings.add_source'),
    )
    expect(add, 'the search tab should offer to add a source').toBeTruthy()
    click(add!)
    await flush()

    const nameFields = [...dialog().querySelectorAll<HTMLInputElement>('input[aria-label]')].filter(
      (input) => input.getAttribute('aria-label') === t('nav.settings.source_name'),
    )
    const fresh = nameFields[nameFields.length - 1]!
    act(() => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!
      setter.call(fresh, 'Half row')
      fresh.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await flush()

    const save = [...dialog().querySelectorAll<HTMLElement>('button')].find((button) => button.textContent?.trim() === t('nav.save'))
    click(save!)
    await flush()

    // The row has no template, so nothing may be written — but the reader still has to be told why.
    expect(saveSettings, 'an unusable source must stop the whole save').not.toHaveBeenCalled()
    const titles = useUi.getState().toasts.map((toast) => toast.title)
    expect(titles).toContain(t('nav.settings.source_url_error'))
    expect(titles).not.toContain(t('nav.settings.source_url'))
  })

  it('keeps the moved boundary card rendered and focused after sorting', async () => {
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(1000)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(600)
    const links = Array.from({ length: 414 }, (_, index) => ({
      ...LINK,
      id: `boundary-${index}`,
      title: `Boundary ${index}`,
      url: `https://boundary-${index}.example/`,
      sortOrder: index,
    }))
    mountNavApp(links, CATEGORY.id)
    await flush()
    await flush()
    expect(document.querySelectorAll('article').length).toBeLessThan(100)

    const reorder = vi.fn(async (_scope: 'pinned' | 'category', orderedIds: string[]) => {
      const byId = new Map(links.map((link) => [link.id, link]))
      act(() => {
        useNavStore.setState({
          links: orderedIds.map((id, sortOrder) => ({ ...byId.get(id)!, sortOrder })),
        })
      })
    })
    useNavStore.setState({ reorderLinks: reorder })
    click(buttonByText(t('nav.sort'), document))
    const root = document.querySelector<HTMLElement>('main')!
    const grid = document.querySelector<HTMLElement>('.relative.w-full')!
    Object.defineProperty(grid, 'getBoundingClientRect', { configurable: true, value: () => ({ top: -3200 }) })
    root.scrollTop = 3200
    await act(async () => {
      root.dispatchEvent(new Event('scroll'))
      await new Promise((resolve) => window.requestAnimationFrame(() => resolve(null)))
    })

    const moved = links[119]!
    const card = document.getElementById(`nav-title-${moved.id}`)!.closest('article')!
    const moveDown = buttonByLabel(t('nav.move_down'), card)
    moveDown.focus()
    await act(async () => {
      moveDown.click()
      await new Promise((resolve) => setTimeout(resolve, 0))
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    await flush()

    expect(reorder).toHaveBeenCalledWith('category', expect.any(Array), CATEGORY.id)
    expect(document.querySelectorAll('article').length).toBeLessThan(100)
    const movedCard = document.getElementById(`nav-title-${moved.id}`)!.closest('article')!
    expect(document.activeElement?.closest('article')).toBe(movedCard)
    expect((document.activeElement as HTMLElement).getAttribute('aria-label')).toBe(t('nav.move_down'))
  })

  it('shows refused regex errors while keeping the last valid link results', async () => {
    const other = { ...LINK, id: 'link-other', title: 'Other', url: 'https://different.test/' }
    mountNavApp([LINK, other])
    await flush()
    await flush()
    const search = document.querySelector<HTMLInputElement>('input[type="search"]')!
    setInputValue(search, '/Example/')
    await flush()
    await flush()
    expect(document.querySelectorAll('article')).toHaveLength(1)
    expect(document.body.textContent).toContain(LINK.title)

    setInputValue(search, '/(/')
    await flush()
    await flush()
    expect(search.getAttribute('aria-invalid')).toBe('true')
    expect(document.querySelector('[role="status"]')?.textContent).toBe(t('filter.regex_syntax'))
    expect(document.querySelectorAll('article')).toHaveLength(1)
    expect(document.body.textContent).toContain(LINK.title)

    setInputValue(search, `/${'a'.repeat(200)}/`)
    await flush()
    await flush()
    expect(document.querySelector('[role="status"]')?.textContent).toBe(t('filter.regex_unsafe'))
    expect(document.querySelectorAll('article')).toHaveLength(1)
    expect(document.body.textContent).toContain(LINK.title)
  })

  it('announces navigation sync status through a live region', async () => {
    mountNavApp([LINK])
    await flush()
    act(() => useNavStore.setState({ sync: 'saving' }))
    await flush()
    const live = document.querySelector('[role="status"][aria-live="polite"]')
    expect(live?.classList.contains('hidden')).toBe(false)
    expect(live?.textContent).toBe(t('nav.sync.saving'))
    act(() => useNavStore.setState({ sync: 'saved' }))
    await flush()
    expect(live?.textContent).toBe(t('nav.sync.saved'))
  })

  it('keeps the icon grid to one tab stop and walks it with arrows', async () => {
    let picked = ''
    rendered = renderElement(<IconPicker value="" onChange={(next) => { picked = next }} />)
    await flush()

    const grid = document.querySelector<HTMLElement>('[role="group"][aria-label]')
    expect(grid).not.toBeNull()
    const buttons = [...grid!.querySelectorAll<HTMLButtonElement>('button')]
    expect(buttons.length).toBeGreaterThan(20)
    expect(buttons.filter((button) => button.tabIndex >= 0)).toHaveLength(1)

    buttons[0]!.focus()
    act(() => {
      grid!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(buttons[1])
    act(() => {
      grid!.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true, cancelable: true }))
    })
    expect(document.activeElement).toBe(buttons.at(-1))
    expect(picked).toBe('')
  })
})
