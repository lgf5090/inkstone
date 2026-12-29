/**
 * The ten-band equalizer, wired between music audio elements and the speakers.
 *
 * A `MediaElementAudioSourceNode` can only be created once per element, and a source that fails to
 * connect leaves the element silent, so every step here degrades to "no equalizer" instead of
 * throwing. The caller keeps playing; the settings panel can say that this source cannot be shaped.
 *
 * The graph is `source -> 10 x peaking BiquadFilter -> gain -> destination`. The gain stage stays at
 * unity: the audio element owns the volume, and keeping one place responsible for loudness means the
 * equalizer can be bypassed without a jump in level.
 */
import {
  applyEffectsChain,
  createEffectsChain,
  disposeEffectsChain,
  musicEffects,
  type EffectsChainNodes,
} from './effects'

export const EQ_FREQUENCIES = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000] as const

export const EQ_GAIN_RANGE = { min: -12, max: 12 } as const

export type EqPresetName =
  | 'flat'
  | 'pop'
  | 'rock'
  | 'classical'
  | 'jazz'
  | 'hiphop'
  | 'vocal'
  | 'dance'
  | 'acoustic'
  | 'podcast'
  | 'custom'

type NamedPreset = Exclude<EqPresetName, 'custom'>

/** Gains ordered exactly like {@link EQ_FREQUENCIES}. */
export const EQ_PRESETS: Record<NamedPreset, readonly number[]> = {
  flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  pop: [-1.5, 3.5, 5.5, 3.5, -0.5, -1.5, 1.5, 2.5, 2.5, 2.5],
  rock: [4.5, 3.5, 2, 0.5, -0.5, -1, 0.5, 2, 2.5, 3.5],
  classical: [3.5, 3, 2.5, 1.5, -0.5, -1.5, -1.5, 0.5, 2, 2.5],
  jazz: [3, 2, 1.5, 2, -1, -1.5, -0.5, 1, 2.5, 2],
  hiphop: [5, 4.5, 3, 1.5, -0.5, -1, 0.5, 2, 2.5, 2.5],
  vocal: [-2, -1.5, 0.5, 2, 3.5, 3, 1.5, 0.5, 0],
  dance: [4, 3.5, 2.5, 1, 0, -0.5, 1.5, 2.5, 3, 2],
  acoustic: [2, 1.5, 1, 1.5, 2, 1.5, 2, 2.5, 2, 1.5],
  podcast: [-4, -3, -1, 1, 3, 4, 3, 2, 0.5, -1],
}

export const DEFAULT_EQ_PRESET: NamedPreset = 'flat'
export const DEFAULT_EQ_GAINS: readonly number[] = EQ_PRESETS.flat
export const EQ_PRESET_NAMES: readonly EqPresetName[] = [
  'flat',
  'pop',
  'rock',
  'classical',
  'jazz',
  'hiphop',
  'vocal',
  'dance',
  'acoustic',
  'podcast',
  'custom',
]

export interface EqSettings {
  enabled: boolean
  leveling: boolean
  preset: EqPresetName
  /** Ten gains, ordered like {@link EQ_FREQUENCIES}. Kept even for a named preset so a panel can edit it. */
  gains: number[]
}

export const DEFAULT_EQ_SETTINGS: EqSettings = {
  enabled: false,
  leveling: false,
  preset: DEFAULT_EQ_PRESET,
  gains: [...DEFAULT_EQ_GAINS],
}

export type EqUnavailableReason = 'unsupported' | 'cross-origin' | 'failed' | 'direct-source'

interface EqChain {
  source: MediaElementAudioSourceNode
  gain: GainNode | null
  compressor: DynamicsCompressorNode | null
  filters: BiquadFilterNode[]
  analyser: AnalyserNode | null
  effects: EffectsChainNodes | null
  normalizationGain: number
}

function clampGain(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(EQ_GAIN_RANGE.max, Math.max(EQ_GAIN_RANGE.min, value))
}

