// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { EffectsPanel } from '../src/client/features/music/components/EffectsPanel'
import { musicText } from '../src/client/features/music/components/labels'
import { MusicAudioEngine } from '../src/client/features/music/player/engine'
import {
  EFFECTS_SCENES,
  EffectsPresetError,
  activeEffectsPreset,
  applyEffectsChain,
  createEffectsChain,
  defaultEffectsSettings,
  effectsAreActive,
  effectsPresetsJson,
  effectsScenePreset,
  parseEffectsPresetsJson,
  sanitizeEffectsSettings,
} from '../src/client/features/music/player/effects'
import { useMusicSettings } from '../src/client/features/music/store/settings'

async function flush(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0))
    await Promise.resolve()
  })
}

function fakeAudioNode() {
  return {
    type: '',
    gain: { value: 1 },
    frequency: { value: 0 },
    Q: { value: 0 },
    normalize: false,
    oversample: 'none',
    buffer: null as AudioBuffer | null,
    curve: null as Float32Array | null,
    connect: vi.fn(),
    disconnect: vi.fn(),
  }
}

function fakeEffectsContext() {
  const nodes: Array<ReturnType<typeof fakeAudioNode> & { kind: string }> = []
  const make = (kind: string) => {
    const node = { ...fakeAudioNode(), kind }
    nodes.push(node)
    return node
  }
  return {
    nodes,
    sampleRate: 48_000,
    createGain: () => make('gain'),
    createBiquadFilter: () => make('filter'),
    createConvolver: () => make('convolver'),
    createWaveShaper: () => make('shaper'),
    createBuffer: (_channels: number, length: number) => ({
      length,
      getChannelData: () => new Float32Array(length),
    }),
  }
}

let rendered: RenderedElement | null = null

beforeEach(async () => {
  installTestGlobals()
  await initI18n()
})

