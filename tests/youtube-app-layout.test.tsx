// @vitest-environment jsdom
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { renderElement } from '../src/client/lib/test-render'
import { fetchLibrary } from '../src/client/features/youtube/api'
import { useYouTubeAddress } from '../src/client/features/youtube/address'
import { useYoutubeStore } from '../src/client/features/youtube/store'
import { YoutubeApp } from '../src/client/features/youtube/YoutubeApp'
import type { YouTubeAddress, YouTubeVideo } from '../src/shared/youtube/model'

const viewport = vi.hoisted(() => ({ breakpoint: 'mobile' as 'mobile' | 'tablet' | 'desktop' }))

vi.mock('../src/client/features/youtube/api', () => ({
  fetchVideo: vi.fn(),
  fetchLibrary: vi.fn(),
}))
vi.mock('../src/client/features/youtube/address', () => ({ useYouTubeAddress: vi.fn() }))
vi.mock('../src/client/lib/runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/lib/runtime')>(),
  IS_DEMO_MODE: false,
}))
vi.mock('../src/client/lib/hooks', () => ({ useBreakpoint: () => viewport.breakpoint }))
vi.mock('../src/client/features/youtube/sidebar/YoutubeSidebar', () => ({ YoutubeSidebar: () => <div data-sidebar /> }))
vi.mock('../src/client/features/youtube/discover/DiscoverToolbar', () => ({ DiscoverToolbar: () => <div data-discover-toolbar /> }))
vi.mock('../src/client/features/youtube/discover/RangeChips', () => ({ RangeChips: () => <div data-range-chips /> }))
vi.mock('../src/client/features/youtube/discover/VideoList', () => ({ VideoList: () => <div data-video-list /> }))
vi.mock('../src/client/features/youtube/discover/SubscriptionFeed', () => ({ SubscriptionFeed: () => <div data-subscription-feed /> }))
vi.mock('../src/client/features/youtube/detail/VideoDetail', () => ({
  VideoDetail: ({ video, onBack }: { video: YouTubeVideo | null; onBack?: () => void }) => (
    <div data-video-detail={video?.id ?? ''} data-has-back={onBack ? 'true' : 'false'} />
  ),
}))
vi.mock('../src/client/features/youtube/quota/QuotaDialog', () => ({ QuotaDialog: () => null }))
vi.mock('../src/client/features/youtube/settings/YouTubeSettingsModal', () => ({ YouTubeSettingsModal: () => null }))
vi.mock('../src/client/features/shell/Resizer', () => ({ Resizer: () => null }))
vi.mock('../src/client/components/split-pane', () => ({
  SplitPane: ({ first, second }: { first: React.ReactNode; second: React.ReactNode }) => <>{first}{second}</>,
}))

const VIDEO: YouTubeVideo = {
  id: 'vid00000001', title: 'Saved clip', description: '', publishedAt: '', channelId: '', channelTitle: '',
  thumbnailUrl: '', thumbnailHighUrl: '', duration: '', viewCount: 0, likeCount: 0, commentCount: 0,
  tags: [], categoryId: '', isLive: false,
}
const EMPTY_LIBRARY = { tags: [], videos: [], channels: [], playlists: [], truncated: false }
const LIBRARY_WITH_VIDEO = {
  ...EMPTY_LIBRARY,
  videos: [{
    id: VIDEO.id, title: VIDEO.title, thumbnailUrl: '', channelId: '', channelTitle: '', data: VIDEO,
    tagIds: [], pinned: false, favorited: false, notes: '', createdAt: 1, updatedAt: 1,
  }],
}

function address(overrides: Partial<YouTubeAddress> = {}): YouTubeAddress {
  return { view: { kind: 'explore' }, q: '', sort: 'viewCount', range: 'week', videoId: null, ...overrides }
}

beforeAll(async () => { await initI18n() })
beforeEach(() => {
  vi.clearAllMocks()
  viewport.breakpoint = 'mobile'
  vi.mocked(fetchLibrary).mockResolvedValue(LIBRARY_WITH_VIDEO)
  vi.mocked(useYouTubeAddress).mockReturnValue(address())
  useYoutubeStore.setState({ library: LIBRARY_WITH_VIDEO, libraryStatus: 'ready', libraryError: null })
})
afterEach(() => { document.body.innerHTML = '' })

describe('YouTube app shell chrome visibility', () => {
  it('hides list-level controls on a phone when a video is open', async () => {
    vi.mocked(useYouTubeAddress).mockReturnValue(address({ videoId: VIDEO.id }))
    const view = renderElement(<YoutubeApp />)
    await vi.waitFor(() => expect(view.container.querySelector('[data-video-detail="vid00000001"]')).not.toBeNull())
    expect(view.container.querySelector('[data-discover-toolbar]')).toBeNull()
    expect(view.container.querySelector('[data-range-chips]')).toBeNull()
    expect(view.container.querySelector('[data-video-list]')).toBeNull()
    expect(view.container.querySelector('[data-video-detail="vid00000001"]')?.getAttribute('data-has-back')).toBe('true')
    view.unmount()
  })

  it('keeps the toolbar and list chrome on a phone while browsing the list', async () => {
    vi.mocked(useYouTubeAddress).mockReturnValue(address())
    const view = renderElement(<YoutubeApp />)
    await vi.waitFor(() => expect(view.container.querySelector('[data-video-list]')).not.toBeNull())
    expect(view.container.querySelector('[data-discover-toolbar]')).not.toBeNull()
    expect(view.container.querySelector('[data-range-chips]')).not.toBeNull()
    expect(view.container.querySelector('[data-video-detail]')).toBeNull()
    view.unmount()
  })

  it('hides list chrome on a phone while viewing the subscription feed detail', async () => {
    vi.mocked(useYouTubeAddress).mockReturnValue(address({ view: { kind: 'feed' }, videoId: VIDEO.id }))
    const view = renderElement(<YoutubeApp />)
    await vi.waitFor(() => expect(view.container.querySelector('[data-video-detail="vid00000001"]')).not.toBeNull())
    expect(view.container.querySelector('[data-discover-toolbar]')).toBeNull()
    expect(view.container.querySelector('[data-subscription-feed]')).toBeNull()
    view.unmount()
  })

  it('keeps list chrome beside the detail pane on desktop split view', async () => {
    viewport.breakpoint = 'desktop'
    vi.mocked(useYouTubeAddress).mockReturnValue(address({ videoId: VIDEO.id }))
    const view = renderElement(<YoutubeApp />)
    await vi.waitFor(() => expect(view.container.querySelector('[data-video-detail="vid00000001"]')).not.toBeNull())
    expect(view.container.querySelector('[data-discover-toolbar]')).not.toBeNull()
    expect(view.container.querySelector('[data-video-list]')).not.toBeNull()
    expect(view.container.querySelector('[data-video-detail="vid00000001"]')?.getAttribute('data-has-back')).toBe('false')
    view.unmount()
  })
})