/**
 * Queue-editing and restore actions for the player store: remove, snapshot refresh, append, play-next
 * and the validated localStorage restore.
 *
 * The factory receives the store getters/setters and transition commands so these edits follow the
 * same generation, persistence and media-session rules as the core playback sequence.
 */
import type { MusicPlayMode } from '@shared/music/model'
import { musicAudioEngine } from './engine'
import {
  addNextTrack,
  appendTrack,
  currentTrack,
  emptyQueue,
  removeTrackFromQueue,
  removeTracksFromQueue,
} from './queue'
import { sanitizeRadio } from '../radio/radio-feed'
import { clamp, streamUrlFor, syncMediaSession } from './runtime'
import { revokeLocalDeviceUrl } from '../local-device/blob-urls'
import type { PersistedPlayer } from './persistence'
import type { MusicPlayerState } from './types'
import { useMusicSettings } from '../store/settings'

type PlayerSet = (
  partial: Partial<MusicPlayerState> | ((state: MusicPlayerState) => Partial<MusicPlayerState>),
) => void

export interface QueueActionsDeps {
  get: () => MusicPlayerState
  set: PlayerSet
  bumpGeneration: () => void
  cancelTransition: () => void
  prepareTransition: () => void
  finishListen: (completed?: boolean) => void
  scrobbleFinish: (completed?: boolean) => void
  playCurrent: () => Promise<boolean>
  persistPlayer: (queue: MusicPlayerState['queue'], positionMs: number) => void
  readPlayerSnapshot: (fallbackMode: MusicPlayMode) => PersistedPlayer | null
}

export type QueueActions = Pick<
  MusicPlayerState,
  'removeFromQueue' | 'removeTracksByIds' | 'updateTrackSnapshot' | 'appendToQueue' | 'addNext' | 'restore'
>

