
import { shouldDeleteSavedVideo, type SavedYouTubeChannel, type SavedYouTubePlaylist, type SavedYouTubeVideo } from '@shared/youtube/model'
import { deleteChannel as apiDeleteChannel, deletePlaylist as apiDeletePlaylist, deleteVideo as apiDeleteVideo, fetchLibrary, putChannel, putPlaylist, putVideo } from './api'
import { messageOf } from './errors'
import type { YouTubeState } from './store'
import type { YouTubeActionContext } from './youtube-actions-context'
import { normalizeLibrary, restoreItem, upsert } from './youtube-store-support'

export function createYoutubeLibraryActions(ctx: YouTubeActionContext): Pick<YouTubeState, 'reloadLibrary' | 'ensureLibrary' | 'saveVideo' | 'deleteVideos' | 'saveChannel' | 'updateChannel' | 'removeChannel' | 'savePlaylist' | 'updatePlaylist' | 'removePlaylist'> {
  const { set, get, runtime } = ctx
  return {
    async reloadLibrary() {
      const generation = runtime.nextReloadGeneration()
      set({ libraryStatus: 'loading', libraryError: null })
      try {
        const library = normalizeLibrary(await fetchLibrary())
        if (!runtime.isReloadCurrent(generation)) return
        set({ library, libraryStatus: 'ready', libraryError: null })
      } catch (error) {
        if (!runtime.isReloadCurrent(generation)) throw error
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
    async saveVideo(video, patch) {
      return await runtime.serialize(`video:${video.id}`, async () => {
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
          set((state) => {
            const current = state.library.videos.find((entry) => entry.id === video.id)
            const unchanged = remove ? current === undefined : current?.updatedAt === next.updatedAt
            if (!unchanged) return {}
            return {
              library: {
                ...state.library,
                videos: restoreItem(state.library.videos, video.id, existing ?? null, (entry) => entry.id),
              },
            }
          })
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
            await runtime.serialize(`video:${id}`, async () => {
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
      return await runtime.serialize(`channel:${channel.id}`, async () => {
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
      return await runtime.serialize(`channel:${channel.id}`, async () => {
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
      return await runtime.serialize(`channel:${id}`, async () => {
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
      return await runtime.serialize(`playlist:${playlist.id}`, async () => {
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
      return await runtime.serialize(`playlist:${playlist.id}`, async () => {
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
      return await runtime.serialize(`playlist:${id}`, async () => {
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
  }
}
