import { musicEqualizer } from './eq'
import { logger } from '../logger'

export interface MusicEngineFailure {
  code: number | null
  message: string
}

export interface MusicEngineTime {
  positionMs: number
  durationMs: number
  /** How much of the track the element has buffered, 0..1. */
  bufferedFraction: number
}

interface EngineEvents {
  play: void
  pause: void
  ended: void
  timeupdate: MusicEngineTime
  durationchange: MusicEngineTime
  seeked: MusicEngineTime
  waiting: void
  playing: void
  error: MusicEngineFailure
  remoteplaybackchange: RemotePlaybackState
}

export type MusicEngineEventName = keyof EngineEvents

type Listener<T> = (payload: T) => void

export interface MusicEngineLoadRequest {
  url: string
  autoplay: boolean
  /** Where to start, in milliseconds. Omitted means "wherever the element already is". */
  startAtMs?: number
  volume: number
  muted: boolean
  rate: number
  /** Capture the element into Web Audio only when the equalizer, leveling or normalizing is on. */
  equalizer?: boolean
  /** False when a HEAD probe showed the stream redirecting off-origin; captured audio would be silent. */
  graphAllowed?: boolean
  /** Linear gain from Netease's measured loudness; 1 leaves the track alone. */
  normalizationGain?: number
}

export class MusicPlaybackError extends Error {
  readonly code: number | null

  constructor(message: string, code: number | null = null) {
    super(message)
    this.name = 'MusicPlaybackError'
    this.code = code
  }
}

/** The browser refused to start without a user gesture. Not a broken track, so it must not skip. */
export class MusicAutoplayBlockedError extends MusicPlaybackError {
  constructor(message = 'Autoplay was refused until the reader interacts with the page') {
    super(message)
    this.name = 'MusicAutoplayBlockedError'
  }
}

/** No `Audio` constructor at all: a server render, a test harness, or a locked-down webview. */
export class MusicUnavailableError extends MusicPlaybackError {
  constructor(message = 'This environment has no audio element') {
    super(message)
    this.name = 'MusicUnavailableError'
  }
}

export function isAutoplayBlockedError(error: unknown): boolean {
  return error instanceof MusicAutoplayBlockedError
}

export function isAudioUnavailableError(error: unknown): boolean {
  return error instanceof MusicUnavailableError
}

const MAX_LOAD_ATTEMPTS = 2
const RETRY_DELAY_MS = 250
const LOAD_TIMEOUT_MS = 20_000
const FADE_IN_MS = 260
const FADE_OUT_MS = 180

function failureFrom(error: MediaError | null): MusicEngineFailure {
  return {
    code: error?.code ?? null,
    message: error?.message || 'The audio element stopped with an unknown media error',
  }
}

function clampVolume(value: number): number {
  if (!Number.isFinite(value)) return 1
  return Math.min(1, Math.max(0, value))
}

function clampRate(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 1
  return Math.min(4, Math.max(0.25, value))
}

function absoluteUrl(url: string): string {
  if (typeof window === 'undefined') return url
  try {
    return new URL(url, window.location.href).href
  } catch {
    return url
  }
}

export class MusicAudioEngine {
  private audio: HTMLAudioElement | null = null
  private preloaded: { audio: HTMLAudioElement; url: string } | null = null
  private listeners = new Map<MusicEngineEventName, Set<Listener<unknown>>>()
  private loadGeneration = 0
  private loading = false
  private pendingCancel: ((error: Error) => void) | null = null
  private sinkId = ''
  private volume = 1
  private muted = false
  private rate = 1
  private fadeGeneration = 0
  private fadeFrame = 0
  private sleepFadeCancel: (() => void) | null = null
  private outgoing: HTMLAudioElement | null = null

  subscribe<K extends MusicEngineEventName>(name: K, listener: Listener<EngineEvents[K]>): () => void {
    let set = this.listeners.get(name)
    if (!set) {
      set = new Set()
      this.listeners.set(name, set)
    }
    set.add(listener as Listener<unknown>)
    return () => {
      set?.delete(listener as Listener<unknown>)
    }
  }

  currentTimeMs(): number {
    return this.audio ? this.audio.currentTime * 1000 : 0
  }

  durationMs(): number {
    const duration = this.audio?.duration
    return Number.isFinite(duration) && duration && duration > 0 ? duration * 1000 : 0
  }

