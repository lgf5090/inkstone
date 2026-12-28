/**
 * Cross-source fallback search and candidate scoring for failed playback (FG-05).
 *
 * When an official stream cannot be resolved (no copyright, VIP wall, 403/404 or network failure)
 * after refreshing the stream URL once, this helper looks for the same recording on other enabled
 * platforms using the shared 9.5 scorer and only accepts versions with no extra version tags.
 */
import type { MusicTrack } from '@shared/music/model'
import {
  buildTrackSearchKeywords,
  isPlayableFallbackCandidate,
  scoreTrackCandidate,
} from '@shared/music/track-match'
import { musicApi } from '../api'
import type { MusicQueue } from './queue'

const FALLBACK_SOURCE_ORDER = ['netease', 'qq', 'kugou', 'kuwo', 'migu', 'bilibili']

/** Pick the highest-scored playable candidate from other platforms that has not been tried yet. */
export async function findCrossSourceFallback(
  track: MusicTrack,
  excludeIds: ReadonlySet<string>,
  signal?: AbortSignal,
): Promise<MusicTrack | null> {
  if (typeof musicApi.search !== 'function') return null
  const sources = FALLBACK_SOURCE_ORDER.filter((id) => id !== track.provider)
  const result = await musicApi.search('song', buildTrackSearchKeywords(track), 1, 10, signal, sources)
  const candidates = result.tracks
    .filter((candidate) => (
      candidate.provider !== track.provider
      && candidate.id !== track.id
      && !excludeIds.has(candidate.id)
      && isPlayableFallbackCandidate(track, candidate)
    ))
    .map((candidate) => ({ candidate, score: scoreTrackCandidate(track, candidate) }))
    .sort((a, b) => b.score - a.score)
  return candidates[0]?.candidate ?? null
}

/** Replace the currently pointed-at queue slot with a fallback recording, leaving the queue index unchanged. */
export function replaceTrackAt(queue: MusicQueue, nextTrack: MusicTrack): MusicQueue {
  const previous = queue.tracks[queue.index]
  return {
    ...queue,
    tracks: queue.tracks.map((entry, index) => (index === queue.index ? nextTrack : entry)),
    ...(queue.original
      ? { original: queue.original.map((entry) => (previous && entry.id === previous.id ? nextTrack : entry)) }
      : {}),
  }
}
