// @vitest-environment jsdom
import { act, createElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { initI18n } from '../src/client/lib/i18n'
import { installTestGlobals, renderElement, type RenderedElement } from '../src/client/lib/test-render'
import { SleepTimer, musicSleepTimer } from '../src/client/features/music/components/SleepTimer'
import { musicText } from '../src/client/features/music/components/labels'
import {
  createNoiseBuffer,
  musicAmbientNoise,
  noiseOutputGain,
} from '../src/client/features/music/player/ambient-noise'
import { musicAudioEngine } from '../src/client/features/music/player/engine'
import { emptyQueue } from '../src/client/features/music/player/queue'
import { useMusicPlayer } from '../src/client/features/music/store/player'
import { useMusicSettings } from '../src/client/features/music/store/settings'

interface FakeGain {
  gain: { value: number }
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
}

interface FakeSource {
  buffer: AudioBuffer | null
  loop: boolean
  connect: ReturnType<typeof vi.fn>
  disconnect: ReturnType<typeof vi.fn>
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
}

class FakeAudioContext {
  static instances: FakeAudioContext[] = []
  state: AudioContextState = 'running'
  sampleRate = 48_000
  destination = {} as AudioDestinationNode
  gains: FakeGain[] = []
  sources: FakeSource[] = []
  channelData: Float32Array[] = []
  closed = false

  constructor() {
    FakeAudioContext.instances.push(this)
  }

  createGain(): GainNode {
    const node: FakeGain = {
      gain: { value: 1 },
      connect: vi.fn(),
      disconnect: vi.fn(),
    }
    this.gains.push(node)
    return node as unknown as GainNode
  }

  createBuffer(channels: number, length: number, sampleRate: number): AudioBuffer {
    const data = Array.from({ length: channels }, () => new Float32Array(length))
    this.channelData = data
    return {
      numberOfChannels: channels,
      length,
      sampleRate,
      getChannelData: (channel: number) => data[channel]!,
    } as unknown as AudioBuffer
  }

  createBufferSource(): AudioBufferSourceNode {
    const node: FakeSource = {
      buffer: null,
      loop: false,
      connect: vi.fn(),
      disconnect: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
    }
    this.sources.push(node)
    return node as unknown as AudioBufferSourceNode
  }

  resume(): Promise<void> {
    this.state = 'running'
    return Promise.resolve()
  }

  close(): Promise<void> {
    this.state = 'closed'
    this.closed = true
    return Promise.resolve()
  }
}

let rendered: RenderedElement | null = null

async function flush(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
}

function resetPlayer(): void {
  useMusicPlayer.setState({
    queue: emptyQueue('order'),
    status: 'idle',
    positionMs: 0,
    durationMs: 0,
    sourceUrl: '',
    error: null,
    errorDetail: null,
  })
}

beforeEach(async () => {
  FakeAudioContext.instances = []
  vi.stubGlobal('AudioContext', FakeAudioContext)
  ;(window as unknown as { AudioContext?: unknown }).AudioContext = FakeAudioContext
  localStorage.clear()
  musicAmbientNoise.stop()
  musicSleepTimer.cancel()
  musicAudioEngine.stop()
  musicAudioEngine.clearPreload()
  useMusicSettings.getState().resetLocal()
  useMusicPlayer.getState().setVolume(1)
  resetPlayer()
  installTestGlobals()
  await initI18n()
})

afterEach(() => {
  act(() => rendered?.unmount())
  rendered = null
  musicSleepTimer.cancel()
  musicAmbientNoise.stop()
  useMusicSettings.getState().resetLocal()
  musicAudioEngine.setMuted(false)
  musicAudioEngine.setVolume(1)
  resetPlayer()
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
  localStorage.clear()
})

describe('independent sleep noise layer (F-16)', () => {
  it('keeps its gain and source unchanged when music volume, mute or playback stop changes', () => {
    useMusicSettings.getState().setNoise({ enabled: true, type: 'pink', volume: 0.6, continueMinutes: 0 })
    const context = FakeAudioContext.instances.at(-1)!
    const gain = context.gains[0]!
    const source = context.sources[0]!
    expect(gain.gain.value).toBeCloseTo(noiseOutputGain(0.6), 5)
    expect(source.loop).toBe(true)
    expect(source.start).toHaveBeenCalledTimes(1)
    const buffer = source.buffer as unknown as { getChannelData: (channel: number) => Float32Array }
    const samples = buffer.getChannelData(0)
    expect(samples.some((value) => Math.abs(value) > 0.001)).toBe(true)

    musicAudioEngine.setVolume(0)
    musicAudioEngine.setMuted(true)
    musicAudioEngine.stop()

    expect(gain.gain.value).toBeCloseTo(noiseOutputGain(0.6), 5)
    expect(source.stop).not.toHaveBeenCalled()
    expect(musicAmbientNoise.getSnapshot().active).toBe(true)

    useMusicSettings.getState().setNoise({ type: 'brown', volume: 0.8 })
    expect(gain.gain.value).toBeCloseTo(noiseOutputGain(0.8), 5)
    expect(context.sources).toHaveLength(2)
    expect(source.stop).toHaveBeenCalled()
    const persisted = JSON.parse(localStorage.getItem('inkstone.music.settings') ?? '{}') as {
      noise?: { enabled?: boolean; type?: string; volume?: number }
    }
    expect(persisted.noise).toMatchObject({ enabled: true, type: 'brown', volume: 0.8 })
  })

  it('continues noise after the sleep timer stops music, then fades and stops source after N minutes', async () => {
    vi.useFakeTimers()
    const fadeSpy = vi.spyOn(musicAudioEngine, 'fadeOutAndPause').mockResolvedValue(true)
    const pauseSpy = vi.spyOn(useMusicPlayer.getState(), 'pause').mockImplementation(() => undefined)
    useMusicPlayer.setState({ status: 'playing' })
    useMusicSettings.getState().setNoise({ enabled: true, type: 'pink', volume: 0.8, continueMinutes: 2 })
    const context = FakeAudioContext.instances.at(-1)!
    const gain = context.gains[0]!
    const source = context.sources[0]!
    expect(gain.gain.value).toBeCloseTo(noiseOutputGain(0.8), 5)

    musicSleepTimer.start(1)
    await vi.advanceTimersByTimeAsync(60_000)
    await flush()

    expect(fadeSpy).toHaveBeenCalledWith(1_200)
    expect(pauseSpy).toHaveBeenCalledWith({ immediate: true })
    expect(musicAmbientNoise.getSnapshot().active).toBe(true)
    expect(musicAmbientNoise.getSnapshot().continueEndsAt).not.toBeNull()

    await vi.advanceTimersByTimeAsync(119_000)
    expect(musicAmbientNoise.getSnapshot().active).toBe(true)
    expect(source.stop).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(2_600)
    expect(musicAmbientNoise.getSnapshot().active).toBe(false)
    expect(musicAmbientNoise.getSnapshot().continueEndsAt).toBeNull()
    expect(gain.gain.value).toBe(0)
    expect(source.stop).toHaveBeenCalled()
    expect(context.closed).toBe(true)
  })

  it('renders noise controls in the sleep panel and wires them to independent settings', async () => {
    rendered = renderElement(createElement(SleepTimer))
    await flush()

    const enabled = rendered.container.querySelector<HTMLButtonElement>(
      `button[role="switch"][aria-label="${musicText('music.noise.enabled')}"]`,
    )!
    expect(enabled).not.toBeNull()
    expect(useMusicSettings.getState().local.noise.enabled).toBe(false)

    await act(async () => {
      enabled.click()
      await flush()
    })
    expect(useMusicSettings.getState().local.noise.enabled).toBe(true)
    expect(FakeAudioContext.instances.length).toBeGreaterThan(0)
    expect(FakeAudioContext.instances.at(-1)?.sources[0]?.loop).toBe(true)

    const continueSlider = rendered.container.querySelector<HTMLInputElement>(
      `input[type="range"][aria-label="${musicText('music.noise.continue_minutes')}"]`,
    )!
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set
    await act(async () => {
      setter?.call(continueSlider, '25')
      continueSlider.dispatchEvent(new Event('input', { bubbles: true }))
      continueSlider.dispatchEvent(new Event('change', { bubbles: true }))
      continueSlider.dispatchEvent(new Event('pointerup', { bubbles: true }))
      await flush()
    })
    expect(useMusicSettings.getState().local.noise.continueMinutes).toBe(25)

    const typeSelect = rendered.container.querySelector('select') as unknown as HTMLSelectElement | null
    expect(typeSelect).not.toBeNull()
    const setSelectValue = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value')?.set
    await act(async () => {
      setSelectValue?.call(typeSelect!, 'brown')
      typeSelect!.dispatchEvent(new Event('change', { bubbles: true }))
      await flush()
    })
    expect(useMusicSettings.getState().local.noise.type).toBe('brown')
  })

  it('builds deterministic loop buffers with crossfaded edges', () => {
    const context = new FakeAudioContext() as unknown as AudioContext
    const first = createNoiseBuffer(context, 'white')
    const second = createNoiseBuffer(context, 'white')
    const data = first.getChannelData(0)
    expect(data.length).toBeGreaterThan(0)
    expect(Array.from(data.slice(0, 64))).toEqual(Array.from(second.getChannelData(0).slice(0, 64)))
    expect(Math.abs(data[0]! - data[data.length - 1]!)).toBeLessThan(1.8)
  })
})
