/**
 * Latency statistics and the experience score the panel derives from a measurement.
 *
 * Jitter is the mean absolute difference between consecutive round trips — the same number a voice
 * call cares about, not the spread of a sorted list. The score is a bounded heuristic so two runs can
 * be compared at a glance; the underlying numbers stay on screen beside it.
 */

export interface RttSummary {
  min: number
  median: number
  avg: number
  jitter: number
  max: number
}

export interface QualityInput {
  downloadBps?: number
  uploadBps?: number
  latencyMs?: number | null
  jitterMs?: number | null
}

export type QualityLabel = 'excellent' | 'good' | 'fair' | 'poor'

const THROUGHPUT_WEIGHT = 0.55
const LATENCY_WEIGHT = 0.3
const JITTER_WEIGHT = 0.15
const THROUGHPUT_SATURATION_MBPS = 500
const LATENCY_GOOD_MS = 15
const LATENCY_POOR_MS = 300
const JITTER_GOOD_MS = 5
const JITTER_POOR_MS = 100

/** Summary of a set of round-trip samples; null when there is no usable sample. */
export function summarizeRtt(samples: readonly number[]): RttSummary | null {
  const clean = samples.filter((value) => Number.isFinite(value) && value >= 0)
  if (clean.length === 0) return null
  const sorted = [...clean].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  const median = sorted.length % 2 === 0
    ? (sorted[middle - 1]! + sorted[middle]!) / 2
    : sorted[middle]!
  const avg = clean.reduce((total, value) => total + value, 0) / clean.length
  let jitter = 0
  for (let index = 1; index < clean.length; index += 1) {
    jitter += Math.abs(clean[index]! - clean[index - 1]!)
  }
  if (clean.length > 1) jitter /= clean.length - 1
  return {
    min: sorted[0]!,
    median,
    avg,
    jitter,
    max: sorted[sorted.length - 1]!,
  }
}

/** A 0–100 heuristic from speed, latency and jitter; missing latency samples are left out of the average. */
export function qualityScore(input: QualityInput): number {
  const downloadMbps = Math.max(0, input.downloadBps ?? 0) * 8 / 1_000_000
  const uploadMbps = Math.max(0, input.uploadBps ?? 0) * 8 / 1_000_000
  const mbps = downloadMbps + uploadMbps
  const throughput = clamp01(Math.log10(1 + mbps) / Math.log10(1 + THROUGHPUT_SATURATION_MBPS))
  let weighted = throughput * THROUGHPUT_WEIGHT
  let weights = THROUGHPUT_WEIGHT
  if (typeof input.latencyMs === 'number' && Number.isFinite(input.latencyMs)) {
    weighted += clamp01((LATENCY_POOR_MS - input.latencyMs) / (LATENCY_POOR_MS - LATENCY_GOOD_MS)) * LATENCY_WEIGHT
    weights += LATENCY_WEIGHT
  }
  if (typeof input.jitterMs === 'number' && Number.isFinite(input.jitterMs)) {
    weighted += clamp01((JITTER_POOR_MS - input.jitterMs) / (JITTER_POOR_MS - JITTER_GOOD_MS)) * JITTER_WEIGHT
    weights += JITTER_WEIGHT
  }
  return Math.round(clamp01(weighted / weights) * 100)
}

export function qualityLabel(score: number): QualityLabel {
  if (score >= 80) return 'excellent'
  if (score >= 60) return 'good'
  if (score >= 40) return 'fair'
  return 'poor'
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(1, Math.max(0, value))
}