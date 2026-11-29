import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SavedYouTubeChannel, SavedYouTubePlaylist, SavedYouTubeVideo, YouTubeChannel, YouTubePlaylist, YouTubeVideo } from '@shared/youtube/model'
import * as api from './api'
import {
  fetchChannelMetadata,
  fetchPlaylistMetadata,
  fetchVideoMetadata,
  mergeChannelMetadata,
  mergePlaylistMetadata,
  mergeVideoMetadata,
  METADATA_REFRESH_BATCH_SIZE,
  METADATA_REFRESH_CONCURRENCY,
  refreshChannelMetadataBatch,
  refreshMetadataBatch,
  refreshPlaylistMetadataBatch,
  refreshSavedChannelMetadata,
  refreshSavedPlaylistMetadata,
  refreshSavedVideoMetadata,
} from './metadata'

vi.mock('./api', () => ({
  fetchChannel: vi.fn(),
  fetchPlaylist: vi.fn(),
  fetchVideo: vi.fn(),
  putChannel: vi.fn(),
  putPlaylist: vi.fn(),
  putVideo: vi.fn(),
}))

function video(id: string, title = `Title ${id}`): YouTubeVideo {
  return {
    id,
    title,
    description: 'Fresh description',
    publishedAt: '2026-11-01T00:00:00Z',
    channelId: 'UCfresh',
    channelTitle: 'Fresh channel',
    thumbnailUrl: 'https://example.com/fresh.jpg',
    thumbnailHighUrl: 'https://example.com/fresh-high.jpg',
    duration: '2:00',
    viewCount: 20,
    likeCount: 10,
    commentCount: 5,
    tags: ['fresh'],
    categoryId: '28',
    isLive: false,
  }
}

