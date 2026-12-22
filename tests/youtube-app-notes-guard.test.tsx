// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n, t } from '../src/client/lib/i18n'
import { renderElement } from '../src/client/lib/test-render'
import { fetchLibrary } from '../src/client/features/youtube/api'
import { useYouTubeAddress } from '../src/client/features/youtube/address'
import { useYoutubeStore } from '../src/client/features/youtube/store'
import { YoutubeApp } from '../src/client/features/youtube/YoutubeApp'
import { clearNoteDraft, hasNoteDraft, writeNoteDraft } from '../src/client/features/youtube/detail/notes-draft'
import type { YouTubeAddress, YouTubeVideo } from '../src/shared/youtube/model'

const viewport = vi.hoisted(() => ({ breakpoint: 'desktop' as 'mobile' | 'tablet' | 'desktop' }))
const guard = vi.hoisted(() => ({ confirm: vi.fn() }))
const nav = vi.hoisted(() => ({ navigateToAddress: vi.fn(), replaceAddress: vi.fn() }))

vi.mock('../src/client/features/youtube/api', () => ({
  fetchVideo: vi.fn(),
  fetchLibrary: vi.fn(),
}))
vi.mock('../src/client/features/youtube/address', () => ({ useYouTubeAddress: vi.fn() }))
vi.mock('../src/client/lib/app-history', () => nav)
vi.mock('../src/client/lib/runtime', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/lib/runtime')>(),
  IS_DEMO_MODE: false,
}))
vi.mock('../src/client/lib/hooks', () => ({ useBreakpoint: () => viewport.breakpoint }))
vi.mock('../src/client/components/overlay', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/client/components/overlay')>(),
  confirm: guard.confirm,
}))
vi.mock('../src/client/features/youtube/sidebar/YoutubeSidebar', () => ({ YoutubeSidebar: () => null }))
vi.mock('../src/client/features/youtube/discover/DiscoverToolbar', () => ({ DiscoverToolbar: () => null }))
vi.mock('../src/client/features/youtube/discover/RangeChips', () => ({ RangeChips: () => null }))
vi.mock('../src/client/features/youtube/discover/VideoList', () => ({
  VideoList: ({ onSelect }: { onSelect: (video: YouTubeVideo) => void }) => (
    <button
      type="button"
      data-pick
      onClick={() => onSelect({
        id: 'vid00000002', title: 'Second clip', description: '', publishedAt: '', channelId: '', channelTitle: '',
        thumbnailUrl: '', thumbnailHighUrl: '', duration: '', viewCount: 0, likeCount: 0, commentCount: 0,
        tags: [], categoryId: '', isLive: false,
      })}
    >
      pick
    </button>
  ),
}))
vi.mock('../src/client/features/youtube/discover/SubscriptionFeed', () => ({ SubscriptionFeed: () => null }))
vi.mock('../src/client/features/youtube/detail/VideoDetail', () => ({
  VideoDetail: ({ onBack }: { onBack?: () => void }) => (
    onBack ? <button type="button" data-back onClick={onBack}>back</button> : <div data-detail />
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
const LIBRARY = {
  tags: [],
  videos: [{
    id: VIDEO.id, title: VIDEO.title, thumbnailUrl: '', channelId: '', channelTitle: '', data: VIDEO,
    tagIds: [], pinned: false, favorited: false, notes: '', createdAt: 1, updatedAt: 1,
  }],
  channels: [],
  playlists: [],
  truncated: false,
}

function address(overrides: Partial<YouTubeAddress> = {}): YouTubeAddress {
  return { view: { kind: 'explore' }, q: '', sort: 'viewCount', range: 'week', videoId: VIDEO.id, ...overrides }
}

beforeAll(async () => { await initI18n() })
beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  viewport.breakpoint = 'desktop'
  vi.mocked(fetchLibrary).mockResolvedValue(LIBRARY)
  vi.mocked(useYouTubeAddress).mockReturnValue(address())
  useYoutubeStore.setState({ library: LIBRARY, libraryStatus: 'ready', libraryError: null })
  guard.confirm.mockResolvedValue(false)
})
afterEach(() => {
  clearNoteDraft(VIDEO.id)
  document.body.innerHTML = ''
})

describe('YouTube unsaved note navigation guard', () => {
  it('asks before switching videos and keeps the draft when declined', async () => {
    writeNoteDraft(VIDEO.id, 'Unsaved thought', '')
    const view = renderElement(<YoutubeApp />)
    await vi.waitFor(() => expect(view.container.querySelector('[data-pick]')).not.toBeNull())

    act(() => { (view.container.querySelector('[data-pick]') as HTMLButtonElement).click() })
    await vi.waitFor(() => expect(guard.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: t('youtube.detail.notes_discard_title'),
      description: t('youtube.detail.notes_discard_desc'),
      tone: 'danger',
    })))
    expect(nav.navigateToAddress).not.toHaveBeenCalled()
    expect(hasNoteDraft(VIDEO.id)).toBe(true)
    view.unmount()
  })

  it('clears the discarded draft and navigates after confirmation', async () => {
    writeNoteDraft(VIDEO.id, 'Unsaved thought', '')
    guard.confirm.mockResolvedValue(true)
    const view = renderElement(<YoutubeApp />)
    await vi.waitFor(() => expect(view.container.querySelector('[data-pick]')).not.toBeNull())

    act(() => { (view.container.querySelector('[data-pick]') as HTMLButtonElement).click() })
    await vi.waitFor(() => expect(nav.navigateToAddress).toHaveBeenCalledTimes(1))
    expect(hasNoteDraft(VIDEO.id)).toBe(false)
    view.unmount()
  })

  it('asks before leaving the mobile detail view', async () => {
    viewport.breakpoint = 'mobile'
    writeNoteDraft(VIDEO.id, 'Unsaved thought', '')
    const view = renderElement(<YoutubeApp />)
    await vi.waitFor(() => expect(view.container.querySelector('[data-back]')).not.toBeNull())

    act(() => { (view.container.querySelector('[data-back]') as HTMLButtonElement).click() })
    await vi.waitFor(() => expect(guard.confirm).toHaveBeenCalledTimes(1))
    expect(nav.replaceAddress).not.toHaveBeenCalled()
    expect(hasNoteDraft(VIDEO.id)).toBe(true)

    guard.confirm.mockResolvedValue(true)
    act(() => { (view.container.querySelector('[data-back]') as HTMLButtonElement).click() })
    await vi.waitFor(() => expect(nav.replaceAddress).toHaveBeenCalledTimes(1))
    expect(hasNoteDraft(VIDEO.id)).toBe(false)
    view.unmount()
  })
})