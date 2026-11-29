import { describe, expect, it } from 'vitest'
import type { InknotePageContent, InknoteStroke } from '@shared/inknote/types'
import { emptyPageContent, serializePageContent } from '@shared/inknote/parse'
import { appendStrokeSnapshot } from './snapshot-delta'

function stroke(id: string): InknoteStroke {
  return {
    id,
    tool: 'pen',
    style: 'normal',
    shape: null,
    color: '#123456',
    width: 4,
    points: [{ x: 1, y: 2, p: 0.5 }],
  }
}

describe('appendStrokeSnapshot', () => {
  it('matches canonical serialization for empty and populated pages', () => {
    const empty = emptyPageContent()
    expect(appendStrokeSnapshot(serializePageContent(empty), stroke('a'))).toBe(serializePageContent({ ...empty, strokes: [stroke('a')] }))

    const page: InknotePageContent = {
      ...empty,
      strokes: [stroke('existing')],
      texts: [{
        id: 't1', x: 0.1, y: 0.1, w: 0.2, h: 0.1, text: 'brackets ] and "quotes"', fontSize: 20,
        color: '#111111', align: 'left', bold: false, italic: false, underline: false, hl: null, lh: 1.3, list: null,
      }],
      layers: [{ id: 'layer-1', name: 'Base', visible: true }],
    }
    page.strokes[0]!.layer = 'layer-1'
    const appended = { ...stroke('appended'), layer: 'layer-1' }
    expect(appendStrokeSnapshot(serializePageContent(page), appended)).toBe(serializePageContent({ ...page, strokes: [...page.strokes, appended] }))
  })

  it('appends to a 500k-point page inside the automated budget', () => {
    const points = Array.from({ length: 500_000 }, (_, index) => ({ x: index % 1000, y: index % 700, p: 0.5 }))
    const page = { ...emptyPageContent(), strokes: [{ ...stroke('large'), points }] }
    const before = serializePageContent(page)
    const started = performance.now()
    const after = appendStrokeSnapshot(before, stroke('appended'))
    const elapsed = performance.now() - started
    expect(JSON.parse(after).strokes[0].points).toHaveLength(500_000)
    expect(JSON.parse(after).strokes[1].id).toBe('appended')
    expect(elapsed).toBeLessThan(1_000)
  })

  it('rejects a snapshot without a terminated strokes array', () => {
    expect(() => appendStrokeSnapshot('{}', stroke('a'))).toThrow(/no strokes array/)
    expect(() => appendStrokeSnapshot('{"strokes":[', stroke('a'))).toThrow(/unterminated/)
  })
})
