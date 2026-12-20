// @vitest-environment jsdom
import { act, createElement } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Memo, MemoListResponse, MemoSpace, MemoView } from '@shared/memos/types'
import { MEMO_PREFERENCES_DEFAULTS } from '@shared/memos/constants'
import { navigateToPath } from '../../lib/app-history'
import { initI18n, t } from '../../lib/i18n'
import { installTestGlobals, stubBreakpoint } from '../../lib/test-render'
import { MemosApp } from './MemosApp'
import { saveMemoDraft, useMemos } from './state'
import { memoComposerDraftScope } from './components/MemoComposer'

const api = vi.hoisted(() => ({
  list: vi.fn(),
  changes: vi.fn(),
  get: vi.fn(),
  create: vi.fn(),
  patch: vi.fn(),
  remove: vi.fn(),
  restore: vi.fn(),
  comments: { list: vi.fn(), create: vi.fn() },
  relations: { get: vi.fn(), put: vi.fn() },
  reactions: { list: vi.fn(), upsert: vi.fn(), delete: vi.fn() },
  views: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn(), validate: vi.fn() },
  preferences: { get: vi.fn(), patch: vi.fn() },
  spaces: { list: vi.fn(), create: vi.fn(), update: vi.fn(), delete: vi.fn() },
  attachments: { list: vi.fn(), upload: vi.fn(), delete: vi.fn(), batchDelete: vi.fn(), prune: vi.fn() },
  stats: { get: vi.fn() },
  trash: { list: vi.fn() },
  review: { get: vi.fn(), related: vi.fn() },
  versions: { list: vi.fn(), restore: vi.fn() },
  publicMemos: { explore: vi.fn(), userMemos: vi.fn(), userMemo: vi.fn(), share: vi.fn() },
  batch: vi.fn(),
}))

vi.mock('./api', () => ({ memosApi: api }))

function memo(overrides: Partial<Memo> = {}): Memo {
  return {
    id: 'memo-1',
    content: 'first memo',
    title: '',
    snippet: '',
    tags: [],
    visibility: 'private',
    state: 'normal',
    pinned: false,
    spaceId: null,
    parentId: null,
    location: null,
    properties: {
      hasLink: false,
      hasCode: false,
      hasTaskList: false,
      hasIncompleteTasks: false,
      hasLocation: false,
    },
    attachments: [],
    reactions: [],
    relations: [],
    commentCount: 0,
    rev: 1,
    encrypted: false,
    contentCipher: '',
    createdAt: Math.floor(Date.now() / 1000) - 3600,
    updatedAt: Math.floor(Date.now() / 1000) - 3600,
    ...overrides,
  }
}

function emptyList(): MemoListResponse {
  return { items: [], nextCursor: null }
}

function link(host: HTMLElement, text: string): HTMLAnchorElement {
  const found = [...host.querySelectorAll('a')].find((anchor) => anchor.textContent?.includes(text))
  if (!found) throw new Error(`no link named ${text}`)
  return found
}

function click(element: Element): void {
  act(() => {
    element.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }))
  })
}

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

let root: Root | null = null

beforeEach(async () => {
  installTestGlobals()
  stubBreakpoint(true)
  await initI18n()
  window.history.replaceState(null, '', '/memos')
  localStorage.clear()
  useMemos.getState().reset()
  vi.clearAllMocks()
  api.list.mockResolvedValue(emptyList())
  api.changes.mockResolvedValue({ changes: [], nextCursor: 0 })
  api.spaces.list.mockResolvedValue({ spaces: [] })
  api.views.list.mockResolvedValue({ views: [] })
  api.preferences.get.mockResolvedValue({ ...MEMO_PREFERENCES_DEFAULTS })
  api.stats.get.mockResolvedValue({
    total: 0,
    archived: 0,
    comments: 0,
    attachmentBytes: 0,
    tagCounts: {},
    typeCounts: { link: 0, code: 0, todo: 0, undo: 0 },
    dayCounts: {},
  })
  api.comments.list.mockResolvedValue(emptyList())
  api.relations.get.mockResolvedValue({ outgoing: [], incoming: [] })
  api.trash.list.mockResolvedValue({ items: [], nextCursor: null })
  api.review.get.mockResolvedValue({ items: [], nextCursor: null, date: '2026-11-29', todayCount: 0 })
  api.review.related.mockResolvedValue({ items: [], nextCursor: null })
  api.versions.list.mockResolvedValue({ versions: [] })
  api.get.mockResolvedValue(memo())
  api.batch.mockResolvedValue({ updated: 0, failed: 0 })
})

