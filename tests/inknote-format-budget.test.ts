// @vitest-environment node
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import { emptyPageContent, serializePageContent } from '../src/shared/inknote/parse'

function percentile(values: number[], fraction: number): number {
  return values[Math.min(values.length - 1, Math.floor(values.length * fraction))]!
}

describe('inknote page format budget', () => {
  it('keeps representative v1 pages small enough that a v2 rewrite has no measured need', () => {
    const sizes: number[] = []
    const compressed: number[] = []
    for (let pageIndex = 0; pageIndex < 120; pageIndex++) {
      const page = emptyPageContent()
      page.strokes = Array.from({ length: 40 }, (_, strokeIndex) => ({
        id: `stroke-${strokeIndex}`,
        tool: 'pen' as const,
        style: 'normal' as const,
        shape: null,
        color: '#1e293b',
        width: 3,
        points: Array.from({ length: 20 }, (_, pointIndex) => ({
          x: (pointIndex * 17 + strokeIndex * 3) % 800,
          y: (pointIndex * 11 + pageIndex) % 1000,
          p: 0.4 + (pointIndex % 5) * 0.1,
        })),
      }))
      page.texts = [{
        id: 'text', x: 0.1, y: 0.1, w: 0.6, h: 0.1, text: `Page ${pageIndex}: `.repeat(20), fontSize: 26,
        color: '#111111', align: 'left', bold: false, italic: false, underline: false, hl: null, lh: 1.3, list: null,
      }]
      const json = serializePageContent(page)
      sizes.push(Buffer.byteLength(json))
      compressed.push(gzipSync(json).byteLength)
    }
    sizes.sort((a, b) => a - b)
    compressed.sort((a, b) => a - b)
    const p50 = percentile(sizes, 0.5)
    const p95 = percentile(sizes, 0.95)
    const ratio = percentile(compressed, 0.5) / p50
    expect(p95).toBeLessThan(1_800_000)
    expect(ratio).toBeLessThan(0.35)
    console.log(`[inknote format] v1 p50=${p50}B p95=${p95}B gzip-p50-ratio=${ratio.toFixed(3)}`)
  })
})
