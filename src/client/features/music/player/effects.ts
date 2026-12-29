/**
 * Honest scene sound-field effects and a custom preset library.
 *
 * The WebAudio chain is intentionally plain: bass shelving + presence band + parallel convolver
 * reverb + soft-clip protection. Names describe the processing (speaker/headphones/Bluetooth),
 * never Dolby/DTS/Viper trademarks. Effects only run on the same-origin graph that already guards
 * the equalizer; direct cross-origin elements bypass them untouched.
 */
export type EffectsScene = 'flat' | 'speaker' | 'headphones' | 'bluetooth'

export interface EffectsPreset {
  name: string
  scene: EffectsScene | 'custom'
  /** Wet reverb mix, 0..1. */
  reverb: number
  /** Low-shelf boost in dB, 0..12. */
  bassBoost: number
  /** Presence band boost in dB, 0..12. */
  vocalBoost: number
  /** Soft-clip protection prevents boost-induced clipping. */
  softClip: boolean
}

export interface EffectsSettings {
  enabled: boolean
  preset: EffectsScene | 'custom'
  custom: EffectsPreset
  saved: EffectsPreset[]
  /** Experimental center-channel subtraction; degrades stereo bass and is not real stem separation. */
  vocalRemoval: boolean
}

export const EFFECTS_LIMITS = {
  reverbMin: 0,
  reverbMax: 1,
  boostMin: 0,
  boostMax: 12,
  nameMax: 40,
  savedMax: 20,
} as const

const SCENE_DEFAULTS: Record<EffectsScene, Omit<EffectsPreset, 'name' | 'scene'>> = {
  flat: { reverb: 0, bassBoost: 0, vocalBoost: 0, softClip: true },
  speaker: { reverb: 0.08, bassBoost: 2, vocalBoost: 1.5, softClip: true },
  headphones: { reverb: 0.18, bassBoost: 1, vocalBoost: 0.5, softClip: true },
  bluetooth: { reverb: 0, bassBoost: 3, vocalBoost: 2.5, softClip: true },
}

export const EFFECTS_SCENES: readonly EffectsScene[] = ['flat', 'speaker', 'headphones', 'bluetooth']

export function effectsScenePreset(scene: EffectsScene): EffectsPreset {
  return { name: scene, scene, ...SCENE_DEFAULTS[scene] }
}

export function defaultEffectsSettings(): EffectsSettings {
  return {
    enabled: false,
    preset: 'flat',
    custom: { name: 'custom', scene: 'custom', ...SCENE_DEFAULTS.flat },
    saved: [],
    vocalRemoval: false,
  }
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

function sanitizeScene(value: unknown): EffectsScene | 'custom' {
  if (value === 'custom') return 'custom'
  return typeof value === 'string' && (EFFECTS_SCENES as readonly string[]).includes(value)
    ? value as EffectsScene
    : 'flat'
}

function sanitizePresetFields(value: unknown, fallbackScene: EffectsPreset['scene']): Omit<EffectsPreset, 'name'> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  if (!isFiniteNumber(record.reverb) || !isFiniteNumber(record.bassBoost) || !isFiniteNumber(record.vocalBoost)) return null
  if (typeof record.softClip !== 'boolean') return null
  return {
    scene: fallbackScene,
    reverb: clamp(record.reverb, EFFECTS_LIMITS.reverbMin, EFFECTS_LIMITS.reverbMax),
    bassBoost: clamp(record.bassBoost, EFFECTS_LIMITS.boostMin, EFFECTS_LIMITS.boostMax),
    vocalBoost: clamp(record.vocalBoost, EFFECTS_LIMITS.boostMin, EFFECTS_LIMITS.boostMax),
    softClip: record.softClip,
  }
}

function sanitizeName(value: unknown, fallback: string): string {
  const name = typeof value === 'string' ? value.trim().slice(0, EFFECTS_LIMITS.nameMax) : ''
  return name || fallback
}

