
import { fetchChannelMetadata, fetchPlaylistMetadata, fetchVideoMetadata, mergeChannelMetadata, mergePlaylistMetadata, mergeVideoMetadata, refreshChannelMetadataBatch, refreshMetadataBatch, refreshPlaylistMetadataBatch, refreshSavedChannelMetadata, refreshSavedPlaylistMetadata, refreshSavedVideoMetadata, type MetadataRefreshSummary } from './metadata'
import type { YouTubeState } from './store'
import type { YouTubeActionContext } from './youtube-actions-context'

export function createYoutubeMetadataActions(ctx: YouTubeActionContext): Pick<YouTubeState, 'refreshMetadata' | 'refreshChannelsMetadata' | 'refreshPlaylistsMetadata' | 'refreshAllMetadata'> {
  const { set, get, runtime } = ctx
  return {
    async refreshMetadata(ids) {
      const { controller, generation, uniqueIds } = runtime.beginMetadataRefresh(ids)
      try {
        const summary = await refreshMetadataBatch(
          uniqueIds,
          (id) => runtime.serialize(`video:${id}`, async () => {
            const saved = get().library.videos.find((entry) => entry.id === id)
            return saved
              ? refreshSavedVideoMetadata(saved, controller.signal).then((row) => row.data)
              : fetchVideoMetadata(id, controller.signal)
          }),
          {
            signal: controller.signal,
            onResult(result) {
              if (!runtime.isMetadataCurrent(generation)) return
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
              runtime.recordMetadataProgress(generation, 'video' in result ? { id: result.id } : result)
            },
          },
        )
        return runtime.finishMetadataRefresh(generation, summary)
      } catch (error) {
        runtime.failMetadataRefresh(generation, error)
        throw error
      } finally {
        runtime.endMetadataRefresh(controller)
      }
    },
    async refreshChannelsMetadata(ids) {
      const { controller, generation, uniqueIds } = runtime.beginMetadataRefresh(ids)
      try {
        const summary = await refreshChannelMetadataBatch(
          uniqueIds,
          (id) => runtime.serialize(`channel:${id}`, async () => {
            const saved = get().library.channels.find((entry) => entry.id === id)
            return saved
              ? refreshSavedChannelMetadata(saved, controller.signal).then((row) => row.data)
              : fetchChannelMetadata(id, controller.signal)
          }),
          {
            signal: controller.signal,
            onResult(result) {
              if (!runtime.isMetadataCurrent(generation)) return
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
              runtime.recordMetadataProgress(generation, 'channel' in result ? { id: result.id } : result)
            },
          },
        )
        return runtime.finishMetadataRefresh(generation, summary)
      } catch (error) {
        runtime.failMetadataRefresh(generation, error)
        throw error
      } finally {
        runtime.endMetadataRefresh(controller)
      }
    },
    async refreshPlaylistsMetadata(ids) {
      const { controller, generation, uniqueIds } = runtime.beginMetadataRefresh(ids)
      try {
        const summary = await refreshPlaylistMetadataBatch(
          uniqueIds,
          (id) => runtime.serialize(`playlist:${id}`, async () => {
            const saved = get().library.playlists.find((entry) => entry.id === id)
            return saved
              ? refreshSavedPlaylistMetadata(saved, controller.signal).then((row) => row.data)
              : fetchPlaylistMetadata(id, controller.signal)
          }),
          {
            signal: controller.signal,
            onResult(result) {
              if (!runtime.isMetadataCurrent(generation)) return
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
              runtime.recordMetadataProgress(generation, 'playlist' in result ? { id: result.id } : result)
            },
          },
        )
        return runtime.finishMetadataRefresh(generation, summary)
      } catch (error) {
        runtime.failMetadataRefresh(generation, error)
        throw error
      } finally {
        runtime.endMetadataRefresh(controller)
      }
    },
    async refreshAllMetadata() {
      const videoIds = get().library.videos.map((entry) => entry.id)
      const channelIds = get().library.channels.map((entry) => entry.id)
      const playlistIds = get().library.playlists.map((entry) => entry.id)
      const { controller, generation } = runtime.beginMetadataRefresh([
        ...videoIds.map((id) => `video:${id}`),
        ...channelIds.map((id) => `channel:${id}`),
        ...playlistIds.map((id) => `playlist:${id}`),
      ])
      const summaries: MetadataRefreshSummary[] = []
      try {
        summaries.push(await refreshMetadataBatch(
          videoIds,
          (id) => runtime.serialize(`video:${id}`, async () => {
            const saved = get().library.videos.find((entry) => entry.id === id)
            return saved
              ? refreshSavedVideoMetadata(saved, controller.signal).then((row) => row.data)
              : fetchVideoMetadata(id, controller.signal)
          }),
          {
            signal: controller.signal,
            onResult(result) {
              if (!runtime.isMetadataCurrent(generation)) return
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
              runtime.recordMetadataProgress(generation, 'video' in result ? { id: result.id } : result)
            },
          },
        ))
        summaries.push(await refreshChannelMetadataBatch(
          channelIds,
          (id) => runtime.serialize(`channel:${id}`, async () => {
            const saved = get().library.channels.find((entry) => entry.id === id)
            return saved
              ? refreshSavedChannelMetadata(saved, controller.signal).then((row) => row.data)
              : fetchChannelMetadata(id, controller.signal)
          }),
          {
            signal: controller.signal,
            onResult(result) {
              if (!runtime.isMetadataCurrent(generation)) return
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
              runtime.recordMetadataProgress(generation, 'channel' in result ? { id: result.id } : result)
            },
          },
        ))
        summaries.push(await refreshPlaylistMetadataBatch(
          playlistIds,
          (id) => runtime.serialize(`playlist:${id}`, async () => {
            const saved = get().library.playlists.find((entry) => entry.id === id)
            return saved
              ? refreshSavedPlaylistMetadata(saved, controller.signal).then((row) => row.data)
              : fetchPlaylistMetadata(id, controller.signal)
          }),
          {
            signal: controller.signal,
            onResult(result) {
              if (!runtime.isMetadataCurrent(generation)) return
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
              runtime.recordMetadataProgress(generation, 'playlist' in result ? { id: result.id } : result)
            },
          },
        ))
        const summary = summaries.reduce((total, item) => ({
          total: total.total + item.total,
          succeeded: total.succeeded + item.succeeded,
          failed: total.failed + item.failed,
          failures: [...total.failures, ...item.failures],
        }), { total: 0, succeeded: 0, failed: 0, failures: [] } satisfies MetadataRefreshSummary)
        return runtime.finishMetadataRefresh(generation, summary)
      } catch (error) {
        runtime.failMetadataRefresh(generation, error)
        throw error
      } finally {
        runtime.endMetadataRefresh(controller)
      }
    },
  }
}
