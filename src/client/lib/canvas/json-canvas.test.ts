import { describe, expect, it } from 'vitest'
import { canvasToExcalidrawElements, excalidrawElementsToCanvas, parseJsonCanvas, serializeJsonCanvas } from './json-canvas'

const SAMPLE = JSON.stringify({
  nodes: [
    { id: 'a', type: 'text', x: 0, y: 0, width: 200, height: 60, text: 'Hello' },
    { id: 'b', type: 'file', x: 300, y: 0, width: 160, height: 120, file: 'Assets/photo.png' },
    { id: 'c', type: 'group', x: -20, y: -20, width: 520, height: 180, label: 'Frame' },
  ],
  edges: [{ id: 'e1', fromNode: 'a', toNode: 'b', fromEnd: 'none', toEnd: 'arrow' }],
})

describe('JSON Canvas interoperability', () => {
  it('parses valid canvas and rejects invalid references', () => {
    const parsed = parseJsonCanvas(SAMPLE)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.canvas.nodes).toHaveLength(3)
    expect(parsed.canvas.edges[0]?.fromNode).toBe('a')
    expect(parseJsonCanvas('not json').ok).toBe(false)
    expect(parseJsonCanvas(JSON.stringify({ nodes: [{ id: 'a', type: 'text', x: 0, y: 0, width: 10, height: 10 }], edges: [{ id: 'e', fromNode: 'a', toNode: 'missing' }] })).ok).toBe(false)
  })

  it('converts nodes and edges to Excalidraw elements', () => {
    const parsed = parseJsonCanvas(SAMPLE)
    if (!parsed.ok) throw new Error('sample')
    const elements = canvasToExcalidrawElements(parsed.canvas)
    expect(elements.filter((el) => el.type === 'rectangle')).toHaveLength(2)
    expect(elements.filter((el) => el.type === 'text').length).toBeGreaterThanOrEqual(3)
    const arrow = elements.find((el) => el.type === 'arrow')
    expect(arrow).toBeTruthy()
    expect(arrow?.endArrowhead).toBe('arrow')
    expect(arrow?.startArrowhead).toBeNull()
  })

  it('exports whiteboard elements back to canvas with bound edges', () => {
    const parsed = parseJsonCanvas(SAMPLE)
    if (!parsed.ok) throw new Error('sample')
    const elements = canvasToExcalidrawElements(parsed.canvas)
    const exported = excalidrawElementsToCanvas(elements)
    expect(exported.nodes.some((node) => node.id === 'canvas-a' && node.text === 'Hello')).toBe(true)
    expect(exported.nodes.some((node) => node.id === 'canvas-b' && node.text === 'Assets/photo.png')).toBe(true)
    expect(exported.edges).toHaveLength(1)
    expect(exported.edges[0]?.fromNode).toBe('canvas-a')
    expect(exported.edges[0]?.toNode).toBe('canvas-b')
    const reparsed = parseJsonCanvas(serializeJsonCanvas(exported))
    expect(reparsed.ok).toBe(true)
  })
})