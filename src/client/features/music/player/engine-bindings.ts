/**
 * Audio-engine and Media Session bindings for the player store.
 *
 * The store supplies its live getters and transition commands; this module owns the listener
 * closures, the throttled media-position update clock and the pagehide partial-listen flush.
 */
import { MUSIC_PLAYER_ERROR_KEYS, type MusicPlayerState } from './types'
import { GAPLESS_LEAD_MS, syncMediaSession } from './runtime'
import { MusicPlaybackError, musicAudioEngine, type MusicEngineFailure } from './engine'
import { beatAlignedLeadMs } from './beat-analysis'
import { getCachedBeatAnalysisSync } from './beat-analysis-cache'
import { bindMediaSessionHandlers, updateMediaSessionPosition } from './media-session'
import { currentTrack } from './queue'
import { SCROBBLE_MAX_DURATION_MS } from './scrobble'
import type { ListenTracker } from './listen-tracker'
import { useMusicSettings } from '../store/settings'
import { musicProgressPersistence } from './progress-persistence'
import { musicTabPlaybackMutex } from './tab-playback-channel'

type PlayerSet = (
  partial: Partial<MusicPlayerState> | ((state: MusicPlayerState) => Partial<MusicPlayerState>),
) => void

export interface EngineBindingsDeps {
  get: () => MusicPlayerState
  set: PlayerSet
  listen: ListenTracker
  cancelTransition: () => void
  commitTransition: () => Promise<boolean>
  prepareTransition: () => void
  handleFailure: (error: unknown) => Promise<boolean>
  hasTransitionCandidate: () => boolean
  transitionSourceUrl: () => string
  bumpGeneration: () => void
}

let activeBindingCleanup: (() => void) | null = null

