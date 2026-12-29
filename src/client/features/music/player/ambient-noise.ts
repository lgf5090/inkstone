/**
 * Independent sleep-noise layer for the music player.
 *
 * The channel owns its own AudioContext, looping AudioBufferSourceNode and GainNode. Song volume,
 * equalizer and the sleep-timer fade never touch this gain, so muting or stopping music leaves the
 * noise level intact. After the sleep timer stops music, the noise can continue for a configured
 * number of minutes and then fade out on its own schedule.
 */
import { logger } from '../logger'

export const MUSIC_NOISE_TYPES = ['pink', 'brown', 'white'] as const
export type MusicNoiseType = (typeof MUSIC_NOISE_TYPES)[number]

export const MUSIC_NOISE_CONTINUE_MIN_MINUTES = 0
export const MUSIC_NOISE_CONTINUE_MAX_MINUTES = 120

export interface MusicNoiseSettings {
  enabled: boolean
  type: MusicNoiseType
  volume: number
  continueMinutes: number
}

export interface AmbientNoiseSnapshot {
  active: boolean
  supported: boolean
  /** Epoch ms when the post-music continuation fades out, or null when no continuation is pending. */
  continueEndsAt: number | null
}

const OUTPUT_GAIN_MAX = 0.35
const NOISE_FADE_MS = 1_500
const FADE_STEP_MS = 50
const LOOP_SECONDS = 4
const CROSSFADE_SECONDS = 0.25
const DEFAULT_SAMPLE_RATE = 44_100

export function defaultNoiseSettings(): MusicNoiseSettings {
  return { enabled: false, type: 'pink', volume: 0.5, continueMinutes: 15 }
}

function noiseTypeOr(value: unknown): MusicNoiseType {
  return typeof value === 'string' && (MUSIC_NOISE_TYPES as readonly string[]).includes(value)
    ? value as MusicNoiseType
    : 'pink'
}

function clampNumber(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.min(max, Math.max(min, value))
}

export function sanitizeNoiseSettings(value: unknown): MusicNoiseSettings {
  const raw = value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {}
  const defaults = defaultNoiseSettings()
  return {
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : defaults.enabled,
    type: noiseTypeOr(raw.type),
    volume: clampNumber(raw.volume, 0, 1, defaults.volume),
    continueMinutes: Math.trunc(clampNumber(
      raw.continueMinutes,
      MUSIC_NOISE_CONTINUE_MIN_MINUTES,
      MUSIC_NOISE_CONTINUE_MAX_MINUTES,
      defaults.continueMinutes,
    )),
  }
}

export function noiseOutputGain(volume: number): number {
  return clampNumber(volume, 0, 1, 0) * OUTPUT_GAIN_MAX
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6d2b79f5) >>> 0
    let value = state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296
  }
}

function fillNoise(type: MusicNoiseType, length: number, seed: number): Float32Array {
  const raw = new Float32Array(length)
  const random = seededRandom(seed)
  let b0 = 0
  let b1 = 0
  let b2 = 0
  let b3 = 0
  let b4 = 0
  let b5 = 0
  let b6 = 0
  let brown = 0
  for (let index = 0; index < length; index += 1) {
    const white = random() * 2 - 1
    if (type === 'white') {
      raw[index] = white * 0.55
    } else if (type === 'brown') {
      brown = (brown + 0.02 * white) / 1.02
      raw[index] = Math.max(-1, Math.min(1, brown * 3.2))
    } else {
      b0 = 0.99886 * b0 + white * 0.0555179
      b1 = 0.99332 * b1 + white * 0.0750759
      b2 = 0.969 * b2 + white * 0.153852
      b3 = 0.8665 * b3 + white * 0.3104856
      b4 = 0.55 * b4 + white * 0.5329522
      b5 = -0.7616 * b5 - white * 0.016898
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.11
      b6 = white * 0.115926
      raw[index] = Math.max(-1, Math.min(1, pink))
    }
  }
  return raw
}

/** Build a seamlessly looping, deterministic noise buffer (crossfaded head and tail). */
export function createNoiseBuffer(context: AudioContext, type: MusicNoiseType): AudioBuffer {
  const sampleRate = Number.isFinite(context.sampleRate) && context.sampleRate > 0
    ? context.sampleRate
    : DEFAULT_SAMPLE_RATE
  const length = Math.max(1, Math.round(sampleRate * LOOP_SECONDS))
  const crossfade = Math.min(Math.floor(length / 2), Math.max(1, Math.round(sampleRate * CROSSFADE_SECONDS)))
  const buffer = context.createBuffer(2, length, sampleRate)
  for (let channel = 0; channel < 2; channel += 1) {
    const raw = fillNoise(type, length + crossfade, 0x2f6e2b1 + channel * 7919)
    const data = buffer.getChannelData(channel)
    for (let index = 0; index < length; index += 1) {
      if (index < crossfade) {
        const blend = (index + 1) / (crossfade + 1)
        data[index] = raw[index]! * blend + raw[length + index]! * (1 - blend)
      } else {
        data[index] = raw[index]!
      }
    }
  }
  return buffer
}

function audioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null
  const scope = window as unknown as {
    AudioContext?: typeof AudioContext
    webkitAudioContext?: typeof AudioContext
  }
  return scope.AudioContext ?? scope.webkitAudioContext ?? null
}

function detectNoiseSupport(): boolean {
  return audioContextCtor() !== null
}

class MusicAmbientNoise {
  private settings: MusicNoiseSettings = defaultNoiseSettings()
  private context: AudioContext | null = null
  private gain: GainNode | null = null
  private source: AudioBufferSourceNode | null = null
  private fadeTimer: number | null = null
  private continueTimer: number | null = null
  private pauseGestureResume: (() => void) | null = null
  private listeners = new Set<() => void>()
  private snapshot: AmbientNoiseSnapshot = {
    active: false,
    supported: detectNoiseSupport(),
    continueEndsAt: null,
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => {
      this.listeners.delete(listener)
    }
  }

  getSnapshot = (): AmbientNoiseSnapshot => this.snapshot

  getSettings(): MusicNoiseSettings {
    return { ...this.settings }
  }

  isSupported(): boolean {
    return detectNoiseSupport() || this.snapshot.supported
  }

  setSettings(value: MusicNoiseSettings): void {
    const next = sanitizeNoiseSettings(value)
    const typeChanged = next.type !== this.settings.type
    this.settings = next
    if (!next.enabled) {
      this.stop()
      return
    }
    if (!this.active) {
      this.start()
      return
    }
    this.applyGain()
    if (typeChanged) this.replaceSource()
  }

  /** Called after the sleep timer has faded out and paused the music. */
  continueAfterMusic(): void {
    if (!this.settings.enabled) return
    if (!this.active) this.start()
    if (!this.active) return
    this.clearContinueTimer()
    const minutes = this.settings.continueMinutes
    if (minutes <= 0) {
      this.fadeOutAndStop(NOISE_FADE_MS)
      return
    }
    const endsAt = Date.now() + minutes * 60_000
    this.snapshot = { ...this.snapshot, continueEndsAt: endsAt }
    this.emit()
    this.continueTimer = window.setTimeout(() => {
      this.continueTimer = null
      this.snapshot = { ...this.snapshot, continueEndsAt: null }
      this.emit()
      this.fadeOutAndStop(NOISE_FADE_MS)
    }, minutes * 60_000)
  }

  /** Stop the layer immediately and clear scheduled fades or continuation timers. */
  stop(): void {
    this.clearTimers()
    this.disarmGestureResume()
    if (!this.active && !this.source && !this.gain && !this.context) {
      if (this.snapshot.continueEndsAt !== null) {
        this.snapshot = { ...this.snapshot, continueEndsAt: null }
        this.emit()
      }
      return
    }
    this.hardStop()
  }

  /** Test seam: forget cached support detection after a harness swaps AudioContext. */
  refreshSupport(): void {
    const supported = detectNoiseSupport()
    if (supported !== this.snapshot.supported) {
      this.snapshot = { ...this.snapshot, supported }
      this.emit()
    }
  }

  private get active(): boolean {
    return this.snapshot.active
  }

  private emit(): void {
    for (const listener of this.listeners) listener()
  }

  private updateSnapshot(active: boolean, continueEndsAt: number | null): void {
    this.snapshot = { ...this.snapshot, active, continueEndsAt, supported: detectNoiseSupport() || active }
    this.emit()
  }

  private ensureContext(): AudioContext | null {
    if (this.context) return this.context
    const Ctor = audioContextCtor()
    if (!Ctor) {
      this.updateSnapshot(false, null)
      return null
    }
    try {
      this.context = new Ctor()
      return this.context
    } catch (error) {
      logger.warn('music/player/ambient-noise', '[inkstone] Noise audio context could not be created:', error)
      this.updateSnapshot(false, null)
      return null
    }
  }

  private start(): void {
    const context = this.ensureContext()
    if (!context) return
    try {
      if (!this.gain) {
        this.gain = context.createGain()
        this.gain.gain.value = noiseOutputGain(this.settings.volume)
        this.gain.connect(context.destination)
      } else {
        this.applyGain()
      }
      this.replaceSource()
      this.resumeContext(context)
      this.clearContinueTimer()
      this.updateSnapshot(true, null)
    } catch (error) {
      logger.warn('music/player/ambient-noise', '[inkstone] Noise layer could not start:', error)
      this.hardStop(true)
    }
  }

