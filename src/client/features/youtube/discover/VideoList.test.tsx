import { act, StrictMode } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedYouTubeVideo, YouTubeAddress, YouTubeVideo } from '@shared/youtube/model'
import { initI18n, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { useUi } from '../../../store/ui'
import { useYoutubeStore, type YouTubeState } from '../store'
import { fetchChannelVideos, fetchDiscover, fetchPlaylistVideos } from '../api'
import { VideoList } from './VideoList'

const overlay = vi.hoisted(() => ({ confirm: vi.fn(async () => true) }))

vi.mock('../../../components/overlay', () => ({
  confirm: overlay.confirm,
  Menu: ({ open, items, onClose }: {
    open: boolean
    items: Array<{ id: string; label: string; indent?: number; checked?: boolean; mixed?: boolean; disabled?: boolean; onSelect?: () => void }>
    onClose: () => void
  }) => open
    ? <div role="menu">
      {items.map((item) => (
        <button
          key={item.id}
          type="button"
          role="menuitemcheckbox"
          aria-checked={item.mixed ? 'mixed' : Boolean(item.checked)}
          disabled={item.disabled}
          style={item.indent ? { paddingLeft: `${8 + item.indent * 12}px` } : undefined}
          onClick={() => { item.onSelect?.(); onClose() }}
        >
          {item.label}
        </button>
      ))}
    </div>
    : null,
}))

vi.mock('../api', () => ({
  fetchDiscover: vi.fn(),
  fetchChannelVideos: vi.fn(),
  fetchPlaylistVideos: vi.fn(),
}))

vi.mock('./VideoRow', () => ({
  VideoRow: ({ video, checked, onCheckedChange }: { video: YouTubeVideo; checked?: boolean; onCheckedChange?: (checked: boolean) => void }) => (
    <li data-video-id={video.id}>
      {video.title}
      {onCheckedChange && <button type="button" role="checkbox" aria-checked={checked} onClick={() => onCheckedChange(!checked)}>select</button>}
    </li>
  ),
}))

function video(id: string, title: string, viewCount: number, publishedAt: string): YouTubeVideo {
  return {
    id,
    title,
    description: '',
    publishedAt,
    channelId: 'UCabcdefghijklmnopqrstuv',
    channelTitle: 'Channel',
    thumbnailUrl: '',
    thumbnailHighUrl: '',
    duration: '',
    viewCount,
    likeCount: 0,
    commentCount: 0,
    tags: [],
    categoryId: '',
    isLive: false,
  }
}

const DAY_MS = 86_400_000
const popular = [
  video('vid00000001', 'Older popular', 100, new Date(Date.now() - 2 * DAY_MS).toISOString()),
  video('vid00000002', 'Newer popular', 50, new Date(Date.now() - DAY_MS).toISOString()),
]

function saved(entry: YouTubeVideo, tagIds: string[] = []): SavedYouTubeVideo {
  return {
    id: entry.id,
    title: entry.title,
    thumbnailUrl: entry.thumbnailUrl,
    channelId: entry.channelId,
    channelTitle: entry.channelTitle,
    data: entry,
    tagIds,
    pinned: false,
    favorited: false,
    notes: '',
    createdAt: 1,
    updatedAt: 1,
  }
}

function address(overrides: Partial<YouTubeAddress> = {}): YouTubeAddress {
  return {
    view: { kind: 'explore' },
    q: '',
    sort: 'viewCount',
    range: 'week',
    videoId: null,
    ...overrides,
  }
}

let rendered: RenderedElement | null = null
const defaultSaveVideo = useYoutubeStore.getState().saveVideo

const tag = (id: string, name: string) => ({
  id,
  name,
  color: '#e11d48',
  parentId: null,
  sortOrder: 0,
  pinned: false,
  createdAt: 1,
})

function buttonByText(container: HTMLElement, text: string): HTMLButtonElement {
  const button = [...container.querySelectorAll('button')].find((entry) => entry.textContent?.trim() === text)
  expect(button).toBeDefined()
  return button as HTMLButtonElement
}

async function openTagMenu(container: HTMLElement): Promise<void> {
  act(() => { buttonByText(container, t('youtube.batch.tag')).click() })
}

function menuItems(container: HTMLElement): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitemcheckbox"]')]
}

beforeAll(async () => {
  await initI18n()
})

