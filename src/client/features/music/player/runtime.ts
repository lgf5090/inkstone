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
import { musicApi } from '../api'
import { useMusicSettings } from '../store/settings'
import { MUSIC_PLAYER_ERROR_KEYS, type MusicPlaybackStatus, type MusicPlayerState } from './types'

/** A probe that hangs longer than this is treated as an unavailable stream characteristic. */
export const STREAM_PROBE_TIMEOUT_MS = 1_500
/** How early before the natural end a gapless handoff starts when crossfade is disabled. */
export const GAPLESS_LEAD_MS = 500

export function selectCurrentTrack(state: Pick<MusicPlayerState, 'queue'>): MusicTrack | null {
  return currentTrack(state.queue)
}

export function streamUrlFor(track: MusicTrack): string {
  const base = musicSourceOverride(track.id) ?? `/api/music/media/stream/${encodeURIComponent(track.id)}`
  const connection = typeof navigator !== 'undefined'
    ? (navigator as unknown as { connection?: { type?: string } }).connection
    : undefined
  const cellular = connection?.type === 'cellular'
  if (cellular && !useMusicSettings.getState().local.transcodeOnCellular) {
    return `${base}${base.includes('?') ? '&' : '?'}transcode=skip`
  }
  return base
}

export function coverUrlFor(track: MusicTrack): string {
  if (track.coverKey) {
    return `/api/music/media/cover/${encodeURIComponent(track.id)}?v=${encodeURIComponent(String(track.updatedAt))}`
  }
  if (track.coverUrl && /^https?:/i.test(track.coverUrl)) return musicApi.providerCoverUrl(track.coverUrl)
  if (track.coverUrl && track.coverUrl.startsWith('/')) return track.coverUrl
  return ''
}

export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

/** Re-exported from the shared module so existing callers keep one canonical formula source. */
export {
  NORMALIZATION_PREAMP_DB,
  normalizationGainFrom,
  normalizationGainFor,
} from '@shared/music/upload-metadata'

export function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

export function playbackErrorKey(error: unknown): import('@shared/music/i18n-keys').MusicMessageKey {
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