afterEach(() => {
  rendered?.unmount()
  rendered = null
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

describe('scene effects and custom preset library (F-10)', () => {
  it('sanitizes settings, computes active presets and validates import/export JSON strictly', () => {
    expect(EFFECTS_SCENES).toEqual(['flat', 'speaker', 'headphones', 'bluetooth'])
    const sanitized = sanitizeEffectsSettings({
      enabled: true,
      preset: 'headphones',
      custom: { name: '  night  ', scene: 'custom', reverb: 5, bassBoost: -4, vocalBoost: 30, softClip: false },
      saved: [
        { name: 'night', scene: 'custom', reverb: 0.2, bassBoost: 2, vocalBoost: 1, softClip: true },
        { name: 'night', scene: 'custom', reverb: 0.3, bassBoost: 1, vocalBoost: 0, softClip: true },
        { name: '', scene: 'custom', reverb: 2, bassBoost: 2, vocalBoost: 1, softClip: true },
      ],
    })
    expect(sanitized.custom).toMatchObject({ name: 'night', reverb: 1, bassBoost: 0, vocalBoost: 12, softClip: false })
    expect(sanitized.saved.map((entry) => entry.name)).toEqual(['night', 'preset-3'])
    expect(activeEffectsPreset(sanitized)).toMatchObject({ scene: 'headphones', bassBoost: 1 })
    expect(effectsAreActive({ ...defaultEffectsSettings(), enabled: true, preset: 'flat' })).toBe(false)
    expect(effectsAreActive({ ...defaultEffectsSettings(), enabled: true, preset: 'speaker' })).toBe(true)
    expect(effectsScenePreset('speaker').softClip).toBe(true)

    const exported = effectsPresetsJson([effectsScenePreset('flat')].map((preset) => ({ ...preset, name: 'Custom', scene: 'custom' as const })))
    expect(parseEffectsPresetsJson(exported)).toEqual([
      { name: 'Custom', scene: 'custom', reverb: 0, bassBoost: 0, vocalBoost: 0, softClip: true },
    ])
    expect(() => parseEffectsPresetsJson('{')).toThrow(EffectsPresetError)
    expect(() => parseEffectsPresetsJson(JSON.stringify({ version: 2, presets: [] }))).toThrow(EffectsPresetError)
    expect(() => parseEffectsPresetsJson(JSON.stringify({
      version: 1,
      presets: [{ name: 'Bad', scene: 'custom', reverb: 2, bassBoost: 0, vocalBoost: 0, softClip: true }],
    }))).toThrow(EffectsPresetError)
    expect(() => parseEffectsPresetsJson(JSON.stringify({
      version: 1,
      presets: [
        { name: 'Same', scene: 'custom', reverb: 0, bassBoost: 0, vocalBoost: 0, softClip: true },
        { name: 'Same', scene: 'custom', reverb: 0, bassBoost: 0, vocalBoost: 0, softClip: true },
      ],
    }))).toThrow(EffectsPresetError)
  })

  it('builds a WebAudio chain with bass, vocal, parallel convolver reverb and soft clip protection', () => {
    const context = fakeEffectsContext()
    const chain = createEffectsChain(context as unknown as BaseAudioContext)!
    expect(chain).not.toBeNull()
    const convolver = context.nodes.find((node) => node.kind === 'convolver')!
    expect(convolver.normalize).toBe(false)

    applyEffectsChain(context as unknown as BaseAudioContext, chain, {
      name: 'custom',
      scene: 'custom',
      reverb: 0.5,
      bassBoost: 6,
      vocalBoost: 3,
      softClip: true,
    })
    const shaper = context.nodes.find((node) => node.kind === 'shaper')!
    expect(chain.bass.gain.value).toBe(6)
    expect(chain.vocal.gain.value).toBe(3)
    expect(chain.dry.gain.value).toBe(1)
    expect(chain.wet.gain.value).toBeCloseTo(0.175)
    expect(chain.convolver.buffer).not.toBeNull()
    expect(shaper.curve).not.toBeNull()
    expect(shaper.oversample).toBe('2x')

    applyEffectsChain(context as unknown as BaseAudioContext, chain, {
      name: 'custom',
      scene: 'custom',
      reverb: 0,
      bassBoost: 0,
      vocalBoost: 0,
      softClip: false,
    })
    expect(chain.wet.gain.value).toBe(0)
    expect(chain.convolver.buffer).toBeNull()

    const unsupported = { createGain: () => fakeAudioNode() } as unknown as BaseAudioContext
    expect(createEffectsChain(unsupported)).toBeNull()
  })

  it('lets readers pick scenes, edit and save custom presets in the panel', async () => {
    useMusicSettings.setState((state) => ({
      local: { ...state.local, effects: defaultEffectsSettings() },
    }))
    rendered = renderElement(createElement(EffectsPanel))
    await flush()

    const root = rendered.container
    expect(root.textContent).toContain(musicText('music.fx.honest_note'))
    const enabled = root.querySelector<HTMLButtonElement>(`button[role="switch"][aria-label="${musicText('music.fx.enabled')}"]`)!
    act(() => enabled.click())
    expect(useMusicSettings.getState().local.effects.enabled).toBe(true)

    const select = root.querySelector('select') as unknown as HTMLSelectElement
    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')!.set!
    act(() => {
      setter.call(select, 'headphones')
      select.dispatchEvent(new Event('change', { bubbles: true }))
    })
    expect(useMusicSettings.getState().local.effects.preset).toBe('headphones')

    const customSelect = root.querySelector('select') as unknown as HTMLSelectElement
    act(() => {
      setter.call(customSelect, 'custom')
      customSelect.dispatchEvent(new Event('change', { bubbles: true }))
    })
    const nameInput = root.querySelector<HTMLInputElement>(`input[aria-label="${musicText('music.fx.custom_name')}"]`)
      ?? root.querySelector<HTMLInputElement>('input')
    expect(nameInput).not.toBeNull()
    const inputSetter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    act(() => {
      inputSetter.call(nameInput!, 'Night')
      nameInput!.dispatchEvent(new Event('input', { bubbles: true }))
    })
    const save = [...root.querySelectorAll<HTMLButtonElement>('button')]
      .find((button) => (button.textContent ?? '').trim() === musicText('music.fx.save'))!
    act(() => save.click())
    expect(useMusicSettings.getState().local.effects.saved.map((entry) => entry.name)).toEqual(['Night'])
    expect(root.textContent).toContain(musicText('music.fx.import'))
  })

  it('binds the selected audio output device when setSinkId is available', async () => {
    const sinkCalls: string[] = []
    class FakeAudio {
      setSinkId = vi.fn(async (id: string) => { sinkCalls.push(id) })
    }
    vi.stubGlobal('Audio', FakeAudio)
    const engine = new MusicAudioEngine()
    const audio = new FakeAudio()
    engine.audio = audio as unknown as HTMLAudioElement
    await expect(engine.setSinkId('output-2')).resolves.toBe(true)
    expect(audio.setSinkId).toHaveBeenCalledWith('output-2')
    expect(sinkCalls).toEqual(['output-2'])
  })
})