  private applyGain(): void {
    if (this.gain) this.gain.gain.value = noiseOutputGain(this.settings.volume)
  }

  private replaceSource(): void {
    const context = this.context
    const gain = this.gain
    if (!context || !gain) return
    const previous = this.source
    this.source = null
    if (previous) {
      try {
        previous.stop()
      } catch {
        // A source that never started or already ended has nothing to stop; replacing it is still safe.
      }
      try {
        previous.disconnect()
      } catch {
        // A disconnected node has nothing left to detach.
      }
    }
    const source = context.createBufferSource()
    source.buffer = createNoiseBuffer(context, this.settings.type)
    source.loop = true
    source.connect(gain)
    source.start()
    this.source = source
  }

  private resumeContext(context: AudioContext): void {
    if (context.state !== 'suspended') return
    try {
      const resumed = context.resume()
      if (resumed && typeof resumed.catch === 'function') {
        void resumed.catch((error: unknown) => {
          logger.debug('music/player/ambient-noise', '[inkstone] Noise context needs a gesture before resuming:', error)
          this.armGestureResume()
        })
      }
    } catch (error) {
      logger.debug('music/player/ambient-noise', '[inkstone] Noise context resume threw:', error)
      this.armGestureResume()
    }
  }

  private armGestureResume(): void {
    if (typeof window === 'undefined' || this.pauseGestureResume) return
    const resume = (): void => {
      this.disarmGestureResume()
      if (this.context) this.resumeContext(this.context)
    }
    this.pauseGestureResume = resume
    window.addEventListener('pointerdown', resume, { passive: true })
    window.addEventListener('keydown', resume)
  }

  private disarmGestureResume(): void {
    const resume = this.pauseGestureResume
    if (!resume || typeof window === 'undefined') return
    this.pauseGestureResume = null
    window.removeEventListener('pointerdown', resume)
    window.removeEventListener('keydown', resume)
  }

  private fadeOutAndStop(durationMs: number): void {
    this.clearFadeTimer()
    this.clearContinueTimer()
    if (!this.context || !this.source || !this.gain) {
      this.hardStop()
      return
    }
    if (durationMs <= 0) {
      this.hardStop()
      return
    }
    const gain = this.gain
    const from = gain.gain.value
    const startedAt = Date.now()
    const step = (): void => {
      const progress = Math.min(1, (Date.now() - startedAt) / durationMs)
      if (gain.gain) gain.gain.value = from * (1 - progress)
      if (progress >= 1) this.hardStop()
    }
    this.fadeTimer = window.setInterval(step, FADE_STEP_MS)
  }

  private hardStop(silent = false): void {
    this.clearFadeTimer()
    this.clearContinueTimer()
    const gain = this.gain
    const source = this.source
    const context = this.context
    this.gain = null
    this.source = null
    this.context = null
    if (gain?.gain) gain.gain.value = 0
    if (source) {
      try {
        source.stop()
      } catch {
        // Stopping an already stopped node throws in some browsers; the node is discarded either way.
      }
      try {
        source.disconnect()
      } catch {
        // The context may already be closing; disconnect is best effort.
      }
    }
    if (gain) {
      try {
        gain.disconnect()
      } catch {
        // The context may already be closing; disconnect is best effort.
      }
    }
    if (context && context.state !== 'closed' && typeof context.close === 'function') {
      try {
        const closing = context.close()
        if (closing && typeof closing.catch === 'function') {
          void closing.catch((error: unknown) => {
            logger.debug('music/player/ambient-noise', '[inkstone] Noise context close failed:', error)
          })
        }
      } catch (error) {
        logger.debug('music/player/ambient-noise', '[inkstone] Noise context close threw:', error)
      }
    }
    if (!silent || this.snapshot.active || this.snapshot.continueEndsAt !== null) {
      this.updateSnapshot(false, null)
    }
  }

  private clearFadeTimer(): void {
    if (this.fadeTimer !== null && typeof window !== 'undefined') window.clearInterval(this.fadeTimer)
    this.fadeTimer = null
  }

  private clearContinueTimer(): void {
    if (this.continueTimer !== null && typeof window !== 'undefined') window.clearTimeout(this.continueTimer)
    this.continueTimer = null
  }

  private clearTimers(): void {
    this.clearFadeTimer()
    this.clearContinueTimer()
  }
}

export const musicAmbientNoise = new MusicAmbientNoise()
