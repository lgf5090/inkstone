// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement } from '../src/client/lib/test-render'
import { fetchLibrary, fetchVideo } from '../src/client/features/youtube/api'
import { useYouTubeAddress } from '../src/client/features/youtube/address'
import { useYoutubeStore } from '../src/client/features/youtube/store'
import { YoutubeApp } from '../src/client/features/youtube/YoutubeApp'
import type { YouTubeAddress, YouTubeVideo } from '../src/shared/youtube/model'

vi.mock('../src/client/features/youtube/api', () => ({
  fetchVideo: vi.fn(),
  fetchLibrary: vi.fn(),
}))
vi.mock('../src/client/features/youtube/address', () => ({ useYouTubeAddress: vi.fn() }))
vi.mock('../src/client/lib/runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/lib/runtime')>(),
  IS_DEMO_MODE: false,
}))
vi.mock('../src/client/lib/hooks', () => ({ useBreakpoint: () => 'desktop' }))
vi.mock('../src/client/features/youtube/sidebar/YoutubeSidebar', () => ({ YoutubeSidebar: () => null }))
vi.mock('../src/client/features/youtube/discover/DiscoverToolbar', () => ({ DiscoverToolbar: () => null }))
vi.mock('../src/client/features/youtube/discover/RangeChips', () => ({ RangeChips: () => null, RANGE_LABELS: {} }))
vi.mock('../src/client/features/youtube/discover/VideoList', () => ({ VideoList: () => null }))
vi.mock('../src/client/features/youtube/detail/VideoDetail', () => ({
  VideoDetail: ({ video }: { video: YouTubeVideo | null }) => <div data-video-id={video?.id ?? ''} />,
}))
vi.mock('../src/client/features/youtube/quota/QuotaDialog', () => ({ QuotaDialog: () => null }))
vi.mock('../src/client/features/youtube/settings/YouTubeSettingsModal', () => ({ YouTubeSettingsModal: () => null }))
vi.mock('../src/client/features/shell/Resizer', () => ({ Resizer: () => null }))
vi.mock('../src/client/components/split-pane', () => ({
  SplitPane: ({ second }: { second: React.ReactNode }) => <>{second}</>,
}))

const VIDEO: YouTubeVideo = {
  id: 'linked', title: 'Linked', description: '', publishedAt: '', channelId: '', channelTitle: '',
  thumbnailUrl: '', thumbnailHighUrl: '', duration: '', viewCount: 0, likeCount: 0, commentCount: 0,
  tags: [], categoryId: '', isLive: false,
}
const EMPTY_LIBRARY = { tags: [], videos: [], channels: [], playlists: [], truncated: false }

function address(videoId: string | null): YouTubeAddress {
  return { view: { kind: 'library', filter: 'all' }, q: '', sort: 'relevance', range: 'all', videoId }
}

async function settle() {
  await act(async () => { await Promise.resolve() })
}

beforeEach(async () => {
  vi.clearAllMocks()
  await initI18n()
  vi.mocked(fetchLibrary).mockResolvedValue(EMPTY_LIBRARY)
  vi.mocked(useYouTubeAddress).mockReturnValue(address('linked'))
  useYoutubeStore.setState({ library: EMPTY_LIBRARY, libraryStatus: 'ready', libraryError: null })
})

afterEach(() => vi.unstubAllGlobals())

describe('YouTube deep links', () => {
  it('shows a request failure and retries it', async () => {
    vi.mocked(fetchVideo).mockRejectedValueOnce(new Error('network down')).mockResolvedValueOnce({ video: VIDEO })
    const view = renderElement(<YoutubeApp />)
    await vi.waitFor(() => expect(view.container.textContent).toContain('network down'))
    const retry = [...view.container.querySelectorAll('button')].find((button) => button.textContent?.includes('Retry'))
    expect(retry).toBeDefined()
    await act(async () => { retry!.click() })
    await vi.waitFor(() => expect(view.container.querySelector('[data-video-id="linked"]')).not.toBeNull())
    expect(fetchVideo).toHaveBeenCalledTimes(2)
    view.unmount()
  })

  it('shows an empty state when the route returns no video', async () => {
    vi.mocked(fetchVideo).mockResolvedValue({ video: null as unknown as YouTubeVideo })
    const view = renderElement(<YoutubeApp />)
    await vi.waitFor(() => expect(view.container.textContent).toContain('Not found on YouTube'))
    view.unmount()
  })

  it('does not refetch when unrelated library videos change', async () => {
    vi.mocked(fetchVideo).mockReturnValue(new Promise(() => {}))
    const view = renderElement(<YoutubeApp />)
    await vi.waitFor(() => expect(fetchVideo).toHaveBeenCalledTimes(1))
    await act(async () => {
      useYoutubeStore.setState({ library: { ...EMPTY_LIBRARY, videos: [{ id: 'other' } as never] } })
    })
    expect(fetchVideo).toHaveBeenCalledTimes(1)
    view.unmount()
  })

  it('aborts the old request and ignores its late response after the link changes', async () => {
    let resolveFirst!: (value: { video: YouTubeVideo }) => void
    let resolveSecond!: (value: { video: YouTubeVideo }) => void
    vi.mocked(fetchVideo)
      .mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve }))
      .mockImplementationOnce(() => new Promise((resolve) => { resolveSecond = resolve }))
    const view = renderElement(<YoutubeApp />)
    await vi.waitFor(() => expect(fetchVideo).toHaveBeenCalledTimes(1))
    const firstSignal = vi.mocked(fetchVideo).mock.calls[0]![1]!
    vi.mocked(useYouTubeAddress).mockReturnValue(address('second'))
    view.rerender(<YoutubeApp />)
    await vi.waitFor(() => expect(fetchVideo).toHaveBeenCalledTimes(2))
    expect(firstSignal.aborted).toBe(true)
    await act(async () => { resolveFirst({ video: VIDEO }) })
    expect(view.container.querySelector('[data-video-id="linked"]')).toBeNull()
    await act(async () => { resolveSecond({ video: { ...VIDEO, id: 'second' } }) })
    expect(view.container.querySelector('[data-video-id="second"]')).not.toBeNull()
    view.unmount()
  })
})