function isPresetName(value: unknown): value is EqPresetName {
  return typeof value === 'string' && (EQ_PRESET_NAMES as readonly string[]).includes(value)
}

/** The gains a preset stands for, or the flat curve for `custom`, which has no fixed answer. */
export function eqPresetGains(preset: EqPresetName): number[] {
  return preset === 'custom' ? [...DEFAULT_EQ_GAINS] : [...EQ_PRESETS[preset]]
}

/** The named preset a curve matches, or null when the reader has moved a band off every preset. */
export function matchEqPreset(gains: readonly number[]): NamedPreset | null {
  for (const preset of EQ_PRESET_NAMES) {
    if (preset === 'custom') continue
    const curve = EQ_PRESETS[preset]
    if (curve.every((gain, index) => Math.abs((gains[index] ?? 0) - gain) < 0.1)) return preset
  }
  return null
}

/**
 * Turn whatever was stored into a usable setting.
 *
 * A named preset wins over the stored curve: the two can only disagree because a write was interrupted,
 * and the name is what the panel shows. Clamping is used for gains instead of dropping them, for the
 * same reason a slider stops at its end rather than jumping back to zero.
 */
export function sanitizeEqSettings(value: unknown): EqSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { ...DEFAULT_EQ_SETTINGS, gains: [...DEFAULT_EQ_GAINS] }
  const record = value as Partial<EqSettings>
  const preset = isPresetName(record.preset) ? record.preset : DEFAULT_EQ_PRESET
  const stored = Array.isArray(record.gains) ? record.gains : DEFAULT_EQ_GAINS
  const gains = preset === 'custom'
    ? EQ_FREQUENCIES.map((_, index) => clampGain(typeof stored[index] === 'number' ? stored[index]! : 0))
    : eqPresetGains(preset)
  return {
    enabled: typeof record.enabled === 'boolean' ? record.enabled : DEFAULT_EQ_SETTINGS.enabled,
    leveling: typeof record.leveling === 'boolean' ? record.leveling : DEFAULT_EQ_SETTINGS.leveling,
    preset,
    gains,
  }
}

/**
 * A same-origin stream is the only one an `AudioContext` can read; a cross-origin one would be
 * rendered as silence. The app streams through `/api/music/stream`, so this is a guard against a
 * custom source that hands back another host, not a limitation of the normal path.
 */
export function streamStaysSameOrigin(url: string, origin: string): boolean {
  try {
    return new URL(url, origin).origin === origin
  } catch {
    // An unparseable URL cannot be routed through the graph; the player falls back to direct output.
    return false
  }
}

function isSameOrigin(url: string): boolean {
  if (typeof window === 'undefined') return false
  return streamStaysSameOrigin(url, window.location.origin)
}

function audioContextConstructor(): typeof AudioContext | null {
  if (typeof window === 'undefined') return null
  const candidate = window.AudioContext
  return typeof candidate === 'function' ? candidate : null
}

export class MusicEqualizer {
  private context: AudioContext | null = null
  private chains = new Map<HTMLAudioElement, EqChain>()
  private activeElement: HTMLAudioElement | null = null
  private enabled = DEFAULT_EQ_SETTINGS.enabled
  private leveling = DEFAULT_EQ_SETTINGS.leveling
  private gains = [...DEFAULT_EQ_GAINS]
  private reason: EqUnavailableReason | null = null

  /** Whether an `AudioContext` graph is attached to the element the engine is playing through. */
  get available(): boolean {
    const chain = this.activeElement ? this.chains.get(this.activeElement) : null
    return Boolean(chain?.gain && this.context)
  }

  get unavailableReason(): EqUnavailableReason | null {
    return this.reason
  }

  /** Whether this element's output is currently routed through a WebAudio chain. */
  isCaptured(element: HTMLAudioElement): boolean {
    return this.chains.has(element)
  }

  /** Record why the graph is intentionally not capturing the current element. */
  markUnavailable(reason: EqUnavailableReason | null): void {
    this.reason = reason
  }

