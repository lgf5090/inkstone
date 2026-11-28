/** The YouTube tab's one store: the saved library, its writes, and the layout the reader chose. */
import { create } from 'zustand'
import {
  shouldDeleteSavedVideo,
  type SavedYouTubeChannel,
  type SavedYouTubePlaylist,
  type SavedYouTubeVideo,
  type YouTubeChannel,
  type YouTubeLibrary,
  type YouTubePlaylist,
  type YouTubeTag,
  type YouTubeVideo,
} from '@shared/youtube/model'
import {
  createTag,
  deleteChannel as apiDeleteChannel,
  deletePlaylist as apiDeletePlaylist,
  deleteTag as apiDeleteTag,
  deleteVideo as apiDeleteVideo,
  fetchLibrary,
  putChannel,
  putPlaylist,
  putVideo,
  reorderChannels as apiReorderChannels,
  reorderPlaylists as apiReorderPlaylists,
  reorderTags as apiReorderTags,
  updateTag,
} from './api'
import {
  fetchChannelMetadata,
  fetchPlaylistMetadata,
  fetchVideoMetadata,
  mergeChannelMetadata,
  mergePlaylistMetadata,
  mergeVideoMetadata,
  refreshChannelMetadataBatch,
  refreshMetadataBatch,
  refreshPlaylistMetadataBatch,
  refreshSavedChannelMetadata,
  refreshSavedPlaylistMetadata,
  refreshSavedVideoMetadata,
  type MetadataRefreshSummary,
} from './metadata'
import {
  loadYouTubeUiPrefs,
  saveYouTubeUiPrefs,
  type YouTubeSection,
  type YouTubeUiPrefs,
} from './prefs'
import { messageOf } from './errors'

type LibraryStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface MetadataRefreshState extends MetadataRefreshSummary {
  status: 'idle' | 'loading' | 'success' | 'partial' | 'error'
  completed: number
  error: string | null
}

const EMPTY_LIBRARY: YouTubeLibrary = { tags: [], videos: [], channels: [], playlists: [], truncated: false }
const EMPTY_METADATA_REFRESH: MetadataRefreshState = {
  status: 'idle',
  total: 0,
  completed: 0,
  succeeded: 0,
  failed: 0,
  failures: [],
  error: null,
}

interface VideoPatch {
  pinned?: boolean
  favorited?: boolean
  tagIds?: string[]
  notes?: string
}

export interface YouTubeState extends YouTubeUiPrefs {
  library: YouTubeLibrary
  libraryStatus: LibraryStatus
  libraryError: string | null
  refreshedVideos: Record<string, YouTubeVideo>
  metadataRefresh: MetadataRefreshState
  refreshMetadata: (ids: readonly string[]) => Promise<MetadataRefreshSummary>
  refreshChannelsMetadata: (ids: readonly string[]) => Promise<MetadataRefreshSummary>
  refreshPlaylistsMetadata: (ids: readonly string[]) => Promise<MetadataRefreshSummary>
  refreshAllMetadata: () => Promise<MetadataRefreshSummary>
  reloadLibrary: () => Promise<void>
  ensureLibrary: () => void
  setPrefs: (patch: Partial<YouTubeUiPrefs>) => void
  toggleSidebar: () => void
  setSidebarWidth: (width: number) => void
  setSplitRatio: (ratio: number) => void
  toggleSection: (section: YouTubeSection) => void
  toggleTagExpanded: (tagId: string) => void
  expandTag: (tagId: string) => void
  setExpandedTags: (ids: string[]) => void
  saveVideo: (video: YouTubeVideo, patch: VideoPatch) => Promise<void>
  deleteVideos: (ids: readonly string[]) => Promise<{ deleted: string[]; failures: Array<{ id: string; message: string }> }>
  saveChannel: (channel: YouTubeChannel) => Promise<void>
  updateChannel: (channel: SavedYouTubeChannel) => Promise<void>
  removeChannel: (id: string) => Promise<void>
  savePlaylist: (playlist: YouTubePlaylist) => Promise<void>
  updatePlaylist: (playlist: SavedYouTubePlaylist) => Promise<void>
  removePlaylist: (id: string) => Promise<void>
  addTag: (input: { name: string; color: string; parentId: string | null }) => Promise<YouTubeTag>
  editTag: (id: string, patch: Partial<Pick<YouTubeTag, 'name' | 'color' | 'parentId' | 'sortOrder' | 'pinned'>>) => Promise<void>
  reorderChannels: (ids: string[]) => Promise<void>
  reorderPlaylists: (ids: string[]) => Promise<void>
  reorderTags: (ids: string[]) => Promise<void>
  removeTag: (id: string) => Promise<void>
}