  bufferedFraction(): number {
    const audio = this.audio
    if (!audio || !Number.isFinite(audio.duration) || audio.duration <= 0) return 0
    let end = 0
    for (let index = 0; index < audio.buffered.length; index += 1) {
      const rangeEnd = audio.buffered.end(index)
      if (rangeEnd > end) end = rangeEnd
    }
    return Math.min(1, Math.max(0, end / audio.duration))
  }

  hasSource(): boolean {
    return Boolean(this.audio?.src)
  }

  remotePlaybackAvailable(): boolean {
    return Boolean(this.audio?.remote)
  }

  remotePlaybackState(): RemotePlaybackState {
    return this.audio?.remote?.state ?? 'disconnected'
  }

  remotePlaybackActive(): boolean {
    return this.remotePlaybackState() !== 'disconnected'
  }

  async promptRemotePlayback(): Promise<void> {
    const remote = this.audio?.remote
    if (!remote) throw new MusicUnavailableError('Remote playback is not available for this audio element')
    await remote.prompt()
  }

  /** Attach the graph to the element that is already playing, when EQ is switched on mid-track. */
  enableEqualizer(): void {
    if (!this.audio?.src) return
    musicEqualizer.connect(this.audio, this.audio.src)
  }

  /** Resume the graph on the press, before any stream fetch spends the activation. */
  prepareEqualizer(): void {
    musicEqualizer.prepare()
  }

  setNormalizationGain(gain: number): void {
    musicEqualizer.setNormalizationGain(gain, this.audio)
  }

  preload(request: MusicEngineLoadRequest): void {
    if (typeof Audio === 'undefined') return
    const url = absoluteUrl(request.url)
    if (this.preloaded?.url === url) return
    this.clearPreloaded()
    const audio = new Audio()
    audio.preload = 'auto'
    audio.volume = clampVolume(request.volume)
    audio.muted = request.muted
    audio.playbackRate = clampRate(request.rate)
    try {
      audio.src = url
      audio.load()
      this.preloaded = { audio, url }
    } catch (error) {
      logger.warn('music/player/engine', '[inkstone] Music next-track preload failed:', error)
    }
  }

  clearPreload(): void {
    this.clearPreloaded()
  }

  canUsePreloaded(url: string): boolean {
    const preloaded = this.preloaded
    return Boolean(preloaded && preloaded.url === absoluteUrl(url) && !preloaded.audio.error && preloaded.audio.readyState >= 3)
  }

  async transition(request: MusicEngineLoadRequest, commit: () => boolean, crossfadeMs = 0): Promise<void> {
    const source = absoluteUrl(request.url)
    const preloaded = this.preloaded?.url === source ? this.preloaded : null
    if (!preloaded || !this.canUsePreloaded(source)) {
      throw new MusicPlaybackError('The next track is not ready for a gapless handoff')
    }
    const generation = ++this.loadGeneration
    this.cancelFade()
    this.cancelPending(this.replacedError())
    this.volume = clampVolume(request.volume)
    this.muted = request.muted
    this.rate = clampRate(request.rate)
    const previous = this.audio
    const candidate = preloaded.audio
    this.preloaded = null
    candidate.muted = this.muted
    candidate.playbackRate = this.rate
    candidate.volume = 0
    if (request.equalizer && request.graphAllowed !== false) {
      musicEqualizer.connect(candidate, request.url)
      musicEqualizer.setNormalizationGain(request.normalizationGain ?? 1, candidate)
    }
    this.loading = true
    try {
      await this.loadOnce(candidate, source, generation, false)
      if (generation !== this.loadGeneration) throw this.replacedError()
      if (request.startAtMs !== undefined) this.seekElement(candidate, request.startAtMs)
      await this.start(candidate, true, generation, false, true)
      if (generation !== this.loadGeneration) throw this.replacedError()
      let accepted = false
      try {
        accepted = commit()
      } catch (error) {
        logger.warn('music/player/engine', '[inkstone] Music transition commit failed:', error)
      }
      if (!accepted) throw this.replacedError()
      this.audio = candidate
      this.bindAudio(candidate)
      if (previous && previous !== candidate && Number.isFinite(crossfadeMs) && crossfadeMs > 0) {
        this.outgoing = previous
        this.crossfadePair(previous, candidate, crossfadeMs)
      } else {
        candidate.volume = this.volume
        if (previous && previous !== candidate) this.releaseAudio(previous)
      }
    } catch (error) {
      if (this.audio !== candidate) this.releaseAudio(candidate)
      throw error
    } finally {
      if (generation === this.loadGeneration) this.loading = false
    }
  }

