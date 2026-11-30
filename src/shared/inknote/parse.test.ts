import { describe, expect, it } from 'vitest'
import { emptyPageContent, extractPageText, normalizeLegacyPage, parseInknotePageContent, parseInknoteRecordingEvent, parseNote2Envelope, sanitizePageForSave, serializePageContent } from './parse'
import type { InknotePageContent } from './types'

const ASSET = `a${'b'.repeat(25)}`

function page(overrides: Partial<InknotePageContent> = {}): InknotePageContent {
  return {
    ...emptyPageContent(),
    strokes: [{
      id: 's1', tool: 'pen', style: 'normal', shape: null, color: '#123456', width: 4,
      points: [{ x: 1, y: 2, p: 0.5, tx: -20, ty: 35 }, { x: 3, y: 4, p: 0.6 }],
    }],
    texts: [{
      id: 't1', x: 0.1, y: 0.2, w: 0.3, h: 0.1, text: 'Hello 世界', fontSize: 26,
      color: '#1e293b', align: 'left', bold: false, italic: false, underline: false,
      hl: null, lh: 1.3, list: null, rot: 30,
    }],
    images: [{ id: 'i1', x: 0.2, y: 0.2, w: 0.4, h: 0.3, assetId: ASSET, url: `/api/inknote/assets/${ASSET}`, rot: 0, sticker: '⭐' }],
    ...overrides,
  }
}

describe('parseInknotePageContent', () => {
  it('round-trips a page and extracts its text', () => {
    const raw = serializePageContent(page())
    const parsed = parseInknotePageContent(raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.content.strokes[0]!.points).toHaveLength(2)
    expect(extractPageText(parsed.content)).toBe('hello 世界')
    expect(serializePageContent(parsed.content)).toBe(raw)
  })

  it('round-trips an optional closed-shape fill', () => {
    const content = page({
      strokes: [{ ...page().strokes[0]!, shape: 'rect', fill: '#facc15' }],
    })
    const parsed = parseInknotePageContent(serializePageContent(content))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(parsed.content.strokes[0]!.fill).toBe('#facc15')
  })

  it('keeps source text searchable without turning it into a visible text box', () => {
    const content = page()
    content.texts[0]!.searchOnly = true
    const parsed = parseInknotePageContent(serializePageContent(content))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.content.texts[0]!.searchOnly).toBe(true)
      expect(extractPageText(parsed.content)).toContain('hello 世界')
    }
  })

  it('keeps corrected handwriting text in the searchable page text', () => {
    const content = page()
    content.strokes[0]!.ocrText = 'Newton second law'
    const parsed = parseInknotePageContent(serializePageContent(content))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(extractPageText(parsed.content)).toContain('newton second law')
  })

  it('rejects wrong envelopes, bad JSON and oversized content', () => {
    expect(parseInknotePageContent('{"format":"other","version":1}')).toEqual({ ok: false, reason: 'invalid_shape' })
    expect(parseInknotePageContent('{')).toEqual({ ok: false, reason: 'invalid_json' })
    const big = page({ texts: [{ ...page().texts[0]!, text: 'x'.repeat(1_900_000) }] })
    expect(parseInknotePageContent(JSON.stringify(big))).toEqual({ ok: false, reason: 'too_large' })
  })

  it('drops malformed items without letting them reach the page', () => {
    const parsed = parseInknotePageContent(JSON.stringify({
      ...page(),
      strokes: [{ id: 'bad', tool: 'pen', color: 'red', points: [] }],
      images: [{ id: 'x', url: 'https://evil.example/x.png' }],
    }))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.content.strokes).toHaveLength(0)
    expect(parsed.content.images).toHaveLength(0)
    expect(parsed.dropped).toBeGreaterThan(0)
  })

  it('counts invalid stroke points that are removed with their item', () => {
    const parsed = parseInknotePageContent(JSON.stringify({
      ...page(),
      strokes: [{ ...page().strokes[0]!, points: [{ x: 1, y: 2, p: 0.5 }, { x: 'bad', y: 2, p: 0.5 }] }],
    }))
    expect(parsed.ok).toBe(true)
    if (parsed.ok) {
      expect(parsed.content.strokes[0]!.points).toHaveLength(1)
      expect(parsed.dropped).toBe(1)
    }
  })

  it('collects only the account asset ids a save references', () => {
    const result = sanitizePageForSave(serializePageContent(page()))
    expect(result.ok).toBe(true)
    if (result.ok) expect(result.result.assetIds).toEqual([ASSET])
  })

  it('round-trips layers, visibility and the layer each item draws on', () => {
    const content = page({
      layers: [
        { id: 'layer-1', name: 'Base', visible: true },
        { id: 'layer-2', name: 'Ink', visible: false },
      ],
      strokes: [{ ...page().strokes[0]!, layer: 'layer-2' }],
    })
    const raw = serializePageContent(content)
    const parsed = parseInknotePageContent(raw)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.content.layers).toEqual(content.layers)
    expect(parsed.content.strokes[0]!.layer).toBe('layer-2')
    expect(serializePageContent(parsed.content)).toBe(raw)
  })

  it('drops an item layer that names no layer and keeps layers out of a legacy page', () => {
    const parsed = parseInknotePageContent(JSON.stringify({
      ...page({ layers: [{ id: 'layer-1', name: 'Base', visible: true }] }),
      strokes: [{ ...page().strokes[0]!, layer: 'missing' }],
    }))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.content.strokes[0]!.layer).toBeUndefined()
    expect(parseInknotePageContent(serializePageContent(page())).ok).toBe(true)
    const legacy = parseInknotePageContent(serializePageContent(page()))
    if (legacy.ok) expect(legacy.content.layers).toBeUndefined()
  })
})