  get currentGains(): number[] {
    return [...this.gains]
  }

  get isEnabled(): boolean {
    return this.enabled
  }

  /**
   * Create and resume the context while the page still has the reader's gesture.
   *
   * A context created after the stream fetch has lost its activation, and one that stays suspended
   * renders silence after capture. Preparing on the press keeps a later `connect` safe.
   */
  prepare(): void {
    if (typeof window === 'undefined') return
    if (!this.context) {
      const Context = audioContextConstructor()
      if (!Context) {
        this.reason = 'unsupported'
        return
      }
      try {
        this.context = new Context()
      } catch {
        this.reason = 'failed'
        return
      }
    }
    void this.resume()
  }

  /**
   * Attach the graph to the element, once.
   *
   * Returns false — and keeps returning false until a later attempt — when this browser cannot build
   * the graph, the source is not same-origin, or the context is still suspended after the stream
   * load. Audio still plays through the element's own output in every one of those cases.
   */
  connect(element: HTMLAudioElement, url: string): boolean {
    if (!isSameOrigin(url)) {
      this.reason = 'cross-origin'
      return false
    }
    const existing = this.chains.get(element)
    if (existing?.gain) {
      this.activeElement = element
      return true
    }
    const Context = audioContextConstructor()
    if (!Context) {
      this.reason = 'unsupported'
      return false
    }

    let context: AudioContext | null = this.context
    let source: MediaElementAudioSourceNode | null = null
    let gain: GainNode | null = null
    try {
      if (!context) context = new Context()
      if (context.state !== 'running') {
        this.reason = 'failed'
        this.context = context
        return false
      }
      source = context.createMediaElementSource(element)
      gain = context.createGain()
      const compressor = context.createDynamicsCompressor()
      compressor.threshold.value = -24
      compressor.knee.value = 24
      compressor.ratio.value = 4
      compressor.attack.value = 0.003
      compressor.release.value = 0.25
      const filters = EQ_FREQUENCIES.map((frequency, index) => {
        const filter = context!.createBiquadFilter()
        filter.type = 'peaking'
        filter.frequency.value = frequency
        filter.Q.value = 1
        filter.gain.value = this.gains[index] ?? 0
        return filter
      })
      const analyser = context.createAnalyser()
      analyser.fftSize = 256
      analyser.smoothingTimeConstant = 0.82
      const effects = createEffectsChain(context)
      const chain: EqChain = { source, gain, compressor, filters, analyser, effects, normalizationGain: 1 }
      this.context = context
      this.chains.set(element, chain)
      this.activeElement = element
      this.reason = null
      this.applyChain(chain)
      return true
    } catch {
      this.reason = 'failed'
      if (context && source) {
        try {
          source.connect(context.destination)
          this.chains.set(element, { source, gain, compressor: null, filters: [], analyser: null, effects: null, normalizationGain: 1 })
          this.context = context
        } catch {
          this.context = null
        }
      } else {
        this.context = context
      }
      return false
    }
  }

  release(element: HTMLAudioElement): void {
    const chain = this.chains.get(element)
    if (!chain) return
    try {
      chain.source.disconnect()
      for (const filter of chain.filters) filter.disconnect()
      chain.compressor?.disconnect()
      chain.analyser?.disconnect()
      chain.gain?.disconnect()
      if (chain.effects) disposeEffectsChain(chain.effects)
    } catch {
      this.reason = 'failed'
    }
    this.chains.delete(element)
    if (this.activeElement === element) this.activeElement = this.chains.keys().next().value ?? null
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled
    for (const chain of this.chains.values()) this.applyChain(chain)
  }

  setLeveling(leveling: boolean): void {
    this.leveling = leveling
    for (const chain of this.chains.values()) this.applyChain(chain)
  }

  refreshEffects(): void {
    for (const chain of this.chains.values()) this.applyChain(chain)
  }