const initialPrefs = loadYouTubeUiPrefs()

export const useYoutubeStore = create<YouTubeState>((set, get) => {
  const writes = new Map<string, Promise<void>>()
  let reloadGeneration = 0
  let metadataGeneration = 0
  let metadataController: AbortController | null = null

  const serialize = <T>(key: string, write: () => Promise<T>): Promise<T> => {
    const previous = writes.get(key)
    // A failed predecessor still rejects to its caller; the queue only continues with later work.
    const run = previous ? previous.catch(() => undefined).then(write) : write()
    const tail = run.then(() => undefined, () => undefined)
    writes.set(key, tail)
    void tail.then(() => {
      if (writes.get(key) === tail) writes.delete(key)
    })
    return run
  }

  const persist = (patch: Partial<YouTubeUiPrefs>) => {
    const next = { ...readPrefs(get()), ...patch }
    saveYouTubeUiPrefs(next)
    set(patch as Partial<YouTubeState>)
  }

  const beginMetadataRefresh = (ids: readonly string[]) => {
    metadataController?.abort()
    const controller = new AbortController()
    metadataController = controller
    const generation = ++metadataGeneration
    const uniqueIds = [...new Set(ids.filter((id) => id.trim().length > 0))]
    const total = uniqueIds.length
    set({
      metadataRefresh: {
        status: total > 0 ? 'loading' : 'success',
        total,
        completed: 0,
        succeeded: 0,
        failed: 0,
        failures: [],
        error: null,
      },
    })
    return { controller, generation, uniqueIds, total }
  }

  const recordMetadataProgress = (
    generation: number,
    result: { id: string; message?: string },
  ): void => {
    if (generation !== metadataGeneration) return
    set((state) => ({
      metadataRefresh: {
        ...state.metadataRefresh,
        completed: state.metadataRefresh.completed + 1,
        succeeded: state.metadataRefresh.succeeded + (result.message === undefined ? 1 : 0),
        failed: state.metadataRefresh.failed + (result.message === undefined ? 0 : 1),
        failures: result.message === undefined ? state.metadataRefresh.failures : [...state.metadataRefresh.failures, { id: result.id, message: result.message }],
      },
    }))
  }

  const finishMetadataRefresh = (
    generation: number,
    summary: MetadataRefreshSummary,
  ): MetadataRefreshSummary => {
    if (generation === metadataGeneration) {
      const status = summary.failed === 0 ? 'success' : summary.succeeded === 0 ? 'error' : 'partial'
      set((state) => ({
        metadataRefresh: {
          ...state.metadataRefresh,
          status,
          total: summary.total,
          completed: summary.total,
          succeeded: summary.succeeded,
          failed: summary.failed,
          failures: summary.failures,
          error: summary.failures[0]?.message ?? null,
        },
      }))
    }
    return summary
  }

  const failMetadataRefresh = (generation: number, error: unknown): void => {
    if (generation !== metadataGeneration) return
    set((state) => ({
      metadataRefresh: { ...state.metadataRefresh, status: 'error', error: messageOf(error) },
    }))
  }

  return {
    ...initialPrefs,
    library: EMPTY_LIBRARY,
    libraryStatus: 'idle',
    libraryError: null,
    refreshedVideos: {},
    metadataRefresh: EMPTY_METADATA_REFRESH,

    async refreshMetadata(ids) {
      const { controller, generation, uniqueIds } = beginMetadataRefresh(ids)
      try {
        const summary = await refreshMetadataBatch(
          uniqueIds,
          (id) => serialize(`video:${id}`, async () => {
            const saved = get().library.videos.find((entry) => entry.id === id)
            return saved
              ? refreshSavedVideoMetadata(saved, controller.signal).then((row) => row.data)
              : fetchVideoMetadata(id, controller.signal)
          }),
          {
            signal: controller.signal,
            onResult(result) {
              if (generation !== metadataGeneration) return
              if ('video' in result) {
                set((state) => {
                  const saved = state.library.videos.find((entry) => entry.id === result.id)
                  return {
                    refreshedVideos: { ...state.refreshedVideos, [result.id]: result.video },
                    library: saved
                      ? {
                          ...state.library,
                          videos: state.library.videos.map((entry) => (
                            entry.id === result.id ? mergeVideoMetadata(entry, result.video) : entry
                          )),
                        }
                      : state.library,
                  }
                })
              }
              recordMetadataProgress(generation, 'video' in result ? { id: result.id } : result)
            },
          },
        )
        return finishMetadataRefresh(generation, summary)
      } catch (error) {
        failMetadataRefresh(generation, error)
        throw error
      } finally {
        if (metadataController === controller) metadataController = null
      }
    },

    async refreshChannelsMetadata(ids) {
      const { controller, generation, uniqueIds } = beginMetadataRefresh(ids)
      try {
        const summary = await refreshChannelMetadataBatch(
          uniqueIds,
          (id) => serialize(`channel:${id}`, async () => {
            const saved = get().library.channels.find((entry) => entry.id === id)
            return saved
              ? refreshSavedChannelMetadata(saved, controller.signal).then((row) => row.data)
              : fetchChannelMetadata(id, controller.signal)
          }),
          {
            signal: controller.signal,
            onResult(result) {
              if (generation !== metadataGeneration) return
              if ('channel' in result) {
                set((state) => ({
                  library: {
                    ...state.library,
                    channels: state.library.channels.map((entry) => (
                      entry.id === result.id ? mergeChannelMetadata(entry, result.channel) : entry
                    )),
                  },
                }))
              }
              recordMetadataProgress(generation, 'channel' in result ? { id: result.id } : result)
            },
          },
        )
        return finishMetadataRefresh(generation, summary)
      } catch (error) {
        failMetadataRefresh(generation, error)
        throw error
      } finally {
        if (metadataController === controller) metadataController = null
      }
    },

    async refreshPlaylistsMetadata(ids) {
      const { controller, generation, uniqueIds } = beginMetadataRefresh(ids)
      try {
        const summary = await refreshPlaylistMetadataBatch(
          uniqueIds,
          (id) => serialize(`playlist:${id}`, async () => {
            const saved = get().library.playlists.find((entry) => entry.id === id)
            return saved
              ? refreshSavedPlaylistMetadata(saved, controller.signal).then((row) => row.data)
              : fetchPlaylistMetadata(id, controller.signal)
          }),
          {
            signal: controller.signal,
            onResult(result) {
              if (generation !== metadataGeneration) return
              if ('playlist' in result) {
                set((state) => ({
                  library: {
                    ...state.library,
                    playlists: state.library.playlists.map((entry) => (
                      entry.id === result.id ? mergePlaylistMetadata(entry, result.playlist) : entry
                    )),
                  },
                }))
              }
              recordMetadataProgress(generation, 'playlist' in result ? { id: result.id } : result)
            },
          },
        )
        return finishMetadataRefresh(generation, summary)
      } catch (error) {
        failMetadataRefresh(generation, error)
        throw error
      } finally {
        if (metadataController === controller) metadataController = null
      }
    },

    async refreshAllMetadata() {
      const videoIds = get().library.videos.map((entry) => entry.id)
      const channelIds = get().library.channels.map((entry) => entry.id)
      const playlistIds = get().library.playlists.map((entry) => entry.id)
      const { controller, generation } = beginMetadataRefresh([
        ...videoIds.map((id) => `video:${id}`),
        ...channelIds.map((id) => `channel:${id}`),
        ...playlistIds.map((id) => `playlist:${id}`),
      ])
      const summaries: MetadataRefreshSummary[] = []
      try {
        summaries.push(await refreshMetadataBatch(
          videoIds,
          (id) => serialize(`video:${id}`, async () => {
            const saved = get().library.videos.find((entry) => entry.id === id)
            return saved
              ? refreshSavedVideoMetadata(saved, controller.signal).then((row) => row.data)
              : fetchVideoMetadata(id, controller.signal)
          }),
          {
            signal: controller.signal,
            onResult(result) {
              if (generation !== metadataGeneration) return
              if ('video' in result) {
                set((state) => ({
                  refreshedVideos: { ...state.refreshedVideos, [result.id]: result.video },
                  library: {
                    ...state.library,
                    videos: state.library.videos.map((entry) => (
                      entry.id === result.id ? mergeVideoMetadata(entry, result.video) : entry
                    )),
                  },
                }))
              }
              recordMetadataProgress(generation, 'video' in result ? { id: result.id } : result)
            },
          },
        ))
        summaries.push(await refreshChannelMetadataBatch(
          channelIds,
          (id) => serialize(`channel:${id}`, async () => {
            const saved = get().library.channels.find((entry) => entry.id === id)
            return saved
              ? refreshSavedChannelMetadata(saved, controller.signal).then((row) => row.data)
              : fetchChannelMetadata(id, controller.signal)
          }),
          {
            signal: controller.signal,
            onResult(result) {
              if (generation !== metadataGeneration) return
              if ('channel' in result) {
                set((state) => ({
                  library: {
                    ...state.library,
                    channels: state.library.channels.map((entry) => (
                      entry.id === result.id ? mergeChannelMetadata(entry, result.channel) : entry
                    )),
                  },
                }))
              }
              recordMetadataProgress(generation, 'channel' in result ? { id: result.id } : result)
            },
          },
        ))
        summaries.push(await refreshPlaylistMetadataBatch(
          playlistIds,
          (id) => serialize(`playlist:${id}`, async () => {
            const saved = get().library.playlists.find((entry) => entry.id === id)
            return saved
              ? refreshSavedPlaylistMetadata(saved, controller.signal).then((row) => row.data)
              : fetchPlaylistMetadata(id, controller.signal)
          }),
          {
            signal: controller.signal,
            onResult(result) {
              if (generation !== metadataGeneration) return
              if ('playlist' in result) {
                set((state) => ({
                  library: {
                    ...state.library,
                    playlists: state.library.playlists.map((entry) => (
                      entry.id === result.id ? mergePlaylistMetadata(entry, result.playlist) : entry
                    )),
                  },
                }))
              }
              recordMetadataProgress(generation, 'playlist' in result ? { id: result.id } : result)
            },
          },
        ))
        const summary = summaries.reduce((total, item) => ({
          total: total.total + item.total,
          succeeded: total.succeeded + item.succeeded,
          failed: total.failed + item.failed,
          failures: [...total.failures, ...item.failures],
        }), { total: 0, succeeded: 0, failed: 0, failures: [] } satisfies MetadataRefreshSummary)
        return finishMetadataRefresh(generation, summary)
      } catch (error) {
        failMetadataRefresh(generation, error)
        throw error
      } finally {
        if (metadataController === controller) metadataController = null
      }
    },

    async reloadLibrary() {
      const generation = ++reloadGeneration
      set({ libraryStatus: 'loading', libraryError: null })
      try {
        const library = normalizeLibrary(await fetchLibrary())
        if (generation !== reloadGeneration) return
        set({ library, libraryStatus: 'ready', libraryError: null })
      } catch (error) {
        if (generation !== reloadGeneration) throw error
        set({ libraryStatus: 'error', libraryError: messageOf(error) })
        throw error
      }
    },

    ensureLibrary() {
      const status = get().libraryStatus
      if (status === 'idle' || status === 'error') {
        void get().reloadLibrary().catch(() => {
          // reloadLibrary already stored libraryError, which the sidebar and list render; this is a boot kick, not a second reporter.
        })
      }
    },

    setPrefs(patch) {
      persist(patch)
    },

    toggleSidebar() {
      persist({ sidebarCollapsed: !get().sidebarCollapsed })
    },

    setSidebarWidth(width) {
      persist({ sidebarWidth: width })
    },

    setSplitRatio(ratio) {
      persist({ splitRatio: ratio })
    },

    toggleSection(section) {
      const current = get().expandedSections
      persist({
        expandedSections: current.includes(section)
          ? current.filter((entry) => entry !== section)
          : [...current, section],
      })
    },

    toggleTagExpanded(tagId) {
      const current = get().expandedTags
      persist({
        expandedTags: current.includes(tagId)
          ? current.filter((entry) => entry !== tagId)
          : [...current, tagId],
      })
    },

    expandTag(tagId) {
      if (get().expandedTags.includes(tagId)) return
      persist({ expandedTags: [...get().expandedTags, tagId] })
    },

    setExpandedTags(ids) {
      persist({ expandedTags: [...new Set(ids)] })
    },

    async saveVideo(video, patch) {
      return await serialize(`video:${video.id}`, async () => {
        const previous = get().library
        const existing = previous.videos.find((entry) => entry.id === video.id)
        const now = Date.now()
        const next: SavedYouTubeVideo = {
          id: video.id,
          title: video.title,
          thumbnailUrl: video.thumbnailUrl,
          channelId: video.channelId,
          channelTitle: video.channelTitle,
          data: video,
          tagIds: existing?.tagIds ?? [],
          pinned: existing?.pinned ?? false,
          favorited: existing?.favorited ?? false,
          notes: existing?.notes ?? '',
          createdAt: existing?.createdAt ?? now,
          updatedAt: now,
          ...patch,
        }
        const remove = shouldDeleteSavedVideo(next)
        const optimistic = remove
          ? previous.videos.filter((entry) => entry.id !== video.id)
          : upsert(previous.videos, next, (entry) => entry.id)
        set({ library: { ...previous, videos: optimistic } })
        try {
          if (remove) {
            await apiDeleteVideo(video.id)
          } else {
            const saved = await putVideo(next)
            set({ library: { ...get().library, videos: upsert(get().library.videos, saved.video, (entry) => entry.id) } })
          }
        } catch (error) {
          set((state) => ({
            library: {
              ...state.library,
              videos: restoreItem(state.library.videos, video.id, existing ?? null, (entry) => entry.id),
            },
          }))
          throw error
        }
      })
    },

    async deleteVideos(ids) {
      const uniqueIds = [...new Set(ids)]
      const deleted: string[] = []
      const failures: Array<{ id: string; message: string }> = []
      let cursor = 0
      const worker = async () => {
        while (cursor < uniqueIds.length) {
          const id = uniqueIds[cursor++]!
          try {
            await serialize(`video:${id}`, async () => {
              const previous = get().library
              const existing = previous.videos.find((entry) => entry.id === id)
              if (!existing) return
              set({ library: { ...previous, videos: previous.videos.filter((entry) => entry.id !== id) } })
              try {
                await apiDeleteVideo(id)
              }
              catch (error) {
                set((state) => ({
                  library: {
                    ...state.library,
                    videos: restoreItem(state.library.videos, id, existing, (entry) => entry.id),
                  },
                }))
                throw error
              }
            })
            deleted.push(id)
          }
          catch (error) {
            failures.push({ id, message: messageOf(error) })
          }
        }
      }
      await Promise.all(Array.from({ length: Math.min(5, uniqueIds.length) }, worker))
      return { deleted, failures }
    },

    async saveChannel(channel) {
      return await serialize(`channel:${channel.id}`, async () => {
        const previous = get().library
        const now = Date.now()
        const existing = previous.channels.find((entry) => entry.id === channel.id)
        const next: SavedYouTubeChannel = existing ?? {
          id: channel.id,
          data: channel,
          tagIds: [],
          pinned: false,
          sortOrder: 0,
          notes: '',
          createdAt: now,
          updatedAt: now,
        }
        set({ library: { ...previous, channels: upsert(previous.channels, next, (entry) => entry.id) } })
        try {
          const saved = await putChannel(next)
          set({ library: { ...get().library, channels: upsert(get().library.channels, saved.channel, (entry) => entry.id) } })
        } catch (error) {
          set((state) => ({
            library: {
              ...state.library,
              channels: restoreItem(state.library.channels, channel.id, existing ?? null, (entry) => entry.id),
            },
          }))
          throw error
        }
      })
    },

    async updateChannel(channel) {
      return await serialize(`channel:${channel.id}`, async () => {
        const previous = get().library
        const existing = previous.channels.find((entry) => entry.id === channel.id)
        set({ library: { ...previous, channels: upsert(previous.channels, channel, (entry) => entry.id) } })
        try {
          const saved = await putChannel(channel)
          set({ library: { ...get().library, channels: upsert(get().library.channels, saved.channel, (entry) => entry.id) } })
        } catch (error) {
          set((state) => ({
            library: {
              ...state.library,
              channels: restoreItem(state.library.channels, channel.id, existing ?? null, (entry) => entry.id),
            },
          }))
          throw error
        }
      })
    },

    async removeChannel(id) {
      return await serialize(`channel:${id}`, async () => {
        const previous = get().library
        const existing = previous.channels.find((entry) => entry.id === id)
        set({ library: { ...previous, channels: previous.channels.filter((entry) => entry.id !== id) } })
        try {
          await apiDeleteChannel(id)
        } catch (error) {
          set((state) => ({
            library: {
              ...state.library,
              channels: restoreItem(state.library.channels, id, existing ?? null, (entry) => entry.id),
            },
          }))
          throw error
        }
      })
    },

    async savePlaylist(playlist) {
      return await serialize(`playlist:${playlist.id}`, async () => {
        const previous = get().library
        const now = Date.now()
        const existing = previous.playlists.find((entry) => entry.id === playlist.id)
        const next: SavedYouTubePlaylist = existing ?? {
          id: playlist.id,
          data: playlist,
          tagIds: [],
          pinned: false,
          favorited: false,
          sortOrder: 0,
          notes: '',
          createdAt: now,
          updatedAt: now,
        }
        set({ library: { ...previous, playlists: upsert(previous.playlists, next, (entry) => entry.id) } })
        try {
          const saved = await putPlaylist(next)
          set({ library: { ...get().library, playlists: upsert(get().library.playlists, saved.playlist, (entry) => entry.id) } })
        } catch (error) {
          set((state) => ({
            library: {
              ...state.library,
              playlists: restoreItem(state.library.playlists, playlist.id, existing ?? null, (entry) => entry.id),
            },
          }))
          throw error
        }
      })
    },

    async updatePlaylist(playlist) {
      return await serialize(`playlist:${playlist.id}`, async () => {
        const previous = get().library
        const existing = previous.playlists.find((entry) => entry.id === playlist.id)
        set({ library: { ...previous, playlists: upsert(previous.playlists, playlist, (entry) => entry.id) } })
        try {
          const saved = await putPlaylist(playlist)
          set({ library: { ...get().library, playlists: upsert(get().library.playlists, saved.playlist, (entry) => entry.id) } })
        } catch (error) {
          set((state) => ({
            library: {
              ...state.library,
              playlists: restoreItem(state.library.playlists, playlist.id, existing ?? null, (entry) => entry.id),
            },
          }))
          throw error
        }
      })
    },

    async removePlaylist(id) {
      return await serialize(`playlist:${id}`, async () => {
        const previous = get().library
        const existing = previous.playlists.find((entry) => entry.id === id)
        set({ library: { ...previous, playlists: previous.playlists.filter((entry) => entry.id !== id) } })
        try {
          await apiDeletePlaylist(id)
        } catch (error) {
          set((state) => ({
            library: {
              ...state.library,
              playlists: restoreItem(state.library.playlists, id, existing ?? null, (entry) => entry.id),
            },
          }))
          throw error
        }
      })
    },

    async addTag(input) {
      return await serialize('tags:create', async () => {
        const { tag } = await createTag(input)
        const library = get().library
        set({ library: { ...library, tags: [...library.tags, tag] } })
        return tag
      })
    },

    async editTag(id, patch) {
      return await serialize(`tag:${id}`, async () => {
        const { tag } = await updateTag(id, patch)
        const library = get().library
        set({ library: { ...library, tags: library.tags.map((entry) => (entry.id === id ? tag : entry)) } })
      })
    },

    async reorderChannels(ids) {
      return await serialize('channels:order', async () => {
        const previous = get().library
        const order = new Map(ids.map((id, index) => [id, index]))
        set({
          library: {
            ...previous,
            channels: previous.channels.map((channel) => (
              order.has(channel.id) ? { ...channel, sortOrder: order.get(channel.id)! } : channel
            )),
          },
        })
        try {
          await apiReorderChannels(ids)
        } catch (error) {
          const previousOrder = new Map(previous.channels.map((channel) => [channel.id, channel.sortOrder]))
          set((state) => ({
            library: {
              ...state.library,
              channels: state.library.channels.map((channel) => (
                previousOrder.has(channel.id)
                  ? { ...channel, sortOrder: previousOrder.get(channel.id)! }
                  : channel
              )),
            },
          }))
          throw error
        }
      })
    },

    async reorderPlaylists(ids) {
      return await serialize('playlists:order', async () => {
        const previous = get().library
        const order = new Map(ids.map((id, index) => [id, index]))
        set({
          library: {
            ...previous,
            playlists: previous.playlists.map((playlist) => (
              order.has(playlist.id) ? { ...playlist, sortOrder: order.get(playlist.id)! } : playlist
            )),
          },
        })
        try {
          await apiReorderPlaylists(ids)
        } catch (error) {
          const previousOrder = new Map(previous.playlists.map((playlist) => [playlist.id, playlist.sortOrder]))
          set((state) => ({
            library: {
              ...state.library,
              playlists: state.library.playlists.map((playlist) => (
                previousOrder.has(playlist.id)
                  ? { ...playlist, sortOrder: previousOrder.get(playlist.id)! }
                  : playlist
              )),
            },
          }))
          throw error
        }
      })
    },

    async reorderTags(ids) {
      return await serialize('tags:order', async () => {
        const previous = get().library
        const order = new Map(ids.map((id, index) => [id, index]))
        set({
          library: {
            ...previous,
            tags: previous.tags.map((tag) => (
              order.has(tag.id) ? { ...tag, sortOrder: order.get(tag.id)! } : tag
            )),
          },
        })
        try {
          await apiReorderTags(ids)
        } catch (error) {
          const previousOrder = new Map(previous.tags.map((tag) => [tag.id, tag.sortOrder]))
          set((state) => ({
            library: {
              ...state.library,
              tags: state.library.tags.map((tag) => (
                previousOrder.has(tag.id) ? { ...tag, sortOrder: previousOrder.get(tag.id)! } : tag
              )),
            },
          }))
          throw error
        }
      })
    },

    async removeTag(id) {
      return await serialize(`tag:${id}`, async () => {
        const { removedTagIds } = await apiDeleteTag(id)
        const removed = new Set(removedTagIds)
        const library = get().library
        const strip = (tagIds: string[]) => tagIds.filter((tagId) => !removed.has(tagId))
        const videos = library.videos
          .map((video) => ({ ...video, tagIds: strip(video.tagIds) }))
          .filter((video) => !shouldDeleteSavedVideo(video))
        set({
          library: {
            ...library,
            tags: library.tags.filter((tag) => !removed.has(tag.id)),
            videos,
            channels: library.channels.map((channel) => ({ ...channel, tagIds: strip(channel.tagIds) })),
            playlists: library.playlists.map((playlist) => ({ ...playlist, tagIds: strip(playlist.tagIds) })),
          },
        })
      })
    },
  }
})

