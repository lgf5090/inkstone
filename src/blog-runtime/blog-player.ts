/**
 * The blog card's own lightweight playback store.
 *
 * The published blog only needs a transport over public files: a queue, an audio element and the
 * handful of controls the card draws. The music app's full store carries library sync, offline
 * playback, scrobbling, radio feeds, settings persistence and the API client, and pulling any of that
 * into the blog runtime would make the card pay for the whole app before its first press. This store
 * keeps the same queue arithmetic and the same audio engine, with explicit source overrides as the
 * only way a track resolves to a URL.
 */
import { createStore } from 'zustand/vanilla'
import type { MusicPlayMode, MusicTrack } from '@shared/music/model'
import {
  MusicAudioEngine,
  MusicPlaybackError,
  isAutoplayBlockedError,
  type MusicEngineFailure,
} from '../client/features/music/player/engine'
import {
  RESTART_THRESHOLD_MS,
  createQueue,
  currentTrack,
  emptyQueue,
  nextInQueue,
  previousInQueue,
  setQueueMode,
  type MusicQueue,
} from '../client/features/music/player/queue'
import { musicSourceOverride } from '../client/features/music/player/source-overrides'
import { logger } from '../client/features/music/logger'

export type BlogMusicPlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error'

export interface BlogSetQueueOptions {
  startIndex?: number
  startTrackId?: string
  mode?: MusicPlayMode
  autoplay?: boolean
  startAtMs?: number
}

export interface BlogPlayTrackOptions {
  queue?: readonly MusicTrack[]
  sourceUrl?: string
  autoplay?: boolean
  startAtMs?: number
}

export interface BlogMusicPlayerState {
  queue: MusicQueue
  status: BlogMusicPlaybackStatus
  positionMs: number
  durationMs: number
  volume: number
  muted: boolean
  setQueue: (tracks: readonly MusicTrack[], options?: BlogSetQueueOptions) => MusicTrack | null
  playTrack: (track: MusicTrack, options?: BlogPlayTrackOptions) => Promise<boolean>
  next: (reason?: 'user' | 'ended' | 'failure') => Promise<boolean>
  prev: () => Promise<boolean>
  toggle: () => Promise<boolean>
  seek: (positionMs: number) => void
  setMode: (mode: MusicPlayMode) => void
  setVolume: (volume: number) => void
  setMuted: (muted: boolean) => void
  toggleMute: () => void
}

export function selectBlogCurrentTrack(state: Pick<BlogMusicPlayerState, 'queue'>): MusicTrack | null {
  return currentTrack(state.queue)
}

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min
  return Math.min(max, Math.max(min, value))
}

function blogStreamUrl(track: MusicTrack): string {
  const override = musicSourceOverride(track.id)
  if (!override) throw new MusicPlaybackError('This blog track has no public playback source')
  return override
}

/** A dedicated engine keeps blog playback independent from the lazily loaded app player store. */
const blogAudioEngine = new MusicAudioEngine()