describe('recording transcript events', () => {
  it('accepts bounded final text and rejects blank or oversized text', () => {
    const base = { t: 1200, type: 'transcript', pageId: '01m61bvqvcd7dxe3337x8pxwhz' }
    expect(parseInknoteRecordingEvent({ ...base, data: { text: '  Newton law  ' } }))
      .toEqual({ ...base, data: { text: 'Newton law' } })
    expect(parseInknoteRecordingEvent({ ...base, data: { text: '   ' } })).toBeNull()
    expect(parseInknoteRecordingEvent({ ...base, data: { text: 'x'.repeat(5001) } })).toBeNull()
  })
})

describe('legacy note2 pages', () => {
  it('maps data URL media to pending assets', () => {
    const legacy = normalizeLegacyPage({
      strokes: [{ id: 's', tool: 'pen', color: '#1e293b', width: 4, points: [{ x: 1, y: 1, p: 1 }] }],
      texts: [{ id: 't', x: 0, y: 0, w: 0.2, h: 0.1, text: 'legacy', fontSize: 26, color: '#1e293b', align: 'left' }],
      images: [{ id: 'i', x: 0, y: 0, w: 0.2, h: 0.2, src: 'data:image/png;base64,AAAA' }],
      bg: { src: 'data:image/jpeg;base64,BBBB', alpha: 0.5 },
    })
    expect(legacy).not.toBeNull()
    expect(legacy!.pendingAssets.map((entry) => entry.path)).toEqual(['images.0.src', 'bg.src'])
    expect(legacy!.content.images[0]!.url).toBe('')
    expect(legacy!.content.bg?.alpha).toBe(0.5)
  })

  it('reads a page exported with the older url field as well as src', () => {
    const legacy = normalizeLegacyPage({
      strokes: [],
      texts: [],
      images: [{ id: 'i', x: 0, y: 0, w: 0.2, h: 0.2, url: 'data:image/png;base64,AAAA' }],
      bg: { url: 'data:image/jpeg;base64,BBBB' },
    })
    expect(legacy).not.toBeNull()
    expect(legacy!.pendingAssets.map((entry) => entry.path)).toEqual(['images.0.src', 'bg.src'])
  })

  it('keeps layers when a note2 page carries them', () => {
    const legacy = normalizeLegacyPage({
      layers: [{ id: 'l1', name: 'Base', visible: true }, { id: 'l2', name: 'Ink', visible: false }],
      strokes: [{ id: 's', tool: 'pen', color: '#1e293b', width: 4, points: [{ x: 1, y: 1, p: 1 }], layer: 'l2' }],
      texts: [],
      images: [],
    })
    expect(legacy?.content.layers).toEqual([
      { id: 'l1', name: 'Base', visible: true },
      { id: 'l2', name: 'Ink', visible: false },
    ])
    expect(legacy?.content.strokes[0]?.layer).toBe('l2')
  })

  it('recognises both note2 export envelopes', () => {
    expect(parseNote2Envelope({ format: 'note2', version: 1, type: 'note', note: { id: 'n' } })?.notes).toHaveLength(1)
    expect(parseNote2Envelope({ format: 'note2', version: 1, type: 'library', library: { notes: { a: {}, b: {} } } })?.notes).toHaveLength(2)
    expect(parseNote2Envelope({ format: 'note2', version: 1, type: 'other' })).toBeNull()
  })
})
