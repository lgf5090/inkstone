// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type {
  SavedYouTubeChannel,
  SavedYouTubeVideo,
  YouTubeChannel,
  YouTubeLibrary,
  YouTubeTag,
  YouTubeVideo,
} from '../src/shared/youtube/model'

const api = vi.hoisted(() => ({
  createTag: vi.fn(),
  deleteChannel: vi.fn(),
  deletePlaylist: vi.fn(),
  deleteTag: vi.fn(),
  deleteVideo: vi.fn(),
  fetchLibrary: vi.fn(),
  putChannel: vi.fn(),
  putPlaylist: vi.fn(),
  putVideo: vi.fn(),
  reorderChannels: vi.fn(),
  reorderPlaylists: vi.fn(),
  reorderTags: vi.fn(),
  updateTag: vi.fn(),
}))

vi.mock('../src/client/features/youtube/api', () => api)

import { useYoutubeStore } from '../src/client/features/youtube/store'

function emptyLibrary(): YouTubeLibrary {
  return { tags: [], videos: [], channels: [], playlists: [], truncated: false }
}

function video(id: string, notes = ''): SavedYouTubeVideo {
  const data: YouTubeVideo = {
    id,
    title: `Video ${id}`,
    description: '',
    publishedAt: '2026-01-01T00:00:00Z',
    channelId: 'UCabcdefghijklmnopqrstuv',
    channelTitle: 'Channel',
    thumbnailUrl: '',
    thumbnailHighUrl: '',
    duration: 'PT1M',
    viewCount: 1,
    likeCount: 0,
    commentCount: 0,
    tags: [],
    categoryId: '28',
    isLive: false,
  }
  return {
    id,
    title: data.title,
    thumbnailUrl: data.thumbnailUrl,
    channelId: data.channelId,
    channelTitle: data.channelTitle,
    data,
    tagIds: [],
    pinned: true,
    favorited: false,
    notes,
    createdAt: 1,
    updatedAt: 1,
  }
}

function channel(id: string): SavedYouTubeChannel {
  const data: YouTubeChannel = {
    id,
    title: `Channel ${id}`,
    description: '',
    customUrl: null,
    thumbnailUrl: '',
    subscriberCount: 1,
    videoCount: 1,
    uploadsPlaylistId: 'UUabcdefghijklmnopqrstuv',
    publishedAt: '2026-01-01T00:00:00Z',
  }
  return {
    id,
    data,
    tagIds: [],
    pinned: false,
    sortOrder: 0,
    notes: '',
    createdAt: 1,
    updatedAt: 1,
  }
}

