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
import { musicArtistNames } from '@shared/music/format'
import type { MusicPlayMode, MusicTrack } from '@shared/music/model'
import type { MusicScrobbleKind } from '@shared/music/scrobble'
import { ApiError } from '../../../lib/api'
import { randomLocalId } from '../../../lib/random-id'
import { IS_DEMO_MODE } from '../../../lib/runtime'
import { useSession } from '../../../store/session'
import { musicApi } from '../api'
import { getOfflinePlaybackUrl, OfflineStorageError, revokeOfflineUrls } from '../offline/store'
import { musicText } from '../components/labels'
import {
  MAX_CONSECUTIVE_FAILURES,
  RESTART_THRESHOLD_MS,
  addNextTrack,
  appendTrack,
  createQueue,
  currentTrack,
  emptyQueue,
  failureLimitReached,
  nextInQueue,
  previousInQueue,
  removeTrackFromQueue,
  restoreQueue,
  setQueueMode,
  type MusicQueue,
  type QueueReason,
} from '../player/queue'
import {
  MusicPlaybackError,
  isAudioUnavailableError,
  isAutoplayBlockedError,
  musicAudioEngine,
  type MusicEngineFailure,
  type MusicEngineLoadRequest,
} from '../player/engine'
import { streamStaysSameOrigin } from '../player/eq'
import {
  bindMediaSessionHandlers,
  updateMediaSessionMetadata,
  updateMediaSessionPlaybackState,
  updateMediaSessionPosition,
} from '../player/media-session'
import {
  appendRadioTracks,
  nextFmTracks,
  nextHeartTracks,
  playableFilter,
  sanitizeRadio,
  type MusicRadioMode,
  type MusicRadioState,
} from '../radio/radio-feed'
import { MUSIC_RATE_RANGE, MUSIC_VOLUME_RANGE, useMusicSettings } from './settings'
import { useMusicLibrary } from './library'
import { musicSourceOverride } from '../player/source-overrides'
import { notifyMusicPlayer as notify } from '../player/notices'

const STORAGE_KEY = IS_DEMO_MODE ? 'inkstone.demo.music.player' : 'inkstone.music.player'

/**
 * Keep a bounded window around the current track. A huge playlist must not evict unrelated origin
 * storage or leave an older, unrelated queue as the restore snapshot.
 */
const MAX_PERSISTED_QUEUE_TRACKS = 500
const STREAM_PROBE_TIMEOUT_MS = 1_500
const GAPLESS_LEAD_MS = 500
const SCROBBLE_MIN_LISTEN_MS = 30_000
const SCROBBLE_MAX_DURATION_MS = 24 * 60 * 60 * 1000

export type MusicPlaybackStatus = 'idle' | 'loading' | 'playing' | 'paused' | 'ended' | 'error'

export const MUSIC_PLAYER_ERROR_KEYS = {
  playback: 'music.player.error.playback',
  autoplay: 'music.player.error.autoplay',
  unsupported: 'music.player.error.unsupported',
} as const

export interface MusicPlaybackErrorState {
  key: string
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
} as const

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
  error: string | null
  errorDetail: string | null
  consecutiveFailures: number
  /** A restored queue waits for a press: autoplay policy is not a failure to hide. */
  awaitingGesture: boolean
  /** The provider only offered a trial clip for the current track. */
  preview: boolean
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
  pause: () => void
  seek: (positionMs: number) => void
  seekBy: (deltaMs: number) => void
  setMode: (mode: MusicPlayMode) => void
  setVolume: (volume: number) => void
  setMuted: (muted: boolean) => void
  toggleMute: () => void
  setRate: (rate: number) => void
  removeFromQueue: (trackId: string) => Promise<boolean>
  /** Replace a queue row after its snapshot changed, such as when an imported file's tags were read. */
  updateTrackSnapshot: (track: MusicTrack) => void
  addNext: (track: MusicTrack) => void
  appendToQueue: (track: MusicTrack) => void
  restore: () => boolean
}