export const blogMusicStore = createStore<BlogMusicPlayerState>((set, get) => {
  let generation = 0

  const handleFailure = (error: unknown): boolean => {
    if (isAutoplayBlockedError(error)) {
      set({ status: 'paused' })
      return false
    }
    logger.warn('blog/music/player', '[inkstone] Blog music playback failed:', error)
    set({ status: 'error' })
    return false
  }

  const playCurrent = async (startAtMs?: number, explicitUrl?: string): Promise<boolean> => {
    const track = currentTrack(get().queue)
    if (!track) return false
    const request = ++generation
    let url: string
    try {
      url = explicitUrl ?? blogStreamUrl(track)
    } catch (error) {
      return handleFailure(error)
    }
    set({
      status: 'loading',
      positionMs: startAtMs ?? get().positionMs,
      durationMs: track.durationMs,
    })
    try {
      await blogAudioEngine.play({
        url,
        autoplay: true,
        startAtMs,
        volume: get().volume,
        muted: get().muted,
        rate: 1,
      })
      if (request !== generation) return false
      set({ status: 'playing' })
      return true
    } catch (error) {
      if (request !== generation) return false
      return handleFailure(error)
    }
  }

  const applyStep = (step: ReturnType<typeof nextInQueue>): Promise<boolean> => {
    if (step.at === 'end') {
      if (step.queue.tracks.length === 0) set({ status: 'idle' })
      return Promise.resolve(false)
    }
    const track = currentTrack(step.queue)
    generation++
    blogAudioEngine.stop(false, false)
    set({
      queue: step.queue,
      status: 'loading',
      positionMs: 0,
      durationMs: track?.durationMs ?? 0,
    })
    return playCurrent(step.at === 'restart' ? 0 : undefined)
  }

  blogAudioEngine.subscribe('play', () => {
    if (get().status === 'idle') return
    set({ status: 'playing' })
  })
  blogAudioEngine.subscribe('playing', () => {
    if (get().status === 'idle') return
    set({ status: 'playing' })
  })
  blogAudioEngine.subscribe('waiting', () => {
    if (get().status === 'playing' || get().status === 'loading') set({ status: 'loading' })
  })
  blogAudioEngine.subscribe('pause', () => {
    const status = get().status
    if (status === 'loading' || status === 'ended' || status === 'error' || status === 'idle') return
    set({ status: 'paused' })
  })
  blogAudioEngine.subscribe('timeupdate', ({ positionMs, durationMs }) => {
    set({ positionMs, durationMs })
  })
  blogAudioEngine.subscribe('durationchange', ({ positionMs, durationMs }) => {
    set({ positionMs, durationMs })
  })
  blogAudioEngine.subscribe('seeked', ({ positionMs, durationMs }) => {
    set({ positionMs, durationMs })
  })
  blogAudioEngine.subscribe('ended', () => {
    void get().next('ended')
  })
  blogAudioEngine.subscribe('error', (failure: MusicEngineFailure) => {
    const status = get().status
    if (status === 'playing' || status === 'loading') {
      handleFailure(new MusicPlaybackError(failure.message, failure.code))
      return
    }
    set({ status: 'error' })
  })

  return {
    queue: emptyQueue('order'),
    status: 'idle',
    positionMs: 0,
    durationMs: 0,
    volume: 1,
    muted: false,

    setQueue(tracks, options = {}) {
      const state = get()
      const mode = options.mode ?? state.queue.mode
      const queue = createQueue({
        tracks,
        mode,
        index: options.startIndex,
        trackId: options.startTrackId,
      })
      const track = currentTrack(queue)
      generation++
      blogAudioEngine.stop(false, false)
      set({
        queue,
        status: track ? (options.autoplay ? 'loading' : 'paused') : 'idle',
        positionMs: 0,
        durationMs: track?.durationMs ?? 0,
      })
      if (options.autoplay && track) void playCurrent(options.startAtMs)
      return track
    },

    async playTrack(track, options = {}) {
      if (!track || !track.id) return false
      const state = get()
      const autoplay = options.autoplay ?? true
      const startAtMs = options.startAtMs === undefined
        ? undefined
        : clamp(options.startAtMs, 0, track.durationMs > 0 ? track.durationMs : Number.MAX_SAFE_INTEGER)
      let queue: MusicQueue
      if (options.queue) {
        const list = options.queue.some((entry) => entry.id === track.id)
          ? options.queue
          : [...options.queue, track]
        queue = createQueue({ tracks: list, mode: state.queue.mode, trackId: track.id })
      } else if (state.queue.tracks.some((entry) => entry.id === track.id)) {
        queue = {
          ...state.queue,
          index: state.queue.tracks.findIndex((entry) => entry.id === track.id),
        }
      } else {
        queue = createQueue({ tracks: [track], mode: state.queue.mode, trackId: track.id })
      }
      generation++
      blogAudioEngine.stop(false, false)
      set({
        queue,
        status: autoplay ? 'loading' : 'paused',
        positionMs: startAtMs ?? 0,
        durationMs: track.durationMs,
      })
      return autoplay ? playCurrent(startAtMs, options.sourceUrl) : false
    },

    async next(reason = 'user') {
      const state = get()
      if (state.queue.tracks.length === 0) return false
      const step = nextInQueue(state.queue, reason === 'ended' ? 'auto' : reason)
      if (step.at === 'end') {
        if (reason === 'ended') set({ status: 'ended', positionMs: state.durationMs })
        return false
      }
      return applyStep(step)
    },

    async prev() {
      const state = get()
      if (state.queue.tracks.length === 0) return false
      if (state.positionMs > RESTART_THRESHOLD_MS) {
        get().seek(0)
        return true
      }
      return applyStep(previousInQueue(state.queue))
    },

    async toggle() {
      const state = get()
      if (!currentTrack(state.queue)) return false
      if (state.status === 'playing' || state.status === 'loading') {
        generation++
        blogAudioEngine.pause()
        set({ status: 'paused' })
        return true
      }
      const resumeAt = !blogAudioEngine.hasSource() && state.positionMs > 0 ? state.positionMs : undefined
      return playCurrent(resumeAt)
    },

    seek(positionMs) {
      const state = get()
      const track = currentTrack(state.queue)
      if (!track) return
      const duration = state.durationMs > 0 ? state.durationMs : track.durationMs
      const target = duration > 0 ? clamp(positionMs, 0, duration) : Math.max(0, positionMs)
      blogAudioEngine.seek(target)
      set({ positionMs: target })
    },

    setMode(mode) {
      const state = get()
      if (mode === state.queue.mode) return
      set({ queue: setQueueMode(state.queue, mode) })
    },

    setVolume(volume) {
      const state = get()
      const next = clamp(volume, 0, 1)
      blogAudioEngine.setVolume(next)
      set({ volume: next, ...(next > 0 && state.muted ? { muted: false } : {}) })
      if (next > 0 && state.muted) blogAudioEngine.setMuted(false)
    },

    setMuted(muted) {
      blogAudioEngine.setMuted(muted)
      set({ muted })
    },

    toggleMute() {
      get().setMuted(!get().muted)
    },
  }
})