  async play(request: MusicEngineLoadRequest): Promise<void> {
    const generation = ++this.loadGeneration
    this.cancelFade()
    this.volume = clampVolume(request.volume)
    this.muted = request.muted
    this.rate = clampRate(request.rate)
    const source = absoluteUrl(request.url)
    const preloaded = this.preloaded?.url === source ? this.preloaded : null
    if (preloaded) {
      this.preloaded = null
      const previous = this.audio
      this.audio = preloaded.audio
      this.bindAudio(preloaded.audio)
      if (previous && previous !== preloaded.audio) this.releaseAudio(previous)
    }
    const audio = this.audio ?? this.element()
    audio.muted = this.muted
    audio.playbackRate = this.rate

    if (request.equalizer && request.graphAllowed !== false) {
      musicEqualizer.connect(audio, request.url)
      musicEqualizer.setNormalizationGain(request.normalizationGain ?? 1, audio)
    }

    if (preloaded) {
      this.loading = true
      try {
        await this.loadOnce(audio, source, generation, false)
      } catch (error) {
        if (generation !== this.loadGeneration) throw this.replacedError()
        await this.loadSource(audio, source, generation)
      } finally {
        if (generation === this.loadGeneration) this.loading = false
      }
    } else {
      const sameSource = audio.src === source && !audio.error && audio.readyState > 0
      if (sameSource) {
        if (request.startAtMs !== undefined) this.seek(request.startAtMs)
        await this.start(audio, request.autoplay, generation)
        return
      }
      audio.volume = this.volume
      await this.loadSource(audio, source, generation)
    }
    if (generation !== this.loadGeneration) throw this.replacedError()
    if (request.startAtMs !== undefined) this.seek(request.startAtMs)
    await this.start(audio, request.autoplay, generation)
  }

  pause(options?: { immediate?: boolean }): void {
    this.loadGeneration++
    this.cancelPending(this.replacedError())
    this.loading = false
    this.cancelFade()
    const audio = this.audio
    if (!audio) return
    if (options?.immediate) {
      audio.volume = this.volume
      if (!audio.paused) audio.pause()
      return
    }
    if (audio.paused) return
    this.fadeTo(audio, 0, FADE_OUT_MS, () => {
      if (this.audio === audio) audio.pause()
    })
  }

  /**
   * Fade the current element to silence and pause it, then restore the engine volume baseline.
   * Ordinary setVolume calls only move the baseline and cannot cancel this fade's pause callback.
   */
  fadeOutAndPause(durationMs: number): Promise<boolean> {
    this.cancelFadeOutAndPause()
    this.cancelFade()
    const audio = this.audio
    if (!audio) return Promise.resolve(false)
    if (audio.paused) {
      audio.volume = this.volume
      return Promise.resolve(true)
    }
    if (durationMs <= 0 || Math.abs(audio.volume) < 0.001) {
      audio.pause()
      audio.volume = this.volume
      return Promise.resolve(audio.paused)
    }
    const from = audio.volume
    return new Promise<boolean>((resolve) => {
      let settled = false
      let timer = 0
      let frame = 0
      const cleanup = (): void => {
        window.clearTimeout(timer)
        if (frame) window.cancelAnimationFrame(frame)
        if (this.fadeFrame === frame) this.fadeFrame = 0
        if (this.sleepFadeCancel === cancel) this.sleepFadeCancel = null
      }
      const cancel = (): void => {
        if (settled) return
        settled = true
        cleanup()
        if (this.audio === audio && !audio.paused) audio.volume = this.volume
        resolve(false)
      }
      const finish = (): void => {
        if (settled) return
        settled = true
        cleanup()
        if (this.audio !== audio) {
          resolve(false)
          return
        }
        audio.volume = 0
        audio.pause()
        audio.volume = this.volume
        resolve(audio.paused)
      }
      this.sleepFadeCancel = cancel
      const start = typeof performance !== 'undefined' ? performance.now() : Date.now()
      const step = (): void => {
        if (settled) return
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
        const progress = Math.min(1, (now - start) / durationMs)
        audio.volume = from * (1 - (0.5 - 0.5 * Math.cos(Math.PI * progress)))
        if (progress >= 1) {
          finish()
          return
        }
        frame = window.requestAnimationFrame(step)
        this.fadeFrame = frame
      }
      frame = window.requestAnimationFrame(step)
      this.fadeFrame = frame
      // Hidden tabs pause animation frames; the timeout still pauses and restores the baseline.
      timer = window.setTimeout(finish, durationMs + 120)
    })
  }

