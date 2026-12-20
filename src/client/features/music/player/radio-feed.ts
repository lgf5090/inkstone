/**
 * Radio station controller for the player store: one shared feed request, prefetch near the queue
 * tail, failure budgeting and the station lifecycle.
 *
 * The controller holds its own request counters and feed promise; the store delegates its radio
 * actions here and asks `invalidate()` whenever a manual queue replacement takes over.
 */
import type { MusicTrack } from '@shared/music/model'
import { ApiError } from '../../../lib/api'
import { musicApi } from '../api'
import { logger } from '../logger'
import { currentTrack, nextInQueue } from './queue'
import {
  appendRadioTracks,
  nextFmTracks,
  nextHeartTracks,
  playableFilter,
  sanitizeRadio,
  type MusicRadioMode,
  type MusicRadioState,
} from '../radio/radio-feed'
import { notifyMusicPlayer as notify } from './notices'
import { MAX_CONSECUTIVE_FAILURES } from './queue'
import { MUSIC_RADIO_ERROR_KEYS, type MusicPlayerState } from './types'

type RadioSet = (
  partial: Partial<MusicPlayerState> | ((state: MusicPlayerState) => Partial<MusicPlayerState>),
) => void

export interface RadioFeedDeps {
  get: () => MusicPlayerState
  set: RadioSet
  persistPlayer: (queue: MusicPlayerState['queue'], positionMs: number) => void
  syncMediaSession: () => void
  prepareTransition: () => void
  applyStep: (step: ReturnType<typeof nextInQueue>, resetFailures: boolean) => Promise<boolean>
}

