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
export const FALLBACK_DURATION_TOLERANCE_MS = 5_000

export interface FallbackSearchOptions {
  excludeCandidate?: (candidate: MusicTrack) => boolean
}

/** MusicTrack carries no trial flag of its own; search/stream callers sometimes attach one. */
export function hasPreviewFlag(candidate: MusicTrack): boolean {
  const flags = candidate as MusicTrack & { preview?: unknown; freeTrial?: unknown }
  return flags.preview === true || flags.freeTrial === true
}

export function isFallbackCandidateSafe(origin: MusicTrack, candidate: MusicTrack): boolean {
  if (hasPreviewFlag(candidate)) return false
  if (origin.durationMs > 0) {
    // An unknown candidate duration cannot prove it is the full recording rather than a short clip.
    if (!(candidate.durationMs > 0)) return false
    if (Math.abs(candidate.durationMs - origin.durationMs) > FALLBACK_DURATION_TOLERANCE_MS) return false
  }
  return true
}

export function fallbackTrackFingerprint(track: MusicTrack): string {
  const artist = track.artists.map((entry) => entry.name).sort().join(',')
  return `${track.title}|${artist}`.toLowerCase().replace(/[\p{P}\p{S}\s]+/gu, '')
}

/** Pick the highest-scored playable candidate from other platforms that has not been tried yet. */
export async function findCrossSourceFallback(
  track: MusicTrack,
  excludeIds: ReadonlySet<string>,
  signal?: AbortSignal,
  options?: FallbackSearchOptions,
): Promise<MusicTrack | null> {
  if (typeof musicApi.search !== 'function') return null
  const sources = FALLBACK_SOURCE_ORDER.filter((id) => id !== track.provider)
  const result = await musicApi.search('song', buildTrackSearchKeywords(track), 1, 10, signal, sources)
  const candidates = result.tracks
    .filter((candidate) => (
      candidate.provider !== track.provider
      && candidate.id !== track.id
      && !excludeIds.has(candidate.id)
      && !excludeIds.has(`${candidate.provider}:${candidate.providerId}`)
      && isFallbackCandidateSafe(track, candidate)
      && !options?.excludeCandidate?.(candidate)
      && isPlayableFallbackCandidate(track, candidate)
    ))
    .map((candidate) => ({ candidate, score: scoreTrackCandidate(track, candidate) }))
    .sort((a, b) => b.score - a.score)
  return candidates[0]?.candidate ?? null
}

/** Write-time projection that swaps any session-only fallback slots back to the user's original tracks. */
export function stripFallbackFromQueue(
  queue: MusicQueue,
  originals: ReadonlyMap<string, MusicTrack>,
): MusicQueue {
  const restore = (track: MusicTrack): MusicTrack => (
    track.fallbackOfId ? originals.get(track.fallbackOfId) ?? track : track
  )
  const tracks = queue.tracks.map(restore)
  const nextOriginal = queue.original ? queue.original.map(restore) : null
  const unchanged = tracks.every((track, index) => track === queue.tracks[index])
    && (!nextOriginal || nextOriginal.every((track, index) => track === queue.original?.[index]))
  if (unchanged) return queue
  return { ...queue, tracks, original: queue.original ? nextOriginal : null }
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