  /** Cancel an in-flight fadeOutAndPause, restoring the element volume without pausing. */
  cancelFadeOutAndPause(): boolean {
    const cancel = this.sleepFadeCancel
    if (!cancel) return false
    cancel()
    return true
  }

  /** Stop the current stream; optionally keep the element alive for a remote source change. */
  stop(preservePreload = false, preserveRemote = false): void {
    this.loadGeneration++
    this.cancelPending(this.replacedError())
    this.loading = false
    this.cancelFade()
    const audio = this.audio
    if (audio && preserveRemote && this.remotePlaybackActive()) {
      audio.pause()
    } else {
      this.audio = null
      if (audio) this.releaseAudio(audio)
    }
    if (!preservePreload) this.clearPreloaded()
  }

  seek(positionMs: number): void {
    if (this.audio) this.seekElement(this.audio, positionMs)
  }

  private seekElement(audio: HTMLAudioElement, positionMs: number): void {
    if (!audio.src || !Number.isFinite(positionMs)) return
    const duration = audio.duration
    const seconds = Math.max(0, positionMs) / 1000
    const target = Number.isFinite(duration) && duration > 0 ? Math.min(duration, seconds) : seconds
    try {
      audio.currentTime = target
    } catch {
      // A seek before metadata exists is rejected by the element; the next load supplies a position.
    }
  }

  setVolume(volume: number): void {
    this.volume = clampVolume(volume)
    if (this.sleepFadeCancel) return
    this.cancelFade()
    if (this.audio) this.audio.volume = this.volume
  }

  setMuted(muted: boolean): void {
    this.muted = muted
    if (this.audio) this.audio.muted = muted
    if (this.outgoing) this.outgoing.muted = muted
  }

  setRate(rate: number): void {
    this.rate = clampRate(rate)
    if (this.audio) this.audio.playbackRate = this.rate
    if (this.outgoing) this.outgoing.playbackRate = this.rate
  }

  private element(): HTMLAudioElement {
    if (this.audio) return this.audio
    if (typeof Audio === 'undefined') throw new MusicUnavailableError()
    const audio = new Audio()
    audio.preload = 'metadata'
    audio.volume = this.volume
    audio.muted = this.muted
    audio.playbackRate = this.rate
    this.bindAudio(audio)
    this.audio = audio
    return audio
  }

  private bindAudio(audio: HTMLAudioElement): void {
    this.applySinkId(audio)
    const active = (): boolean => this.audio === audio
    audio.addEventListener('play', () => {
      if (!active() || audio.paused) return
      this.emit('play', undefined)
    })
    audio.addEventListener('pause', () => {
      if (!active() || !audio.paused || audio.ended) return
      this.emit('pause', undefined)
    })
    audio.addEventListener('ended', () => {
      if (active()) this.emit('ended', undefined)
    })
    audio.addEventListener('timeupdate', () => {
      if (active()) this.emit('timeupdate', this.time())
    })
    audio.addEventListener('durationchange', () => {
      if (active()) this.emit('durationchange', this.time())
    })
    audio.addEventListener('seeked', () => {
      if (active()) this.emit('seeked', this.time())
    })
    audio.addEventListener('waiting', () => {
      if (active()) this.emit('waiting', undefined)
    })
    audio.addEventListener('playing', () => {
      if (active()) this.emit('playing', undefined)
    })
    audio.addEventListener('error', () => {
      if (!active() || this.loading) return
      this.emit('error', failureFrom(audio.error))
    })
    audio.remote?.addEventListener?.('statechange', () => {
      if (active()) this.emit('remoteplaybackchange', audio.remote?.state ?? 'disconnected')
    })
  }

  private releaseAudio(audio: HTMLAudioElement): void {
    audio.pause()
    musicEqualizer.release(audio)
    audio.removeAttribute('src')
    audio.load()
  }

  private clearPreloaded(): void {
    const preloaded = this.preloaded
    this.preloaded = null
    if (preloaded) this.releaseAudio(preloaded.audio)
  }

