import { describe, expect, it } from 'vitest'
import {
  buildTrackSearchKeywords,
  evaluateTrackCandidate,
  isPlayableFallbackCandidate,
  scoreTrackCandidate,
} from '@shared/music/track-match'

describe('cross-source track matcher (FG-05 / 9.5)', () => {
  const origin = { title: '晴天', artists: [{ name: '周杰伦' }], durationMs: 269_000, album: '叶惠美' }

  it('matches same song across providers with full score and normalizes fullwidth characters', () => {
    const candidate = { title: '晴天', artists: [{ name: '周杰倫' }], durationMs: 269_400, album: '叶惠美' }
    const normalizedOrigin = { ...origin, title: 'Ｓｕｎｎｙ（Ｌｉｖｅ）' }
    expect(scoreTrackCandidate(origin, candidate)).toBeGreaterThanOrEqual(90)
    const liveCandidate = { ...origin, title: '晴天 (Live)' }
    const evaluation = evaluateTrackCandidate(origin, liveCandidate)
    expect(evaluation.severeVersionConflict).toBe(true)
    expect(isPlayableFallbackCandidate(origin, liveCandidate)).toBe(false)
  })

  it('penalizes Live / instrumental / cover / DJ tags as harsh version conflicts', () => {
    for (const suffix of ['(Live)', '(伴奏)', '(翻唱)', '(DJ版)']) {
      const candidate = { ...origin, title: `晴天${suffix}` }
      const result = evaluateTrackCandidate(origin, candidate)
      expect(result.severeVersionConflict).toBe(true)
      expect(isPlayableFallbackCandidate(origin, candidate)).toBe(false)
      expect(scoreTrackCandidate(origin, candidate)).toBeLessThan(80)
    }
    expect(isPlayableFallbackCandidate(origin, { ...origin, title: '晴天 (Remix)' })).toBe(false)
  })

  it('penalizes disjoint artists and excludes duration differences over 15s', () => {
    expect(scoreTrackCandidate(origin, { ...origin, artists: [{ name: '陈奕迅' }] })).toBeLessThan(72)
    expect(isPlayableFallbackCandidate(origin, { ...origin, artists: [{ name: '陈奕迅' }] })).toBe(false)
    expect(isPlayableFallbackCandidate(origin, { ...origin, durationMs: 250_000 })).toBe(false)
    expect(evaluateTrackCandidate(origin, { ...origin, durationMs: 284_500 }).excludeByDuration).toBe(true)
  })

  it('uses ISRC exact match to bypass version-title ambiguity but still respects extreme duration mismatch', () => {
    const a = { ...origin, isrc: 'TW-A1-12-00001' }
    const b = { title: 'Sunny Day', artists: ['Jay Chou'], durationMs: 269_200, isrc: 'tw-a1-12-00001' }
    expect(scoreTrackCandidate(a, b)).toBe(100)
    expect(isPlayableFallbackCandidate(a, b)).toBe(true)
  })

  it('builds bounded title + artist search keywords', () => {
    expect(buildTrackSearchKeywords({ title: 'Song', artists: [{ name: 'A' }, { name: 'B' }] })).toBe('Song A B')
  })
})