function tag(id: string, parentId: string | null = null): YouTubeTag {
  return { id, name: id, color: '#2563eb', parentId, sortOrder: 0, pinned: false, createdAt: 1 }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

beforeEach(() => {
  vi.resetAllMocks()
  useYoutubeStore.setState({ library: emptyLibrary(), libraryStatus: 'ready', libraryError: null })
})

describe('youtube client store concurrency', () => {
  it('serializes same-entity writes and applies them in call order', async () => {
    const original = { ...video('vid000000001', 'original'), favorited: true }
    useYoutubeStore.setState({ library: { ...emptyLibrary(), videos: [original] } })
    const first = deferred<{ video: SavedYouTubeVideo }>()
    const second = deferred<{ video: SavedYouTubeVideo }>()
    api.putVideo
      .mockImplementationOnce(() => first.promise)
      .mockImplementationOnce((value: SavedYouTubeVideo) => second.promise.then(() => ({ video: value })))

    const firstWrite = useYoutubeStore.getState().saveVideo(original.data, { pinned: false })
    const secondWrite = useYoutubeStore.getState().saveVideo(original.data, { notes: 'second' })
    await Promise.resolve()
    expect(api.putVideo).toHaveBeenCalledTimes(1)

    first.resolve({ video: { ...original, pinned: false } })
    await firstWrite
    await vi.waitFor(() => expect(api.putVideo).toHaveBeenCalledTimes(2))
    second.resolve({ video: { ...original, notes: 'second' } })
    await secondWrite

    expect(useYoutubeStore.getState().library.videos[0]).toMatchObject({ pinned: false, notes: 'second' })
  })

  it('rolls back only the failed entity when another entity succeeds', async () => {
    const a = video('vid000000001', 'a')
    const b = video('vid000000002', 'b')
    useYoutubeStore.setState({ library: { ...emptyLibrary(), videos: [a, b] } })
    api.putVideo.mockImplementation((value: SavedYouTubeVideo) => value.id === a.id
      ? Promise.resolve({ video: { ...value, notes: 'a saved' } })
      : Promise.reject(new Error('failed')))

    const results = await Promise.allSettled([
      useYoutubeStore.getState().saveVideo(a.data, { notes: 'a saved' }),
      useYoutubeStore.getState().saveVideo(b.data, { notes: 'b lost' }),
    ])
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'rejected'])
    expect(useYoutubeStore.getState().library.videos).toEqual([
      expect.objectContaining({ id: a.id, notes: 'a saved' }),
      b,
    ])
  })

  it('keeps a video whose last marker is removed while notes remain', async () => {
    const original = video('vid000000001', 'Keep this note')
    useYoutubeStore.setState({ library: { ...emptyLibrary(), videos: [original] } })
    api.putVideo.mockImplementation((value: SavedYouTubeVideo) => Promise.resolve({ video: value }))

    await useYoutubeStore.getState().saveVideo(original.data, { pinned: false })

    expect(api.deleteVideo).not.toHaveBeenCalled()
    expect(api.putVideo).toHaveBeenCalledWith(expect.objectContaining({
      id: original.id,
      pinned: false,
      tagIds: [],
      notes: 'Keep this note',
    }))
    expect(useYoutubeStore.getState().library.videos[0]?.notes).toBe('Keep this note')
  })

  it('does not overwrite a newer reload when a failed save rolls back', async () => {
    const original = video('vid000000001', 'before')
    useYoutubeStore.setState({ library: { ...emptyLibrary(), videos: [original] } })
    const pending = deferred<{ video: SavedYouTubeVideo }>()
    api.putVideo.mockImplementation(() => pending.promise)

    const write = useYoutubeStore.getState().saveVideo(original.data, { notes: 'optimistic' })
    await Promise.resolve()
    expect(useYoutubeStore.getState().library.videos[0]?.notes).toBe('optimistic')

    const reloaded = { ...original, notes: 'from another device', updatedAt: original.updatedAt + 50 }
    useYoutubeStore.setState({ library: { ...emptyLibrary(), videos: [reloaded] } })
    pending.reject(new Error('network'))
    await expect(write).rejects.toThrow('network')

    expect(useYoutubeStore.getState().library.videos).toEqual([reloaded])
  })

  it('still deletes an unmarked video when its notes are empty', async () => {
    const original = video('vid000000001')
    useYoutubeStore.setState({ library: { ...emptyLibrary(), videos: [original] } })
    api.deleteVideo.mockResolvedValue(undefined)

    await useYoutubeStore.getState().saveVideo(original.data, { pinned: false })

    expect(api.deleteVideo).toHaveBeenCalledWith(original.id)
    expect(api.putVideo).not.toHaveBeenCalled()
    expect(useYoutubeStore.getState().library.videos).toEqual([])
  })

  it('serializes DELETE followed by recreating the same id', async () => {
    const saved = channel('UCabcdefghijklmnopqrstuv')
    useYoutubeStore.setState({ library: { ...emptyLibrary(), channels: [saved] } })
    const removal = deferred<void>()
    api.deleteChannel.mockImplementation(() => removal.promise)
    api.putChannel.mockImplementation((value: SavedYouTubeChannel) => Promise.resolve({ channel: value }))

    const deleteWrite = useYoutubeStore.getState().removeChannel(saved.id)
    const recreateWrite = useYoutubeStore.getState().saveChannel(saved.data)
    await Promise.resolve()
    expect(api.deleteChannel).toHaveBeenCalledWith(saved.id)
    expect(api.putChannel).not.toHaveBeenCalled()

    removal.resolve()
    await deleteWrite
    await recreateWrite
    expect(api.putChannel).toHaveBeenCalledTimes(1)
    expect(useYoutubeStore.getState().library.channels.map((entry) => entry.id)).toEqual([saved.id])
  })

  it('ignores an expired reload after a newer reload completes', async () => {
    const oldLibrary = { ...emptyLibrary(), videos: [video('vid000000001')] }
    const newLibrary = { ...emptyLibrary(), videos: [video('vid000000002')] }
    const oldReload = deferred<YouTubeLibrary>()
    const newReload = deferred<YouTubeLibrary>()
    api.fetchLibrary
      .mockImplementationOnce(() => oldReload.promise)
      .mockImplementationOnce(() => newReload.promise)

    const first = useYoutubeStore.getState().reloadLibrary()
    const second = useYoutubeStore.getState().reloadLibrary()
    newReload.resolve(newLibrary)
    await second
    oldReload.reject(new Error('stale failure'))
    await expect(first).rejects.toThrow('stale failure')

    expect(useYoutubeStore.getState().library).toEqual(newLibrary)
    expect(useYoutubeStore.getState().libraryStatus).toBe('ready')
    expect(useYoutubeStore.getState().libraryError).toBeNull()
  })

  it('caps expanded tags in store actions', () => {
    const ids = Array.from({ length: 250 }, (_, index) => `tag-${index}`)
    useYoutubeStore.getState().setExpandedTags(ids)
    expect(useYoutubeStore.getState().expandedTags).toHaveLength(200)
    useYoutubeStore.getState().setExpandedTags([])
    useYoutubeStore.getState().expandTag('first')
    useYoutubeStore.getState().expandTag('second')
    expect(useYoutubeStore.getState().expandedTags).toEqual(['first', 'second'])
  })

  it('uses only the server removedTagIds result when deleting a tag', async () => {
    const root = tag('root')
    const child = tag('child', root.id)
    const saved = { ...video('vid000000001', 'Keep this note'), pinned: false, tagIds: [root.id] }
    useYoutubeStore.setState({
      library: { ...emptyLibrary(), tags: [root, child], videos: [saved] },
    })
    api.deleteTag.mockResolvedValue({ removedTagIds: [root.id] })

    await useYoutubeStore.getState().removeTag(root.id)

    expect(useYoutubeStore.getState().library.tags).toEqual([child])
    expect(useYoutubeStore.getState().library.videos[0]).toMatchObject({
      id: saved.id,
      tagIds: [],
      notes: 'Keep this note',
    })
  })
})
