/**
 * Lightweight offline energy/onset analysis for experimental beat-aware transitions.
 *
 * The pure analyzer works on decoded mono/multi-channel PCM and can run in a Web Worker. It estimates
 * tempo from regular onset intervals, reports a confidence score and detects a quieter outro tail.
 * Anything unstable (classical, speech, ambient noise) gets `reliable: false` so the player falls
 * back to the configured plain crossfade instead of forcing beat alignment.
 */
export interface BeatAnalysis {
  bpm: number | null
  beatMs: number
  confidence: number
  firstBeatMs: number
  outroStartMs: number | null
  reliable: boolean
  durationMs: number
}

const WINDOW_MS = 20
const MIN_BPM = 50
const MAX_BPM = 200
const RELIABLE_CONFIDENCE = 0.55

function downmix(input: Float32Array | readonly Float32Array[]): Float32Array {
  if (!Array.isArray(input)) return input as Float32Array
  const channels = input as readonly Float32Array[]
  if (channels.length === 0) return new Float32Array(0)
  const length = channels[0]?.length ?? 0
  if (channels.length === 1) return channels[0] ?? new Float32Array(0)
  const out = new Float32Array(length)
  for (const channel of channels) {
    for (let index = 0; index < length; index += 1) out[index] += (channel[index] ?? 0) / channels.length
  }
  return out
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : sorted[middle] ?? 0
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value))
}

export function analyzeBeatSamples(
  input: Float32Array | readonly Float32Array[],
  sampleRate: number,
): BeatAnalysis {
  const mono = downmix(input)
  const durationMs = sampleRate > 0 ? Math.round((mono.length / sampleRate) * 1000) : 0
  const windowSize = Math.max(1, Math.round(sampleRate * (WINDOW_MS / 1000)))
  const windows = Math.floor(mono.length / windowSize)
  if (sampleRate <= 0 || windows < 8) {
    return { bpm: null, beatMs: 0, confidence: 0, firstBeatMs: 0, outroStartMs: null, reliable: false, durationMs }
  }

  const energy = new Float32Array(windows)
  for (let index = 0; index < windows; index += 1) {
    const start = index * windowSize
    let sum = 0
    for (let offset = 0; offset < windowSize; offset += 1) {
      const sample = mono[start + offset] ?? 0
      sum += sample * sample
    }
    energy[index] = Math.sqrt(sum / windowSize)
  }

  const onset = new Float32Array(windows)
  let onsetSum = 0
  for (let index = 1; index < windows; index += 1) {
    const delta = Math.max(0, energy[index]! - energy[index - 1]!)
    onset[index] = delta
    onsetSum += delta
  }
  const onsetMean = onsetSum / Math.max(1, windows - 1)
  let variance = 0
  for (let index = 1; index < windows; index += 1) {
    const diff = onset[index]! - onsetMean
    variance += diff * diff
  }
  const onsetStd = Math.sqrt(variance / Math.max(1, windows - 1))
  const threshold = onsetMean + onsetStd * 0.8

  const peaks: number[] = []
  for (let index = 1; index < windows - 1; index += 1) {
    const value = onset[index]!
    if (value < threshold || value <= onset[index - 1]! || value < onset[index + 1]!) continue
    // Collapse adjacent windows of one attack into a single onset.
    if (peaks.length > 0 && index - peaks[peaks.length - 1]! < 2) continue
    peaks.push(index)
  }

  const intervals: number[] = []
  for (let index = 1; index < peaks.length; index += 1) {
    const seconds = ((peaks[index]! - peaks[index - 1]!) * WINDOW_MS) / 1000
    if (seconds >= 60 / MAX_BPM && seconds <= 60 / MIN_BPM) intervals.push(seconds)
  }
  const beatSeconds = median(intervals)
  let bpm: number | null = null
  let confidence = 0
  if (intervals.length >= 3 && beatSeconds > 0) {
    const estimated = 60 / beatSeconds
    if (estimated >= MIN_BPM && estimated <= MAX_BPM) {
      bpm = Math.round(estimated * 10) / 10
      const averageDeviation = intervals.reduce((sum, value) => sum + Math.abs(value - beatSeconds), 0) / intervals.length
      const regularity = 1 - averageDeviation / beatSeconds
      const sampleFactor = Math.min(1, intervals.length / 8)
      confidence = clamp01(regularity * (0.7 + 0.3 * sampleFactor))
    }
  }
  const reliable = bpm !== null && confidence >= RELIABLE_CONFIDENCE
  const beatMs = reliable && bpm ? 60_000 / bpm : 0
  const firstBeatMs = reliable && peaks.length > 0 ? Math.round(peaks[0]! * WINDOW_MS) : 0

  let outroStartMs: number | null = null
  const activeEnergy = [...energy].sort((left, right) => left - right)
  const loud = activeEnergy.slice(Math.floor(activeEnergy.length * 0.8))
  const reference = loud.length > 0 ? loud.reduce((sum, value) => sum + value, 0) / loud.length : 0
  if (reference > 0.0005) {
    let quietStart = windows
    while (quietStart > 0 && energy[quietStart - 1]! < reference * 0.35) quietStart -= 1
    if (quietStart > windows * 0.55 && quietStart < windows - 1) {
      outroStartMs = Math.round(quietStart * WINDOW_MS)
    }
  }

  return { bpm, beatMs, confidence, firstBeatMs, outroStartMs, reliable, durationMs }
}

export function beatAlignedLeadMs(configuredLeadMs: number, analysis: BeatAnalysis | null | undefined): number {
  if (!analysis?.reliable || analysis.beatMs <= 0 || !Number.isFinite(configuredLeadMs) || configuredLeadMs <= 0) {
    return configuredLeadMs
  }
  const barMs = analysis.beatMs * 4
  const aligned = Math.floor(configuredLeadMs / barMs) * barMs
  return aligned >= analysis.beatMs ? aligned : configuredLeadMs
}

export function beatAlignedCrossfadeMs(
  configuredMs: number,
  current: BeatAnalysis | null | undefined,
  next: BeatAnalysis | null | undefined,
): { ms: number; aligned: boolean; barMs: number } {
  if (!current?.reliable || !next?.reliable || current.beatMs <= 0 || !Number.isFinite(configuredMs) || configuredMs <= 0) {
    return { ms: configuredMs, aligned: false, barMs: 0 }
  }
  const barMs = current.beatMs * 4
  const aligned = Math.floor(configuredMs / barMs) * barMs
  if (aligned < current.beatMs) return { ms: configuredMs, aligned: false, barMs }
  return { ms: Math.min(configuredMs, aligned), aligned: true, barMs }
}
