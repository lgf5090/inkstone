/** Recording peaks: one bar per bucket, stored with the recording so a list can draw it without decoding. */
export interface AudioPeakSample {
  elapsedMs: number
  peak: number
}

export function downsamplePeaks(samples: ArrayLike<number>, count = 64): number[] {
  if (samples.length === 0 || count <= 0) return []
  const peaks: number[] = []
  const bucket = Math.max(1, Math.floor(samples.length / count))
  for (let index = 0; index < count; index += 1) {
    const start = index * bucket
    if (start >= samples.length) break
    let peak = 0
    const end = Math.min(samples.length, start + bucket)
    for (let cursor = start; cursor < end; cursor += 1) peak = Math.max(peak, Math.abs(samples[cursor] ?? 0))
    peaks.push(Math.min(1, Math.max(0, peak)))
  }
  const loudest = Math.max(...peaks, 1e-6)
  return peaks.map((value) => Number((value / loudest).toFixed(3)))
}

export function audioPeaksFromSamples(samples: readonly AudioPeakSample[], count = 64): number[] {
  if (samples.length === 0 || count <= 0) return []
  let seconds = 0
  for (const sample of samples) {
    if (Number.isFinite(sample.elapsedMs) && sample.elapsedMs >= 0) {
      seconds = Math.max(seconds, Math.floor(sample.elapsedMs / 1000) + 1)
    }
  }
  const buckets = new Float32Array(seconds)
  for (const sample of samples) {
    if (!Number.isFinite(sample.elapsedMs) || sample.elapsedMs < 0 || !Number.isFinite(sample.peak)) continue
    const index = Math.floor(sample.elapsedMs / 1000)
    if (index < buckets.length) buckets[index] = Math.max(buckets[index]!, Math.max(0, Math.min(1, sample.peak)))
  }
  return downsamplePeaks(buckets, count)
}

export function monitorAudioPeaks(stream: MediaStream, onSample: (sample: AudioPeakSample) => void): () => void {
  const Ctor = typeof window === 'undefined'
    ? undefined
    : window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return () => {}
  const context = new Ctor()
  const startedAt = Date.now()
  let stopped = false
  try {
    const analyser = context.createAnalyser()
    analyser.fftSize = 512
    const source = context.createMediaStreamSource(stream)
    source.connect(analyser)
    const buffer = new Float32Array(analyser.fftSize)
    const sample = () => {
      analyser.getFloatTimeDomainData(buffer)
      let peak = 0
      for (const value of buffer) peak = Math.max(peak, Math.abs(value))
      onSample({ elapsedMs: Date.now() - startedAt, peak })
    }
    sample()
    const timer = window.setInterval(sample, 200)
    return () => {
      if (stopped) return
      stopped = true
      window.clearInterval(timer)
      source.disconnect()
      analyser.disconnect()
      void context.close()
    }
  } catch (error) {
    console.warn('[inkstone] Could not monitor the recording waveform:', error)
    void context.close()
    return () => {}
  }
}
