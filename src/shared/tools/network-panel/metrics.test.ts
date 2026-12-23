/**
 * Latency statistics and the 0–100 quality score: hand-checkable samples, boundary labels and the
 * reweighting when no latency sample exists.
 */
import { describe, expect, it } from 'vitest'
import { qualityLabel, qualityScore, summarizeRtt } from './metrics'

describe('summarizeRtt', () => {
  it('summarizes an odd sample set with median and mean absolute jitter', () => {
    expect(summarizeRtt([10, 30, 20])).toEqual({
      min: 10,
      median: 20,
      avg: 20,
      jitter: 15,
      max: 30,
    })
  })

  it('averages the two middle samples for an even count', () => {
    const summary = summarizeRtt([10, 20, 30, 40])
    expect(summary).toMatchObject({ min: 10, median: 25, avg: 25, max: 40 })
    expect(summary!.jitter).toBeCloseTo(10)
  })

  it('ignores unusable samples and returns null when nothing is left', () => {
    expect(summarizeRtt([])).toBeNull()
    expect(summarizeRtt([Number.NaN, -1])).toBeNull()
    expect(summarizeRtt([12, Number.NaN, -5])).toMatchObject({ min: 12, max: 12, median: 12, jitter: 0 })
  })
})

describe('qualityScore', () => {
  it('reaches 100 for a fast link with low latency and jitter', () => {
    expect(qualityScore({ downloadBps: 62_500_000, latencyMs: 10, jitterMs: 2 })).toBe(100)
  })

  it('scores zero for no throughput, high latency and high jitter', () => {
    expect(qualityScore({ downloadBps: 0, latencyMs: 400, jitterMs: 200 })).toBe(0)
  })

  it('normalizes over the available weights when latency is missing', () => {
    const withLatency = qualityScore({ downloadBps: 62_500_000, latencyMs: 15, jitterMs: 5 })
    const withoutLatency = qualityScore({ downloadBps: 62_500_000 })
    expect(withLatency).toBe(100)
    expect(withoutLatency).toBe(100)
    expect(qualityScore({ uploadBps: 62_500_000, latencyMs: 15, jitterMs: 5 })).toBe(100)
    expect(qualityScore({ downloadBps: 0, latencyMs: 15, jitterMs: 5 })).toBe(45)
  })
})

describe('qualityLabel', () => {
  it('maps the score boundaries', () => {
    expect(qualityLabel(80)).toBe('excellent')
    expect(qualityLabel(79)).toBe('good')
    expect(qualityLabel(60)).toBe('good')
    expect(qualityLabel(59)).toBe('fair')
    expect(qualityLabel(40)).toBe('fair')
    expect(qualityLabel(39)).toBe('poor')
  })
})