export function sanitizeCustomPreset(value: unknown): EffectsPreset {
  const fields = sanitizePresetFields(value, 'custom')
  if (!fields) return defaultEffectsSettings().custom
  return {
    name: sanitizeName((value as { name?: unknown }).name, 'custom'),
    ...fields,
  }
}

export function sanitizeEffectsSettings(value: unknown): EffectsSettings {
  const defaults = defaultEffectsSettings()
  if (!value || typeof value !== 'object' || Array.isArray(value)) return defaults
  const record = value as Partial<EffectsSettings>
  const saved = Array.isArray(record.saved)
    ? record.saved.slice(0, EFFECTS_LIMITS.savedMax).map((entry, index) => {
        const fields = sanitizePresetFields(entry, 'custom')
        if (!fields) return null
        return {
          name: sanitizeName((entry as { name?: unknown }).name, `preset-${index + 1}`),
          ...fields,
        }
      }).filter((entry): entry is EffectsPreset => entry !== null)
    : []
  const uniqueSaved = saved.filter((entry, index, list) => list.findIndex((other) => other.name === entry.name) === index)
  return {
    enabled: typeof record.enabled === 'boolean' ? record.enabled : defaults.enabled,
    preset: sanitizeScene(record.preset),
    custom: sanitizeCustomPreset(record.custom),
    saved: uniqueSaved,
    vocalRemoval: typeof record.vocalRemoval === 'boolean' ? record.vocalRemoval : defaults.vocalRemoval,
  }
}

export function activeEffectsPreset(settings: EffectsSettings): EffectsPreset {
  return settings.preset === 'custom' ? settings.custom : effectsScenePreset(settings.preset)
}

export function effectsAreActive(settings: EffectsSettings): boolean {
  if (!settings.enabled) return false
  if (settings.vocalRemoval) return true
  const preset = activeEffectsPreset(settings)
  return preset.reverb > 0 || preset.bassBoost > 0 || preset.vocalBoost > 0
}

export class EffectsPresetError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'EffectsPresetError'
  }
}

function strictPreset(value: unknown, index: number): EffectsPreset {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new EffectsPresetError(`Preset ${index + 1} must be an object`)
  }
  const record = value as Record<string, unknown>
  const name = typeof record.name === 'string' ? record.name.trim() : ''
  if (!name) throw new EffectsPresetError(`Preset ${index + 1} needs a name`)
  if (name.length > EFFECTS_LIMITS.nameMax) throw new EffectsPresetError(`Preset ${index + 1} name is too long`)
  if (record.scene !== undefined && record.scene !== 'custom') {
    throw new EffectsPresetError(`Preset ${index + 1} scene must be custom`)
  }
  const reverb = record.reverb
  if (!isFiniteNumber(reverb) || reverb < EFFECTS_LIMITS.reverbMin || reverb > EFFECTS_LIMITS.reverbMax) {
    throw new EffectsPresetError(`Preset ${index + 1} reverb must be within 0..1`)
  }
  const bassBoost = record.bassBoost
  if (!isFiniteNumber(bassBoost) || bassBoost < EFFECTS_LIMITS.boostMin || bassBoost > EFFECTS_LIMITS.boostMax) {
    throw new EffectsPresetError(`Preset ${index + 1} bassBoost must be within 0..12 dB`)
  }
  const vocalBoost = record.vocalBoost
  if (!isFiniteNumber(vocalBoost) || vocalBoost < EFFECTS_LIMITS.boostMin || vocalBoost > EFFECTS_LIMITS.boostMax) {
    throw new EffectsPresetError(`Preset ${index + 1} vocalBoost must be within 0..12 dB`)
  }
  const softClip = record.softClip
  if (typeof softClip !== 'boolean') throw new EffectsPresetError(`Preset ${index + 1} softClip must be boolean`)
  return {
    name,
    scene: 'custom',
    reverb,
    bassBoost,
    vocalBoost,
    softClip,
  }
}

