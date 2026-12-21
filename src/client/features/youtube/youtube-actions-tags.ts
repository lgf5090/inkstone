
import { shouldDeleteSavedVideo } from '@shared/youtube/model'
import { createTag, deleteTag as apiDeleteTag, reorderChannels as apiReorderChannels, reorderPlaylists as apiReorderPlaylists, reorderTags as apiReorderTags, updateTag } from './api'
import type { YouTubeState } from './store'
import type { YouTubeActionContext } from './youtube-actions-context'

export function createYoutubeTagActions(ctx: YouTubeActionContext): Pick<YouTubeState, 'addTag' | 'editTag' | 'reorderChannels' | 'reorderPlaylists' | 'reorderTags' | 'removeTag'> {
  const { set, get, runtime } = ctx
  return {
    async addTag(input) {
      return await runtime.serialize('tags:create', async () => {
        const { tag } = await createTag(input)
        const library = get().library
        set({ library: { ...library, tags: [...library.tags, tag] } })
        return tag
      })
    },
    async editTag(id, patch) {
      return await runtime.serialize(`tag:${id}`, async () => {
        const { tag } = await updateTag(id, patch)
        const library = get().library
        set({ library: { ...library, tags: library.tags.map((entry) => (entry.id === id ? tag : entry)) } })
      })
    },
    async reorderChannels(ids) {
      return await runtime.serialize('channels:order', async () => {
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
      return await runtime.serialize('playlists:order', async () => {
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
      return await runtime.serialize('tags:order', async () => {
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
      return await runtime.serialize(`tag:${id}`, async () => {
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
}
