/**
 * Keeps `music_podcast_progress` in sync with playback regardless of which page started the episode.
 *
 * The store is subscribed globally rather than inside PodcastPage: position ticks are cached in
 * memory, written at most every few seconds while playing, and flushed immediately on track switch,
 * pause, seek or page hide — using the last tick cached before the switch reset `positionMs`.
 */
import type { MusicTrack } from '@shared/music/model'
import { musicApi } from '../api'
import { logger } from '../logger'
import type { MusicPlaybackStatus } from './types'

export const PODCAST_PROGRESS_THROTTLE_MS = 10_000
const PODCAST_RESUME_END_TOLERANCE_MS = 5_000
const PODCAST_SEEK_FLUSH_MS = 2_000

export interface PodcastSnapshot {
  track: MusicTrack | null
  status: MusicPlaybackStatus
  positionMs: number
  durationMs: number
}

export interface PodcastProgressSyncDeps {
  subscribe: (listener: (next: PodcastSnapshot, prev: PodcastSnapshot) => void) => () => void
  save: (programId: string, positionMs: number, durationMs: number, track?: MusicTrack) => Promise<unknown>
  now?: () => number
}

/** Reads the saved resume point for a podcast, or undefined to start from zero. Never blocks playback on failure. */
export async function fetchPodcastResumeMs(track: MusicTrack): Promise<number | undefined> {
  const programId = track.programId ?? track.id
  try {
    const answer = await musicApi.podcastProgress(programId)
    const saved = answer.progress
    if (!saved || saved.positionMs <= 0 || saved.listened) return undefined
    const duration = track.durationMs > 0 ? track.durationMs : saved.durationMs
    if (duration > 0 && saved.positionMs >= duration - PODCAST_RESUME_END_TOLERANCE_MS) return undefined
    return saved.positionMs
  } catch (error) {
    logger.warn('music/player/podcast-progress-sync', '[inkstone] Podcast progress could not be read; starting from the beginning:', error)
    return undefined
  }
}

function snapshotFromState(state: {
  queue: { tracks: readonly MusicTrack[]; index: number }
  status: MusicPlaybackStatus
  positionMs: number
  durationMs: number
}): PodcastSnapshot {
  return {
    track: state.queue.tracks[state.queue.index] ?? null,
    status: state.status,
    positionMs: state.positionMs,
    durationMs: state.durationMs,
  }
}

export function createPodcastProgressSync(deps: PodcastProgressSyncDeps): { flush: () => void; dispose: () => void } {
  let current: { trackId: string; programId: string; positionMs: number; durationMs: number; track: MusicTrack } | null = null
  let lastSavedPositionMs = -1
  let lastSaveAtMs = 0
  const now = (): number => (deps.now ? deps.now() : Date.now())

  const persistCurrent = (force: boolean): void => {
    const target = current
    if (!target) return
    const positionMs = Math.max(0, Math.round(target.positionMs))
    const durationMs = Math.max(0, Math.round(target.durationMs))
    if (positionMs <= 0) return
    if (!force && positionMs === lastSavedPositionMs) return
    lastSavedPositionMs = positionMs
    lastSaveAtMs = now()
    // Best-effort background persistence: a refused save must never interrupt playback, only warn.
    void deps.save(target.programId, positionMs, durationMs, target.track).catch((error: unknown) => {
      logger.warn('music/player/podcast-progress-sync', '[inkstone] Podcast progress could not be saved:', error)
    })
  }

  const listener = (next: PodcastSnapshot, prev: PodcastSnapshot): void => {
    if (current && (!next.track || next.track.id !== current.trackId)) {
      persistCurrent(true)
      current = null
      lastSavedPositionMs = -1
    }
    if (!next.track || next.track.kind !== 'podcast') return
    const programId = next.track.programId ?? next.track.id
    if (!current || current.programId !== programId) {
      current = {
        trackId: next.track.id,
        programId,
        positionMs: next.positionMs,
        durationMs: next.durationMs || next.track.durationMs,
        track: next.track,
      }
      lastSavedPositionMs = current.positionMs
      lastSaveAtMs = now()
      return
    }
    const jumpedMs = next.positionMs - current.positionMs
    current.positionMs = next.positionMs
    current.durationMs = next.durationMs || next.track.durationMs || current.durationMs
    current.track = next.track
    const pausedNow = (prev.status === 'playing' || prev.status === 'loading') && next.status === 'paused'
    if (pausedNow || Math.abs(jumpedMs) > PODCAST_SEEK_FLUSH_MS) {
      persistCurrent(false)
    } else if (next.status === 'playing' && now() - lastSaveAtMs >= PODCAST_PROGRESS_THROTTLE_MS) {
      persistCurrent(false)
    }
  }

  const onPageHide = (): void => { persistCurrent(true) }
  if (typeof window !== 'undefined') window.addEventListener('pagehide', onPageHide)
  const unsubscribe = deps.subscribe(listener)

  return {
    flush: () => { persistCurrent(true) },
    dispose: () => {
      unsubscribe()
      if (typeof window !== 'undefined') window.removeEventListener('pagehide', onPageHide)
    },
  }
}

/** Wire the coordinator to a zustand-like store without coupling this module back to the player store. */
export function bindPodcastProgressSync(store: {
  subscribe: (listener: (state: Parameters<typeof snapshotFromState>[0], prev: Parameters<typeof snapshotFromState>[0]) => void) => () => void
}): { flush: () => void; dispose: () => void } {
  return createPodcastProgressSync({
    subscribe: (listener) => store.subscribe((state, prev) => { listener(snapshotFromState(state), snapshotFromState(prev)) }),
    save: (programId, positionMs, durationMs, track) => musicApi.savePodcastProgress(programId, positionMs, durationMs, track),
  })
}
