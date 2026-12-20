/**
 * Player runtime helpers: stream and cover URLs, loudness normalization, error copy keys, transition
 * candidate shapes and the Media Session bridge.
 *
 * These helpers are pure or read only the engine-independent state passed in, so the store and the
 * engine bindings share one definition of media-session metadata and URL fallbacks.
 */
import { musicArtistNames } from '@shared/music/format'
import type { MusicTrack } from '@shared/music/model'
import {
  isAudioUnavailableError,
  isAutoplayBlockedError,
  type MusicEngineLoadRequest,
} from './engine'
import {
  updateMediaSessionMetadata,
  updateMediaSessionPlaybackState,
  updateMediaSessionPosition,
} from './media-session'
import { currentTrack, type MusicQueue } from './queue'
import { musicSourceOverride } from './source-overrides'
import { MUSIC_PLAYER_ERROR_KEYS, type MusicPlaybackStatus, type MusicPlayerState } from './types'

/** A probe that hangs longer than this is treated as an unavailable stream characteristic. */
export const STREAM_PROBE_TIMEOUT_MS = 1_500
/** How early before the natural end a gapless handoff starts when crossfade is disabled. */
export const GAPLESS_LEAD_MS = 500

export function selectCurrentTrack(state: Pick<MusicPlayerState, 'queue'>): MusicTrack | null {
  return currentTrack(state.queue)
}

export function streamUrlFor(track: MusicTrack): string {
  return musicSourceOverride(track.id) ?? `/api/music/media/stream/${encodeURIComponent(track.id)}`
}

export function coverUrlFor(track: MusicTrack): string {
  if (track.coverUrl && /^(?:https?:|\/|data:)/i.test(track.coverUrl)) return track.coverUrl
  return `/api/music/media/cover/${encodeURIComponent(track.id)}`
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

/** NetEase brings normalised tracks to the quiet ReplayGain level; lift them before the peak guard. */
export const NORMALIZATION_PREAMP_DB = 4

/** The linear gain that brings a measured track as loud as others without clipping its peak. */
export function normalizationGainFrom(gainDb: number, peak: number, preampDb = NORMALIZATION_PREAMP_DB): number {
  if (!Number.isFinite(gainDb) || (!gainDb && (!Number.isFinite(peak) || peak <= 0))) return 1
  let gain = Math.pow(10, (gainDb + preampDb) / 20)
  if (Number.isFinite(peak) && peak > 0) gain = Math.min(gain, 1 / peak)
  return Math.max(0.1, Math.min(4, gain))
}

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function playbackErrorKey(error: unknown): string {
  if (isAutoplayBlockedError(error)) return MUSIC_PLAYER_ERROR_KEYS.autoplay
  if (isAudioUnavailableError(error)) return MUSIC_PLAYER_ERROR_KEYS.unsupported
  return MUSIC_PLAYER_ERROR_KEYS.playback
}

export interface TransitionCandidate {
  sourceQueue: MusicQueue
  queue: MusicQueue
  track: MusicTrack
  sourceUrl: string
  generation: number
  request: MusicEngineLoadRequest | null
}

export interface ResolvedTrackLoad {
  request: MusicEngineLoadRequest
  quality: string
  gainDb: number
  peak: number
  preview: boolean
}

function mediaPlaybackState(status: MusicPlaybackStatus): 'none' | 'paused' | 'playing' {
  if (status === 'playing') return 'playing'
  if (status === 'idle') return 'none'
  return 'paused'
}

export function syncMediaSession(
  state: Pick<MusicPlayerState, 'queue' | 'status' | 'positionMs' | 'durationMs' | 'rate'>,
): void {
  const track = currentTrack(state.queue)
  if (!track) {
    updateMediaSessionMetadata(null)
    updateMediaSessionPlaybackState('none')
    return
  }
  updateMediaSessionMetadata({
    title: track.title,
    artist: musicArtistNames(track),
    album: track.album,
    artworkUrl: coverUrlFor(track),
  })
  updateMediaSessionPlaybackState(mediaPlaybackState(state.status))
  updateMediaSessionPosition(state.positionMs, state.durationMs || track.durationMs, state.rate)
}