export interface RadioFeedController {
  invalidate: () => void
  startRadio: (name: string, mode: MusicRadioMode, seedProviderId?: string) => Promise<boolean>
  attachRadio: (radio: MusicRadioState) => void
  detachRadio: () => void
  prefetchRadio: () => Promise<void>
  radioNext: () => Promise<boolean>
  fmTrash: () => Promise<boolean>
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function fetchRadioTracks(radio: MusicRadioState, currentProviderId: string | undefined): Promise<MusicTrack[]> {
  if (radio.mode === 'heart') {
    const providerId = currentProviderId ?? radio.seedProviderId
    if (!providerId) return Promise.reject(new Error('Heart mode has no starting track'))
    return nextHeartTracks(providerId, radio.seedProviderId ?? providerId)
  }
  return nextFmTracks(radio.mode)
}

export function createRadioFeed(deps: RadioFeedDeps): RadioFeedController {
  const { get, set } = deps
  /** Invalidates a station request whose answer arrived after the reader left that station. */
  let radioRequest = 0
  /** One feed request at a time; next and prefetch share the batch instead of fetching twice. */
  let feedRequest: Promise<MusicTrack[]> | null = null

  const invalidate = (): void => {
    radioRequest++
    feedRequest = null
  }

  const requestRadioFeed = (): Promise<MusicTrack[]> => {
    if (feedRequest) return feedRequest
    const state = get()
    const radio = state.radio
    if (!radio) return Promise.reject(new Error('No radio station is active'))
    const current = currentTrack(state.queue)
    let request: Promise<MusicTrack[]>
    request = fetchRadioTracks(radio, current?.providerId).finally(() => {
      if (feedRequest === request) feedRequest = null
    })
    feedRequest = request
    return request
  }

  /**
   * Stop growing the queue after repeated bad beats. The tracks already queued keep playing; only
   * the station is released, so the next end of the queue behaves like an ordinary fixed list.
   */
  const stopRadioFeed = (): void => {
    invalidate()
    set({ radio: null, radioLoading: false, radioFailures: 0 })
    deps.persistPlayer(get().queue, get().positionMs)
    notify(MUSIC_RADIO_ERROR_KEYS.stopped, 'warning')
  }

  const startRadio = async (name: string, mode: MusicRadioMode, seedProviderId?: string): Promise<boolean> => {
    const state = get()
    if (state.radioLoading) return false
    const seed = seedProviderId?.trim() || undefined
    if (mode === 'heart' && !seed) {
      notify(MUSIC_RADIO_ERROR_KEYS.needTrack, 'warning')
      return false
    }
    const radio: MusicRadioState = {
      name: name.trim(),
      mode,
      ...(seed ? { seedProviderId: seed } : {}),
    }
    const request = ++radioRequest
    feedRequest = null
    set({ radioLoading: true })
    try {
      const tracks = playableFilter(await fetchRadioTracks(radio, seed))
      if (request !== radioRequest) return false
      if (tracks.length === 0) {
        notify(MUSIC_RADIO_ERROR_KEYS.empty, 'warning')
        return false
      }
      // setQueue clears the previous station, so the new one is attached right after the queue
      // it belongs to exists; both writes persist the queue once.
      const selected = get().setQueue(tracks, { autoplay: true })
      if (!selected) return false
      set({ radio, radioFailures: 0, radioLoading: false })
      deps.persistPlayer(get().queue, 0)
      return true
    } catch (error) {
      if (request !== radioRequest) return false
      const key = radio.mode === 'heart' && error instanceof ApiError && error.status === 409
        ? MUSIC_RADIO_ERROR_KEYS.heartUnavailable
        : MUSIC_RADIO_ERROR_KEYS.start
      notify(key, 'danger', describe(error))
      return false
    } finally {
      if (request === radioRequest && get().radioLoading) set({ radioLoading: false })
    }
  }

  const attachRadio = (radio: MusicRadioState): void => {
    const clean = sanitizeRadio(radio)
    if (!clean) return
    invalidate()
    set({ radio: clean, radioLoading: false, radioFailures: 0 })
    deps.persistPlayer(get().queue, get().positionMs)
  }

  const detachRadio = (): void => {
    // Invalidate a station still being requested even when no station is attached yet.
    invalidate()
    if (!get().radio && !get().radioLoading) return
    set({ radio: null, radioLoading: false, radioFailures: 0 })
    deps.persistPlayer(get().queue, get().positionMs)
  }

  const prefetchRadio = async (): Promise<void> => {
    const state = get()
    if (!state.radio || state.radioLoading) return
    if (state.radioFailures >= MAX_CONSECUTIVE_FAILURES) return
    const total = state.queue.tracks.length
    if (total === 0 || state.queue.index < total - 2) return
    const request = radioRequest
    set({ radioLoading: true })
    try {
      const incoming = await requestRadioFeed()
      if (request !== radioRequest || !get().radio) return
      const queue = appendRadioTracks(get().queue, incoming)
      if (queue === get().queue) throw new Error('The radio feed returned no new tracks')
      set({ queue, radioFailures: 0 })
      deps.persistPlayer(queue, get().positionMs)
      deps.prepareTransition()
    } catch (error) {
      if (request !== radioRequest) return
      const failures = get().radioFailures + 1
      set({ radioFailures: failures })
      // Prefetch is best effort: a bad beat is logged and the station is tried again near the
      // next end. Five in a row release the station instead of warning on every track.
      logger.warn('music/store/player', '[inkstone] Music radio prefetch failed:', error)
      if (failures >= MAX_CONSECUTIVE_FAILURES) stopRadioFeed()
    } finally {
      if (request === radioRequest) set({ radioLoading: false })
    }
  }

  const radioNext = async (): Promise<boolean> => {
    const state = get()
    const radio = state.radio
    if (!radio) return false
    if (state.radioFailures >= MAX_CONSECUTIVE_FAILURES) {
      stopRadioFeed()
      set({ status: 'ended' })
      return false
    }
    const request = radioRequest
    set({ radioLoading: true })
    try {
      const incoming = await requestRadioFeed()
      if (request !== radioRequest || get().radio !== radio) {
        set({ radioLoading: false })
        return false
      }
      // A prefetch may have consumed the same shared batch while this request was in flight; in
      // that case the queue has already grown and only the step is missing.
      const queue = get().queue
      const appended = appendRadioTracks(queue, incoming)
      const grown = appended === queue ? queue : appended
      if (appended === queue && queue.tracks.length === state.queue.tracks.length) {
        throw new Error('The radio feed returned no new tracks')
      }
      set({ radioLoading: false, radioFailures: 0 })
      const step = nextInQueue(grown, 'auto')
      if (step.at === 'end') {
        set({ queue: grown, status: 'ended' })
        deps.persistPlayer(grown, get().positionMs)
        deps.syncMediaSession()
        return false
      }
      return deps.applyStep(step, false)
    } catch (error) {
      if (request !== radioRequest) return false
      const failures = get().radioFailures + 1
      set({ radioLoading: false, radioFailures: failures, status: 'ended' })
      deps.persistPlayer(get().queue, get().positionMs)
      deps.syncMediaSession()
      logger.warn('music/store/player', '[inkstone] Music radio feed failed:', error)
      if (failures >= MAX_CONSECUTIVE_FAILURES) {
        stopRadioFeed()
        set({ status: 'ended' })
      } else {
        notify(MUSIC_RADIO_ERROR_KEYS.feed, 'warning', describe(error))
      }
      return false
    }
  }

  const fmTrash = async (): Promise<boolean> => {
    const track = currentTrack(get().queue)
    if (!track) return false
    try {
      await musicApi.fmTrash(track.providerId)
    } catch (error) {
      notify(MUSIC_RADIO_ERROR_KEYS.dislike, 'danger', describe(error))
      return false
    }
    // The station already knows this track is disliked; moving on is the visible half of it.
    return get().next('user')
  }

  return { invalidate, startRadio, attachRadio, detachRadio, prefetchRadio, radioNext, fmTrash }
}