export function selectCurrentTrack(state: Pick<MusicPlayerState, 'queue'>): MusicTrack | null {
  return currentTrack(state.queue)
}

function streamUrlFor(track: MusicTrack): string {
  return musicSourceOverride(track.id) ?? `/api/music/media/stream/${encodeURIComponent(track.id)}`
}

function coverUrlFor(track: MusicTrack): string {
  if (track.coverUrl && /^(?:https?:|\/|data:)/i.test(track.coverUrl)) return track.coverUrl
  return `/api/music/media/cover/${encodeURIComponent(track.id)}`
}

function clamp(value: number, min: number, max: number): number {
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

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function playbackErrorKey(error: unknown): string {
  if (isAutoplayBlockedError(error)) return MUSIC_PLAYER_ERROR_KEYS.autoplay
  if (isAudioUnavailableError(error)) return MUSIC_PLAYER_ERROR_KEYS.unsupported
  return MUSIC_PLAYER_ERROR_KEYS.playback
}

interface PersistedPlayer {
  version: 1
  queue: MusicQueue
  positionMs: number
  /** Absent when the queue is a fixed list; a hand-edited record is sanitized on restore. */
  radio?: MusicRadioState
}

interface TransitionCandidate {
  sourceQueue: MusicQueue
  queue: MusicQueue
  track: MusicTrack
  sourceUrl: string
  generation: number
  request: MusicEngineLoadRequest | null
}

interface ResolvedTrackLoad {
  request: MusicEngineLoadRequest
  quality: string
  gainDb: number
  peak: number
  preview: boolean
}

function persistPlayer(queue: MusicQueue, positionMs: number): void {
  if (typeof localStorage === 'undefined') return
  const start = Math.max(0, Math.min(queue.index - Math.floor(MAX_PERSISTED_QUEUE_TRACKS / 2), queue.tracks.length - MAX_PERSISTED_QUEUE_TRACKS))
  const tracks = queue.tracks.length > MAX_PERSISTED_QUEUE_TRACKS
    ? queue.tracks.slice(start, start + MAX_PERSISTED_QUEUE_TRACKS)
    : queue.tracks
  const persistedQueue = tracks === queue.tracks ? queue : { ...queue, tracks, index: queue.index - start, original: null }
  const radio = useMusicPlayer.getState().radio
  const snapshot: PersistedPlayer = {
    version: 1,
    queue: persistedQueue,
    positionMs,
    ...(radio ? { radio } : {}),
  }
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(snapshot))
  } catch {
    // Private mode or a full origin quota. Playback continues; the next launch simply starts with
    // an empty queue instead of the one this session had.
  }
}

function fetchRadioTracks(radio: MusicRadioState, currentProviderId: string | undefined): Promise<MusicTrack[]> {
  if (radio.mode === 'heart') {
    const providerId = currentProviderId ?? radio.seedProviderId
    if (!providerId) return Promise.reject(new Error('Heart mode has no starting track'))
    return nextHeartTracks(providerId, radio.seedProviderId ?? providerId)
  }
  return nextFmTracks(radio.mode)
}

function readPlayerSnapshot(): PersistedPlayer | null {
  if (typeof localStorage === 'undefined') return null
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as Partial<PersistedPlayer>
    if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed.queue as MusicQueue | undefined)?.tracks)) {
      return null
    }
    const radio = sanitizeRadio(parsed.radio)
    return {
      version: 1,
      queue: parsed.queue as MusicQueue,
      positionMs: typeof parsed.positionMs === 'number' ? parsed.positionMs : 0,
      ...(radio ? { radio } : {}),
    }
  } catch {
    // A half-written record is discarded; restore falls back to the saved preferences.
    return null
  }
}

function mediaPlaybackState(status: MusicPlaybackStatus): 'none' | 'paused' | 'playing' {
  if (status === 'playing') return 'playing'
  if (status === 'idle') return 'none'
  return 'paused'
}

