// @vitest-environment jsdom
/**
 * The detail panel as a reader meets it: the desktop empty state, the privacy-enhanced embed, and
 * the phone's way back. The comment request is mocked so the case never leaves the process.
 */
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedYouTubeVideo, YouTubeVideo } from '@shared/youtube/model'
import { formatCount } from '@shared/youtube/model'
import { initI18n, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { useUi } from '../../../store/ui'
import { useYoutubeStore } from '../store'
import { VideoDetail } from './VideoDetail'
import { hasNoteDraft, noteDraftKey, readNoteDraft, writeNoteDraft } from './notes-draft'

const api = vi.hoisted(() => ({
  createTag: vi.fn(),
  deleteChannel: vi.fn(),
  deletePlaylist: vi.fn(),
  deleteTag: vi.fn(),
  deleteVideo: vi.fn(),
  fetchComments: vi.fn(),
  fetchLibrary: vi.fn(),
  fetchVideo: vi.fn(),
  putChannel: vi.fn(),
  putPlaylist: vi.fn(),
  putVideo: vi.fn(),
  reorderChannels: vi.fn(),
  reorderPlaylists: vi.fn(),
  reorderTags: vi.fn(),
  updateTag: vi.fn(),
}))

vi.mock('../api', () => api)

function video(overrides: Partial<YouTubeVideo> = {}): YouTubeVideo {
  return {
    id: 'abc123',
    title: 'A video about tunnels',
    description: 'First line\nSecond line',
    publishedAt: '2026-10-01T10:00:00.000Z',
    channelId: 'UCabc123',
    channelTitle: 'Tunnel Weekly',
    thumbnailUrl: '',
    thumbnailHighUrl: '',
    duration: 'PT4M5S',
    viewCount: 12_345,
    likeCount: 678,
    commentCount: 90,
    tags: ['tunnel', 'engineering'],
    categoryId: '28',
    isLive: false,
    ...overrides,
  }
}

function savedVideo(subject: YouTubeVideo, notes: string): SavedYouTubeVideo {
  return {
    id: subject.id,
    title: subject.title,
    thumbnailUrl: subject.thumbnailUrl,
    channelId: subject.channelId,
    channelTitle: subject.channelTitle,
    data: subject,
    tagIds: [],
    pinned: false,
    favorited: false,
    notes,
    createdAt: 1,
    updatedAt: 1,
  }
}

function notesInput(): HTMLTextAreaElement {
  const input = view?.container.querySelector<HTMLTextAreaElement>('textarea')
  expect(input).not.toBeNull()
  return input!
}

function changeNotes(value: string): void {
  const input = notesInput()
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(input, value)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

function saveNotesButton(): HTMLButtonElement {
  const button = Array.from(view?.container.querySelectorAll('button') ?? []).find(
    (entry) => entry.textContent?.trim() === t('youtube.detail.notes_save'),
  )
  expect(button).toBeDefined()
  return button!
}

function metadataButton(batch = false): HTMLButtonElement {
  const pattern = batch
    ? /刷新全部元数据|Refresh all metadata/
    : /刷新元数据|Refresh metadata/
  const button = Array.from(view?.container.querySelectorAll('button') ?? []).find(
    (entry) => pattern.test(entry.textContent?.trim() ?? ''),
  )
  expect(button).toBeDefined()
  return button!
}

let view: RenderedElement | null = null

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
  })
}

beforeEach(async () => {
  await initI18n()
  vi.clearAllMocks()
  api.fetchComments.mockResolvedValue({ items: [], total: 0, nextPageToken: null })
  api.putVideo.mockImplementation((value: SavedYouTubeVideo) => Promise.resolve({ video: value }))
  useYoutubeStore.setState({
    library: { tags: [], videos: [], channels: [], playlists: [], truncated: false },
    libraryStatus: 'ready',
    libraryError: null,
    refreshedVideos: {},
    metadataRefresh: {
      status: 'idle',
      total: 0,
      completed: 0,
      succeeded: 0,
      failed: 0,
      failures: [],
      error: null,
    },
  })
  useUi.setState({ toasts: [] })
  localStorage.clear()
})

