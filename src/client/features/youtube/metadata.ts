import type { SavedYouTubeVideo, YouTubeVideo } from '@shared/youtube/model'
import { fetchVideo, putVideo } from './api'

export const METADATA_REFRESH_BATCH_SIZE = 50
export const METADATA_REFRESH_CONCURRENCY = 5

export interface MetadataRefreshSuccess {
  id: string
  video: YouTubeVideo
}

export interface MetadataRefreshFailure {
  id: string
  message: string
}

export type MetadataRefreshItemResult = MetadataRefreshSuccess | MetadataRefreshFailure

export interface MetadataRefreshSummary {
  total: number
  succeeded: number
  failed: number
  failures: MetadataRefreshFailure[]
}

interface MetadataRefreshOptions {
  signal?: AbortSignal
  onResult?: (result: MetadataRefreshItemResult) => void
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

export async function refreshMetadataBatch(
  ids: readonly string[],
  refresh: (id: string) => Promise<YouTubeVideo>,
  options: MetadataRefreshOptions = {},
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
          const video = await refresh(id)
          summary.succeeded += 1
          options.onResult?.({ id, video })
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

function abortError(): Error {
  const error = new Error('Metadata refresh was aborted')
  error.name = 'AbortError'
  return error
}

function messageOf(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}