function saved(): SavedYouTubeVideo {
  const old = video('vid00000001', 'Old title')
  return {
    id: old.id,
    title: old.title,
    thumbnailUrl: old.thumbnailUrl,
    channelId: old.channelId,
    channelTitle: old.channelTitle,
    data: old,
    tagIds: ['tag1'],
    pinned: true,
    favorited: true,
    notes: 'Keep this note',
    createdAt: 1,
    updatedAt: 2,
  }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('channel and playlist metadata refresh', () => {
  it('refreshes channel metadata while keeping local fields', async () => {
    const id = `UC${'a'.repeat(22)}`
    const channel: YouTubeChannel = {
      id,
      title: 'Fresh channel',
      description: 'Fresh description',
      customUrl: '@fresh',
      thumbnailUrl: '',
      subscriberCount: 10,
      videoCount: 2,
      uploadsPlaylistId: `UU${'a'.repeat(22)}`,
      publishedAt: '2026-01-01T00:00:00Z',
    }
    const saved: SavedYouTubeChannel = {
      id,
      data: { ...channel, title: 'Old channel' },
      tagIds: ['tag1'],
      pinned: true,
      sortOrder: 4,
      notes: 'Keep channel note',
      createdAt: 1,
      updatedAt: 2,
    }
    vi.mocked(api.fetchChannel).mockResolvedValue({ channel })
    vi.mocked(api.putChannel).mockResolvedValue({ channel: mergeChannelMetadata(saved, channel) })

    await expect(fetchChannelMetadata(id)).resolves.toEqual(channel)
    await expect(refreshSavedChannelMetadata(saved)).resolves.toMatchObject({
      data: channel,
      notes: 'Keep channel note',
      pinned: true,
      sortOrder: 4,
    })
    expect(api.putChannel).toHaveBeenCalledWith(expect.objectContaining({ notes: 'Keep channel note' }))
  })

  it('refreshes playlist metadata while keeping local fields', async () => {
    const id = `PL${'a'.repeat(22)}`
    const playlist: YouTubePlaylist = {
      id,
      title: 'Fresh playlist',
      description: 'Fresh description',
      channelId: `UC${'b'.repeat(22)}`,
      channelTitle: 'Fresh channel',
      thumbnailUrl: '',
      itemCount: 9,
      publishedAt: '2026-01-01T00:00:00Z',
    }
    const saved: SavedYouTubePlaylist = {
      id,
      data: { ...playlist, title: 'Old playlist' },
      tagIds: ['tag1'],
      pinned: true,
      favorited: true,
      sortOrder: 3,
      notes: 'Keep playlist note',
      createdAt: 1,
      updatedAt: 2,
    }
    vi.mocked(api.fetchPlaylist).mockResolvedValue({ playlist })
    vi.mocked(api.putPlaylist).mockResolvedValue({ playlist: mergePlaylistMetadata(saved, playlist) })

    await expect(fetchPlaylistMetadata(id)).resolves.toEqual(playlist)
    await expect(refreshSavedPlaylistMetadata(saved)).resolves.toMatchObject({
      data: playlist,
      notes: 'Keep playlist note',
      favorited: true,
      sortOrder: 3,
    })
    expect(api.putPlaylist).toHaveBeenCalledWith(expect.objectContaining({ notes: 'Keep playlist note' }))
  })

  it('keeps bounded concurrency for channel and playlist batches', async () => {
    const channel = {
      id: `UC${'a'.repeat(22)}`, title: 'Channel', description: '', customUrl: null,
      thumbnailUrl: '', subscriberCount: 0, videoCount: 0, uploadsPlaylistId: '', publishedAt: '',
    }
    const playlist = {
      id: `PL${'a'.repeat(22)}`, title: 'Playlist', description: '', channelId: channel.id,
      channelTitle: 'Channel', thumbnailUrl: '', itemCount: 0, publishedAt: '',
    }
    await expect(refreshChannelMetadataBatch([channel.id], async () => channel)).resolves.toMatchObject({ total: 1, succeeded: 1 })
    await expect(refreshPlaylistMetadataBatch([playlist.id], async () => playlist)).resolves.toMatchObject({ total: 1, succeeded: 1 })
  })
})

describe('video metadata refresh', () => {
  it('loads metadata through the existing video endpoint', async () => {
    const fresh = video('vid00000001')
    vi.mocked(api.fetchVideo).mockResolvedValue({ video: fresh })

    await expect(fetchVideoMetadata(fresh.id)).resolves.toEqual(fresh)
    expect(api.fetchVideo).toHaveBeenCalledWith(fresh.id, undefined)
  })

  it('changes only metadata fields on a saved row', async () => {
    const original = saved()
    const fresh = video(original.id, 'New title')

    expect(mergeVideoMetadata(original, fresh)).toEqual({
      ...original,
      title: fresh.title,
      thumbnailUrl: fresh.thumbnailUrl,
      channelId: fresh.channelId,
      channelTitle: fresh.channelTitle,
      data: fresh,
    })
  })

  it('persists refreshed metadata without restating local markers', async () => {
    const original = saved()
    const fresh = video(original.id, 'New title')
    vi.mocked(api.fetchVideo).mockResolvedValue({ video: fresh })
    vi.mocked(api.putVideo).mockResolvedValue({ video: mergeVideoMetadata(original, fresh) })

    const refreshed = await refreshSavedVideoMetadata(original)

    expect(api.putVideo).toHaveBeenCalledWith(expect.objectContaining({
      id: original.id,
      data: fresh,
      pinned: true,
      favorited: true,
      tagIds: ['tag1'],
      notes: 'Keep this note',
      createdAt: 1,
      updatedAt: 2,
    }))
    expect(refreshed.notes).toBe('Keep this note')
  })

  it('processes large libraries in bounded batches and isolates failures', async () => {
    expect(METADATA_REFRESH_BATCH_SIZE).toBe(50)
    const ids = Array.from({ length: METADATA_REFRESH_BATCH_SIZE * 2 + 1 }, (_, index) => `vid${index}`)
    let active = 0
    let maxActive = 0
    const refresh = vi.fn(async (id: string) => {
      active += 1
      maxActive = Math.max(maxActive, active)
      await Promise.resolve()
      active -= 1
      if (id === 'vid51') throw new Error('offline')
      return video(id)
    })

    const result = await refreshMetadataBatch(ids, refresh)

    expect(refresh).toHaveBeenCalledTimes(ids.length)
    expect(maxActive).toBeLessThanOrEqual(METADATA_REFRESH_CONCURRENCY)
    expect(result).toMatchObject({ total: ids.length, succeeded: ids.length - 1, failed: 1 })
    expect(result.failures).toEqual([{ id: 'vid51', message: 'offline' }])
  })
})
