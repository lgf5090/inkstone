// @vitest-environment jsdom
import { act } from 'react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedYouTubeChannel, SavedYouTubePlaylist, SavedYouTubeVideo } from '@shared/youtube/model'
import { initI18n, t } from '../../lib/i18n'
import { renderElement, type RenderedElement } from '../../lib/test-render'
import { useYoutubeStore } from './store'
import { LibraryMetadataRefreshButton } from './LibraryMetadataRefreshButton'

const overlay = vi.hoisted(() => ({ confirm: vi.fn() }))
vi.mock('../../components/overlay', () => ({ confirm: overlay.confirm }))

const savedVideo: SavedYouTubeVideo = {
  id: 'vid00000001', title: 'Video', thumbnailUrl: '', channelId: '', channelTitle: '',
  data: {
    id: 'vid00000001', title: 'Video', description: '', publishedAt: '', channelId: '', channelTitle: '',
    thumbnailUrl: '', thumbnailHighUrl: '', duration: '', viewCount: 0, likeCount: 0, commentCount: 0,
    tags: [], categoryId: '', isLive: false,
  },
  tagIds: [], pinned: false, favorited: false, notes: '', createdAt: 1, updatedAt: 1,
}
const savedChannel: SavedYouTubeChannel = {
  id: 'UC123', data: {
    id: 'UC123', title: 'Channel', description: '', customUrl: null, thumbnailUrl: '', subscriberCount: 0,
    videoCount: 0, uploadsPlaylistId: 'UU123', publishedAt: '',
  },
  tagIds: [], pinned: false, sortOrder: 0, notes: '', createdAt: 1, updatedAt: 1,
}
const savedPlaylist: SavedYouTubePlaylist = {
  id: 'PL123', data: { id: 'PL123', title: 'Playlist', description: '', channelId: '', channelTitle: '', thumbnailUrl: '', itemCount: 0, publishedAt: '' },
  tagIds: [], pinned: false, favorited: false, sortOrder: 0, notes: '', createdAt: 1, updatedAt: 1,
}

let rendered: RenderedElement | null = null
const originalRefreshAll = useYoutubeStore.getState().refreshAllMetadata

function renderButton() {
  rendered = renderElement(<LibraryMetadataRefreshButton />)
}

function button(): HTMLButtonElement {
  const found = rendered?.container.querySelector<HTMLButtonElement>('button')
  expect(found).not.toBeNull()
  return found!
}

beforeAll(async () => { await initI18n() })
beforeEach(() => {
  vi.clearAllMocks()
  useYoutubeStore.setState({
    library: { tags: [], videos: [savedVideo], channels: [savedChannel], playlists: [savedPlaylist], truncated: false },
    metadataRefresh: { status: 'idle', total: 0, completed: 0, succeeded: 0, failed: 0, failures: [], error: null },
    refreshAllMetadata: originalRefreshAll,
  })
})
afterEach(() => {
  act(() => { rendered?.unmount() })
  rendered = null
  document.body.innerHTML = ''
})

describe('LibraryMetadataRefreshButton', () => {
  it('shows the item count and refuses to start when the confirmation is declined', async () => {
    const refreshAll = vi.fn()
    useYoutubeStore.setState({ refreshAllMetadata: refreshAll })
    overlay.confirm.mockResolvedValue(false)
    renderButton()
    expect(button().textContent).toBe(t('youtube.metadata.refresh_library_count', { count: 3 }))

    await act(async () => { button().click(); await Promise.resolve() })
    expect(overlay.confirm).toHaveBeenCalledWith(expect.objectContaining({
      title: t('youtube.metadata.refresh_library_title'),
      description: t('youtube.metadata.refresh_library_desc', { videos: 1, channels: 1, playlists: 1, units: 3 }),
    }))
    expect(refreshAll).not.toHaveBeenCalled()
  })

  it('runs the whole-library refresh after confirmation', async () => {
    const refreshAll = vi.fn(async () => {
      useYoutubeStore.setState({
        metadataRefresh: { status: 'success', total: 3, completed: 3, succeeded: 3, failed: 0, failures: [], error: null },
      })
      return { total: 3, succeeded: 3, failed: 0, failures: [] }
    })
    useYoutubeStore.setState({ refreshAllMetadata: refreshAll })
    overlay.confirm.mockResolvedValue(true)
    renderButton()

    await act(async () => { button().click(); await new Promise((resolve) => setTimeout(resolve, 0)) })
    expect(refreshAll).toHaveBeenCalledTimes(1)
    expect(rendered?.container.textContent).toContain(t('youtube.metadata.success', { succeeded: 3, total: 3 }))
  })

  it('stays disabled for an empty library', () => {
    useYoutubeStore.setState({
      library: { tags: [], videos: [], channels: [], playlists: [], truncated: false },
    })
    renderButton()
    expect(button().disabled).toBe(true)
    expect(button().textContent).toBe(t('youtube.metadata.refresh_library_count', { count: 0 }))
  })
})