  /** A linear gain from the provider's measured loudness; 1 leaves the track alone. */
  setNormalizationGain(gain: number, element = this.activeElement): void {
    const normalized = Number.isFinite(gain) && gain > 0 ? gain : 1
    if (!element) return
    const chain = this.chains.get(element)
    if (!chain) return
    chain.normalizationGain = normalized
    if (chain.gain && this.context) {
      chain.gain.gain.setValueAtTime(normalized, this.context.currentTime)
    }
  }

  setGains(gains: readonly number[]): void {
    this.gains = EQ_FREQUENCIES.map((_, index) => clampGain(gains[index] ?? 0))
    this.writeGains()
  }

  setBandGain(index: number, gain: number): void {
    if (index < 0 || index >= EQ_FREQUENCIES.length) return
    this.gains[index] = clampGain(gain)
    const now = this.context?.currentTime ?? 0
    for (const chain of this.chains.values()) {
      const filter = chain.filters[index]
      if (filter) filter.gain.setValueAtTime(this.gains[index]!, now)
    }
  }

  applyPreset(preset: EqPresetName): void {
    if (preset === 'custom') return
    this.gains = eqPresetGains(preset)
    this.writeGains()
  }

  /** Copies the current FFT magnitudes into `target`; false when no audio graph is attached. */
  readSpectrum(target: Uint8Array<ArrayBuffer>): boolean {
    const element = this.activeElement
    const analyser = element ? this.chains.get(element)?.analyser : null
    if (!analyser) return false
    if (target.length !== analyser.frequencyBinCount) return false
    analyser.getByteFrequencyData(target)
    return true
  }

  /** Back to a flat curve and switched off, the state a panel's reset button promises. */
  reset(): void {
    this.enabled = false
    this.leveling = false
    this.gains = [...DEFAULT_EQ_GAINS]
    this.writeGains()
    for (const chain of this.chains.values()) this.applyChain(chain)
  }

  /** Resume a context the browser suspended. Failing here only costs the equalizer, not playback. */
  async resume(): Promise<void> {
    if (!this.context || this.context.state !== 'suspended') return
    try {
      await this.context.resume()
    } catch {
      this.reason = 'failed'
    }
  }

  private writeGains(): void {
    const now = this.context?.currentTime ?? 0
    for (const chain of this.chains.values()) {
      chain.filters.forEach((filter, index) => filter.gain.setValueAtTime(this.gains[index] ?? 0, now))
    }
  }

  private applyChain(chain: EqChain): void {
    const { source, gain, filters, compressor, analyser, effects } = chain
    const context = this.context
    if (!gain || !context) return
    try {
      source.disconnect()
      for (const filter of filters) filter.disconnect()
      compressor?.disconnect()
      analyser?.disconnect()
      gain.disconnect()
      effects?.output.disconnect()
    } catch {
      // Disconnecting a node that was never connected is legal in some engines and throws in
      // others; the rewire below is what matters.
    }
    try {
      if (effects) applyEffectsChain(context, effects, musicEffects.current, musicEffects.vocalRemoval)
      const effectsInput = effects ? effects.input : gain
      const tail = this.leveling && compressor ? compressor : effectsInput
      if (this.enabled && filters.length > 0) {
        source.connect(filters[0]!)
        filters.forEach((filter, index) => {
          const next = filters[index + 1]
          if (next) filter.connect(next)
        })
        filters[filters.length - 1]!.connect(tail)
      } else {
        source.connect(tail)
      }
      if (this.leveling && compressor) compressor.connect(effectsInput)
      if (effects) effects.output.connect(gain)
      gain.gain.setValueAtTime(chain.normalizationGain, context.currentTime)
      if (analyser) {
        gain.connect(analyser)
        analyser.connect(context.destination)
      } else {
        gain.connect(context.destination)
      }
    } catch {
      this.reason = 'failed'
      try {
        source.connect(context.destination)
      } catch {
        // The element is captured and cannot be rewired again; the engine reports playback errors.
      }
    }
  }
}

export const musicEqualizer = new MusicEqualizer()
