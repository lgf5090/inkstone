import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedYouTubeChannel, SavedYouTubePlaylist, SavedYouTubeVideo, YouTubeTag, YouTubeVideo } from '@shared/youtube/model'
import * as api from './api'
import { useYoutubeStore } from './store'

vi.mock('./api', () => ({
  createTag: vi.fn(),
  deleteChannel: vi.fn(),
  deletePlaylist: vi.fn(),
  deleteTag: vi.fn(),
  deleteVideo: vi.fn(),
  fetchChannel: vi.fn(),
  fetchLibrary: vi.fn(),
  fetchPlaylist: vi.fn(),
  fetchVideo: vi.fn(),
  putChannel: vi.fn(),
  putPlaylist: vi.fn(),
  putVideo: vi.fn(),
  reorderChannels: vi.fn(),
  reorderPlaylists: vi.fn(),
  reorderTags: vi.fn(),
  updateTag: vi.fn(),
}))

const video: YouTubeVideo = {
  id: 'vid00000001',
  title: 'A video',
  description: '',
  publishedAt: '2026-10-01T00:00:00Z',
  channelId: 'UCaaaaaaaaaaaaaaaaaaaaaa',
  channelTitle: 'A channel',
  thumbnailUrl: 'https://example.com/t.jpg',
  thumbnailHighUrl: 'https://example.com/h.jpg',
  duration: '1:00',
  viewCount: 1,
  likeCount: 1,
  commentCount: 1,
  tags: [],
  categoryId: '',
  isLive: false,
}

function saved(patch: Partial<SavedYouTubeVideo> = {}): SavedYouTubeVideo {
  return {
    id: video.id,
    title: video.title,
    thumbnailUrl: video.thumbnailUrl,
    channelId: video.channelId,
    channelTitle: video.channelTitle,
    data: video,
    tagIds: [],
    pinned: false,
    favorited: false,
    notes: '',
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  }
}

function tag(id: string, parentId: string | null = null): YouTubeTag {
  return { id, name: id, color: '#64748b', parentId, sortOrder: 0, pinned: false, createdAt: 1 }
}

