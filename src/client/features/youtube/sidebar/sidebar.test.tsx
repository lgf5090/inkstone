import { beforeEach, beforeAll, describe, expect, it, vi } from 'vitest'
import type {
  SavedYouTubeChannel,
  SavedYouTubePlaylist,
  SavedYouTubeVideo,
  YouTubeLibrary,
  YouTubeTag,
  YouTubeVideo,
} from '@shared/youtube/model'
import { act } from 'react'
import { initI18n, t } from '../../../lib/i18n'
import { treeIndent } from '../../../lib/tree/indent'
import { installTestGlobals, renderElement } from '../../../lib/test-render'
import { useYoutubeStore } from '../store'
import { YoutubeSidebar } from './YoutubeSidebar'
import { libraryTagMenuItems } from './LibraryTagSubmenu'

function video(id: string): YouTubeVideo {
  return {
    id,
    title: `Video ${id}`,
    description: '',
    publishedAt: '2026-05-01T00:00:00.000Z',
    channelId: 'channel',
    channelTitle: 'Channel',
    thumbnailUrl: '',
    thumbnailHighUrl: '',
    duration: '',
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    tags: [],
    categoryId: '',
    isLive: false,
  }
}

function saved(id: string, overrides: Partial<SavedYouTubeVideo> = {}): SavedYouTubeVideo {
  return {
    id,
    title: `Video ${id}`,
    thumbnailUrl: '',
    channelId: 'channel',
    channelTitle: 'Channel',
    data: video(id),
    tagIds: [],
    pinned: false,
    favorited: false,
    notes: '',
    createdAt: 1,
    updatedAt: 1,
    ...overrides,
  }
}

const tags: YouTubeTag[] = [
  { id: 'root', name: 'Root', color: '#64748b', parentId: null, sortOrder: 0, pinned: false, createdAt: 1 },
  { id: 'child', name: 'Child', color: '#64748b', parentId: 'root', sortOrder: 0, pinned: false, createdAt: 2 },
  { id: 'other', name: 'Other', color: '#64748b', parentId: null, sortOrder: 1, pinned: false, createdAt: 3 },
]

const savedChannel: SavedYouTubeChannel = {
  id: 'channel',
  data: {
    id: 'channel',
    title: 'Saved channel',
    description: '',
    customUrl: null,
    thumbnailUrl: '',
    subscriberCount: 0,
    videoCount: 1,
    uploadsPlaylistId: 'uploads',
    publishedAt: '',
  },
  tagIds: [],
  pinned: false,
  sortOrder: 0,
  notes: '',
  createdAt: 1,
  updatedAt: 1,
}

const savedPlaylist: SavedYouTubePlaylist = {
  id: 'playlist',
  data: {
    id: 'playlist',
    title: 'Saved playlist',
    description: '',
    channelId: 'channel',
    channelTitle: 'Channel',
    thumbnailUrl: '',
    itemCount: 1,
    publishedAt: '',
  },
  tagIds: [],
  pinned: false,
  favorited: false,
  sortOrder: 0,
  notes: '',
  createdAt: 1,
  updatedAt: 1,
}

const library: YouTubeLibrary = {
  tags,
  videos: [
    saved('one', { pinned: true, tagIds: ['root'] }),
    saved('two', { favorited: true, tagIds: ['root', 'child'] }),
    saved('three', { tagIds: ['child'] }),
  ],
  channels: [savedChannel],
  playlists: [savedPlaylist],
  truncated: false,
}

const originalAddTag = useYoutubeStore.getState().addTag

beforeAll(async () => {
  installTestGlobals()
  await initI18n()
})

beforeEach(() => {
  useYoutubeStore.setState({
    library,
    libraryStatus: 'ready',
    libraryError: null,
    expandedSections: ['channels', 'playlists'],
    expandedTags: ['root'],
    addTag: originalAddTag,
  })
})