beforeEach(() => {
  useYoutubeStore.setState({
    library: { tags: [], videos: [], channels: [], playlists: [], truncated: false },
    libraryStatus: 'ready',
    libraryError: null,
    saveVideo: defaultSaveVideo,
  })
  useUi.setState({ toasts: [] })
  overlay.confirm.mockReset()
  overlay.confirm.mockResolvedValue(true)
  vi.mocked(fetchDiscover).mockReset()
  vi.mocked(fetchChannelVideos).mockReset()
  vi.mocked(fetchPlaylistVideos).mockReset()
  vi.mocked(fetchDiscover).mockResolvedValue({ items: popular, total: 42, nextPageToken: null, prevPageToken: null, mode: 'popular' })
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
})

async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

function list(value: YouTubeAddress, onPageChange?: (token: string | null) => void) {
  return <VideoList
    address={value}
    refreshKey={0}
    selectedId={null}
    onSelect={() => {}}
    onSummary={() => {}}
    onBusyChange={() => {}}
    onVideoFound={() => {}}
    onPageChange={onPageChange}
  />
}

describe('VideoList request keys', () => {
  it('retries the first request after StrictMode aborts the abandoned effect', async () => {
    rendered = renderElement(<StrictMode>{list(address({ range: 'all' }))}</StrictMode>)
    await settle()
    expect(fetchDiscover).toHaveBeenCalledTimes(2)
    expect(rendered.container.querySelectorAll('[data-video-id]')).toHaveLength(2)
  })

  it('reuses the popular response when only range or sort changes', async () => {
    rendered = renderElement(list(address()))
    await settle()
    expect(fetchDiscover).toHaveBeenCalledTimes(1)

    rendered.rerender(list(address({ range: 'month', sort: 'date' })))
    await settle()
    expect(fetchDiscover).toHaveBeenCalledTimes(1)
    expect(rendered.container.querySelector('[data-video-id="vid00000002"]')).not.toBeNull()
  })

  it('refetches the popular response when its category changes', async () => {
    rendered = renderElement(list(address()))
    await settle()
    expect(fetchDiscover).toHaveBeenCalledTimes(1)

    rendered.rerender(list(address({ category: '20' })))
    await settle()
    expect(fetchDiscover).toHaveBeenCalledTimes(2)
    expect(vi.mocked(fetchDiscover).mock.calls[1]?.[0]).toMatchObject({ category: '20' })
  })

  it('loads a page token from the address and publishes the next token', async () => {
    vi.mocked(fetchChannelVideos).mockResolvedValue({ items: popular, total: 4, nextPageToken: 'NEXT', prevPageToken: null })
    const onPageChange = vi.fn()
    rendered = renderElement(list(address({
      view: { kind: 'channel', channelId: 'UCabcdefghijklmnopqrstuv' },
      pageToken: 'CURRENT',
    }), onPageChange))
    await settle()
    expect(fetchChannelVideos).toHaveBeenCalledWith('UCabcdefghijklmnopqrstuv', 'CURRENT', expect.any(AbortSignal))

    const next = [...rendered.container.querySelectorAll('button')].find((entry) => entry.textContent?.includes(t('youtube.pagination.next')))
    expect(next).toBeDefined()
    await act(async () => { next!.click(); await Promise.resolve() })
    expect(onPageChange).toHaveBeenCalledWith('NEXT')
  })

  it('keeps pagination available when the current page filter has no matches', async () => {
    vi.mocked(fetchChannelVideos).mockResolvedValue({ items: popular, total: 4, nextPageToken: 'NEXT', prevPageToken: null })
    rendered = renderElement(list(address({
      view: { kind: 'channel', channelId: 'UCabcdefghijklmnopqrstuv' },
      q: 'no-such-video',
    })))
    await settle()
    expect(rendered.container.querySelectorAll('[data-video-id]')).toHaveLength(0)
    const next = [...rendered.container.querySelectorAll('button')].find((entry) => entry.textContent?.includes(t('youtube.pagination.next')))
    expect(next).toBeDefined()
    expect(next?.disabled).toBe(false)
  })

  it('keeps the truncation notice visible when a library filter is empty', async () => {
    useYoutubeStore.setState({
      library: { tags: [], videos: [], channels: [], playlists: [], truncated: true },
      libraryStatus: 'ready',
      libraryError: null,
    })
    rendered = renderElement(list(address({ view: { kind: 'library', filter: 'all' } })))
    await settle()
    expect(rendered.container.textContent).toContain(t('youtube.truncated'))
  })

  it('reports shown and total counts separately', async () => {
    const onSummary = vi.fn()
    rendered = renderElement(<VideoList
      address={address({ range: 'all' })}
      refreshKey={0}
      selectedId={null}
      onSelect={() => {}}
      onSummary={onSummary}
      onBusyChange={() => {}}
      onVideoFound={() => {}}
    />)
    await settle()
    expect(onSummary).toHaveBeenLastCalledWith(2, 42)
  })

  it('sends one client-computed cutoff to search', async () => {
    rendered = renderElement(list(address({ q: 'space', range: 'today' })))
    await settle()
    expect(vi.mocked(fetchDiscover).mock.calls[0]?.[0]).toMatchObject({
      q: 'space',
      publishedAfter: expect.any(String),
    })
  })

  it('keeps the selected video when a remote page no longer contains it', async () => {
    const onVideoFound = vi.fn()
    vi.mocked(fetchDiscover)
      .mockResolvedValueOnce({ items: popular, total: 42, nextPageToken: null, prevPageToken: null, mode: 'popular' })
      .mockResolvedValueOnce({ items: [popular[1]!], total: 42, nextPageToken: null, prevPageToken: null, mode: 'popular' })
    const node = (category: string | null) => <VideoList
      address={address({ range: 'all', category })}
      refreshKey={0}
      selectedId="vid00000001"
      onSelect={() => {}}
      onSummary={() => {}}
      onBusyChange={() => {}}
      onVideoFound={onVideoFound}
    />
    rendered = renderElement(node(null))
    await settle()
    expect(onVideoFound).toHaveBeenLastCalledWith(popular[0])

    rendered.rerender(node('20'))
    await settle()
    expect(onVideoFound).not.toHaveBeenCalledWith(null)
    expect(onVideoFound).toHaveBeenLastCalledWith(popular[0])
  })

  it('does not refetch channel or playlist pages for client-only controls', async () => {
    vi.mocked(fetchChannelVideos).mockResolvedValue({ items: popular, total: 2, nextPageToken: null, prevPageToken: null })
    rendered = renderElement(list(address({ view: { kind: 'channel', channelId: 'UCabcdefghijklmnopqrstuv' } })))
    await settle()
    expect(fetchChannelVideos).toHaveBeenCalledTimes(1)

    rendered.rerender(list(address({
      view: { kind: 'channel', channelId: 'UCabcdefghijklmnopqrstuv' },
      range: 'year',
      sort: 'rating',
      q: 'popular',
    })))
    await settle()
    expect(fetchChannelVideos).toHaveBeenCalledTimes(1)

    vi.mocked(fetchPlaylistVideos).mockResolvedValue({ items: popular, total: 2, nextPageToken: null, prevPageToken: null })
    rendered.rerender(list(address({ view: { kind: 'playlist', playlistId: 'PLabcdefghijklmnopqrstuv' } })))
    await settle()
    expect(fetchPlaylistVideos).toHaveBeenCalledTimes(1)
  })

  it('moves through visible videos with j and k without stealing form keys', async () => {
    const onSelect = vi.fn()
    const node = (selectedId: string | null) => <VideoList
      address={address({ range: 'all' })}
      refreshKey={0}
      selectedId={selectedId}
      onSelect={onSelect}
      onSummary={() => {}}
      onBusyChange={() => {}}
      onVideoFound={() => {}}
    />
    rendered = renderElement(node(null))
    await settle()
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })) })
    expect(onSelect).toHaveBeenLastCalledWith(popular[0])
    rendered.rerender(node(popular[0]!.id))
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true })) })
    expect(onSelect).toHaveBeenLastCalledWith(popular[1])
    rendered.rerender(node(popular[1]!.id))
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true })) })
    expect(onSelect).toHaveBeenLastCalledWith(popular[0])

    const input = document.createElement('input')
    document.body.appendChild(input)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }))
    expect(onSelect).toHaveBeenCalledTimes(3)
    input.remove()

    const picker = document.createElement('div')
    picker.setAttribute('data-youtube-tag-picker', '')
    const pickerButton = document.createElement('button')
    picker.appendChild(pickerButton)
    document.body.appendChild(picker)
    pickerButton.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', bubbles: true }))
    expect(onSelect).toHaveBeenCalledTimes(3)
    picker.remove()
  })

  it('selects library rows for batch actions', async () => {
    useYoutubeStore.setState({
      library: { tags: [], videos: popular.map((entry) => saved(entry)), channels: [], playlists: [], truncated: false },
      libraryStatus: 'ready',
      libraryError: null,
    })
    rendered = renderElement(list(address({ view: { kind: 'library', filter: 'all' } })))
    await settle()
    const select = [...rendered.container.querySelectorAll('button')].find((button) => button.textContent?.includes(t('youtube.batch.select_action')))
    expect(select).toBeDefined()
    act(() => { select!.click() })
    const checkboxes = [...rendered.container.querySelectorAll('[role="checkbox"]')]
    expect(checkboxes).toHaveLength(2)
    act(() => { checkboxes[0]!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(rendered.container.textContent).toContain(t('youtube.batch.selected', { count: 1 }))
  })

  it('runs batch tagging with bounded concurrency and keeps only failed rows selected', async () => {
    const videos = Array.from({ length: 6 }, (_, index) =>
      saved(video(`vid0000000${index + 1}`, `Video ${index + 1}`, 10, '2026-11-01T00:00:00Z')),
    )
    let active = 0
    let maxActive = 0
    const saveVideo = vi.fn(async (entry: YouTubeVideo) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await new Promise((resolve) => setTimeout(resolve, 5))
      active -= 1
      if (entry.id === 'vid00000002') throw new Error('network down')
    })
    useYoutubeStore.setState({
      library: { tags: [tag('t1', 'Tag A')], videos, channels: [], playlists: [], truncated: false },
      libraryStatus: 'ready',
      libraryError: null,
      saveVideo,
    })
    rendered = renderElement(list(address({ view: { kind: 'library', filter: 'all' } })))
    await settle()
    act(() => { buttonByText(rendered!.container, t('youtube.batch.select_action')).click() })
    for (const checkbox of rendered.container.querySelectorAll('[role="checkbox"]')) {
      act(() => { checkbox.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    }
    await openTagMenu(rendered.container)
    const entry = menuItems(rendered.container).find((item) => item.textContent === 'Tag A')
    expect(entry).toBeDefined()
    act(() => { entry!.click() })

    expect(rendered.container.textContent).toContain(t('youtube.batch.progress', { completed: 0, total: 6 }))
    expect(buttonByText(rendered.container, t('youtube.batch.tag')).disabled).toBe(true)
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 40)) })

    expect(saveVideo).toHaveBeenCalledTimes(6)
    expect(maxActive).toBeLessThanOrEqual(5)
    expect(maxActive).toBeGreaterThan(1)
    expect(rendered.container.textContent).toContain(t('youtube.batch.selected', { count: 1 }))
    expect(rendered.container.querySelector('[data-video-id="vid00000002"] [role="checkbox"]')?.getAttribute('aria-checked')).toBe('true')
    expect(rendered.container.querySelector('[data-video-id="vid00000001"] [role="checkbox"]')?.getAttribute('aria-checked')).toBe('false')
    expect(useUi.getState().toasts.at(-1)).toMatchObject({ tone: 'warning' })
    expect(useUi.getState().toasts.at(-1)?.description).toContain('vid00000002')
  })

  it('removes a fully applied tag and reports mixed state for partial selections', async () => {
    const videos = [
      saved(video('vid00000001', 'Video 1', 10, '2026-11-01T00:00:00Z'), ['t1']),
      saved(video('vid00000002', 'Video 2', 10, '2026-11-01T00:00:00Z')),
    ]
    const saveVideo = vi.fn<YouTubeState['saveVideo']>(async (_entry, _patch) => {})
    useYoutubeStore.setState({
      library: { tags: [tag('t1', 'Tag A')], videos, channels: [], playlists: [], truncated: false },
      libraryStatus: 'ready',
      libraryError: null,
      saveVideo,
    })
    rendered = renderElement(list(address({ view: { kind: 'library', filter: 'all' } })))
    await settle()
    act(() => { buttonByText(rendered!.container, t('youtube.batch.select_action')).click() })
    for (const checkbox of rendered.container.querySelectorAll('[role="checkbox"]')) {
      act(() => { checkbox.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    }
    await openTagMenu(rendered.container)
    expect(menuItems(rendered!.container).find((item) => item.textContent === 'Tag A')?.getAttribute('aria-checked')).toBe('mixed')
    act(() => { menuItems(rendered!.container).find((item) => item.textContent === 'Tag A')!.click() })
    await settle()
    expect(saveVideo).toHaveBeenCalledTimes(2)
    expect(saveVideo.mock.calls.map((call) => call[1]?.tagIds)).toEqual([['t1'], ['t1']])

    saveVideo.mockClear()
    useYoutubeStore.setState({
      library: {
        tags: [tag('t1', 'Tag A')],
        videos: videos.map((entry) => ({ ...entry, tagIds: ['t1'] })),
        channels: [],
        playlists: [],
        truncated: false,
      },
    })
    await settle()
    act(() => { buttonByText(rendered!.container, t('youtube.batch.select_action')).click() })
    for (const checkbox of rendered.container.querySelectorAll('[role="checkbox"]')) {
      act(() => { checkbox.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    }
    await openTagMenu(rendered.container)
    expect(menuItems(rendered!.container).find((item) => item.textContent === 'Tag A')?.getAttribute('aria-checked')).toBe('true')
    act(() => { menuItems(rendered!.container).find((item) => item.textContent === 'Tag A')!.click() })
    await settle()
    expect(saveVideo.mock.calls.map((call) => call[1]?.tagIds)).toEqual([[], []])
  })

  it('clears all tags from the selected videos', async () => {
    const videos = [
      saved(video('vid00000001', 'Video 1', 10, '2026-11-01T00:00:00Z'), ['t1']),
      saved(video('vid00000002', 'Video 2', 10, '2026-11-01T00:00:00Z'), ['t2']),
    ]
    const saveVideo = vi.fn<YouTubeState['saveVideo']>(async (_entry, _patch) => {})
    useYoutubeStore.setState({
      library: { tags: [tag('t1', 'Tag A'), tag('t2', 'Tag B')], videos, channels: [], playlists: [], truncated: false },
      libraryStatus: 'ready',
      libraryError: null,
      saveVideo,
    })
    rendered = renderElement(list(address({ view: { kind: 'library', filter: 'all' } })))
    await settle()
    act(() => { buttonByText(rendered!.container, t('youtube.batch.select_action')).click() })
    for (const checkbox of rendered.container.querySelectorAll('[role="checkbox"]')) {
      act(() => { checkbox.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    }
    await openTagMenu(rendered.container)
    const clear = menuItems(rendered!.container).find((item) => item.textContent === t('youtube.batch.clear_tags'))
    expect(clear).toBeDefined()
    act(() => { clear!.click() })
    await settle()
    expect(saveVideo).toHaveBeenCalledTimes(2)
    expect(saveVideo.mock.calls.map((call) => call[1]?.tagIds)).toEqual([[], []])
    expect(useUi.getState().toasts.at(-1)?.title).toBe(t('youtube.batch.cleared', { count: 2 }))
  })

  it('shows batch tag choices in tree order with indentation for nested tags', async () => {
    const videos = [saved(video('vid00000001', 'Video 1', 10, '2026-11-01T00:00:00Z'))]
    const parent = tag('parent', 'Parent Tag')
    const child = { ...tag('child', 'Child Tag'), parentId: 'parent', sortOrder: 1 }
    useYoutubeStore.setState({
      library: { tags: [child, parent], videos, channels: [], playlists: [], truncated: false },
      libraryStatus: 'ready',
      libraryError: null,
    })
    rendered = renderElement(list(address({ view: { kind: 'library', filter: 'all' } })))
    await settle()
    act(() => { buttonByText(rendered!.container, t('youtube.batch.select_action')).click() })
    for (const checkbox of rendered.container.querySelectorAll('[role="checkbox"]')) {
      act(() => { checkbox.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    }
    await openTagMenu(rendered.container)
    const items = menuItems(rendered!.container)
    expect(items.map((item) => item.textContent)).toEqual(['Parent Tag', 'Child Tag', t('youtube.batch.clear_tags')])
    expect(items[0]?.style.paddingLeft).not.toBe('20px')
    expect(items[1]?.style.paddingLeft).toBe('20px')
  })
})
