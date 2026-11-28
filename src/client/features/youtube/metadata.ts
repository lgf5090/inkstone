import type { SavedYouTubeChannel, SavedYouTubePlaylist, SavedYouTubeVideo, YouTubeChannel, YouTubePlaylist, YouTubeVideo } from '@shared/youtube/model'
import { fetchChannel, fetchPlaylist, fetchVideo, putChannel, putPlaylist, putVideo } from './api'

export const METADATA_REFRESH_BATCH_SIZE = 50
export const METADATA_REFRESH_CONCURRENCY = 5

export interface MetadataRefreshSuccess {
  id: string
  video: YouTubeVideo
}

export interface ChannelMetadataRefreshSuccess {
  id: string
  channel: YouTubeChannel
}

export interface PlaylistMetadataRefreshSuccess {
  id: string
  playlist: YouTubePlaylist
}

export interface MetadataRefreshFailure {
  id: string
  message: string
}

export type MetadataRefreshItemResult = MetadataRefreshSuccess | MetadataRefreshFailure
export type ChannelMetadataRefreshItemResult = ChannelMetadataRefreshSuccess | MetadataRefreshFailure
export type PlaylistMetadataRefreshItemResult = PlaylistMetadataRefreshSuccess | MetadataRefreshFailure

export interface MetadataRefreshSummary {
  total: number
  succeeded: number
  failed: number
  failures: MetadataRefreshFailure[]
}

interface MetadataRefreshOptions<T> {
  signal?: AbortSignal
  onResult?: (result: T) => void
}

export async function fetchVideoMetadata(id: string, signal?: AbortSignal): Promise<YouTubeVideo> {
  const { video } = await fetchVideo(id, signal)
  if (!video || video.id !== id) throw new Error(`Metadata response did not match video ${id}`)
  return video
}

export function mergeVideoMetadata(saved: SavedYouTubeVideo, video: YouTubeVideo): SavedYouTubeVideo {
  return {
    ...saved,
    title: video.title,
    thumbnailUrl: video.thumbnailUrl,
    channelId: video.channelId,
    channelTitle: video.channelTitle,
    data: video,
  }
}

export async function refreshSavedVideoMetadata(
  saved: SavedYouTubeVideo,
  signal?: AbortSignal,
): Promise<SavedYouTubeVideo> {
  const video = await fetchVideoMetadata(saved.id, signal)
  const refreshed = mergeVideoMetadata(saved, video)
  await putVideo(refreshed)
  return refreshed
}

export async function fetchChannelMetadata(id: string, signal?: AbortSignal): Promise<YouTubeChannel> {
  const { channel } = await fetchChannel(id, signal)
  if (!channel || channel.id !== id) throw new Error(`Metadata response did not match channel ${id}`)
  return channel
}

export function mergeChannelMetadata(saved: SavedYouTubeChannel, channel: YouTubeChannel): SavedYouTubeChannel {
  return { ...saved, data: channel }
}

export async function refreshSavedChannelMetadata(
  saved: SavedYouTubeChannel,
  signal?: AbortSignal,
): Promise<SavedYouTubeChannel> {
  const channel = await fetchChannelMetadata(saved.id, signal)
  const refreshed = mergeChannelMetadata(saved, channel)
  await putChannel(refreshed)
  return refreshed
}

export async function fetchPlaylistMetadata(id: string, signal?: AbortSignal): Promise<YouTubePlaylist> {
  const { playlist } = await fetchPlaylist(id, signal)
  if (!playlist || playlist.id !== id) throw new Error(`Metadata response did not match playlist ${id}`)
  return playlist
}

export function mergePlaylistMetadata(saved: SavedYouTubePlaylist, playlist: YouTubePlaylist): SavedYouTubePlaylist {
  return { ...saved, data: playlist }
}

export async function refreshSavedPlaylistMetadata(
  saved: SavedYouTubePlaylist,
  signal?: AbortSignal,
): Promise<SavedYouTubePlaylist> {
  const playlist = await fetchPlaylistMetadata(saved.id, signal)
  const refreshed = mergePlaylistMetadata(saved, playlist)
  await putPlaylist(refreshed)
  return refreshed
}

interface CompletedMetadata<T> {
  id: string
  value: T
}

type InternalMetadataResult<T> = CompletedMetadata<T> | MetadataRefreshFailure

async function runMetadataRefresh<T>(
  ids: readonly string[],
  refresh: (id: string) => Promise<T>,
  options: MetadataRefreshOptions<InternalMetadataResult<T>> = {},
): Promise<MetadataRefreshSummary> {
  const uniqueIds = [...new Set(ids.filter((id) => id.trim().length > 0))]
  const summary: MetadataRefreshSummary = { total: uniqueIds.length, succeeded: 0, failed: 0, failures: [] }

  for (let start = 0; start < uniqueIds.length; start += METADATA_REFRESH_BATCH_SIZE) {
    const batch = uniqueIds.slice(start, start + METADATA_REFRESH_BATCH_SIZE)
    let cursor = 0
    const worker = async () => {
      while (cursor < batch.length) {
        if (options.signal?.aborted) throw abortError()
        const id = batch[cursor++]!
        try {
          const value = await refresh(id)
          summary.succeeded += 1
          options.onResult?.({ id, value })
        } catch (error) {
          if (options.signal?.aborted) throw abortError()
          const failure = { id, message: messageOf(error) }
          summary.failed += 1
          summary.failures.push(failure)
          options.onResult?.(failure)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.min(METADATA_REFRESH_CONCURRENCY, batch.length) }, worker))
  }

  return summary
}

export async function refreshMetadataBatch(
  ids: readonly string[],
  refresh: (id: string) => Promise<YouTubeVideo>,
  options: MetadataRefreshOptions<MetadataRefreshItemResult> = {},
): Promise<MetadataRefreshSummary> {
  return runMetadataRefresh(ids, refresh, {
    signal: options.signal,
    onResult: (result) => options.onResult?.('value' in result ? { id: result.id, video: result.value } : result),
  })
}

export async function refreshChannelMetadataBatch(
  ids: readonly string[],
  refresh: (id: string) => Promise<YouTubeChannel>,
  options: MetadataRefreshOptions<ChannelMetadataRefreshItemResult> = {},
): Promise<MetadataRefreshSummary> {
  return runMetadataRefresh(ids, refresh, {
    signal: options.signal,
    onResult: (result) => options.onResult?.('value' in result ? { id: result.id, channel: result.value } : result),
  })
}

export async function refreshPlaylistMetadataBatch(
  ids: readonly string[],
  refresh: (id: string) => Promise<YouTubePlaylist>,
  options: MetadataRefreshOptions<PlaylistMetadataRefreshItemResult> = {},
): Promise<MetadataRefreshSummary> {
  return runMetadataRefresh(ids, refresh, {
    signal: options.signal,
    onResult: (result) => options.onResult?.('value' in result ? { id: result.id, playlist: result.value } : result),
  })
}

function abortError(): Error {
  const error = new Error('Metadata refresh was aborted')
  error.name = 'AbortError'
  return error
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}
