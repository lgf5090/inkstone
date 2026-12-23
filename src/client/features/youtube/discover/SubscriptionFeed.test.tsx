// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { YouTubeFeedResponse } from '@shared/youtube/feed'
import { initI18n, t } from '../../../lib/i18n'
import { renderElement, type RenderedElement } from '../../../lib/test-render'
import { useYoutubeStore } from '../store'
import { fetchSubscriptionFeed } from '../api'
import { SubscriptionFeed } from './SubscriptionFeed'

vi.mock('../api', () => ({ fetchSubscriptionFeed: vi.fn() }))
vi.mock('./VideoRow', () => ({
  VideoRow: ({ video, readOnly }: { video: { id: string; title: string }; readOnly?: boolean }) => <li data-feed-video={video.id} data-read-only={readOnly}>{video.title}</li>,
}))

const CHANNEL_A = `UC${'a'.repeat(22)}`
const CHANNEL_B = `UC${'b'.repeat(22)}`

let rendered: RenderedElement | null = null

beforeAll(async () => { await initI18n() })
beforeEach(() => {
  vi.clearAllMocks()
  useYoutubeStore.setState({
    library: { tags: [], videos: [], channels: [], playlists: [], truncated: false },
    libraryStatus: 'ready',
    libraryError: null,
  })
})
afterEach(() => {
  act(() => { rendered?.unmount() })
  rendered = null
})

function feed(): YouTubeFeedResponse {
  return {
    truncated: false,
    channels: [
      {
        channelId: CHANNEL_A,
        title: 'Studio A',
        cached: false,
        error: null,
        skipped: 0,
        items: [{
          id: 'aaaaaaaaaaa', title: 'Older upload', description: '', publishedAt: '2026-11-20T00:00:00Z',
          channelId: CHANNEL_A, channelTitle: 'Studio A', thumbnailUrl: '', thumbnailHighUrl: '',
        }],
      },
      {
        channelId: CHANNEL_B,
        title: 'Studio B',
        cached: false,
        error: null,
        skipped: 0,
        items: [{
          id: 'bbbbbbbbbbb', title: 'Newer upload', description: '', publishedAt: '2026-11-21T00:00:00Z',
          channelId: CHANNEL_B, channelTitle: 'Studio B', thumbnailUrl: '', thumbnailHighUrl: '',
        }],
      },
    ],
  }
}

function renderFeed(query = '') {
  const onSummary = vi.fn()
  rendered = renderElement(<SubscriptionFeed query={query} refreshKey={0} selectedId={null} onSelect={() => {}} onSummary={onSummary} onBusyChange={() => {}} />)
  return onSummary
}

describe('SubscriptionFeed', () => {
  it('merges channel uploads newest first without using the Data API', async () => {
    vi.mocked(fetchSubscriptionFeed).mockResolvedValue(feed())
    const onSummary = renderFeed()
    await vi.waitFor(() => expect(rendered?.container.querySelectorAll('[data-feed-video]')).toHaveLength(2))
    expect([...rendered!.container.querySelectorAll('[data-feed-video]')].map((node) => node.getAttribute('data-feed-video'))).toEqual(['bbbbbbbbbbb', 'aaaaaaaaaaa'])
    expect(rendered!.container.querySelector('[data-feed-video]')?.getAttribute('data-read-only')).toBe('true')
    expect(onSummary).toHaveBeenLastCalledWith(2, 2)
  })

  it('filters rows by the query and reports the filtered count', async () => {
    vi.mocked(fetchSubscriptionFeed).mockResolvedValue(feed())
    const onSummary = renderFeed('newer')
    await vi.waitFor(() => expect(onSummary).toHaveBeenLastCalledWith(1, 2))
    expect([...rendered!.container.querySelectorAll('[data-feed-video]')].map((node) => node.getAttribute('data-feed-video'))).toEqual(['bbbbbbbbbbb'])
  })

  it('matches channel titles as well as video titles', async () => {
    vi.mocked(fetchSubscriptionFeed).mockResolvedValue(feed())
    const onSummary = renderFeed('studio a')
    await vi.waitFor(() => expect(onSummary).toHaveBeenLastCalledWith(1, 2))
    expect(rendered!.container.querySelector('[data-feed-video="aaaaaaaaaaa"]')).not.toBeNull()
    expect(rendered!.container.querySelector('[data-feed-video="bbbbbbbbbbb"]')).toBeNull()
  })

  it('shows the empty-search state when nothing matches the filter', async () => {
    vi.mocked(fetchSubscriptionFeed).mockResolvedValue(feed())
    const onSummary = renderFeed('no-such-video')
    await vi.waitFor(() => expect(onSummary).toHaveBeenLastCalledWith(0, 2))
    expect(rendered!.container.textContent).toContain(t('youtube.empty.search'))
  })

  it('keeps successful channels visible when another channel fails', async () => {
    const value = feed()
    value.channels[1]!.error = { code: 'http', message: 'Unavailable', status: 502 }
    value.channels[1]!.items = []
    vi.mocked(fetchSubscriptionFeed).mockResolvedValue(value)
    renderFeed()
    await vi.waitFor(() => expect(rendered?.container.textContent).toContain('Unavailable'))
    expect(rendered?.container.querySelector('[data-feed-video="aaaaaaaaaaa"]')).not.toBeNull()
    expect(rendered?.container.textContent).toContain(t('youtube.feed.channel_error', { channel: 'Studio B', message: 'Unavailable' }))
  })
})