export function createQueueActions(deps: QueueActionsDeps): QueueActions {
  const { get, set } = deps

  return {
    async removeFromQueue(trackId) {
      const state = get()
      const removal = removeTrackFromQueue(state.queue, trackId)
      if (!removal.found) return false
      deps.cancelTransition()
      const wasActive = state.status === 'playing' || state.status === 'loading'
      if (!removal.queue.tracks.length) {
        deps.bumpGeneration()
        deps.scrobbleFinish(false)
        deps.finishListen(false)
        musicAudioEngine.stop()
        set({
          queue: removal.queue,
          status: 'idle',
          positionMs: 0,
          durationMs: 0,
          sourceUrl: '',
          error: null,
          errorDetail: null,
          awaitingGesture: false,
        })
        deps.persistPlayer(removal.queue, 0)
        syncMediaSession(get())
        return false
      }
      const track = currentTrack(removal.queue)
      if (removal.removedCurrent) {
        revokeLocalDeviceUrl(state.sourceUrl)
        deps.bumpGeneration()
        deps.scrobbleFinish(false)
        deps.finishListen(false)
        musicAudioEngine.stop(false, wasActive)
        set({
          queue: removal.queue,
          status: wasActive ? 'loading' : 'paused',
          positionMs: 0,
          durationMs: track?.durationMs ?? 0,
          sourceUrl: track ? streamUrlFor(track) : '',
          error: null,
          errorDetail: null,
        })
        deps.persistPlayer(removal.queue, 0)
        syncMediaSession(get())
        if (wasActive) return deps.playCurrent()
        return true
      }
      set({ queue: removal.queue })
      deps.persistPlayer(removal.queue, state.positionMs)
      syncMediaSession(get())
      if (wasActive) deps.prepareTransition()
      return true
    },

    async removeTracksByIds(trackIds, options = {}) {
      const state = get()
      const current = currentTrack(state.queue)
      const wasActive = state.status === 'playing' || state.status === 'loading'
      const keepTrackId = options.keepCurrentIfPlaying && wasActive && current ? current.id : null
      const removal = removeTracksFromQueue(state.queue, trackIds, { keepTrackId })
      if (removal.removedIds.length === 0) return 0
      deps.cancelTransition()
      if (!removal.queue.tracks.length) {
        revokeLocalDeviceUrl(state.sourceUrl)
        deps.bumpGeneration()
        deps.scrobbleFinish(false)
        deps.finishListen(false)
        musicAudioEngine.stop()
        set({
          queue: removal.queue,
          status: 'idle',
          positionMs: 0,
          durationMs: 0,
          sourceUrl: '',
          error: null,
          errorDetail: null,
          awaitingGesture: false,
        })
        deps.persistPlayer(removal.queue, 0)
        syncMediaSession(get())
        return removal.removedIds.length
      }
      const removedCurrent = Boolean(current && removal.removedIds.includes(current.id))
      const track = currentTrack(removal.queue)
      if (removedCurrent) {
        revokeLocalDeviceUrl(state.sourceUrl)
        deps.bumpGeneration()
        deps.scrobbleFinish(false)
        deps.finishListen(false)
        musicAudioEngine.stop(false, wasActive)
        set({
          queue: removal.queue,
          status: wasActive ? 'loading' : 'paused',
          positionMs: 0,
          durationMs: track?.durationMs ?? 0,
          sourceUrl: track ? streamUrlFor(track) : '',
          error: null,
          errorDetail: null,
        })
        deps.persistPlayer(removal.queue, 0)
        syncMediaSession(get())
        if (wasActive) await deps.playCurrent()
        return removal.removedIds.length
      }
      set({ queue: removal.queue })
      deps.persistPlayer(removal.queue, state.positionMs)
      syncMediaSession(get())
      if (wasActive) deps.prepareTransition()
      return removal.removedIds.length
    },

    updateTrackSnapshot(track) {
      const state = get()
      const index = state.queue.tracks.findIndex((entry) => entry.id === track.id)
      const existing = state.queue.tracks[index]
      if (!existing || existing.updatedAt === track.updatedAt) return
      const tracks = state.queue.tracks.slice()
      tracks[index] = track
      const queue = { ...state.queue, tracks }
      const isCurrent = currentTrack(state.queue)?.id === track.id
      deps.cancelTransition()
      set({
        queue,
        ...(isCurrent && state.durationMs === 0 && track.durationMs > 0
          ? { durationMs: track.durationMs }
          : {}),
      })
      deps.persistPlayer(queue, state.positionMs)
      if (isCurrent) syncMediaSession(get())
      if (state.status === 'playing') deps.prepareTransition()
    },

    appendToQueue(track) {
      const state = get()
      const wasEmpty = state.queue.tracks.length === 0
      const queue = appendTrack(state.queue, track)
      if (queue === state.queue) return
      deps.cancelTransition()
      const current = currentTrack(queue)
      if (wasEmpty) {
        set({
          queue,
          status: 'paused',
          sourceUrl: current ? streamUrlFor(current) : '',
          positionMs: 0,
          durationMs: current?.durationMs ?? 0,
        })
      } else {
        set({ queue })
      }
      deps.persistPlayer(queue, wasEmpty ? 0 : state.positionMs)
      syncMediaSession(get())
      if (!wasEmpty && state.status === 'playing') deps.prepareTransition()
    },

    addNext(track) {
      const state = get()
      const wasEmpty = state.queue.tracks.length === 0
      const queue = addNextTrack(state.queue, track)
      if (queue === state.queue) return
      deps.cancelTransition()
      const current = currentTrack(queue)
      set({
        queue,
        ...(wasEmpty
          ? {
              status: 'paused',
              sourceUrl: current ? streamUrlFor(current) : '',
              positionMs: 0,
              durationMs: current?.durationMs ?? 0,
            }
          : {}),
      })
      deps.persistPlayer(queue, get().positionMs)
      if (wasEmpty) syncMediaSession(get())
      else if (state.status === 'playing') deps.prepareTransition()
    },

    restore() {
      if (get().queue.tracks.length > 0) return false
      const local = useMusicSettings.getState().local
      musicAudioEngine.setVolume(local.volume)
      musicAudioEngine.setMuted(local.muted)
      musicAudioEngine.setRate(local.rate)
      const snapshot = deps.readPlayerSnapshot(local.mode)
      if (!snapshot) {
        set({
          queue: emptyQueue(local.mode),
          volume: local.volume,
          muted: local.muted,
          rate: local.rate,
          status: 'idle',
          preview: false,
          radio: null,
          radioLoading: false,
          radioFailures: 0,
        })
        return false
      }
      const queue = snapshot.queue
      const track = currentTrack(queue)
      const duration = track?.durationMs ?? 0
      const position = duration > 0 ? clamp(snapshot.positionMs, 0, duration) : Math.max(0, snapshot.positionMs)
      set({
        queue,
        volume: local.volume,
        muted: local.muted,
        rate: local.rate,
        status: track ? 'paused' : 'idle',
        positionMs: track ? position : 0,
        durationMs: track ? duration : 0,
        sourceUrl: track ? streamUrlFor(track) : '',
        error: null,
        errorDetail: null,
        consecutiveFailures: 0,
        awaitingGesture: Boolean(track),
        preview: false,
        streamQuality: track?.sourceQuality || '',
        streamGain: 0,
        streamPeak: 0,
        bufferedFraction: 0,
        // A station is restored only with a track to attach it to; it never starts playback by
        // itself, because a restored session still waits for the reader's first gesture.
        radio: track ? sanitizeRadio(snapshot.radio) : null,
        radioLoading: false,
        radioFailures: 0,
      })
      useMusicSettings.getState().setMode(queue.mode)
      syncMediaSession(get())
      return Boolean(track)
    },
  }
}