function readPrefs(state: YouTubeState): YouTubeUiPrefs {
  return {
    sort: state.sort,
    range: state.range,
    sidebarWidth: state.sidebarWidth,
    sidebarCollapsed: state.sidebarCollapsed,
    splitRatio: state.splitRatio,
    showComments: state.showComments,
    expandedSections: state.expandedSections,
    expandedTags: state.expandedTags,
  }
}

function normalizeLibrary(value: YouTubeLibrary): YouTubeLibrary {
  return {
    tags: Array.isArray(value.tags) ? value.tags : [],
    videos: Array.isArray(value.videos) ? value.videos : [],
    channels: Array.isArray(value.channels) ? value.channels : [],
    playlists: Array.isArray(value.playlists) ? value.playlists : [],
    truncated: Boolean(value.truncated),
  }
}

function upsert<T>(list: T[], item: T, key: (value: T) => string): T[] {
  const id = key(item)
  const index = list.findIndex((entry) => key(entry) === id)
  if (index < 0) return [...list, item]
  const next = list.slice()
  next[index] = item
  return next
}

function restoreItem<T>(list: T[], id: string, previous: T | null, key: (value: T) => string): T[] {
  if (previous) return upsert(list, previous, key)
  return list.filter((entry) => key(entry) !== id)
}
