import { describe, expect, it } from 'vitest'
import { buildOffsetSnapshot, offsetAtLimit } from '../src/client/features/reading/engine/offset-snapshot'
import type { TextIndex } from '../src/client/features/reading/engine/text-index'

function fakeChapter(count: number, axisFor: (at: number) => number): { index: TextIndex; doc: HTMLElement; elements: HTMLElement[] } {
  const doc = document.createElement('div')
  const elements: HTMLElement[] = []
  const nodes: Text[] = []
  const starts: number[] = []
  let text = ''
  for (let at = 0; at < count; at++) {
    const span = document.createElement('span')
    const node = document.createTextNode('abcde')
    span.appendChild(node)
    Object.defineProperty(span, 'offsetLeft', { value: axisFor(at), configurable: true })
    Object.defineProperty(span, 'offsetTop', { value: 20 + axisFor(at), configurable: true })
    doc.appendChild(span)
    elements.push(span)
    nodes.push(node)
    starts.push(text.length)
    text += 'abcde'
  }
  Object.defineProperty(doc, 'offsetTop', { value: 20, configurable: true })
  return { index: { nodes, starts, text }, doc, elements }
}

function linearScan(index: TextIndex, mode: 'x' | 'y', docTop: number, limit: number): number {
  for (let at = 0; at < index.nodes.length; at++) {
    const element = index.nodes[at]!.parentElement!
    const position = mode === 'y' ? element.offsetTop - docTop : element.offsetLeft
    if (position + 1 >= limit) return index.starts[at] ?? 0
  }
  return index.text.length
}

describe('offset snapshot lookup', () => {
  it('agrees with the linear scan in both axes for every limit across the range', () => {
    const vertical = fakeChapter(6, (at) => at * 140)
    const vDocTop = 20
    const vSnap = buildOffsetSnapshot(vertical.index, 'y', vertical.doc)
    for (let limit = -10; limit <= 900; limit += 7) {
      expect(offsetAtLimit(vSnap, limit)).toBe(linearScan(vertical.index, 'y', vDocTop, limit))
    }

    const horizontal = fakeChapter(5, (at) => at * 300)
    const hSnap = buildOffsetSnapshot(horizontal.index, 'x', horizontal.doc)
    for (let limit = -10; limit <= 1300; limit += 5) {
      expect(offsetAtLimit(hSnap, limit)).toBe(linearScan(horizontal.index, 'x', 20, limit))
    }
  })

  it('falls back to the end of the text when no node has moved past the limit, and handles an empty chapter', () => {
    const chapter = fakeChapter(3, (at) => at * 50)
    const snap = buildOffsetSnapshot(chapter.index, 'y', chapter.doc)
    expect(offsetAtLimit(snap, 9999)).toBe(15)

    const empty: TextIndex = { nodes: [], starts: [], text: '' }
    expect(offsetAtLimit(buildOffsetSnapshot(empty, 'x', chapter.doc), 10)).toBe(0)
  })

  it('answers lookups from the snapshot without touching layout again', () => {
    const chapter = fakeChapter(4, (at) => at * 80)
    const snap = buildOffsetSnapshot(chapter.index, 'y', chapter.doc)
    for (const element of chapter.elements) {
      Object.defineProperty(element, 'offsetTop', { get() { throw new Error('layout read after snapshot') }, configurable: true })
      Object.defineProperty(element, 'offsetLeft', { get() { throw new Error('layout read after snapshot') }, configurable: true })
    }
    expect(offsetAtLimit(snap, 160)).toBe(offsetAtLimit(snap, 160))
  })
})