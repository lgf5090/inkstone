import type { YouTubeChannel, YouTubePlaylist, YouTubeVideo } from '@shared/youtube/model'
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
  type MetadataRefreshFailure,
  type MetadataRefreshSummary,
} from './metadata'
import type { YouTubeState } from './store'
import type { YouTubeActionContext } from './youtube-actions-context'

type RefreshFamily = 'video' | 'channel' | 'playlist'
type RefreshResult<T> = { id: string; value: T } | MetadataRefreshFailure
type RunRefreshBatch<T> = (
  ids: readonly string[],
  refresh: (id: string) => Promise<T>,
  signal: AbortSignal,
  onResult: (result: RefreshResult<T>) => void,
) => Promise<MetadataRefreshSummary>

interface RefreshSpec<T> {
  family: RefreshFamily
  load: (id: string, signal: AbortSignal) => Promise<T>
  run: RunRefreshBatch<T>
  apply: (state: YouTubeState, id: string, value: T) => Partial<YouTubeState>
}

const refreshIds = (ids: readonly string[]) => [...new Set(ids.filter((id) => id.trim().length > 0))]

export function createYoutubeMetadataActions(ctx: YouTubeActionContext): Pick<YouTubeState, 'refreshMetadata' | 'refreshChannelsMetadata' | 'refreshPlaylistsMetadata' | 'refreshAllMetadata'> {
  const { set, get, runtime } = ctx

  const videoSpec: RefreshSpec<YouTubeVideo> = {
    family: 'video',
    load: async (id, signal) => {
      const saved = get().library.videos.find((entry) => entry.id === id)
      return saved
        ? refreshSavedVideoMetadata(saved, signal).then((row) => row.data)
        : fetchVideoMetadata(id, signal)
    },
    run: (ids, refresh, signal, onResult) => refreshMetadataBatch(ids, refresh, {
      signal,
      onResult: (result) => onResult('video' in result ? { id: result.id, value: result.video } : result),
    }),
    apply: (state, id, video) => {
      const saved = state.library.videos.find((entry) => entry.id === id)
      return {
        refreshedVideos: { ...state.refreshedVideos, [id]: video },
        library: saved
          ? {
              ...state.library,
              videos: state.library.videos.map((entry) => (entry.id === id ? mergeVideoMetadata(entry, video) : entry)),
            }
          : state.library,
      }
    },
  }

  const channelSpec: RefreshSpec<YouTubeChannel> = {
    family: 'channel',
    load: async (id, signal) => {
      const saved = get().library.channels.find((entry) => entry.id === id)
      return saved
        ? refreshSavedChannelMetadata(saved, signal).then((row) => row.data)
        : fetchChannelMetadata(id, signal)
    },
    run: (ids, refresh, signal, onResult) => refreshChannelMetadataBatch(ids, refresh, {
      signal,
      onResult: (result) => onResult('channel' in result ? { id: result.id, value: result.channel } : result),
    }),
    apply: (state, id, channel) => ({
      library: {
        ...state.library,
        channels: state.library.channels.map((entry) => (entry.id === id ? mergeChannelMetadata(entry, channel) : entry)),
      },
    }),
  }

  const playlistSpec: RefreshSpec<YouTubePlaylist> = {
    family: 'playlist',
    load: async (id, signal) => {
      const saved = get().library.playlists.find((entry) => entry.id === id)
      return saved
        ? refreshSavedPlaylistMetadata(saved, signal).then((row) => row.data)
        : fetchPlaylistMetadata(id, signal)
    },
    run: (ids, refresh, signal, onResult) => refreshPlaylistMetadataBatch(ids, refresh, {
      signal,
      onResult: (result) => onResult('playlist' in result ? { id: result.id, value: result.playlist } : result),
    }),
    apply: (state, id, playlist) => ({
      library: {
        ...state.library,
        playlists: state.library.playlists.map((entry) => (entry.id === id ? mergePlaylistMetadata(entry, playlist) : entry)),
      },
    }),
  }

  const runBatch = <T,>(spec: RefreshSpec<T>, ids: readonly string[], controller: AbortController, generation: number) => (
    spec.run(
      refreshIds(ids),
      (id) => runtime.serialize(`${spec.family}:${id}`, () => spec.load(id, controller.signal)),
      controller.signal,
      (result) => {
        if (!runtime.isMetadataCurrent(generation)) return
        if ('value' in result) {
          set((state) => spec.apply(state, result.id, result.value))
          runtime.recordMetadataProgress(generation, { id: result.id })
          return
        }
        runtime.recordMetadataProgress(generation, result)
      },
    )
  )

  const runRefresh = async <T,>(spec: RefreshSpec<T>, ids: readonly string[]) => {
    const { controller, generation, uniqueIds } = runtime.beginMetadataRefresh(ids)
    try {
      const summary = await runBatch(spec, uniqueIds, controller, generation)
      return runtime.finishMetadataRefresh(generation, summary)
    } catch (error) {
      runtime.failMetadataRefresh(generation, error)
      throw error
    } finally {
      runtime.endMetadataRefresh(controller)
    }
  }

  return {
    refreshMetadata(ids) {
      return runRefresh(videoSpec, ids)
    },
    refreshChannelsMetadata(ids) {
      return runRefresh(channelSpec, ids)
    },
    refreshPlaylistsMetadata(ids) {
      return runRefresh(playlistSpec, ids)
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
      try {
        const summaries = [
          await runBatch(videoSpec, videoIds, controller, generation),
          await runBatch(channelSpec, channelIds, controller, generation),
          await runBatch(playlistSpec, playlistIds, controller, generation),
        ]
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