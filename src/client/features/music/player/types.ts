/**
 * Shared player state and option shapes consumed by the store, its helpers and UI panels.
 *
 * Keeping the public shapes here lets the persistence, listen-tracking and radio helpers depend on
 * the same state contract without importing the store implementation.
 */
import type { MusicMessageKey } from '@shared/music/i18n-keys'
import type { MusicPlayMode, MusicTrack } from '@shared/music/model'
import type { MusicQueue } from './queue'
import type { MusicRadioMode, MusicRadioState } from '../radio/radio-feed'

export type MusicPlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error'

export const MUSIC_PLAYER_ERROR_KEYS = {
  playback: 'music.player.error.playback',
  autoplay: 'music.player.error.autoplay',
  unsupported: 'music.player.error.unsupported',
} as const satisfies Record<string, MusicMessageKey>

export interface MusicPlaybackErrorState {
  key: MusicMessageKey
  detail: string | null
}

/** The feed keys live here so the store and its tests name the same copy. */
export const MUSIC_RADIO_ERROR_KEYS = {
  empty: 'music.home.fm.empty',
  start: 'music.home.fm.error',
  needTrack: 'music.radio.need_track',
  heartUnavailable: 'music.radio.heart_unavailable',
  feed: 'music.radio.feed_failed',
  stopped: 'music.radio.stopped',
  dislike: 'music.song.action_failed',
} as const satisfies Record<string, MusicMessageKey>

export interface SetQueueOptions {
  startIndex?: number
  startTrackId?: string
  mode?: MusicPlayMode
  autoplay?: boolean
  /** Where the first track starts, in milliseconds. */
  startAtMs?: number
}

export interface PlayTrackOptions {
  /** The list the track was picked from. Passing it replaces the queue with that context. */
  queue?: readonly MusicTrack[]
  /** A URL the caller already resolved. Omitted means the server's streaming route. */
  sourceUrl?: string
  autoplay?: boolean
  startAtMs?: number
}

/** `ended` is the engine's natural finish; `user` is a press; `failure` is a load that gave up. */
export type MusicNextReason = 'user' | 'ended' | 'failure'

export interface MusicPlayerState {
  queue: MusicQueue
  status: MusicPlaybackStatus
  positionMs: number
  durationMs: number
  volume: number
  muted: boolean
  rate: number
  /** An i18n key, or null. The detail below is for logs and is never rendered as copy. */
  error: MusicMessageKey | null
  errorDetail: string | null
  consecutiveFailures: number
  /** A restored queue waits for a press: autoplay policy is not a failure to hide. */
  awaitingGesture: boolean
  /** The provider only offered a trial clip for the current track. */
  preview: boolean
  /** Session-only original track when the current queue slot plays a cross-source fallback. */
  fallbackOriginal: MusicTrack | null
  /** The level the stream actually served, for the quality badge. */
  streamQuality: string
  /** ReplayGain in dB and the track's peak; 0 when the provider did not measure them. */
  streamGain: number
  streamPeak: number
  /** How much of the current stream the element has buffered, 0..1. */
  bufferedFraction: number
  /** The URL the current track is (or would be) loaded from. */
  sourceUrl: string
  /** The station growing this queue, or null when the reader is walking a fixed list. */
  radio: MusicRadioState | null
  /** A feed request is in flight; the store also uses it to keep prefetch and next from racing. */
  radioLoading: boolean
  /** Failed feed requests in a row; the station stops at MAX_CONSECUTIVE_FAILURES. */
  radioFailures: number
  setQueue: (tracks: readonly MusicTrack[], options?: SetQueueOptions) => MusicTrack | null
  playTrack: (track: MusicTrack, options?: PlayTrackOptions) => Promise<boolean>
  startRadio: (name: string, mode: MusicRadioMode, seedProviderId?: string) => Promise<boolean>
  attachRadio: (radio: MusicRadioState) => void
  detachRadio: () => void
  prefetchRadio: () => Promise<void>
  radioNext: () => Promise<boolean>
  fmTrash: () => Promise<boolean>
  next: (reason?: MusicNextReason) => Promise<boolean>
  prev: () => Promise<boolean>
  toggle: () => Promise<boolean>
  pause: (options?: { immediate?: boolean; skipFade?: boolean }) => void
  restoreOriginalTrack: () => Promise<boolean>
  clearFallbackOverride: () => void
  seek: (positionMs: number) => void
  seekBy: (deltaMs: number) => void
  setMode: (mode: MusicPlayMode) => void
  setVolume: (volume: number) => void
  setMuted: (muted: boolean) => void
  toggleMute: () => void
  setRate: (rate: number) => void
  removeFromQueue: (trackId: string) => Promise<boolean>
  /**
   * Remove several tracks at once. Returns how many queue rows were removed; an active current
   * track can be protected with `keepCurrentIfPlaying`.
   */
  removeTracksByIds: (
    trackIds: readonly string[],
    options?: { keepCurrentIfPlaying?: boolean },
  ) => Promise<number>
  /** Replace a queue row after its snapshot changed, such as when an imported file's tags were read. */
  updateTrackSnapshot: (track: MusicTrack) => void
  /** Swap the active queue row for a rendition (e.g. accompaniment) while keeping playback position. */
  switchCurrentTrack: (nextTrack: MusicTrack) => Promise<boolean>
  addNext: (track: MusicTrack) => void
  appendToQueue: (track: MusicTrack) => void
  restore: () => boolean
}