  private time(): MusicEngineTime {
    return {
      positionMs: this.currentTimeMs(),
      durationMs: this.durationMs(),
      bufferedFraction: this.bufferedFraction(),
    }
  }

  private cancelFade(): void {
    this.fadeGeneration++
    if (this.fadeFrame) {
      window.cancelAnimationFrame(this.fadeFrame)
      this.fadeFrame = 0
    }
    const cancelSleepFade = this.sleepFadeCancel
    this.sleepFadeCancel = null
    cancelSleepFade?.()
    const outgoing = this.outgoing
    this.outgoing = null
    if (outgoing && outgoing !== this.audio) this.releaseAudio(outgoing)
  }

  private crossfadePair(outgoing: HTMLAudioElement, incoming: HTMLAudioElement, durationMs: number): void {
    const fromOutgoing = outgoing.volume
    const targetIncoming = this.volume
    incoming.volume = 0
    const generation = ++this.fadeGeneration
    let finished = false
    const finish = (): void => {
      if (finished || generation !== this.fadeGeneration) return
      finished = true
      incoming.volume = targetIncoming
      outgoing.volume = 0
      this.fadeFrame = 0
      this.outgoing = null
      this.releaseAudio(outgoing)
    }
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const step = (): void => {
      if (finished || generation !== this.fadeGeneration) return
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
      const progress = Math.min(1, (now - start) / durationMs)
      const eased = 0.5 - 0.5 * Math.cos(Math.PI * progress)
      outgoing.volume = fromOutgoing * (1 - eased)
      incoming.volume = targetIncoming * eased
      if (progress < 1) {
        this.fadeFrame = window.requestAnimationFrame(step)
        return
      }
      finish()
    }
    this.fadeFrame = window.requestAnimationFrame(step)
    window.setTimeout(finish, durationMs + 120)
  }

  private fadeTo(audio: HTMLAudioElement, to: number, durationMs: number, done?: () => void): void {
    const from = audio.volume
    if (Math.abs(from - to) < 0.001 || durationMs <= 0) {
      audio.volume = to
      done?.()
      return
    }
    const generation = ++this.fadeGeneration
    let finished = false
    const finish = (): void => {
      if (finished || generation !== this.fadeGeneration) return
      finished = true
      audio.volume = to
      this.fadeFrame = 0
      done?.()
    }
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now()
    const step = (): void => {
      if (finished || generation !== this.fadeGeneration) return
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now()
      const progress = Math.min(1, (now - start) / durationMs)
      audio.volume = from + (to - from) * (0.5 - 0.5 * Math.cos(Math.PI * progress))
      if (progress < 1) {
        this.fadeFrame = window.requestAnimationFrame(step)
        return
      }
      finish()
    }
    this.fadeFrame = window.requestAnimationFrame(step)
    // A hidden tab pauses animation frames; without this the element would stay at the fade's
    // starting volume (often zero) for as long as the tab stays out of sight.
    window.setTimeout(finish, durationMs + 120)
  }