afterEach(() => {
  act(() => {
    view?.unmount()
  })
  view = null
  document.body.innerHTML = ''
})

describe('VideoDetail', () => {
  it('centres the empty state when no video is selected', async () => {
    view = renderElement(createElement(VideoDetail, { video: null }))
    await flush()
    expect(view.container.textContent).toContain(t('youtube.detail.empty'))
  })

  it('embeds the video through the privacy-enhanced host', async () => {
    const subject = video()
    view = renderElement(createElement(VideoDetail, { video: subject }))
    await flush()

    const frame = view.container.querySelector('iframe')
    expect(frame).not.toBeNull()
    expect(frame?.getAttribute('src')).toBe(
      'https://www.youtube-nocookie.com/embed/abc123?rel=0',
    )
    expect(frame?.getAttribute('title')).toBe(subject.title)
    expect(frame?.getAttribute('allow')).toContain('encrypted-media')
    expect(frame?.allowFullscreen).toBe(true)
  })

  it('links description URLs and seeks the embed from a timestamp', async () => {
    const subject = video({
      description: 'Read https://example.com/docs. Jump to 1:02 #Shorts',
      liveBroadcastContent: 'upcoming',
    })
    view = renderElement(createElement(VideoDetail, { video: subject, showComments: false }))
    await flush()

    const link = Array.from(view.container.querySelectorAll('a')).find((entry) => entry.textContent === 'https://example.com/docs')
    expect(link?.getAttribute('href')).toBe('https://example.com/docs')
    expect(view.container.textContent).toContain(t('youtube.video.upcoming'))
    expect(view.container.textContent).toContain(t('youtube.video.shorts'))

    const timestamp = Array.from(view.container.querySelectorAll('a')).find((entry) => entry.textContent === '1:02')
    expect(timestamp).toBeDefined()
    act(() => {
      timestamp?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(view.container.querySelector('iframe')?.getAttribute('src')).toBe(
      'https://www.youtube-nocookie.com/embed/abc123?rel=0&start=62',
    )
  })

  it('runs the mobile back button', async () => {
    const onBack = vi.fn()
    view = renderElement(createElement(VideoDetail, { video: video(), onBack }))
    await flush()

    const back = Array.from(view.container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === t('youtube.mobile.back'),
    )
    expect(back).toBeDefined()
    act(() => {
      back?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(onBack).toHaveBeenCalledTimes(1)
  })

  it('refreshes the current metadata without losing saved markers or notes', async () => {
    const subject = video()
    const original = {
      ...savedVideo(subject, 'Keep this note'),
      pinned: true,
      favorited: true,
      tagIds: ['tag1'],
    }
    useYoutubeStore.setState({
      library: { tags: [], videos: [original], channels: [], playlists: [], truncated: false },
    })
    api.fetchVideo.mockResolvedValue({ video: { ...subject, title: 'Fresh title', viewCount: 999 } })
    view = renderElement(createElement(VideoDetail, { video: subject, showComments: false }))
    await flush()

    act(() => {
      metadataButton().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await flush()

    expect(api.fetchVideo).toHaveBeenCalledWith(subject.id, expect.any(AbortSignal))
    expect(view.container.querySelector('h2')?.textContent).toBe('Fresh title')
    expect(notesInput().value).toBe('Keep this note')
    expect(useYoutubeStore.getState().library.videos[0]).toMatchObject({
      pinned: true,
      favorited: true,
      tagIds: ['tag1'],
      notes: 'Keep this note',
      data: expect.objectContaining({ title: 'Fresh title', viewCount: 999 }),
    })
    expect(view.container.textContent).toMatch(/元数据已刷新|Metadata refreshed/)
  })

  it('shows progress and disables refresh while metadata is loading', async () => {
    const subject = video()
    let finish!: (value: { video: YouTubeVideo }) => void
    api.fetchVideo.mockImplementation(() => new Promise((resolve) => {
      finish = resolve
    }))
    view = renderElement(createElement(VideoDetail, { video: subject, showComments: false }))
    await flush()

    act(() => {
      metadataButton().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await flush()

    expect(metadataButton().disabled).toBe(true)
    expect(view.container.textContent).toMatch(/正在刷新元数据|Refreshing metadata/)

    await act(async () => {
      finish({ video: subject })
    })
    await flush()
    expect(metadataButton().disabled).toBe(false)
  })

  it('keeps the current detail and reports a failed metadata refresh', async () => {
    const subject = video()
    api.fetchVideo.mockRejectedValue(new Error('Offline'))
    view = renderElement(createElement(VideoDetail, { video: subject, showComments: false }))
    await flush()

    act(() => {
      metadataButton().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await flush()

    expect(view.container.querySelector('h2')?.textContent).toBe(subject.title)
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain('Offline')
  })

  it('keeps the library-wide refresh out of the video detail panel', async () => {
    const subject = video()
    const secondVideo = video({ id: 'def456', title: 'Second video' })
    useYoutubeStore.setState({
      library: {
        tags: [],
        videos: [savedVideo(subject, ''), savedVideo(secondVideo, '')],
        channels: [],
        playlists: [],
        truncated: false,
      },
    })
    view = renderElement(createElement(VideoDetail, { video: subject, showComments: false }))
    await flush()

    expect(metadataButton()).toBeDefined()
    const refreshButtons = Array.from(view.container.querySelectorAll('button')).filter((button) =>
      /刷新元数据|刷新全库元数据|Refresh metadata|Refresh library metadata/i.test(button.textContent ?? ''),
    )
    expect(refreshButtons).toHaveLength(1)
    expect(view.container.textContent).not.toContain(t('youtube.metadata.refresh_library_count', { count: 2 }))
    expect(api.fetchVideo).not.toHaveBeenCalled()
  })

  it('saves notes through the store and keeps the editor available', async () => {
    const subject = video()
    useYoutubeStore.setState({
      library: {
        tags: [],
        videos: [savedVideo(subject, 'Original note')],
        channels: [],
        playlists: [],
        truncated: false,
      },
    })
    view = renderElement(createElement(VideoDetail, { video: subject, showComments: false }))
    await flush()
    expect(notesInput().value).toBe('Original note')

    changeNotes('First draft')
    act(() => {
      saveNotesButton().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await flush()

    expect(api.putVideo).toHaveBeenCalledWith(expect.objectContaining({
      id: subject.id,
      notes: 'First draft',
    }))
    expect(saveNotesButton().disabled).toBe(true)

    changeNotes('Second draft')
    expect(saveNotesButton().disabled).toBe(false)
    act(() => {
      saveNotesButton().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await flush()
    expect(api.putVideo).toHaveBeenCalledTimes(2)
    expect(api.putVideo).toHaveBeenLastCalledWith(expect.objectContaining({ notes: 'Second draft' }))
  })

  it('keeps a failed notes draft and reports the failure', async () => {
    const subject = video()
    useYoutubeStore.setState({
      library: {
        tags: [],
        videos: [savedVideo(subject, 'Original note')],
        channels: [],
        playlists: [],
        truncated: false,
      },
    })
    api.putVideo.mockRejectedValueOnce(new Error('Offline'))
    view = renderElement(createElement(VideoDetail, { video: subject, showComments: false }))
    await flush()

    changeNotes('Do not lose this draft')
    act(() => {
      saveNotesButton().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await flush()

    expect(notesInput().value).toBe('Do not lose this draft')
    expect(view.container.querySelector('[role="alert"]')?.textContent).toContain(
      t('youtube.detail.notes_save_failed'),
    )
    expect(useUi.getState().toasts.at(-1)).toMatchObject({
      title: t('youtube.detail.notes_save_failed'),
      description: 'Offline',
      tone: 'danger',
    })
    expect(saveNotesButton().disabled).toBe(false)
  })

  it('restores an unsaved local draft and guards leaving until saved', async () => {
    const subject = video()
    useYoutubeStore.setState({
      library: {
        tags: [],
        videos: [savedVideo(subject, 'Original note')],
        channels: [],
        playlists: [],
        truncated: false,
      },
    })
    writeNoteDraft(subject.id, 'Recovered draft', 'Original note')
    view = renderElement(createElement(VideoDetail, { video: subject, showComments: false }))
    await flush()

    expect(notesInput().value).toBe('Recovered draft')
    expect(view.container.textContent).toContain(t('youtube.detail.notes_restored'))
    expect(saveNotesButton().disabled).toBe(false)
    const guarded = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(guarded)
    expect(guarded.defaultPrevented).toBe(true)

    act(() => {
      saveNotesButton().dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    await flush()
    expect(api.putVideo).toHaveBeenCalledWith(expect.objectContaining({ notes: 'Recovered draft' }))
    expect(localStorage.getItem(noteDraftKey(subject.id))).toBeNull()
    expect(saveNotesButton().disabled).toBe(true)
    const clean = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(clean)
    expect(clean.defaultPrevented).toBe(false)
  })

  it('discards an unsaved draft explicitly without changing the saved note', async () => {
    const subject = video()
    useYoutubeStore.setState({
      library: {
        tags: [],
        videos: [savedVideo(subject, 'Original note')],
        channels: [],
        playlists: [],
        truncated: false,
      },
    })
    view = renderElement(createElement(VideoDetail, { video: subject, showComments: false }))
    await flush()

    changeNotes('Temporary thought')
    expect(readNoteDraft(subject.id, 'Original note')).toBe('Temporary thought')
    const discard = Array.from(view.container.querySelectorAll('button')).find(
      (button) => button.textContent?.trim() === t('youtube.detail.notes_discard'),
    )
    expect(discard).toBeDefined()
    act(() => {
      discard?.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    expect(notesInput().value).toBe('Original note')
    expect(hasNoteDraft(subject.id)).toBe(false)
    expect(saveNotesButton().disabled).toBe(true)
    expect(api.putVideo).not.toHaveBeenCalled()
  })

  it('keeps drafts isolated per video when switching videos', async () => {
    const first = video()
    const second = video({ id: 'def456', title: 'Second video' })
    useYoutubeStore.setState({
      library: {
        tags: [],
        videos: [savedVideo(first, 'First saved'), savedVideo(second, 'Second saved')],
        channels: [],
        playlists: [],
        truncated: false,
      },
    })
    view = renderElement(createElement(VideoDetail, { video: first, showComments: false }))
    await flush()
    changeNotes('First unsaved draft')
    view.rerender(createElement(VideoDetail, { video: second, showComments: false }))
    await flush()
    expect(notesInput().value).toBe('Second saved')
    expect(readNoteDraft(first.id, 'First saved')).toBe('First unsaved draft')
    expect(hasNoteDraft(second.id)).toBe(false)
  })

  it('restores notes when the saved library refreshes', async () => {
    const subject = video()
    view = renderElement(createElement(VideoDetail, { video: subject, showComments: false }))
    await flush()
    expect(notesInput().value).toBe('')

    act(() => {
      useYoutubeStore.setState({
        library: {
          tags: [],
          videos: [savedVideo(subject, 'Restored from the server')],
          channels: [],
          playlists: [],
          truncated: false,
        },
      })
    })

    expect(notesInput().value).toBe('Restored from the server')
    expect(saveNotesButton().disabled).toBe(true)
  })

  it('links the channel, the statistics and the original video', async () => {
    const subject = video()
    view = renderElement(createElement(VideoDetail, { video: subject }))
    await flush()

    const channel = view.container.querySelector<HTMLAnchorElement>(
      `a[href="https://www.youtube.com/channel/${subject.channelId}"]`,
    )
    expect(channel?.target).toBe('_blank')
    expect(channel?.rel).toBe('noopener noreferrer')

    expect(view.container.textContent).toContain(formatCount(subject.viewCount))
    expect(view.container.textContent).toContain('4:05')
    expect(view.container.textContent).toContain('#tunnel')

    const open = Array.from(view.container.querySelectorAll('a')).find((link) =>
      link.textContent?.includes(t('youtube.detail.open')),
    )
    expect(open?.getAttribute('href')).toBe(`https://www.youtube.com/watch?v=${subject.id}`)
    expect(open?.getAttribute('rel')).toBe('noopener noreferrer')
  })
})