afterEach(() => {
  act(() => { root?.unmount() })
  root = null
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

function mount(): HTMLElement {
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  act(() => { root?.render(createElement(MemosApp)) })
  return host
}

describe('the memos container', () => {
  it('draws the home feed and marks Home as the current page', async () => {
    const host = mount()
    await flush()
    expect(host.querySelector('[data-memos-page="home"]')).not.toBeNull()
    expect(host.querySelector('[data-memos-feed="home"]')).not.toBeNull()
    const home = link(host, t('memos.nav.home'))
    expect(home.getAttribute('aria-current')).toBe('page')
    expect(host.querySelector('[data-memo-composer] .cm-content')).not.toBeNull()
    expect(api.list).toHaveBeenCalledTimes(1)
    expect(api.list.mock.calls[0]?.[0]).toMatchObject({ state: 'normal', orderBy: 'created', order: 'desc' })
  })

  it('enters selection mode and selects a memo for batch actions', async () => {
    api.list.mockResolvedValue({ items: [memo()], nextCursor: null })
    const host = mount()
    await flush()
    const select = [...host.querySelectorAll('button')]
      .find((button) => button.textContent?.includes(t('memos.batch.select_button')))
    expect(select).toBeDefined()
    expect(select!.querySelector('svg')).not.toBeNull()
    click(select!)
    const checkbox = host.querySelector<HTMLButtonElement>('[role="checkbox"]')
    expect(checkbox).not.toBeNull()
    expect(checkbox!.getAttribute('aria-label')).toBe(t('memos.batch.select', { title: 'memo-1' }))
    click(checkbox!)
    expect(checkbox!.getAttribute('aria-checked')).toBe('true')
    expect(host.querySelector('[data-memos-batch-bar]')).not.toBeNull()
    expect(host.textContent).toContain(t('memos.batch.selected', { count: 1 }))
  })

  it('switches pages from the address and keeps the sidebar in step', async () => {
    const host = mount()
    await flush()
    act(() => navigateToPath('/memos/archived'))
    await flush()
    expect(host.querySelector('[data-memos-page="archived"]')).not.toBeNull()
    expect(host.querySelector('[data-memos-feed="archived"]')).not.toBeNull()
    expect(link(host, t('memos.nav.archived')).getAttribute('aria-current')).toBe('page')
    expect(api.list.mock.calls.at(-1)?.[0]).toMatchObject({ state: 'archived' })

    act(() => navigateToPath('/memos/trash'))
    await flush()
    expect(host.querySelector('[data-memos-trash]')).not.toBeNull()
    expect(link(host, t('memos.nav.trash')).getAttribute('aria-current')).toBe('page')

    act(() => navigateToPath('/memos/tags'))
    await flush()
    expect(host.querySelector('[data-memos-tags]')).not.toBeNull()
    expect(link(host, t('memos.nav.manage_tags')).getAttribute('aria-current')).toBe('page')

    act(() => navigateToPath('/memos/review'))
    await flush()
    expect(host.querySelector('[data-memos-review]')).not.toBeNull()
    expect(link(host, t('memos.review.title')).getAttribute('aria-current')).toBe('page')

    act(() => navigateToPath('/memos/calendar'))
    await flush()
    expect(host.querySelector('[data-memos-page="calendar"]')).not.toBeNull()
    expect(host.textContent).toContain(t('memos.calendar.today'))

    act(() => navigateToPath('/memos/not-a-page'))
    await flush()
    expect(host.querySelector('[data-memos-page="notFound"]')).not.toBeNull()
    expect(host.textContent).toContain(t('memos.placeholder.not_found_title'))
  })

  it('shows a memo detail panel on a wide screen when the address names a memo', async () => {
    const item = memo({ content: 'detail body', tags: ['work'] })
    api.list.mockResolvedValue({ items: [item], nextCursor: null })
    api.get.mockResolvedValue(item)
    const host = mount()
    await flush()
    act(() => navigateToPath('/memos/m/memo-1'))
    await flush()
    const panel = host.querySelector('[data-memos-detail-panel]')
    expect(panel).not.toBeNull()
    expect(panel?.textContent).toContain('detail body')
    expect(host.querySelector('[data-memos-page="memo"]')).not.toBeNull()
  })

  it('draws a heading outline inside the detail panel', async () => {
    const item = memo({ content: '# One\n\ntext\n\n## Two' })
    api.list.mockResolvedValue({ items: [item], nextCursor: null })
    api.get.mockResolvedValue(item)
    const host = mount()
    await flush()
    act(() => navigateToPath('/memos/m/memo-1'))
    await flush()
    const panel = host.querySelector('[data-memos-detail-panel]')
    const outline = panel?.querySelector(`nav[aria-label="${t('memos.detail.outline')}"]`)
    expect(outline).not.toBeNull()
    const links = [...outline!.querySelectorAll('a')]
    expect(links.map((entry) => entry.textContent)).toEqual(['One', 'Two'])
    expect(links[0]?.getAttribute('href')).toBe('#one')
    expect(panel?.querySelector('#one')).not.toBeNull()

    const heading = panel!.querySelector<HTMLElement>('#two')!
    heading.removeAttribute('tabindex')
    const scrollIntoView = vi.spyOn(Element.prototype, 'scrollIntoView').mockImplementation(() => {})
    click(links[1]!)
    expect(scrollIntoView).toHaveBeenCalled()
    expect(heading.getAttribute('tabindex')).toBe('-1')
    expect(document.activeElement).toBe(heading)
    scrollIntoView.mockRestore()
  })

  it('renders fetched memos with their body, tags and comment count', async () => {
    const item = memo({
      id: 'memo-a',
      content: '# hello\n\n<script>alert(1)</script>',
      tags: ['work'],
      commentCount: 3,
    })
    api.list.mockResolvedValue({ items: [item, memo({ id: 'memo-b', content: 'second' })], nextCursor: null })
    const host = mount()
    await flush()
    expect(host.querySelector('[data-memo-id="memo-a"]')).not.toBeNull()
    expect(host.textContent).toContain('hello')
    expect(host.querySelector('script')).toBeNull()
    expect(host.textContent).toContain('work')
    expect(host.textContent).toContain(t('memos.feed.count', { count: 2 }))
  })

  it('applies a suggested tag from the feed strip', async () => {
    api.list.mockResolvedValue({
      items: [
        memo({ id: 'memo-a', tags: ['work'] }),
        memo({ id: 'memo-b', tags: ['work', 'idea'] }),
      ],
      nextCursor: null,
    })
    const host = mount()
    await flush()
    const strip = host.querySelector(`[role="group"][aria-label="${t('memos.feed.suggested_tags')}"]`)
    expect(strip).not.toBeNull()
    const suggestion = [...strip!.querySelectorAll('button')]
      .find((button) => button.getAttribute('aria-label') === t('memos.card.filter_tag', { tag: 'work' }))
    expect(suggestion).toBeDefined()
    click(suggestion!)
    await flush()
    expect(window.location.search).toContain('tag=work')
    expect(api.list.mock.calls.at(-1)?.[0]).toMatchObject({ filter: '"work" in tags' })
  })

  it('shows the empty state when the list has nothing', async () => {
    const host = mount()
    await flush()
    expect(host.textContent).toContain(t('memos.feed.empty_title'))
  })

  it('shows the error state and retries the request', async () => {
    api.list.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(emptyList())
    const host = mount()
    await flush()
    expect(host.textContent).toContain(t('memos.feed.error_title'))
    const retry = [...host.querySelectorAll('button')].find((button) => button.textContent?.includes(t('memos.common.retry')))
    expect(retry).toBeDefined()
    click(retry!)
    await flush()
    expect(api.list).toHaveBeenCalledTimes(2)
    expect(host.textContent).toContain(t('memos.feed.empty_title'))
  })

  it('persists a display choice and sorts by the chosen time basis', async () => {
    api.list.mockResolvedValue({ items: [memo({ id: 'memo-a' })], nextCursor: null })
    const host = mount()
    await flush()
    const displayTrigger = [...host.querySelectorAll('button')]
      .find((button) => button.getAttribute('aria-label') === t('memos.feed.display'))
    expect(displayTrigger).toBeDefined()
    click(displayTrigger!)
    const twoColumns = [...document.querySelectorAll('[role^="menuitem"]')]
      .find((item) => item.textContent?.includes(t('memos.feed.columns_2')))
    expect(twoColumns).toBeDefined()
    click(twoColumns!)
    await flush()
    expect(JSON.parse(localStorage.getItem('inkstone.memos.display') ?? '{}').columns).toBe(2)
    expect(window.location.search).toContain('display=2')
    expect(host.querySelector('[data-memos-feed] .grid')?.className).toContain('md:grid-cols-2')

    const sortTrigger = [...host.querySelectorAll('button')]
      .find((button) => button.getAttribute('aria-label') === t('memos.feed.sort'))
    click(sortTrigger!)
    const recentlyUpdated = [...document.querySelectorAll('[role^="menuitem"]')]
      .find((item) => item.textContent?.includes(t('memos.feed.sort_updated_desc')))
    expect(recentlyUpdated).toBeDefined()
    click(recentlyUpdated!)
    await flush()
    expect(window.location.search).toContain('sort=updated-desc')
    expect(api.list.mock.calls.at(-1)?.[0]).toMatchObject({ orderBy: 'updated', order: 'desc' })
  })

  it('shows public memos on the explore page', async () => {
    api.publicMemos.explore.mockResolvedValue({
      items: [memo({ id: 'public-1', content: 'public body', visibility: 'public' })],
      nextCursor: null,
    })
    const host = mount()
    await flush()
    act(() => navigateToPath('/memos/explore'))
    await flush()
    expect(host.querySelector('[data-memos-explore]')).not.toBeNull()
    expect(host.textContent).toContain(t('memos.public.explore_title'))
    expect(host.textContent).toContain('public body')
    expect(api.publicMemos.explore).toHaveBeenCalled()
  })

  it('does not carry a draft from one space into another', async () => {
    const spaces: MemoSpace[] = [
      { id: 'space-a', title: 'Space A', description: '', icon: '', memoCount: 0, createdAt: 1, updatedAt: 1 },
      { id: 'space-b', title: 'Space B', description: '', icon: '', memoCount: 0, createdAt: 1, updatedAt: 1 },
    ]
    api.spaces.list.mockResolvedValue({ spaces })
    saveMemoDraft('guest', memoComposerDraftScope('space-a'), { content: 'space A draft', spaceId: 'space-a' })
    window.history.replaceState(null, '', '/memos/spaces/space-a')
    const host = mount()
    await flush()
    expect(host.querySelector('.cm-content')?.textContent).toContain('space A draft')

    act(() => navigateToPath('/memos/spaces/space-b'))
    await flush()
    expect(host.querySelector('.cm-content')?.textContent).not.toContain('space A draft')
  })

  it('follows spaces and saved views from the sidebar', async () => {
    const space: MemoSpace = {
      id: 'space-1',
      title: 'Research',
      description: '',
      icon: '',
      memoCount: 2,
      createdAt: 1,
      updatedAt: 1,
    }
    const view: MemoView = { id: 'view-1', title: 'Pinned', filter: 'pinned', icon: '', createdAt: 1, updatedAt: 1 }
    api.spaces.list.mockResolvedValue({ spaces: [space] })
    api.views.list.mockResolvedValue({ views: [view] })
    const host = mount()
    await flush()
    const spaceLink = link(host, 'Research')
    expect(spaceLink.getAttribute('href')).toBe('/memos/spaces/space-1')
    click(spaceLink)
    await flush()
    expect(host.querySelector('[data-memos-page="space"]')).not.toBeNull()
    expect(host.textContent).toContain('Research')
    expect(api.list.mock.calls.at(-1)?.[0]).toMatchObject({ spaceId: 'space-1', state: 'normal' })
    expect(link(host, 'Research').getAttribute('aria-current')).toBe('page')

    click(link(host, 'Pinned'))
    await flush()
    expect(host.querySelector('[data-memos-page="home"]')).not.toBeNull()
    expect(host.textContent).toContain('pinned')
    expect(api.list.mock.calls.at(-1)?.[0]).toMatchObject({ filter: '(pinned)' })
  })
})