export function parseEffectsPresetsJson(raw: string): EffectsPreset[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch (error) {
    throw new EffectsPresetError(error instanceof Error ? error.message : 'Invalid JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new EffectsPresetError('Preset file must be an object')
  }
  const root = parsed as Record<string, unknown>
  if (root.version !== 1) throw new EffectsPresetError('Unsupported preset file version')
  if (!Array.isArray(root.presets) || root.presets.length === 0) {
    throw new EffectsPresetError('Preset file needs at least one preset')
  }
  if (root.presets.length > EFFECTS_LIMITS.savedMax) {
    throw new EffectsPresetError(`At most ${EFFECTS_LIMITS.savedMax} presets can be imported`)
  }
  const presets = root.presets.map((entry, index) => strictPreset(entry, index))
  const names = new Set<string>()
  for (const preset of presets) {
    if (names.has(preset.name)) throw new EffectsPresetError('Preset names must be unique')
    names.add(preset.name)
  }
  return presets
}

export function effectsPresetsJson(presets: readonly EffectsPreset[]): string {
  return JSON.stringify({ version: 1, presets }, null, 2)
}

export interface EffectsChainNodes {
  input: GainNode
  output: GainNode
  bass: BiquadFilterNode
  vocal: BiquadFilterNode
  dry: GainNode
  wet: GainNode
  convolver: ConvolverNode
  shaper: WaveShaperNode
  vocalDry: GainNode | null
  vocalWet: GainNode | null
  nodes: AudioNode[]
}

interface EffectsCapableContext {
  createConvolver?: () => ConvolverNode
  createWaveShaper?: () => WaveShaperNode
  createBiquadFilter?: () => BiquadFilterNode
  createGain?: () => GainNode
  createChannelSplitter?: (channels: number) => ChannelSplitterNode
  createChannelMerger?: (channels: number) => ChannelMergerNode
  createBuffer?: (channels: number, length: number, sampleRate: number) => AudioBuffer
}

const impulseCache = new WeakMap<BaseAudioContext, AudioBuffer>()

function createImpulse(context: BaseAudioContext): AudioBuffer {
  const cached = impulseCache.get(context)
  if (cached) return cached
  const rate = context.sampleRate || 44_100
  const length = Math.max(1, Math.round(rate * 1.2))
  const buffer = context.createBuffer(2, length, rate)
  for (let channel = 0; channel < 2; channel += 1) {
    const data = buffer.getChannelData(channel)
    let seed = channel === 0 ? 123456789 : 987654321
    for (let index = 0; index < length; index += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff
      const noise = (seed / 0x7fffffff) * 2 - 1
      data[index] = noise * Math.pow(1 - index / length, 2.6) * 0.55
    }
  }
  impulseCache.set(context, buffer)
  return buffer
}

function softClipCurve(): Float32Array<ArrayBuffer> {
  const length = 1024
  const curve = new Float32Array(new ArrayBuffer(length * 4))
  const norm = Math.tanh(1.5)
  for (let index = 0; index < length; index += 1) {
    const x = (index * 2) / (length - 1) - 1
    curve[index] = Math.tanh(x * 1.5) / norm
  }
  return curve
}

let softClipCache: Float32Array<ArrayBuffer> | null = null
let identityCache: Float32Array<ArrayBuffer> | null = null

function identityCurve(): Float32Array<ArrayBuffer> {
  if (!identityCache) {
    const length = 1024
    identityCache = new Float32Array(new ArrayBuffer(length * 4))
    for (let index = 0; index < length; index += 1) {
      identityCache[index] = (index * 2) / (length - 1) - 1
    }
  }
  return identityCache
}

export function createEffectsChain(context: BaseAudioContext): EffectsChainNodes | null {
  const capable = context as unknown as EffectsCapableContext
  if (typeof capable.createConvolver !== 'function'
    || typeof capable.createWaveShaper !== 'function'
    || typeof capable.createBiquadFilter !== 'function'
    || typeof capable.createGain !== 'function') {
    return null
  }
  try {
    const input = capable.createGain()
    const bass = capable.createBiquadFilter()
    bass.type = 'lowshelf'
    bass.frequency.value = 120
    bass.gain.value = 0
    const vocal = capable.createBiquadFilter()
    vocal.type = 'peaking'
    vocal.frequency.value = 2600
    vocal.Q.value = 1.2
    vocal.gain.value = 0
    const dry = capable.createGain()
    dry.gain.value = 1
    const wet = capable.createGain()
    wet.gain.value = 0
    const convolver = capable.createConvolver()
    convolver.normalize = false
    const shaper = capable.createWaveShaper()
    shaper.oversample = '2x'
    const output = capable.createGain()
    output.gain.value = 1

    input.connect(bass)
    bass.connect(vocal)
    vocal.connect(dry)
    vocal.connect(convolver)
    convolver.connect(wet)
    dry.connect(shaper)
    wet.connect(shaper)

    const nodes: AudioNode[] = [input, bass, vocal, dry, wet, convolver, shaper, output]
    let vocalDry: GainNode | null = null
    let vocalWet: GainNode | null = null
    if (typeof capable.createChannelSplitter === 'function' && typeof capable.createChannelMerger === 'function') {
      const splitter = context.createChannelSplitter(2)
      const merger = context.createChannelMerger(2)
      const left = context.createGain()
      left.gain.value = 1
      const right = context.createGain()
      right.gain.value = -1
      const sum = context.createGain()
      sum.gain.value = 1
      vocalDry = context.createGain()
      vocalDry.gain.value = 1
      vocalWet = context.createGain()
      vocalWet.gain.value = 0
      shaper.connect(vocalDry)
      vocalDry.connect(output)
      shaper.connect(splitter)
      splitter.connect(left, 0)
      splitter.connect(right, 1)
      left.connect(sum)
      right.connect(sum)
      sum.connect(merger, 0, 0)
      sum.connect(merger, 0, 1)
      merger.connect(vocalWet)
      vocalWet.connect(output)
      nodes.push(splitter, merger, left, right, sum, vocalDry, vocalWet)
    } else {
      shaper.connect(output)
    }
    return { input, output, bass, vocal, dry, wet, convolver, shaper, vocalDry, vocalWet, nodes }
  } catch {
    return null
  }
}

export function applyEffectsChain(
  context: BaseAudioContext,
  chain: EffectsChainNodes,
  preset: EffectsPreset,
  vocalRemoval = false,
): void {
  chain.bass.gain.value = preset.bassBoost
  chain.vocal.gain.value = preset.vocalBoost
  chain.dry.gain.value = 1
  chain.wet.gain.value = preset.reverb * 0.35
  if (chain.vocalDry) chain.vocalDry.gain.value = vocalRemoval ? 0 : 1
  if (chain.vocalWet) chain.vocalWet.gain.value = vocalRemoval ? 1 : 0
  const capable = context as unknown as EffectsCapableContext
  if (typeof capable.createBuffer === 'function') {
    try {
      chain.convolver.buffer = preset.reverb > 0 ? createImpulse(context) : null
    } catch {
      chain.wet.gain.value = 0
    }
  }
  if (!softClipCache) softClipCache = softClipCurve()
  chain.shaper.curve = preset.softClip ? softClipCache : identityCurve()
}

export function disposeEffectsChain(chain: EffectsChainNodes): void {
  for (const node of chain.nodes) {
    try {
      node.disconnect()
    } catch {
      // Best-effort graph cleanup while swapping elements; the element is already released.
    }
  }
}

export class MusicEffects {
  private settings: EffectsSettings = defaultEffectsSettings()

  get current(): EffectsPreset {
    return activeEffectsPreset(this.settings)
  }

  get settingsValue(): EffectsSettings {
    return {
      ...this.settings,
      custom: { ...this.settings.custom },
      saved: this.settings.saved.map((entry) => ({ ...entry })),
    }
  }

  get vocalRemoval(): boolean {
    return this.settings.enabled && this.settings.vocalRemoval
  }

  setSettings(next: EffectsSettings): void {
    this.settings = sanitizeEffectsSettings(next)
  }
}

export const musicEffects = new MusicEffects()