function reset(library: Partial<ReturnType<typeof useYoutubeStore.getState>['library']> = {}): void {
  useYoutubeStore.setState({
    library: { tags: [], videos: [], channels: [], playlists: [], truncated: false, ...library },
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
}

beforeEach(() => {
  vi.clearAllMocks()
  reset()
  vi.mocked(api.putVideo).mockImplementation(async (row) => ({ video: row }))
  vi.mocked(api.deleteVideo).mockResolvedValue(undefined)
  vi.mocked(api.reorderChannels).mockResolvedValue(undefined)
})

describe('saving a video', () => {
  it('creates a row on the first pin and keeps it through a favourite', async () => {
    await useYoutubeStore.getState().saveVideo(video, { pinned: true })
    expect(useYoutubeStore.getState().library.videos).toHaveLength(1)
    expect(useYoutubeStore.getState().library.videos[0]!.pinned).toBe(true)

    await useYoutubeStore.getState().saveVideo(video, { favorited: true })
    const row = useYoutubeStore.getState().library.videos[0]!
    expect(row.pinned).toBe(true)
    expect(row.favorited).toBe(true)
  })

  it('deletes the row when the last marker is removed', async () => {
    await useYoutubeStore.getState().saveVideo(video, { pinned: true })
    await useYoutubeStore.getState().saveVideo(video, { pinned: false })
    expect(api.deleteVideo).toHaveBeenCalledWith(video.id)
    expect(useYoutubeStore.getState().library.videos).toHaveLength(0)
  })

  it('keeps a tagged row after both toggles are off', async () => {
    await useYoutubeStore.getState().saveVideo(video, { pinned: true, tagIds: ['tag1'] })
    await useYoutubeStore.getState().saveVideo(video, { pinned: false })
    expect(api.deleteVideo).not.toHaveBeenCalled()
    expect(useYoutubeStore.getState().library.videos).toHaveLength(1)
  })

  it('rolls back an optimistic write the api refused', async () => {
    const existing = saved({ favorited: true })
    reset({ videos: [existing] })
    vi.mocked(api.putVideo).mockRejectedValueOnce(new Error('offline'))
    await expect(
      useYoutubeStore.getState().saveVideo(video, { pinned: true }),
    ).rejects.toThrow('offline')
    expect(useYoutubeStore.getState().library.videos).toEqual([existing])
  })
})

describe('refreshing video metadata', () => {
  it('updates metadata while preserving every local marker and timestamp', async () => {
    const original = saved({
      pinned: true,
      favorited: true,
      tagIds: ['tag1'],
      notes: 'Keep this note',
      createdAt: 10,
      updatedAt: 20,
    })
    const fresh: YouTubeVideo = {
      ...video,
      title: 'Fresh title',
      thumbnailUrl: 'https://example.com/fresh.jpg',
      channelId: 'UCfresh',
      channelTitle: 'Fresh channel',
      viewCount: 999,
    }
    reset({ videos: [original] })
    vi.mocked(api.fetchVideo).mockResolvedValue({ video: fresh })

    await useYoutubeStore.getState().refreshMetadata([original.id])

    expect(useYoutubeStore.getState().library.videos).toEqual([{
      ...original,
      title: fresh.title,
      thumbnailUrl: fresh.thumbnailUrl,
      channelId: fresh.channelId,
      channelTitle: fresh.channelTitle,
      data: fresh,
    }])
    expect(api.putVideo).toHaveBeenCalledWith(expect.objectContaining({
      pinned: true,
      favorited: true,
      tagIds: ['tag1'],
      notes: 'Keep this note',
      createdAt: 10,
      updatedAt: 20,
    }))
    expect(useYoutubeStore.getState().metadataRefresh).toMatchObject({
      status: 'success',
      total: 1,
      completed: 1,
      succeeded: 1,
      failed: 0,
    })
  })

  it('leaves a saved row untouched when its refresh fails', async () => {
    const original = saved({ pinned: true, notes: 'Local note' })
    reset({ videos: [original] })
    vi.mocked(api.fetchVideo).mockRejectedValue(new Error('offline'))

    await useYoutubeStore.getState().refreshMetadata([original.id])

    expect(useYoutubeStore.getState().library.videos).toEqual([original])
    expect(useYoutubeStore.getState().refreshedVideos).toEqual({})
    expect(useYoutubeStore.getState().metadataRefresh).toMatchObject({
      status: 'error',
      succeeded: 0,
      failed: 1,
      error: 'offline',
    })
  })

  it('keeps successful rows and reports a partial library refresh', async () => {
    const first = saved({ id: 'vid00000001', pinned: true })
    const secondVideo = { ...video, id: 'vid00000002', title: 'Second' }
    const second = saved({ id: secondVideo.id, data: secondVideo, title: secondVideo.title, favorited: true })
    reset({ videos: [first, second] })
    vi.mocked(api.fetchVideo).mockImplementation(async (id) => {
      if (id === second.id) throw new Error('not found')
      return { video: { ...video, title: 'First refreshed' } }
    })

    const result = await useYoutubeStore.getState().refreshMetadata([first.id, second.id])

    expect(result).toMatchObject({ total: 2, succeeded: 1, failed: 1 })
    expect(useYoutubeStore.getState().library.videos[0]).toMatchObject({
      id: first.id,
      title: 'First refreshed',
      pinned: true,
    })
    expect(useYoutubeStore.getState().library.videos[1]).toEqual(second)
    expect(useYoutubeStore.getState().metadataRefresh).toMatchObject({
      status: 'partial',
      completed: 2,
      succeeded: 1,
      failed: 1,
    })
  })

  it('refreshes videos, channels and playlists in one library-wide operation', async () => {
    const channelId = 'UCaaaaaaaaaaaaaaaaaaaaaa'
    const playlistId = 'PLaaaaaaaaaaaaaaaaaaaaaa'
    const channel: SavedYouTubeChannel = {
      id: channelId,
      data: {
        id: channelId, title: 'Old channel', description: '', customUrl: null,
        thumbnailUrl: '', subscriberCount: 0, videoCount: 0, uploadsPlaylistId: '', publishedAt: '',
      },
      tagIds: [], pinned: false, sortOrder: 0, notes: 'Channel note', createdAt: 1, updatedAt: 2,
    }
    const playlist: SavedYouTubePlaylist = {
      id: playlistId,
      data: {
        id: playlistId, title: 'Old playlist', description: '', channelId,
        channelTitle: 'Old channel', thumbnailUrl: '', itemCount: 0, publishedAt: '',
      },
      tagIds: [], pinned: false, favorited: true, sortOrder: 0, notes: 'Playlist note', createdAt: 1, updatedAt: 2,
    }
    reset({ videos: [saved()], channels: [channel], playlists: [playlist] })
    vi.mocked(api.fetchVideo).mockResolvedValue({ video: { ...video, title: 'Fresh video' } })
    vi.mocked(api.fetchChannel).mockResolvedValue({ channel: { ...channel.data, title: 'Fresh channel' } })
    vi.mocked(api.fetchPlaylist).mockResolvedValue({ playlist: { ...playlist.data, title: 'Fresh playlist' } })
    vi.mocked(api.putChannel).mockImplementation(async (row) => ({ channel: row }))
    vi.mocked(api.putPlaylist).mockImplementation(async (row) => ({ playlist: row }))

    const result = await useYoutubeStore.getState().refreshAllMetadata()

    expect(result).toMatchObject({ total: 3, succeeded: 3, failed: 0 })
    expect(useYoutubeStore.getState().library.videos[0]?.data.title).toBe('Fresh video')
    expect(useYoutubeStore.getState().library.channels[0]).toMatchObject({ data: { title: 'Fresh channel' }, notes: 'Channel note' })
    expect(useYoutubeStore.getState().library.playlists[0]).toMatchObject({ data: { title: 'Fresh playlist' }, notes: 'Playlist note', favorited: true })
  })

  it('refreshes an unsaved detail without adding it to the library', async () => {
    const fresh = { ...video, title: 'Fresh unsaved title' }
    vi.mocked(api.fetchVideo).mockResolvedValue({ video: fresh })

    await useYoutubeStore.getState().refreshMetadata([video.id])

    expect(useYoutubeStore.getState().library.videos).toEqual([])
    expect(api.putVideo).not.toHaveBeenCalled()
    expect(useYoutubeStore.getState().refreshedVideos[video.id]).toEqual(fresh)
  })
})

describe('deleting videos in batches', () => {
  it('removes only the requested rows and reports per-video failures', async () => {
    const first = saved({ id: 'vid00000001', pinned: true })
    const second = saved({ id: 'vid00000002', favorited: true })
    reset({ videos: [first, second] })
    vi.mocked(api.deleteVideo).mockRejectedValueOnce(new Error('offline'))

    const result = await useYoutubeStore.getState().deleteVideos([first.id, second.id])

    expect(result).toEqual({ deleted: [second.id], failures: [{ id: first.id, message: 'offline' }] })
    expect(useYoutubeStore.getState().library.videos).toEqual([first])
  })
})

describe('reordering the sidebar', () => {
  it('applies the new order optimistically and persists it', async () => {
    reset({
      channels: [
        { id: 'UC1', data: {} as never, tagIds: [], pinned: false, sortOrder: 0, notes: '', createdAt: 1, updatedAt: 1 },
        { id: 'UC2', data: {} as never, tagIds: [], pinned: false, sortOrder: 1, notes: '', createdAt: 2, updatedAt: 2 },
      ],
    })
    await useYoutubeStore.getState().reorderChannels(['UC2', 'UC1'])
    const channels = useYoutubeStore.getState().library.channels
    expect(channels.find((channel) => channel.id === 'UC2')?.sortOrder).toBe(0)
    expect(channels.find((channel) => channel.id === 'UC1')?.sortOrder).toBe(1)
    expect(api.reorderChannels).toHaveBeenCalledWith(['UC2', 'UC1'])
  })

  it('rolls the order back when the server refuses it', async () => {
    const before = [
      { id: 'UC1', data: {} as never, tagIds: [], pinned: false, sortOrder: 0, notes: '', createdAt: 1, updatedAt: 1 },
      { id: 'UC2', data: {} as never, tagIds: [], pinned: false, sortOrder: 1, notes: '', createdAt: 2, updatedAt: 2 },
    ]
    reset({ channels: before })
    vi.mocked(api.reorderChannels).mockRejectedValueOnce(new Error('offline'))
    await expect(useYoutubeStore.getState().reorderChannels(['UC2', 'UC1'])).rejects.toThrow('offline')
    expect(useYoutubeStore.getState().library.channels).toEqual(before)
  })
})

describe('removing a tag', () => {
  it('strips the subtree from rows and deletes a video left with no marker', async () => {
    const parent = tag('parent')
    const child = tag('child', 'parent')
    reset({
      tags: [parent, child],
      videos: [saved({ tagIds: ['child'] })],
      channels: [{ id: 'UC1', data: {} as never, tagIds: ['parent'], pinned: false, sortOrder: 0, notes: '', createdAt: 1, updatedAt: 1 }],
      playlists: [],
    })
    vi.mocked(api.deleteTag).mockResolvedValue({ removedTagIds: ['parent', 'child'] })

    await useYoutubeStore.getState().removeTag('parent')

    const state = useYoutubeStore.getState().library
    expect(state.tags).toHaveLength(0)
    expect(state.videos).toHaveLength(0)
    expect(state.channels[0]!.tagIds).toHaveLength(0)
  })
})