function syncMediaSession(state: Pick<MusicPlayerState, 'queue' | 'status' | 'positionMs' | 'durationMs' | 'rate'>): void {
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

export const useMusicPlayer = create<MusicPlayerState>((set, get) => {
  /** Increments whenever the track the element should hold changes; stale loads compare against it. */
  let generation = 0
  let refreshedStreamTrackId: string | null = null
  let lastMediaPositionUpdate = 0
  let listenTrackId: string | null = null
  let listenPositionMs = 0
  let listenRecorded = false
  /** One id per playback instance keeps retries idempotent without merging later replays. */
  let scrobblePlaybackId: string | null = null
  let scrobbleTrackId: string | null = null
  let scrobblePlayedAt = 0
  let scrobbleDurationMs = 0
  let scrobblePositionMs = 0
  /** Invalidates a station request whose answer arrived after the reader left that station. */
  let radioRequest = 0
  /** One feed request at a time; next and prefetch share the batch instead of fetching twice. */
  let feedRequest: Promise<MusicTrack[]> | null = null
  let transitionCandidate: TransitionCandidate | null = null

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
    radioRequest++
    feedRequest = null
    set({ radio: null, radioLoading: false, radioFailures: 0 })
    persistPlayer(get().queue, get().positionMs)
    notify(MUSIC_RADIO_ERROR_KEYS.stopped, 'warning')
  }

  const queueMusicScrobble = (
    trackId: string,
    playbackId: string,
    kind: MusicScrobbleKind,
    playedAt: number,
    durationMs: number,
  ): void => {
    void musicApi.postScrobbleEvent({
      trackId,
      eventId: `${playbackId}:${kind}`,
      kind,
      playedAt,
      durationMs,
    }).catch(() => {
      // Scrobbling is a best-effort background write. A refused or offline request must never stop
      // playback; events accepted by the server remain visible in settings with their delivery status.
    })
  }

  const beginMusicScrobble = (track: MusicTrack): void => {
    const durationMs = Math.floor(get().durationMs || track.durationMs)
    scrobblePlaybackId = null
    scrobbleTrackId = null
    scrobblePlayedAt = 0
    scrobbleDurationMs = 0
    scrobblePositionMs = 0
    if (!Number.isSafeInteger(durationMs) || durationMs <= 0 || durationMs > SCROBBLE_MAX_DURATION_MS) return
    const playbackId = randomLocalId('music')
    const playedAt = Date.now()
    scrobblePlaybackId = playbackId
    scrobbleTrackId = track.id
    scrobblePlayedAt = playedAt
    scrobbleDurationMs = durationMs
    queueMusicScrobble(track.id, playbackId, 'now-playing', playedAt, durationMs)
  }

  const finishMusicScrobble = (completed = false): void => {
    const trackId = scrobbleTrackId
    const positionMs = scrobblePositionMs
    const playbackId = scrobblePlaybackId
    const playedAt = scrobblePlayedAt
    const durationMs = scrobbleDurationMs
    scrobblePlaybackId = null
    scrobbleTrackId = null
    scrobblePlayedAt = 0
    scrobbleDurationMs = 0
    scrobblePositionMs = 0
    if (!trackId || !playbackId || (!completed && positionMs < SCROBBLE_MIN_LISTEN_MS)) return
    const track = currentTrack(get().queue)
    if (!track || track.id !== trackId) return
    queueMusicScrobble(trackId, playbackId, 'scrobble', playedAt, durationMs)
  }

  const finishListen = (completed = false): void => {
    const trackId = listenTrackId
    const durationPlayed = listenPositionMs
    listenTrackId = null
    listenPositionMs = 0
    if (listenRecorded) return
    listenRecorded = false
    if (!trackId || (!completed && durationPlayed < 30_000)) return
    const track = currentTrack(get().queue)
    if (!track || track.id !== trackId) return
    listenRecorded = true
    void useMusicLibrary.getState().recordHistory({
      track,
      durationPlayed,
      completed,
      contextType: 'player',
    })
  }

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
      musicAudioEngine.stop()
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
    finishMusicScrobble(false)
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
        console.warn('[inkstone] Offline music lookup failed; using the network stream:', error)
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
        console.warn('[inkstone] Music track metadata could not be saved before playback:', error)
      }
    }
    if (requestGeneration !== generation) return null
    let quality = track.sourceQuality || track.format || ''
    let gainDb = track.gainDb ?? 0
    let peak = track.peak ?? 0
    let preview = false
    let graphAllowed = true
    if (!offline && track.provider === 'netease' && !track.r2Key) {
      try {
        const response = await musicApi.mediaProbe(sourceUrl, {
          method: 'HEAD',
          signal: AbortSignal.timeout(STREAM_PROBE_TIMEOUT_MS),
        })
        await response.body?.cancel().catch((error: unknown) => {
          console.warn('[inkstone] Music stream probe body could not be cancelled:', error)
        })
        if (graphWanted) graphAllowed = response.ok && streamStaysSameOrigin(response.url, window.location.origin)
        quality = response.headers.get('x-music-quality') || quality
        gainDb = Number(response.headers.get('x-music-gain') ?? 0)
        peak = Number(response.headers.get('x-music-peak') ?? 0)
        preview = response.headers.get('x-music-free-trial') === '1'
      } catch (error) {
        if (graphWanted) graphAllowed = false
        console.warn('[inkstone] Music preview probe failed:', error)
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
      console.warn('[inkstone] Music next-track preparation failed:', error)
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
      finishMusicScrobble(crossfadeMs === 0)
      finishListen(crossfadeMs === 0)
      refreshedStreamTrackId = null
      listenTrackId = candidate.track.id
      listenPositionMs = 0
      listenRecorded = false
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
      if (!committed) console.warn('[inkstone] Music gapless handoff fell back to the track end:', error)
      return false
    }
    if (!committed) return false
    set({ status: 'playing', consecutiveFailures: 0, error: null, errorDetail: null })
    beginMusicScrobble(candidate.track)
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
      if (listenTrackId !== track.id || listenRecorded) {
        listenTrackId = track.id
        listenPositionMs = startAtMs ?? get().positionMs
        listenRecorded = false
      }
      beginMusicScrobble(track)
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
    finishMusicScrobble(false)
    finishListen(false)
    cancelTransition()
    musicAudioEngine.stop(true)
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

  musicAudioEngine.subscribe('timeupdate', ({ positionMs, durationMs, bufferedFraction }) => {
    set({ positionMs, durationMs, bufferedFraction })
    if (listenTrackId && currentTrack(get().queue)?.id === listenTrackId) {
      listenPositionMs = Math.max(listenPositionMs, positionMs)
    }
    if (scrobbleTrackId && currentTrack(get().queue)?.id === scrobbleTrackId) {
      scrobblePositionMs = Math.max(scrobblePositionMs, positionMs)
    }
    const state = get()
    if (state.status === 'playing' && transitionCandidate && durationMs > 0) {
      if (musicAudioEngine.remotePlaybackActive()) {
        cancelTransition()
      } else {
        const remaining = durationMs - positionMs
        const preferences = useMusicSettings.getState().local
        const configuredLead = preferences.transitionMode === 'crossfade'
          ? preferences.crossfadeSeconds * 1_000
          : GAPLESS_LEAD_MS
        const lead = Math.min(configuredLead, durationMs / 2)
        if (remaining <= lead && remaining > 0 && musicAudioEngine.canUsePreloaded(transitionCandidate.sourceUrl)) {
          void commitTransition()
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
    if (!track || listenTrackId !== track.id) return
    const measured = Math.floor(durationMs)
    if (!Number.isSafeInteger(measured) || measured <= 0 || measured > SCROBBLE_MAX_DURATION_MS) return
    if (scrobbleTrackId === track.id) scrobbleDurationMs = measured
    else if (get().status === 'playing' && !scrobblePlaybackId) beginMusicScrobble(track)
  })
  musicAudioEngine.subscribe('seeked', ({ positionMs, durationMs, bufferedFraction }) => {
    set({ positionMs, durationMs, bufferedFraction })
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
    syncMediaSession(get())
  })
  musicAudioEngine.subscribe('waiting', () => {
    if (get().status === 'playing' || get().status === 'loading') set({ status: 'loading' })
  })
  musicAudioEngine.subscribe('pause', () => {
    finishListen(false)
    const status = get().status
    if (status === 'loading' || status === 'ended' || status === 'error' || status === 'idle') return
    set({ status: 'paused' })
    syncMediaSession(get())
  })
  musicAudioEngine.subscribe('ended', () => {
    cancelTransition()
    finishMusicScrobble(true)
    finishListen(true)
    void get().next('ended')
  })
  musicAudioEngine.subscribe('error', (failure: MusicEngineFailure) => {
    if (!currentTrack(get().queue)) return
    const status = get().status
    if (status === 'playing' || status === 'loading') {
      void handleFailure(new MusicPlaybackError(failure.message, failure.code))
      return
    }
    set({
      status: 'error',
      error: MUSIC_PLAYER_ERROR_KEYS.playback,
      errorDetail: failure.message,
    })
    syncMediaSession(get())
  })

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => finishListen(false))
  }

  bindMediaSessionHandlers({
    play: () => {
      const status = get().status
      if (status !== 'playing' && status !== 'loading') void get().toggle()
    },
    pause: () => {
      const status = get().status
      if (status === 'playing' || status === 'loading') void get().toggle()
    },
    stop: () => {
      generation++
      cancelTransition()
      musicAudioEngine.pause()
      set({ status: get().status === 'idle' ? 'idle' : 'paused', awaitingGesture: false })
      syncMediaSession(get())
    },
    next: () => { void get().next('user') },
    previous: () => { void get().prev() },
    seek: (positionMs) => get().seek(positionMs),
    seekBy: (deltaMs) => get().seek(get().positionMs + deltaMs),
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
      radioRequest++
      feedRequest = null
      const mode = options.mode ?? state.queue.mode
      const queue = createQueue({
        tracks,
        mode,
        index: options.startIndex,
        trackId: options.startTrackId,
      })
      const track = currentTrack(queue)
      generation++
      finishMusicScrobble(false)
      finishListen(false)
      cancelTransition()
      musicAudioEngine.stop()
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
      radioRequest++
      feedRequest = null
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
      finishMusicScrobble(false)
      finishListen(false)
      cancelTransition()
      if (!autoplay) musicAudioEngine.stop()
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

    async startRadio(name, mode, seedProviderId) {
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
        persistPlayer(get().queue, 0)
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
    },

    attachRadio(radio) {
      const clean = sanitizeRadio(radio)
      if (!clean) return
      radioRequest++
      feedRequest = null
      set({ radio: clean, radioLoading: false, radioFailures: 0 })
      persistPlayer(get().queue, get().positionMs)
    },

    detachRadio() {
      // Invalidate a station still being requested even when no station is attached yet.
      radioRequest++
      feedRequest = null
      if (!get().radio && !get().radioLoading) return
      set({ radio: null, radioLoading: false, radioFailures: 0 })
      persistPlayer(get().queue, get().positionMs)
    },

    async prefetchRadio() {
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
        persistPlayer(queue, get().positionMs)
        prepareTransition()
      } catch (error) {
        if (request !== radioRequest) return
        const failures = get().radioFailures + 1
        set({ radioFailures: failures })
        // Prefetch is best effort: a bad beat is logged and the station is tried again near the
        // next end. Five in a row release the station instead of warning on every track.
        console.warn('[inkstone] Music radio prefetch failed:', error)
        if (failures >= MAX_CONSECUTIVE_FAILURES) stopRadioFeed()
      } finally {
        if (request === radioRequest) set({ radioLoading: false })
      }
    },

    async radioNext() {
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
          persistPlayer(grown, get().positionMs)
          syncMediaSession(get())
          return false
        }
        return applyStep(step, false)
      } catch (error) {
        if (request !== radioRequest) return false
        const failures = get().radioFailures + 1
        set({ radioLoading: false, radioFailures: failures, status: 'ended' })
        persistPlayer(get().queue, get().positionMs)
        syncMediaSession(get())
        console.warn('[inkstone] Music radio feed failed:', error)
        if (failures >= MAX_CONSECUTIVE_FAILURES) {
          stopRadioFeed()
          set({ status: 'ended' })
        } else {
          notify(MUSIC_RADIO_ERROR_KEYS.feed, 'warning', describe(error))
        }
        return false
      }
    },

    async fmTrash() {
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
    },

    async next(reason = 'user') {
      const state = get()
      if (state.queue.tracks.length === 0) return false
      if (reason === 'user') set({ consecutiveFailures: 0 })
      const queueReason: QueueReason = reason === 'ended' ? 'auto' : reason
      const step = nextInQueue(state.queue, queueReason)
      if (step.at === 'end') {
        if (state.radio) return get().radioNext()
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
        finishMusicScrobble(false)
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

    async removeFromQueue(trackId) {
      const state = get()
      const removal = removeTrackFromQueue(state.queue, trackId)
      if (!removal.found) return false
      cancelTransition()
      const wasActive = state.status === 'playing' || state.status === 'loading'
      if (!removal.queue.tracks.length) {
        generation++
        finishMusicScrobble(false)
        finishListen(false)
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
        persistPlayer(removal.queue, 0)
        syncMediaSession(get())
        return false
      }
      const track = currentTrack(removal.queue)
      if (removal.removedCurrent) {
        generation++
        finishMusicScrobble(false)
        finishListen(false)
        musicAudioEngine.stop()
        set({
          queue: removal.queue,
          status: wasActive ? 'loading' : 'paused',
          positionMs: 0,
          durationMs: track?.durationMs ?? 0,
          sourceUrl: track ? streamUrlFor(track) : '',
          error: null,
          errorDetail: null,
        })
        persistPlayer(removal.queue, 0)
        syncMediaSession(get())
        if (wasActive) return playCurrent()
        return true
      }
      set({ queue: removal.queue })
      persistPlayer(removal.queue, state.positionMs)
      syncMediaSession(get())
      if (wasActive) prepareTransition()
      return true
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
      cancelTransition()
      set({
        queue,
        ...(isCurrent && state.durationMs === 0 && track.durationMs > 0
          ? { durationMs: track.durationMs }
          : {}),
      })
      persistPlayer(queue, state.positionMs)
      if (isCurrent) syncMediaSession(get())
      if (state.status === 'playing') prepareTransition()
    },

    appendToQueue(track) {
      const state = get()
      const wasEmpty = state.queue.tracks.length === 0
      const queue = appendTrack(state.queue, track)
      if (queue === state.queue) return
      cancelTransition()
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
      persistPlayer(queue, wasEmpty ? 0 : state.positionMs)
      syncMediaSession(get())
      if (!wasEmpty && state.status === 'playing') prepareTransition()
    },

    addNext(track) {
      const state = get()
      const wasEmpty = state.queue.tracks.length === 0
      const queue = addNextTrack(state.queue, track)
      if (queue === state.queue) return
      cancelTransition()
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
      persistPlayer(queue, get().positionMs)
      if (wasEmpty) syncMediaSession(get())
      else if (state.status === 'playing') prepareTransition()
    },

    restore() {
      if (get().queue.tracks.length > 0) return false
      const local = useMusicSettings.getState().local
      musicAudioEngine.setVolume(local.volume)
      musicAudioEngine.setMuted(local.muted)
      musicAudioEngine.setRate(local.rate)
      const snapshot = readPlayerSnapshot()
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
      const queue = restoreQueue(snapshot.queue, local.mode)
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
