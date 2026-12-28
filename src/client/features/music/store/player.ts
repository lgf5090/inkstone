/**
 * The player: queue, transport state and the bridge to the audio elements.
 *
 * The store never touches an `<audio>` node directly. It asks `musicAudioEngine` to load, pause, seek
 * and change volume, and listens to the engine's events for what actually happened. That split is
 * what lets the whole transport be tested without sound, and what keeps a StrictMode remount from
 * creating a second element.
 *
 * Queue arithmetic lives in `player/queue.ts`; this file only applies its answers and sequences the
 * effects (load, persist, media session).
 */
import { create } from 'zustand'
import type { MusicTrack } from '@shared/music/model'
import { useSession } from '../../../store/session'
import { musicApi } from '../api'
import { getOfflinePlaybackUrl, OfflineStorageError, revokeOfflineUrls } from '../offline/store'
import { musicText } from '../components/labels'
import { clearQueueContinuation, queueContinuationFor } from '../player/queue-continuation'
import { useUi } from '../../../store/ui'
import {
  MAX_CONSECUTIVE_FAILURES,
  RESTART_THRESHOLD_MS,
  appendTrack,
  createQueue,
  currentTrack,
  emptyQueue,
  failureLimitReached,
  nextInQueue,
  previousInQueue,
  setQueueMode,
  type MusicQueue,
  type QueueReason,
} from '../player/queue'
import {
  MusicPlaybackError,
  isAudioUnavailableError,
  isAutoplayBlockedError,
  musicAudioEngine,
} from '../player/engine'
import { streamStaysSameOrigin } from '../player/eq'
import { MUSIC_RATE_RANGE, MUSIC_VOLUME_RANGE, useMusicSettings } from './settings'
import { useMusicLibrary } from './library'
import { notifyMusicPlayer as notify } from '../player/notices'
import { logger } from '../logger'
import { MUSIC_PLAYER_ERROR_KEYS, MUSIC_RADIO_ERROR_KEYS, type MusicPlayerState } from '../player/types'
import { createPlayerPersistence } from '../player/persistence'
import { createListenTracker } from '../player/listen-tracker'
import { createRadioFeed } from '../player/radio-feed'
import { bindPlayerEngine } from '../player/engine-bindings'
import { createQueueActions } from '../player/queue-actions'
import {
  NORMALIZATION_PREAMP_DB,
  STREAM_PROBE_TIMEOUT_MS,
  clamp,
  describe,
  normalizationGainFrom,
  playbackErrorKey,
  streamUrlFor,
  syncMediaSession,
  type ResolvedTrackLoad,
  type TransitionCandidate,
} from '../player/runtime'

export * from '../player/types'

export {
  NORMALIZATION_PREAMP_DB,
  normalizationGainFrom,
  selectCurrentTrack,
} from '../player/runtime'

/** Cancels the previous track's HEAD probe so rapid skipping cannot pile up upstream requests. */
let activeStreamProbe: AbortController | null = null

const { persistPlayer, readPlayerSnapshot } = createPlayerPersistence(() => useMusicPlayer.getState().radio)