export function bindPlayerEngine(deps: EngineBindingsDeps): () => void {
  activeBindingCleanup?.()
  const { get, set, listen } = deps
  const { scrobble } = listen
  let lastMediaPositionUpdate = 0
  musicTabPlaybackMutex.configure({
    isPlaying: () => get().status === 'playing',
    pauseLocal: () => get().pause(),
  })
  musicTabPlaybackMutex.start()

  musicAudioEngine.subscribe('remoteplaybackchange', (remoteState) => {
    if (get().status !== 'playing') return
    if (remoteState === 'disconnected') deps.prepareTransition()
    else deps.cancelTransition()
  })
  musicAudioEngine.subscribe('timeupdate', ({ positionMs, durationMs, bufferedFraction }) => {
    set({ positionMs, durationMs, bufferedFraction })
    musicProgressPersistence.onTimeUpdate(positionMs)
    listen.advance(positionMs)
    const track = currentTrack(get().queue)
    if (track) scrobble.updatePosition(track.id, positionMs)
    const state = get()
    if (state.status === 'playing' && deps.hasTransitionCandidate() && durationMs > 0) {
      if (musicAudioEngine.remotePlaybackActive()) {
        deps.cancelTransition()
      } else {
        const remaining = durationMs - positionMs
        const preferences = useMusicSettings.getState().local
        const configuredLead = preferences.transitionMode === 'crossfade'
          ? preferences.crossfadeSeconds * 1_000
          : GAPLESS_LEAD_MS
        const limitedLead = Math.min(configuredLead, durationMs / 2)
        const analysis = preferences.transitionMode === 'crossfade'
          && preferences.experimentalBeatTransition
          && track
          ? getCachedBeatAnalysisSync(track.id, track.updatedAt)
          : null
        const lead = beatAlignedLeadMs(limitedLead, analysis)
        if (remaining <= lead && remaining > 0 && musicAudioEngine.canUsePreloaded(deps.transitionSourceUrl())) {
          void deps.commitTransition()
        }
      }
    }
    const now = Date.now()
    if (now - lastMediaPositionUpdate < 1_000) return
    lastMediaPositionUpdate = now
    updateMediaSessionPosition(state.positionMs, state.durationMs, state.rate)
  })
  musicAudioEngine.subscribe('durationchange', ({ positionMs, durationMs, bufferedFraction }) => {
    set({ positionMs, durationMs, bufferedFraction })
    const track = currentTrack(get().queue)
    if (!track || !listen.isTracking(track.id)) return
    const measured = Math.floor(durationMs)
    if (!Number.isSafeInteger(measured) || measured <= 0 || measured > SCROBBLE_MAX_DURATION_MS) return
    if (!scrobble.updateDuration(track.id, measured) && get().status === 'playing' && !scrobble.hasPlayback(track.id)) {
      scrobble.begin(track)
    }
  })
  musicAudioEngine.subscribe('seeked', ({ positionMs, durationMs, bufferedFraction }) => {
    set({ positionMs, durationMs, bufferedFraction })
    musicProgressPersistence.persistNow(positionMs)
    syncMediaSession(get())
  })
  musicAudioEngine.subscribe('play', () => {
    if (get().status === 'idle') return
    set({ status: 'playing', awaitingGesture: false, error: null, errorDetail: null })
    syncMediaSession(get())
  })
  musicAudioEngine.subscribe('playing', () => {
    if (get().status === 'idle') return
    set({ status: 'playing', awaitingGesture: false })
    musicTabPlaybackMutex.announcePlaying(currentTrack(get().queue)?.id)
    syncMediaSession(get())
  })
  musicAudioEngine.subscribe('waiting', () => {
    if (get().status === 'playing' || get().status === 'loading') set({ status: 'loading' })
  })
  musicAudioEngine.subscribe('pause', () => {
    listen.finish(false)
    musicProgressPersistence.persistNow()
    const status = get().status
    if (status === 'loading' || status === 'ended' || status === 'error' || status === 'idle') return
    set({ status: 'paused' })
    syncMediaSession(get())
  })
  musicAudioEngine.subscribe('ended', () => {
    deps.cancelTransition()
    scrobble.finish(true)
    listen.finish(true)
    void get().next('ended')
  })
  musicAudioEngine.subscribe('error', (failure: MusicEngineFailure) => {
    if (!currentTrack(get().queue)) return
    if (failure.autoplayBlocked) {
      set({ status: 'paused', awaitingGesture: true, error: MUSIC_PLAYER_ERROR_KEYS.autoplay, errorDetail: failure.message })
      syncMediaSession(get())
      return
    }
    const status = get().status
    if (status === 'playing' || status === 'loading') {
      void deps.handleFailure(new MusicPlaybackError(failure.message, failure.code))
      return
    }
    set({
      status: 'error',
      error: MUSIC_PLAYER_ERROR_KEYS.playback,
      errorDetail: failure.message,
    })
    syncMediaSession(get())
  })

  // pagehide is the last reliable chance to record a partial listen without prompting.
  const finishListenOnPageHide = (): void => listen.finish(false)
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', finishListenOnPageHide)
  }

  const unbindMediaSession = bindMediaSessionHandlers({
    play: () => {
      const status = get().status
      if (status !== 'playing' && status !== 'loading') void get().toggle()
    },
    pause: () => {
      const status = get().status
      if (status === 'playing' || status === 'loading') void get().toggle()
    },
    stop: () => {
      deps.bumpGeneration()
      deps.cancelTransition()
      musicAudioEngine.pause()
      set({ status: get().status === 'idle' ? 'idle' : 'paused', awaitingGesture: false })
      syncMediaSession(get())
    },
    next: () => { void get().next('user') },
    previous: () => { void get().prev() },
    seek: (positionMs) => get().seek(positionMs),
    seekBy: (deltaMs) => get().seek(get().positionMs + deltaMs),
  })

  const cleanup = (): void => {
    unbindMediaSession()
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', finishListenOnPageHide)
    if (activeBindingCleanup === cleanup) activeBindingCleanup = null
  }
  activeBindingCleanup = cleanup
  return cleanup
}

export function disposePlayerEngineBindings(): void {
  activeBindingCleanup?.()
}