  private async loadSource(audio: HTMLAudioElement, source: string, generation: number): Promise<void> {
    this.loading = true
    try {
      let lastError: unknown
      for (let attempt = 1; attempt <= MAX_LOAD_ATTEMPTS; attempt++) {
        try {
          await this.loadOnce(audio, source, generation)
          return
        } catch (error) {
          lastError = error
          if (generation !== this.loadGeneration) throw this.replacedError()
          if (attempt < MAX_LOAD_ATTEMPTS) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, RETRY_DELAY_MS))
            if (generation !== this.loadGeneration) throw this.replacedError()
          }
        }
      }
      throw lastError instanceof Error ? lastError : new MusicPlaybackError('The audio source could not be loaded')
    } finally {
      if (generation === this.loadGeneration) this.loading = false
    }
  }

  private loadOnce(audio: HTMLAudioElement, source: string, generation: number, assignSource = true): Promise<void> {
    this.cancelPending(this.replacedError())
    if (!assignSource && audio.error) {
      const failure = failureFrom(audio.error)
      return Promise.reject(new MusicPlaybackError(failure.message, failure.code))
    }
    if (!assignSource && audio.readyState >= 2) return Promise.resolve()
    return new Promise<void>((resolve, reject) => {
      let settled = false
      let timer = 0
      const cleanup = (): void => {
        window.clearTimeout(timer)
        audio.removeEventListener('loadedmetadata', onReady)
        audio.removeEventListener('canplay', onReady)
        audio.removeEventListener('error', onError)
        if (this.pendingCancel === cancel) this.pendingCancel = null
      }
      const finish = (error?: Error): void => {
        if (settled) return
        settled = true
        cleanup()
        if (error) reject(error)
        else resolve()
      }
      const cancel = (error: Error): void => finish(error)
      const onReady = (): void => {
        if (generation !== this.loadGeneration) finish(this.replacedError())
        else finish()
      }
      const onError = (): void => {
        if (generation !== this.loadGeneration) {
          finish(this.replacedError())
          return
        }
        const failure = failureFrom(audio.error)
        finish(new MusicPlaybackError(failure.message, failure.code))
      }
      this.pendingCancel = cancel
      timer = window.setTimeout(
        () => finish(new MusicPlaybackError('The audio source did not become playable in time')),
        LOAD_TIMEOUT_MS,
      )
      // `preload='metadata'` promises metadata, not `canplay`. Readiness is either signal; the play
      // call below buffers the rest and reports its own failure if the stream cannot continue.
      audio.addEventListener('loadedmetadata', onReady)
      audio.addEventListener('canplay', onReady)
      audio.addEventListener('error', onError)
      if (assignSource) {
        try {
          audio.src = source
          audio.load()
        } catch (error) {
          finish(error instanceof Error ? error : new MusicPlaybackError('The audio source could not be assigned'))
        }
      }
    })
  }

  private async start(audio: HTMLAudioElement, autoplay: boolean, generation: number, fadeIn = true, holdVolume = false): Promise<void> {
    if (generation !== this.loadGeneration) throw this.replacedError()
    await musicEqualizer.resume()
    if (generation !== this.loadGeneration) throw this.replacedError()
    if (!autoplay) {
      audio.volume = this.volume
      audio.pause()
      return
    }
    const canFade = fadeIn && (typeof document === 'undefined' || !document.hidden)
    audio.volume = canFade || holdVolume ? 0 : this.volume
    try {
      await audio.play()
    } catch (error) {
      if (generation !== this.loadGeneration) throw this.replacedError()
      if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError')) {
        throw new MusicAutoplayBlockedError(error.message)
      }
      throw error instanceof MusicPlaybackError
        ? error
        : new MusicPlaybackError(error instanceof Error ? error.message : 'The browser refused to play the track')
    }
    if (generation === this.loadGeneration && !holdVolume) {
      if (canFade) this.fadeTo(audio, this.volume, FADE_IN_MS)
      else audio.volume = this.volume
    }
  }

  private cancelPending(error: Error): void {
    const cancel = this.pendingCancel
    this.pendingCancel = null
    cancel?.(error)
  }

  /** Routes playback to a chosen audio output device; returns false when this browser cannot. */
  async setSinkId(deviceId: string): Promise<boolean> {
    this.sinkId = deviceId
    const elements = [this.audio, this.preloaded?.audio].filter((audio): audio is HTMLAudioElement => Boolean(audio))
    if (elements.length === 0) return this.supportsSinkSelection()
    let applied = false
    for (const audio of elements) {
      if (await this.applySinkId(audio)) applied = true
    }
    return applied
  }

  private supportsSinkSelection(): boolean {
    const probe = typeof Audio === 'undefined' ? null : new Audio()
    return Boolean(probe && typeof (probe as HTMLAudioElement & { setSinkId?: unknown }).setSinkId === 'function')
  }

  private async applySinkId(audio: HTMLAudioElement): Promise<boolean> {
    const sinkable = audio as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> }
    if (typeof sinkable.setSinkId !== 'function') return false
    try {
      await sinkable.setSinkId(this.sinkId)
      return true
    } catch {
      return false
    }
  }

  private replacedError(): MusicPlaybackError {
    return new MusicPlaybackError('The audio load was replaced by a newer request')
  }

  private emit<K extends MusicEngineEventName>(name: K, payload: EngineEvents[K]): void {
    const set = this.listeners.get(name)
    if (!set) return
    for (const listener of set) {
      try {
        listener(payload)
      } catch (error) {
        logger.warn('music/player/engine', '[inkstone] A music engine subscriber failed:', error)
        // One subscriber failing must not stop the others or the audio element's own event handler.
      }
    }
  }
}

export const musicAudioEngine = new MusicAudioEngine()
