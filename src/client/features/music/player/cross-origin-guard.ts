/**
 * Runtime guard against WebAudio graph capture of cross-origin redirected streams.
 *
 * Once an HTMLAudioElement is attached to a MediaElementAudioSourceNode, a redirect to a CDN without
 * CORS headers makes the browser render the captured graph as silence. A captured element cannot be
 * detached from that source node, so the only safe recovery is a fresh uncaptured element playing in
 * direct mode (never connected back to the graph) at the same position, rate and volume.
 */
import { musicEqualizer, streamStaysSameOrigin } from './eq'
import { logger } from '../logger'
import type { MusicEngineFailure, MusicEngineLoadRequest } from './engine'

export interface CrossOriginEngineHost {
  audio: HTMLAudioElement | null
  volume: number
  muted: boolean
  rate: number
  loadGeneration: number
  emit(name: 'error', payload: MusicEngineFailure): void
  releaseAudio(audio: HTMLAudioElement): void
  bindAudio(audio: HTMLAudioElement): void
  seekElement(audio: HTMLAudioElement, positionMs: number): void
}

function pageOrigin(): string {
  return typeof window !== 'undefined' ? window.location.origin : ''
}

export class CrossOriginAudioGuard {
  private readonly directElements = new WeakSet<HTMLAudioElement>()
  private readonly watched = new WeakSet<HTMLAudioElement>()

  isDirect(audio: HTMLAudioElement): boolean {
    return this.directElements.has(audio)
  }

  /** Connect EQ for an explicit new load unless probe or direct handoff ruled capture out. */
  attachForRequest(
    element: HTMLAudioElement,
    request: Pick<MusicEngineLoadRequest, 'url' | 'equalizer' | 'graphAllowed' | 'normalizationGain'>,
  ): void {
    this.directElements.delete(element)
    if (request.equalizer && request.graphAllowed !== false) {
      musicEqualizer.connect(element, request.url)
      musicEqualizer.setNormalizationGain(request.normalizationGain ?? 1, element)
      return
    }
    if (request.equalizer && request.graphAllowed === false) {
      musicEqualizer.markUnavailable('direct-source')
    }
  }

  /** Mid-track EQ toggle on a direct element must not re-capture it and reintroduce silence. */
  enableEqualizer(audio: HTMLAudioElement): void {
    if (!audio.src) return
    if (this.isDirect(audio) || !streamStaysSameOrigin(audio.currentSrc || audio.src, pageOrigin())) {
      musicEqualizer.markUnavailable('direct-source')
      return
    }
    musicEqualizer.connect(audio, audio.src)
  }

  watch(audio: HTMLAudioElement, host: CrossOriginEngineHost): void {
    if (this.watched.has(audio)) return
    this.watched.add(audio)
    const check = (): void => {
      if (host.audio === audio) this.guardCapturedElement(audio, host)
    }
    audio.addEventListener('loadedmetadata', check)
    audio.addEventListener('playing', check)
    audio.addEventListener('durationchange', check)
  }

  private guardCapturedElement(audio: HTMLAudioElement, host: CrossOriginEngineHost): void {
    if (host.audio !== audio || this.isDirect(audio) || !musicEqualizer.isCaptured(audio)) return
    const currentSrc = audio.currentSrc
    if (!currentSrc || streamStaysSameOrigin(currentSrc, pageOrigin()) || typeof Audio === 'undefined') return

    const streamUrl = audio.src || currentSrc
    const positionMs = audio.currentTime * 1000
    const shouldPlay = !audio.paused && !audio.ended
    const generation = host.loadGeneration
    const next = new Audio()

    next.preload = 'auto'
    next.volume = host.volume
    next.muted = host.muted
    next.playbackRate = host.rate
    this.directElements.add(next)

    let restored = false
    const restorePosition = (): void => {
      if (restored || host.audio !== next) return
      restored = true
      next.removeEventListener('loadedmetadata', restorePosition)
      host.seekElement(next, positionMs)
    }
    next.addEventListener('loadedmetadata', restorePosition)

    // Switch active first so the old element's pause/release events never reach the store.
    host.audio = next
    host.bindAudio(next)
    host.releaseAudio(audio)
    musicEqualizer.markUnavailable('direct-source')

    next.src = streamUrl
    next.load()
    host.seekElement(next, positionMs)
    if (!shouldPlay) return

    void next.play().catch((error: unknown) => {
      if (generation !== host.loadGeneration || host.audio !== next) return
      next.pause()
      if (error instanceof DOMException && (error.name === 'NotAllowedError' || error.name === 'AbortError')) {
        host.emit('error', { code: null, message: error.message, autoplayBlocked: true })
        return
      }
      logger.warn('music/player/engine', '[inkstone] Direct cross-origin playback handoff failed:', error)
      host.emit('error', {
        code: next.error?.code ?? null,
        message: error instanceof Error ? error.message : 'The browser refused to play the direct audio stream',
      })
    })
  }
}

export const crossOriginAudioGuard = new CrossOriginAudioGuard()