describe('YoutubeSidebar', () => {
  it('shows library counts, hides zero counts and marks the active view', () => {
    const rendered = renderElement(
      <YoutubeSidebar activeView={{ kind: 'explore' }} sort="viewCount" range="week" />,
    )
    const all = rendered.container.querySelector('a[href="/youtube/all"]')
    const pinned = rendered.container.querySelector('a[href="/youtube/pinned"]')
    const favorites = rendered.container.querySelector('a[href="/youtube/favorites"]')
    const otherTag = rendered.container.querySelector('a[href="/youtube/tags/other"]')

    expect(all?.textContent).toContain('3')
    expect(pinned?.textContent).toContain('1')
    expect(favorites?.textContent).toContain('1')
    expect(otherTag?.textContent).not.toContain('0')
    expect(rendered.container.querySelector('a[href="/youtube"][aria-current="page"]')).not.toBeNull()

    rendered.unmount()
  })

  it('counts favorite playlists with favorite videos', () => {
    useYoutubeStore.setState({ library: { ...library, playlists: [{ ...savedPlaylist, favorited: true }] } })
    const rendered = renderElement(
      <YoutubeSidebar activeView={{ kind: 'explore' }} sort="viewCount" range="week" />,
    )
    expect(rendered.container.querySelector('a[href="/youtube/favorites"]')?.textContent).toContain('2')
    rendered.unmount()
  })

  it('builds channel and playlist tag choices from their assigned ids', () => {
    const onToggle = vi.fn()
    const items = libraryTagMenuItems(tags, ['child'], onToggle)
    expect(items.find((item) => item.id === 'child')?.checked).toBe(true)
    expect(items.find((item) => item.id === 'root')?.checked).toBe(false)
    items.find((item) => item.id === 'root')?.onSelect?.()
    expect(onToggle).toHaveBeenCalledWith('root')
  })

  it('keeps channel and playlist more actions visible for keyboard focus', () => {
    const rendered = renderElement(
      <YoutubeSidebar activeView={{ kind: 'explore' }} sort="viewCount" range="week" />,
    )
    for (const href of ['/youtube/channels/channel', '/youtube/playlists/playlist']) {
      const link = rendered.container.querySelector(`a[href="${href}"]`)
      const button = link?.parentElement?.querySelector<HTMLButtonElement>(`button[aria-label="${t('common.more_actions')}"]`)
      expect(button).not.toBeNull()
      expect(button?.classList.contains('md:focus-visible:opacity-100')).toBe(true)
    }
    rendered.unmount()
  })

  it('loads saved channel and playlist images through same-origin proxies', () => {
    const channelThumbnail = 'https://yt3.googleusercontent.com/channel.jpg'
    const playlistThumbnail = 'https://i.ytimg.com/playlist.jpg'
    useYoutubeStore.setState({
      library: {
        ...library,
        channels: [{
          ...savedChannel,
          data: { ...savedChannel.data, thumbnailUrl: channelThumbnail },
        }],
        playlists: [{
          ...savedPlaylist,
          data: { ...savedPlaylist.data, thumbnailUrl: playlistThumbnail },
        }],
      },
    })
    const rendered = renderElement(
      <YoutubeSidebar activeView={{ kind: 'explore' }} sort="viewCount" range="week" />,
    )
    const channelImage = rendered.container.querySelector('a[href="/youtube/channels/channel"] img')
    const playlistImage = rendered.container.querySelector('a[href="/youtube/playlists/playlist"] img')

    expect(channelImage?.getAttribute('src')).toBe('/api/youtube/media/channel/channel')
    expect(playlistImage?.getAttribute('src')).toBe(
      `/api/cloudflare/store/image?url=${encodeURIComponent(playlistThumbnail)}`,
    )

    rendered.unmount()
  })

  it('renders the tag forest in tree order with one indent step per depth', () => {
    const rendered = renderElement(
      <YoutubeSidebar activeView={{ kind: 'tag', tagId: 'child' }} sort="viewCount" range="week" />,
    )
    const links = Array.from(rendered.container.querySelectorAll('a[href^="/youtube/tags/"]'))
    expect(links.map((link) => link.getAttribute('href'))).toEqual([
      '/youtube/tags/root',
      '/youtube/tags/child',
      '/youtube/tags/other',
    ])
    expect(rendered.container.querySelector('a[href="/youtube/tags/child"]')?.getAttribute('aria-current')).toBe('page')

    const rootRow = rendered.container.querySelector('[data-tag-depth="0"]') as HTMLElement | null
    const childRow = rendered.container.querySelector('[data-tag-depth="1"]') as HTMLElement | null
    expect(rootRow?.style.paddingLeft).toBe(`${treeIndent(0)}px`)
    expect(childRow?.style.paddingLeft).toBe(`${treeIndent(1)}px`)

    rendered.unmount()
  })

  it('moves keyboard focus through the tag tree with the shared tree contract', async () => {
    const rendered = renderElement(
      <YoutubeSidebar activeView={{ kind: 'explore' }} sort="viewCount" range="week" />,
    )
    const rows = Array.from(rendered.container.querySelectorAll<HTMLElement>('[data-tree-row]'))
    expect(rows).toHaveLength(3)
    expect(rows[0]?.tabIndex).toBe(0)
    expect(rendered.container.querySelector('[data-tree-toggle]')?.getAttribute('aria-label')).toContain('Root')
    act(() => { rows[0]?.focus() })
    act(() => { rows[0]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })) })
    expect(document.activeElement).toBe(rows[1])
    act(() => { rows[1]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })) })
    expect(document.activeElement).toBe(rows[2])
    act(() => { rows[2]?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true })) })
    expect(document.activeElement).toBe(rows[0])
    rendered.unmount()
  })

  it('focuses a newly created tag row after the draft commits', async () => {
    const created: YouTubeTag = { id: 'created', name: 'Created', color: '#64748b', parentId: null, sortOrder: 3, pinned: false, createdAt: 4 }
    const addTag = vi.fn(async () => {
      useYoutubeStore.setState((state) => ({ library: { ...state.library, tags: [...state.library.tags, created] } }))
      return created
    })
    useYoutubeStore.setState({ addTag })
    const rendered = renderElement(
      <YoutubeSidebar activeView={{ kind: 'explore' }} sort="viewCount" range="week" />,
    )
    act(() => {
      rendered.container.querySelector<HTMLButtonElement>(`button[aria-label="${t('youtube.sidebar.new_tag')}"]`)!.click()
    })
    const input = rendered.container.querySelector<HTMLInputElement>(`input[aria-label="${t('tags.rename')}"]`)!
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Created')
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await vi.waitFor(() => expect(document.activeElement).toBe(rendered.container.querySelector('[data-tree-row][data-tag-id="created"]')))
    rendered.unmount()
  })

  it('collapses to icon-only links with accessible names', () => {
    const rendered = renderElement(
      <YoutubeSidebar collapsed activeView={{ kind: 'library', filter: 'all' }} sort="viewCount" range="week" />,
    )
    const aside = rendered.container.querySelector('[data-collapsed]')
    const all = rendered.container.querySelector('a[href="/youtube/all"]')

    expect(aside?.getAttribute('data-collapsed')).toBe('true')
    expect(all?.getAttribute('aria-label')).toBe(t('youtube.sidebar.all'))
    expect(all?.textContent?.trim()).toBe('')
    expect(all?.getAttribute('aria-current')).toBe('page')

    rendered.unmount()
  })

  it('puts the expand button in the collapsed header and calls it', () => {
    const onCollapse = vi.fn()
    const rendered = renderElement(
      <YoutubeSidebar collapsed activeView={{ kind: 'explore' }} sort="viewCount" range="week" onCollapse={onCollapse} />,
    )
    const button = rendered.container.querySelector<HTMLButtonElement>(`button[aria-label="${t('youtube.sidebar.expand')}"]`)
    expect(button).not.toBeNull()
    expect(button!.closest('[data-collapsed]')?.getAttribute('data-collapsed')).toBe('true')
    act(() => { button!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(onCollapse).toHaveBeenCalledTimes(1)
    rendered.unmount()
  })

  it('filters the tag forest without losing the indent', async () => {
    const rendered = renderElement(
      <YoutubeSidebar activeView={{ kind: 'explore' }} sort="viewCount" range="week" />,
    )
    const input = rendered.container.querySelector<HTMLInputElement>(`input[placeholder="${t('tags.filter_placeholder')}"]`)
    expect(input).not.toBeNull()
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'Chi')
      input!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const links = Array.from(rendered.container.querySelectorAll('a[href^="/youtube/tags/"]'))
    expect(links.map((link) => link.getAttribute('href'))).toEqual(['/youtube/tags/child'])
    expect((rendered.container.querySelector('[data-tag-depth="1"]') as HTMLElement | null)?.style.paddingLeft)
      .toBe(`${treeIndent(1)}px`)
    rendered.unmount()
  })

  it('says so when the tag filter matches nothing and lets the reader clear it', async () => {
    const rendered = renderElement(
      <YoutubeSidebar activeView={{ kind: 'explore' }} sort="viewCount" range="week" />,
    )
    const input = rendered.container.querySelector<HTMLInputElement>(`input[placeholder="${t('tags.filter_placeholder')}"]`)
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
      setter.call(input, 'zzz-no-tag')
      input!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    expect(rendered.container.querySelectorAll('[data-tag-id]')).toHaveLength(0)
    expect(rendered.container.textContent).toContain(t('tags.no_match'))
    const clear = Array.from(rendered.container.querySelectorAll('button')).find((button) => button.textContent === t('common.clear'))
    expect(clear).toBeTruthy()
    await act(async () => { clear!.dispatchEvent(new MouseEvent('click', { bubbles: true })) })
    expect(rendered.container.textContent).not.toContain(t('tags.no_match'))
    rendered.unmount()
  })

  it('draws pinned tags before their unpinned siblings', () => {
    useYoutubeStore.setState({
      library: {
        ...library,
        tags: [
          { ...tags[0]!, pinned: false },
          { ...tags[1]!, pinned: false },
          { ...tags[2]!, pinned: true },
        ],
      },
    })
    const rendered = renderElement(
      <YoutubeSidebar activeView={{ kind: 'explore' }} sort="viewCount" range="week" />,
    )
    const ids = Array.from(rendered.container.querySelectorAll('[data-tag-depth]')).map((row) => row.closest('[data-tag-id]')?.getAttribute('data-tag-id'))
    expect(ids[0]).toBe('other')
    rendered.unmount()
  })
})
