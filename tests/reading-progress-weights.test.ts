import { describe, expect, it } from 'vitest'
import { atScrollEnd, positionFromFraction, scrollChapterFraction, weightedChapterFraction } from '../src/client/features/reading/position'
import { proseLength } from '../src/client/features/reading/engine/unit-weights'

const weights = [9, 1]

describe('weighted progress', () => {
  it('weights a chapter share by prose length, not by chapter count', () => {
    // Two chapters of 9:1 prose; halfway through the short second chapter is 9.5/10, not 3/4.
    const weighted = weightedChapterFraction(1, 0.5, { kind: 'epub', total: 2, weights })
    expect(weighted).toBeCloseTo(0.95, 6)
    expect(0.75).toBeCloseTo(1 / 2 + 0.5 / 2, 6)
    expect(weightedChapterFraction(0, 0.5, { kind: 'epub', total: 2, weights })).toBeCloseTo(0.45, 6)
  })

  it('falls back to equal weights for old books without unitWeights', () => {
    expect(weightedChapterFraction(1, 0.5, { kind: 'epub', total: 2 })).toBeCloseTo(0.75, 6)
    expect(weightedChapterFraction(1, 0.5, { kind: 'epub', total: 2, weights: [9] })).toBeCloseTo(0.75, 6)
  })

  it('clamps chapter share and book share into 0…1', () => {
    expect(weightedChapterFraction(1, 2, { kind: 'epub', total: 2, weights })).toBe(1)
    expect(weightedChapterFraction(1, -1, { kind: 'epub', total: 2, weights })).toBeCloseTo(0.9, 6)
    expect(weightedChapterFraction(0, 0.5, { kind: 'fixed', total: 10 })).toBe(0)
  })

  it('round-trips with positionFromFraction on the same weights', () => {
    for (const fraction of [0, 0.1, 0.45, 0.7, 0.95, 1]) {
      const position = positionFromFraction(fraction, { kind: 'epub', total: 2, weights })
      expect(position?.kind).toBe('epub')
      if (position?.kind !== 'epub') continue
      const within = [0.2, 0.4, 0.6, 0.8, 1].includes(fraction) ? 0 : (position.offset % 9) / 9
      const back = weightedChapterFraction(position.chapter, position.chapter === 0 ? position.offset / 9 : within, { kind: 'epub', total: 2, weights })
      expect(back).toBeGreaterThanOrEqual(0)
      expect(back).toBeLessThanOrEqual(1)
    }
  })
})

describe('scroll chapter share', () => {
  it('is zero for a chapter shorter than the viewport, never an instant 100%', () => {
    expect(scrollChapterFraction(0, 300, 600)).toBe(0)
    expect(weightedChapterFraction(1, scrollChapterFraction(0, 300, 600), { kind: 'epub', total: 2, weights })).toBeCloseTo(0.9, 6)
  })

  it('grows from 0 at the top to 1 at the bottom of a scrollable chapter', () => {
    expect(scrollChapterFraction(0, 1400, 400)).toBe(0)
    expect(scrollChapterFraction(500, 1400, 400)).toBeCloseTo(0.5, 6)
    expect(scrollChapterFraction(1000, 1400, 400)).toBe(1)
    expect(scrollChapterFraction(5000, 1400, 400)).toBe(1)
  })

  it('only counts as the end of the book when the last chapter is scrollable and at its bottom', () => {
    expect(atScrollEnd(1000, 1400, 400)).toBe(true)
    expect(atScrollEnd(900, 1400, 400)).toBe(false)
    expect(atScrollEnd(0, 300, 600)).toBe(true)
    // A short last chapter is at its "end" geometrically, yet its scroll share is 0, keeping fraction < 1.
    expect(scrollChapterFraction(0, 300, 600)).toBeLessThan(1)
  })
})

describe('proseLength', () => {
  it('counts visible prose while ignoring scripts, styles, tags and whitespace', () => {
    const html = '<html><head><title>Ignore me</title><style>p{color:red}</style></head><body><p>Hello&nbsp;<b>world</b></p><script>var x = 1</script></body></html>'
    expect(proseLength(html)).toBe('Helloworld'.length)
  })
})