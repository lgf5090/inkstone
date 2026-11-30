// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { audioPeaksFromSamples, monitorAudioPeaks } from '../src/client/lib/inknote/audio-peaks'

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('streaming recording peaks', () => {
  it('reduces four hours of samples to a fixed waveform without PCM-sized storage', () => {
    const samples = Array.from({ length: 14_400 }, (_, second) => ({
      elapsedMs: second * 1000,
      peak: (second % 10) / 10,
    }))
    const peaks = audioPeaksFromSamples(samples)
    expect(peaks).toHaveLength(64)
    expect(peaks.every((peak) => Number.isFinite(peak) && peak >= 0 && peak <= 1)).toBe(true)
    expect(Math.max(...peaks)).toBe(1)
  })

  it('samples one fixed-size buffer and releases the audio graph when stopped', () => {
    vi.useFakeTimers()
    const bufferSizes: number[] = []
    const disconnect = vi.fn()
    const close = vi.fn().mockResolvedValue(undefined)
    const analyser = {
      fftSize: 0,
      getFloatTimeDomainData: vi.fn((buffer: Float32Array) => {
        bufferSizes.push(buffer.length)
        buffer.fill(0.5)
      }),
      disconnect,
    }
    const source = { connect: vi.fn(), disconnect }
    class FakeAudioContext {
      createAnalyser() {
        analyser.fftSize = 512
        return analyser
      }
      createMediaStreamSource() { return source }
      close = close
    }
    vi.stubGlobal('AudioContext', FakeAudioContext)
    const onSample = vi.fn()
    const stop = monitorAudioPeaks({} as MediaStream, onSample)
    expect(onSample).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(400)
    expect(onSample).toHaveBeenCalledTimes(3)
    expect(bufferSizes).toEqual([512, 512, 512])
    expect(source.connect).toHaveBeenCalledWith(analyser)

    stop()
    stop()
    expect(disconnect).toHaveBeenCalledTimes(2)
    expect(close).toHaveBeenCalledTimes(1)
    vi.advanceTimersByTime(1000)
    expect(onSample).toHaveBeenCalledTimes(3)
  })
})