export const useMusicPlayer = create<MusicPlayerState>((set, get) => {
  /** Increments whenever the track the element should hold changes; stale loads compare against it. */
  let generation = 0
let queueContinuationBusy = false
  let refreshedStreamTrackId: string | null = null
  const listen = createListenTracker({
    state: () => ({
      queue: get().queue,
      durationMs: get().durationMs,
      positionMs: get().positionMs,
      status: get().status,
    }),
    postEvent: (input) => musicApi.postScrobbleEvent(input).catch(() => {
      // Scrobbling is a best-effort background write. A refused or offline request must never stop
      // playback; events accepted by the server remain visible in settings with their delivery status.
    }),
    recordHistory: (input) => useMusicLibrary.getState().recordHistory(input),
  })
  const { scrobble, finish: finishListen } = listen
  let transitionCandidate: TransitionCandidate | null = null
  const radioFeed = createRadioFeed({
    get,
    set,
    persistPlayer,
    syncMediaSession: () => syncMediaSession(get()),
    prepareTransition: () => prepareTransition(),
    applyStep: (step, resetFailures) => applyStep(step, resetFailures),
  })

  const handleFailure = async (error: unknown): Promise<boolean> => {
    cancelTransition()
    const state = get()
    const detail = describe(error)
    if (isAutoplayBlockedError(error)) {
      set({ status: 'paused', awaitingGesture: true, error: MUSIC_PLAYER_ERROR_KEYS.autoplay, errorDetail: detail })
      syncMediaSession(get())
      return false
    }
    if (isAudioUnavailableError(error)) {
      set({ status: 'error', error: MUSIC_PLAYER_ERROR_KEYS.unsupported, errorDetail: detail })
      syncMediaSession(get())
      return false
    }
    if (error instanceof OfflineStorageError) {
      set({ status: 'error', error: MUSIC_PLAYER_ERROR_KEYS.playback, errorDetail: detail })
      syncMediaSession(get())
      return false
    }
    const current = currentTrack(state.queue)
    const code = error instanceof MusicPlaybackError ? error.code : null
    if (current && refreshedStreamTrackId !== current.id && (code === null || code === 2 || code === 4)) {
      refreshedStreamTrackId = current.id
      musicAudioEngine.stop(true, true)
      const source = await resolvePlaybackSource(current)
      set({
        status: 'loading',
        sourceUrl: source.offline ? source.url : `${source.url}?retry=${Date.now()}`,
        error: null,
        errorDetail: null,
      })
      return playCurrent(state.positionMs)
    }
    const failures = state.consecutiveFailures + 1
    set({
      status: 'error',
      error: playbackErrorKey(error),
      errorDetail: detail,
      consecutiveFailures: failures,
    })
    if (failureLimitReached(failures)) {
      syncMediaSession(get())
      return false
    }
    const step = nextInQueue(state.queue, 'failure')
    if (step.at === 'end') {
      syncMediaSession(get())
      return false
    }
    const nextTrack = currentTrack(step.queue)
    scrobble.finish(false)
    finishListen(false)
    set({
      queue: step.queue,
      status: 'loading',
      positionMs: 0,
      durationMs: 0,
      sourceUrl: nextTrack ? streamUrlFor(nextTrack) : '',
      error: null,
      errorDetail: null,
    })
    persistPlayer(step.queue, 0)
    syncMediaSession(get())
    return playCurrent()
  }

  const cancelTransition = (): void => {
    transitionCandidate = null
    musicAudioEngine.clearPreload()
  }

  const resolvePlaybackSource = async (track: MusicTrack): Promise<{ url: string; offline: boolean }> => {
    const userId = useSession.getState().user?.id
    const online = typeof navigator === 'undefined' || navigator.onLine
    if (userId) {
      try {
        const url = await getOfflinePlaybackUrl(userId, track.id)
        if (url) return { url, offline: true }
      } catch (error) {
        if (!online) throw error
        logger.warn('music/store/player', '[inkstone] Offline music lookup failed; using the network stream:', error)
      }
    }
    if (!online) throw new OfflineStorageError('offline', 'This track is not saved for offline playback')
    return { url: streamUrlFor(track), offline: false }
  }

  const resolveTrackLoad = async (
    track: MusicTrack,
    sourceUrl: string,
    requestGeneration: number,
    offline = false,
  ): Promise<ResolvedTrackLoad | null> => {
    const prefs = useMusicSettings.getState().local
    const graphWanted = prefs.eq.enabled || prefs.eq.leveling || prefs.normalize
    if (graphWanted) musicAudioEngine.prepareEqualizer()
    if (!offline && track.updatedAt === 0) {
      try {
        await musicApi.upsertTracks([track])
      } catch (error) {
        logger.warn('music/store/player', '[inkstone] Music track metadata could not be saved before playback:', error)
      }
    }
    if (requestGeneration !== generation) return null
    let quality = track.sourceQuality || track.format || ''
    let gainDb = track.gainDb ?? 0
    let peak = track.peak ?? 0
    let preview = false
    let graphAllowed = true
    if (!offline && track.provider === 'netease' && !track.r2Key) {
      activeStreamProbe?.abort()
      const controller = new AbortController()
      activeStreamProbe = controller
      const timeout = AbortSignal.timeout(STREAM_PROBE_TIMEOUT_MS)
      const signal = typeof AbortSignal.any === 'function'
        ? AbortSignal.any([controller.signal, timeout])
        : controller.signal
      const timer = typeof AbortSignal.any === 'function'
        ? null
        : window.setTimeout(() => controller.abort(), STREAM_PROBE_TIMEOUT_MS)
      try {
        const response = await musicApi.mediaProbe(sourceUrl, {
          method: 'HEAD',
          signal,
        })
        await response.body?.cancel().catch((error: unknown) => {
          logger.warn('music/store/player', '[inkstone] Music stream probe body could not be cancelled:', error)
        })
        if (graphWanted) graphAllowed = response.ok && streamStaysSameOrigin(response.url, window.location.origin)
        quality = response.headers.get('x-music-quality') || quality
        gainDb = Number(response.headers.get('x-music-gain') ?? 0)
        peak = Number(response.headers.get('x-music-peak') ?? 0)
        preview = response.headers.get('x-music-free-trial') === '1'
      } catch (error) {
        if (controller.signal.aborted && requestGeneration !== generation) return null
        if (graphWanted) graphAllowed = false
        logger.warn('music/store/player', '[inkstone] Music preview probe failed:', error)
      } finally {
        if (timer !== null) window.clearTimeout(timer)
        if (activeStreamProbe === controller) activeStreamProbe = null
      }
    }
    if (requestGeneration !== generation) return null
    return {
      request: {
        url: sourceUrl,
        autoplay: true,
        volume: get().volume,
        muted: get().muted,
        rate: get().rate,
        equalizer: graphWanted,
        graphAllowed,
        normalizationGain: prefs.normalize
          ? normalizationGainFrom(gainDb, peak, track.loudnessSource ? 0 : NORMALIZATION_PREAMP_DB)
          : 1,
      },
      quality,
      gainDb,
      peak,
      preview,
    }
  }

  const prepareTransition = (): void => {
    const state = get()
    const transitionMode = useMusicSettings.getState().local.transitionMode
    if (state.status !== 'playing' || transitionMode === 'off' || musicAudioEngine.remotePlaybackActive()) {
      cancelTransition()
      return
    }
    const step = nextInQueue(state.queue, 'auto')
    if (step.at === 'end') {
      if (state.radio) void get().prefetchRadio()
      return
    }
    const track = currentTrack(step.queue)
    if (!track || track.id === currentTrack(state.queue)?.id) return
    if (transitionCandidate?.sourceQueue === state.queue && transitionCandidate.track.id === track.id) return
    cancelTransition()
    const candidate: TransitionCandidate = {
      sourceQueue: state.queue,
      queue: step.queue,
      track,
      sourceUrl: '',
      generation,
      request: null,
    }
    transitionCandidate = candidate
    void resolvePlaybackSource(track).then(async (source) => {
      if (transitionCandidate !== candidate || candidate.generation !== generation) return
      candidate.sourceUrl = source.url
      musicAudioEngine.preload({
        url: source.url,
        autoplay: false,
        volume: get().volume,
        muted: get().muted,
        rate: get().rate,
      })
      const resolved = await resolveTrackLoad(track, source.url, generation, source.offline)
      if (transitionCandidate !== candidate || candidate.generation !== generation) return
      candidate.request = resolved?.request ?? null
    }).catch((error: unknown) => {
      if (transitionCandidate === candidate) transitionCandidate = null
      logger.warn('music/store/player', '[inkstone] Music next-track preparation failed:', error)
    })
  }

  const commitTransition = async (): Promise<boolean> => {
    const candidate = transitionCandidate
    const transitionMode = useMusicSettings.getState().local.transitionMode
    if (transitionMode === 'off') {
      cancelTransition()
      return false
    }
    if (!candidate?.request || candidate.generation !== generation || get().queue !== candidate.sourceQueue) return false
    if (get().status !== 'playing' || musicAudioEngine.remotePlaybackActive()) {
      cancelTransition()
      return false
    }
    if (!musicAudioEngine.canUsePreloaded(candidate.sourceUrl)) return false
    transitionCandidate = null
    const request = {
      ...candidate.request,
      volume: get().volume,
      muted: get().muted,
      rate: get().rate,
    }
    const crossfadeMs = transitionMode === 'crossfade'
      ? Math.min(
        useMusicSettings.getState().local.crossfadeSeconds * 1_000,
        Math.max(0, get().durationMs - get().positionMs),
      )
      : 0
    let committed = false
    const commit = (): boolean => {
      if (candidate.generation !== generation || get().queue !== candidate.sourceQueue || get().status !== 'playing') return false
      generation++
      scrobble.finish(crossfadeMs === 0)
      finishListen(crossfadeMs === 0)
      refreshedStreamTrackId = null
      listen.resetTrack(candidate.track.id)
      set({
        queue: candidate.queue,
        status: 'loading',
        positionMs: 0,
        durationMs: candidate.track.durationMs,
        sourceUrl: candidate.sourceUrl,
        error: null,
        errorDetail: null,
        awaitingGesture: false,
        preview: false,
        streamQuality: candidate.track.sourceQuality || candidate.track.format || '',
        streamGain: 0,
        streamPeak: 0,
        bufferedFraction: 0,
        consecutiveFailures: 0,
      })
      persistPlayer(candidate.queue, 0)
      syncMediaSession(get())
      committed = true
      return true
    }
    try {
      await musicAudioEngine.transition(request, commit, crossfadeMs)
    } catch (error) {
      if (!committed) logger.warn('music/store/player', '[inkstone] Music gapless handoff fell back to the track end:', error)
      return false
    }
    if (!committed) return false
    set({ status: 'playing', consecutiveFailures: 0, error: null, errorDetail: null })
    scrobble.begin(candidate.track)
    syncMediaSession(get())
    prepareTransition()
    return true
  }

  const playCurrent = async (startAtMs?: number): Promise<boolean> => {
    const state = get()
    const track = currentTrack(state.queue)
    if (!track) {
      set({ status: 'idle', sourceUrl: '', error: null, errorDetail: null })
      return false
    }
    const request = ++generation
    cancelTransition()
    let source: { url: string; offline: boolean }
    try {
      source = await resolvePlaybackSource(track)
    } catch (error) {
      if (request !== generation) return false
      return handleFailure(error)
    }
    if (request !== generation) return false
    const sourceUrl = source.url
    set({
      status: 'loading',
      sourceUrl,
      error: null,
      errorDetail: null,
      awaitingGesture: false,
      preview: false,
      streamQuality: track.sourceQuality || track.format || '',
      streamGain: 0,
      streamPeak: 0,
      bufferedFraction: 0,
    })
    const resolved = await resolveTrackLoad(track, sourceUrl, request, source.offline)
    if (!resolved || request !== generation) return false
    const prefs = useMusicSettings.getState().local
    const graphWanted = prefs.eq.enabled || prefs.eq.leveling || prefs.normalize
    if (graphWanted) musicAudioEngine.prepareEqualizer()
    set({ streamQuality: resolved.quality, streamGain: resolved.gainDb, streamPeak: resolved.peak, preview: resolved.preview })
    try {
      await musicAudioEngine.play({ ...resolved.request, startAtMs })
      if (request !== generation) return false
      set({ status: 'playing', consecutiveFailures: 0, error: null, errorDetail: null })
      listen.startTrack(track, startAtMs ?? get().positionMs)
      scrobble.begin(track)
      syncMediaSession(get())
      prepareTransition()
      return true
    } catch (error) {
      if (request !== generation) return false
      return handleFailure(error)
    }
  }

  const applyStep = (step: ReturnType<typeof nextInQueue>, resetFailures: boolean): Promise<boolean> => {
    if (step.at === 'end') {
      if (step.queue.tracks.length === 0) set({ status: 'idle' })
      syncMediaSession(get())
      return Promise.resolve(false)
    }
    const track = currentTrack(step.queue)
    generation++
    scrobble.finish(false)
    finishListen(false)
    cancelTransition()
    musicAudioEngine.stop(true, true)
    refreshedStreamTrackId = null
    set({
      queue: step.queue,
      status: 'loading',
      positionMs: 0,
      durationMs: 0,
      sourceUrl: track ? streamUrlFor(track) : '',
      error: null,
      errorDetail: null,
      awaitingGesture: false,
      ...(resetFailures ? { consecutiveFailures: 0 } : {}),
    })
    persistPlayer(step.queue, 0)
    syncMediaSession(get())
    return playCurrent(step.at === 'restart' ? 0 : undefined)
  }

  const queueActions = createQueueActions({
    get,
    set,
    bumpGeneration: () => { generation++ },
    cancelTransition,
    prepareTransition,
    finishListen,
    scrobbleFinish: (completed) => scrobble.finish(completed),
    playCurrent,
    persistPlayer,
    readPlayerSnapshot,
  })

  bindPlayerEngine({
    get,
    set,
    listen,
    cancelTransition,
    commitTransition,
    prepareTransition,
    handleFailure,
    hasTransitionCandidate: () => transitionCandidate !== null,
    transitionSourceUrl: () => transitionCandidate?.sourceUrl ?? '',
    bumpGeneration: () => { generation++ },
  })

  return {
    queue: emptyQueue(useMusicSettings.getState().local.mode),
    status: 'idle',
    positionMs: 0,
    durationMs: 0,
    volume: useMusicSettings.getState().local.volume,
    muted: useMusicSettings.getState().local.muted,
    rate: useMusicSettings.getState().local.rate,
    error: null,
    errorDetail: null,
    consecutiveFailures: 0,
    awaitingGesture: false,
    preview: false,
    streamQuality: '',
    streamGain: 0,
    streamPeak: 0,
    bufferedFraction: 0,
    sourceUrl: '',
    radio: null,
    radioLoading: false,
    radioFailures: 0,

    setQueue(tracks, options = {}) {
      const state = get()
      radioFeed.invalidate()
      const mode = options.mode ?? state.queue.mode
      const queue = createQueue({
        tracks,
        mode,
        index: options.startIndex,
        trackId: options.startTrackId,
      })
      const track = currentTrack(queue)
      generation++
      scrobble.finish(false)
      finishListen(false)
      cancelTransition()
      musicAudioEngine.stop(false, Boolean(track && options.autoplay))
      refreshedStreamTrackId = null
      set({
        queue,
        status: track ? (options.autoplay ? 'loading' : 'paused') : 'idle',
        positionMs: 0,
        durationMs: track?.durationMs ?? 0,
        sourceUrl: track ? streamUrlFor(track) : '',
        error: null,
        errorDetail: null,
        preview: false,
        streamQuality: '',
        streamGain: 0,
        streamPeak: 0,
        bufferedFraction: 0,
        consecutiveFailures: 0,
        awaitingGesture: false,
        radio: null,
        radioLoading: false,
        radioFailures: 0,
      })
      if (mode !== state.queue.mode) useMusicSettings.getState().setMode(mode)
      persistPlayer(queue, 0)
      syncMediaSession(get())
      if (options.autoplay && track) void playCurrent(options.startAtMs)
      return track
    },

    async playTrack(track, options = {}) {
      if (!track || !track.id) return false
      const state = get()
      radioFeed.invalidate()
      const preferences = useMusicSettings.getState().server
      const autoplay = options.autoplay ?? preferences.autoPlay
      const startAtMs = options.startAtMs === undefined
        ? undefined
        : clamp(options.startAtMs, 0, track.durationMs > 0 ? track.durationMs : Number.MAX_SAFE_INTEGER)
      let queue: MusicQueue
      if (options.queue) {
        // A page can hand the list it rendered with a track that arrived later (a recommendation,
        // a search row). The track has to be in the queue it starts, or the bar and the sound
        // would name different songs.
        const list = options.queue.some((entry) => entry.id === track.id)
          ? options.queue
          : [...options.queue, track]
        queue = createQueue({ tracks: list, mode: state.queue.mode, trackId: track.id })
      } else if (state.queue.tracks.some((entry) => entry.id === track.id)) {
        queue = {
          ...state.queue,
          index: state.queue.tracks.findIndex((entry) => entry.id === track.id),
        }
      } else if (preferences.singleTrackMode === 'append') {
        const appended = appendTrack(state.queue, track)
        queue = { ...appended, index: Math.max(0, appended.tracks.findIndex((entry) => entry.id === track.id)) }
      } else {
        queue = createQueue({ tracks: [track], mode: state.queue.mode, trackId: track.id })
      }
      generation++
      scrobble.finish(false)
      finishListen(false)
      cancelTransition()
      if (!autoplay || musicAudioEngine.remotePlaybackActive()) musicAudioEngine.stop(false, autoplay)
      set({
        queue,
        status: autoplay ? 'loading' : 'paused',
        positionMs: startAtMs ?? 0,
        durationMs: track.durationMs,
        sourceUrl: options.sourceUrl ?? streamUrlFor(track),
        error: null,
        errorDetail: null,
        consecutiveFailures: 0,
        awaitingGesture: !preferences.autoPlay,
        preview: false,
        streamQuality: '',
        streamGain: 0,
        streamPeak: 0,
        bufferedFraction: 0,
        radio: null,
        radioLoading: false,
        radioFailures: 0,
      })
      persistPlayer(queue, startAtMs ?? 0)
      syncMediaSession(get())
      return autoplay ? playCurrent(startAtMs) : false
    },

    startRadio(name, mode, seedProviderId) {
      return radioFeed.startRadio(name, mode, seedProviderId)
    },

    attachRadio(radio) {
      radioFeed.attachRadio(radio)
    },

    detachRadio() {
      radioFeed.detachRadio()
    },

    prefetchRadio() {
      return radioFeed.prefetchRadio()
    },

    radioNext() {
      return radioFeed.radioNext()
    },

    fmTrash() {
      return radioFeed.fmTrash()
    },

    async next(reason = 'user') {
      const state = get()
      if (state.queue.tracks.length === 0) return false
      if (reason === 'user') set({ consecutiveFailures: 0 })
      const queueReason: QueueReason = reason === 'ended' ? 'auto' : reason
      const step = nextInQueue(state.queue, queueReason)
      if (step.at === 'end') {
        if (state.radio) return get().radioNext()
        const continuation = queueContinuationFor(state.queue)
        if (continuation && continuation.hasMore() && !queueContinuationBusy) {
          queueContinuationBusy = true
          try {
            const extra = await continuation.loadNext()
            const latest = get()
            if (latest.queue.tracks[0]?.id === state.queue.tracks[0]?.id) {
              const existing = new Set(latest.queue.tracks.map((track) => track.id))
              const appended = extra.filter((track) => !existing.has(track.id))
              if (appended.length > 0) {
                get().setQueue([...latest.queue.tracks, ...appended], {
                  mode: latest.queue.mode,
                  startTrackId: appended[0]!.id,
                  autoplay: true,
                })
                return true
              }
            }
          } catch {
            if (!continuation.hasMore()) {
              clearQueueContinuation()
              useUi.getState().toast({ title: musicText('music.queue.continue_failed'), tone: 'danger' })
            }
          } finally {
            queueContinuationBusy = false
          }
        } else if (continuation && !continuation.hasMore()) {
          clearQueueContinuation()
          useUi.getState().toast({ title: musicText('music.queue.continue_failed'), tone: 'danger' })
        }
        if (reason === 'ended') {
          set({ status: 'ended', positionMs: state.durationMs })
          persistPlayer(state.queue, state.durationMs)
          syncMediaSession(get())
        }
        return false
      }
      const played = await applyStep(step, reason === 'user')
      void get().prefetchRadio()
      return played
    },

    async prev() {
      const state = get()
      if (state.queue.tracks.length === 0) return false
      if (state.positionMs > RESTART_THRESHOLD_MS) {
        get().seek(0)
        return true
      }
      set({ consecutiveFailures: 0 })
      return applyStep(previousInQueue(state.queue), true)
    },

    async toggle() {
      const state = get()
      if (!currentTrack(state.queue)) return false
      if (state.status === 'playing' || state.status === 'loading') {
        generation++
        cancelTransition()
        scrobble.finish(false)
        musicAudioEngine.pause()
        set({ status: 'paused', awaitingGesture: false })
        syncMediaSession(get())
        persistPlayer(get().queue, get().positionMs)
        return true
      }
      set({ consecutiveFailures: 0, error: null, errorDetail: null })
      // A restored queue is paused with its position saved but no element source yet; pressing play
      // has to start where the reader left off, not at zero.
      const resumeAt = !musicAudioEngine.hasSource() && state.positionMs > 0 ? state.positionMs : undefined
      return playCurrent(resumeAt)
    },

    pause() {
      if (!currentTrack(get().queue)) return
      generation++
      cancelTransition()
      musicAudioEngine.pause()
      set({ status: 'paused', awaitingGesture: false })
      syncMediaSession(get())
      persistPlayer(get().queue, get().positionMs)
    },

    seek(positionMs) {
      const state = get()
      if (!currentTrack(state.queue)) return
      const duration = state.durationMs > 0 ? state.durationMs : currentTrack(state.queue)?.durationMs ?? 0
      const target = duration > 0 ? clamp(positionMs, 0, duration) : Math.max(0, positionMs)
      musicAudioEngine.seek(target)
      set({ positionMs: target })
      syncMediaSession(get())
    },

    seekBy(deltaMs) {
      get().seek(get().positionMs + deltaMs)
    },

    setMode(mode) {
      const state = get()
      const sameMode = mode === state.queue.mode
      // Intelligence is the one mode with a station behind it; pressing it again after a failure is
      // a request to retry, not a no-op.
      if (sameMode && !(mode === 'intelligence' && !state.radio)) return
      if (!sameMode) {
        const queue = setQueueMode(state.queue, mode)
        cancelTransition()
        set({ queue })
        useMusicSettings.getState().setMode(mode)
        persistPlayer(queue, state.positionMs)
        syncMediaSession(get())
      }
      if (mode === 'intelligence') {
        const track = currentTrack(get().queue)
        if (!track) {
          notify(MUSIC_RADIO_ERROR_KEYS.needTrack, 'warning')
          return
        }
        void get().startRadio(musicText('music.mode.intelligence'), 'heart', track.providerId)
        return
      }
      get().detachRadio()
      if (get().status === 'playing') prepareTransition()
    },

    setVolume(volume) {
      const state = get()
      const next = clamp(volume, MUSIC_VOLUME_RANGE.min, MUSIC_VOLUME_RANGE.max)
      musicAudioEngine.setVolume(next)
      set({ volume: next, ...(next > 0 && state.muted ? { muted: false } : {}) })
      if (next > 0 && state.muted) musicAudioEngine.setMuted(false)
      useMusicSettings.getState().setVolume(next)
    },

    setMuted(muted) {
      musicAudioEngine.setMuted(muted)
      set({ muted })
      useMusicSettings.getState().setMuted(muted)
    },

    toggleMute() {
      get().setMuted(!get().muted)
    },

    setRate(rate) {
      const next = clamp(rate, MUSIC_RATE_RANGE.min, MUSIC_RATE_RANGE.max)
      musicAudioEngine.setRate(next)
      set({ rate: next })
      useMusicSettings.getState().setRate(next)
    },

    ...queueActions,
  }
})

/**
 * Write the queue one last time when the document is going away.
 *
 * A named listener rather than an inline arrow: the leave-page guard documents every handler and
 * why it exists, and the pagehide event has no other place to persist a position in flight.
 */
function persistOnPageHide(): void {
  const state = useMusicPlayer.getState()
  persistPlayer(state.queue, musicAudioEngine.currentTimeMs() || state.positionMs)
  revokeOfflineUrls(useSession.getState().user?.id)
}

if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', persistOnPageHide)
}

/** The number the player uses to stop a queue of dead tracks, re-exported for panels. */
export { MAX_CONSECUTIVE_FAILURES }
