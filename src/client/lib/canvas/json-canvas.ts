/** JSON Canvas 1.0 parser and lossless-enough converter to/from Excalidraw scene elements. */
export interface JsonCanvasNode {
  id: string
  type: 'text' | 'file' | 'link' | 'group'
  x: number
  y: number
  width: number
  height: number
  color?: string
  text?: string
  url?: string
  file?: string
  subpath?: string
  label?: string
  background?: string
}

export interface JsonCanvasEdge {
  id: string
  fromNode: string
  fromSide?: 'top' | 'right' | 'bottom' | 'left'
  fromEnd?: 'none' | 'arrow'
  toNode: string
  toSide?: 'top' | 'right' | 'bottom' | 'left'
  toEnd?: 'none' | 'arrow'
  color?: string
  label?: string
}

export interface JsonCanvas {
  nodes: JsonCanvasNode[]
  edges: JsonCanvasEdge[]
}

type SceneElement = Record<string, unknown>

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function finite(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function stringOr(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function normalizeColor(color: string | undefined): string | undefined {
  if (!color) return undefined
  const trimmed = color.trim()
  if (/^#[0-9a-f]{6}$/i.test(trimmed)) return trimmed
  const presets: Record<string, string> = { '1': '#e03131', '2': '#2f9e44', '3': '#1971c2', '4': '#f08c00', '5': '#6741d9', '6': '#0c8599' }
  return presets[trimmed]
}

export function parseJsonCanvas(input: string): { ok: true; canvas: JsonCanvas } | { ok: false; error: string } {
  let parsed: unknown
  try {
    parsed = JSON.parse(input)
  } catch {
    return { ok: false, error: 'Invalid JSON' }
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.nodes) || !Array.isArray(parsed.edges)) {
    return { ok: false, error: 'Missing nodes or edges' }
  }
  const nodes: JsonCanvasNode[] = []
  for (const raw of parsed.nodes) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.type !== 'string') return { ok: false, error: 'Invalid node' }
    if (!['text', 'file', 'link', 'group'].includes(raw.type)) return { ok: false, error: 'Unsupported node type' }
    if (typeof raw.x !== 'number' || typeof raw.y !== 'number' || typeof raw.width !== 'number' || typeof raw.height !== 'number') return { ok: false, error: 'Invalid node geometry' }
    if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y) || raw.width <= 0 || raw.height <= 0) return { ok: false, error: 'Invalid node geometry' }
    nodes.push({
      id: raw.id,
      type: raw.type as JsonCanvasNode['type'],
      x: raw.x,
      y: raw.y,
      width: raw.width,
      height: raw.height,
      color: typeof raw.color === 'string' ? raw.color : undefined,
      text: typeof raw.text === 'string' ? raw.text : undefined,
      url: typeof raw.url === 'string' ? raw.url : undefined,
      file: typeof raw.file === 'string' ? raw.file : undefined,
      subpath: typeof raw.subpath === 'string' ? raw.subpath : undefined,
      label: typeof raw.label === 'string' ? raw.label : undefined,
      background: typeof raw.background === 'string' ? raw.background : undefined,
    })
  }
  const ids = new Set(nodes.map((node) => node.id))
  const edges: JsonCanvasEdge[] = []
  for (const raw of parsed.edges) {
    if (!isRecord(raw) || typeof raw.id !== 'string' || typeof raw.fromNode !== 'string' || typeof raw.toNode !== 'string') return { ok: false, error: 'Invalid edge' }
    if (!ids.has(raw.fromNode) || !ids.has(raw.toNode)) return { ok: false, error: 'Edge references a missing node' }
    edges.push({
      id: raw.id,
      fromNode: raw.fromNode,
      fromSide: raw.fromSide as JsonCanvasEdge['fromSide'],
      fromEnd: raw.fromEnd as JsonCanvasEdge['fromEnd'],
      toNode: raw.toNode,
      toSide: raw.toSide as JsonCanvasEdge['toSide'],
      toEnd: raw.toEnd as JsonCanvasEdge['toEnd'],
      color: typeof raw.color === 'string' ? raw.color : undefined,
      label: typeof raw.label === 'string' ? raw.label : undefined,
    })
  }
  return { ok: true, canvas: { nodes, edges } }
}

function baseElement(id: string, type: string, x: number, y: number, width: number, height: number, seed: number): SceneElement {
  return {
    id,
    type,
    x,
    y,
    width,
    height,
    angle: 0,
    strokeColor: '#1e1e1e',
    backgroundColor: 'transparent',
    fillStyle: 'solid',
    strokeWidth: 1,
    strokeStyle: 'solid',
    roughness: 1,
    opacity: 100,
    groupIds: [],
    frameId: null,
    roundness: null,
    seed,
    version: 1,
    versionNonce: seed,
    isDeleted: false,
    boundElements: null,
    updated: 1,
    link: null,
    locked: false,
  }
}

function textElement(id: string, x: number, y: number, text: string, seed: number, fontSize = 16): SceneElement {
  return {
    ...baseElement(id, 'text', x, y, Math.max(20, text.length * fontSize * 0.6), fontSize * 1.25, seed),
    strokeColor: '#1e1e1e',
    fontSize,
    fontFamily: 2,
    text,
    textAlign: 'left',
    verticalAlign: 'top',
    containerId: null,
    originalText: text,
    lineHeight: 1.25,
    autoResize: true,
  }
}

export function canvasToExcalidrawElements(canvas: JsonCanvas): SceneElement[] {
  const elements: SceneElement[] = []
  const seeds = new Map<string, number>()
  let seed = 1000
  for (const node of canvas.nodes) {
    seeds.set(node.id, seed)
    const color = normalizeColor(node.color)
    if (node.type === 'text') {
      const el = textElement(`canvas-${node.id}`, node.x, node.y, node.text ?? '', seed)
      if (color) el.strokeColor = color
      elements.push(el)
      seed += 1
      continue
    }
    const rect = baseElement(`canvas-${node.id}`, 'rectangle', node.x, node.y, node.width, node.height, seed)
    if (node.type === 'group') {
      rect.backgroundColor = 'transparent'
      rect.strokeStyle = 'dashed'
    }
    if (color) rect.strokeColor = color
    if (node.type === 'link' && node.url) rect.link = node.url
    if (node.type === 'file' && node.file) rect.link = node.file
    elements.push(rect)
    seed += 1
    const label = node.label ?? (node.type === 'link' ? node.url : node.type === 'file' ? node.file : node.type === 'group' ? 'Group' : '')
    if (label) {
      const labelEl = textElement(`canvas-${node.id}-label`, node.x + 8, node.y + 8, label, seed)
      labelEl.containerId = rect.id
      rect.boundElements = [{ type: 'text', id: labelEl.id }]
      elements.push(labelEl)
    }
    seed += 1
  }
  for (const edge of canvas.edges) {
    const from = canvas.nodes.find((node) => node.id === edge.fromNode)
    const to = canvas.nodes.find((node) => node.id === edge.toNode)
    if (!from || !to) continue
    const startX = from.x + from.width / 2
    const startY = from.y + from.height / 2
    const endX = to.x + to.width / 2
    const endY = to.y + to.height / 2
    const dx = endX - startX
    const dy = endY - startY
    const arrow: SceneElement = {
      ...baseElement(`canvas-${edge.id}`, 'arrow', startX, startY, Math.max(1, Math.abs(dx)), Math.max(1, Math.abs(dy)), seed),
      points: [[0, 0], [dx, dy]],
      lastCommittedPoint: null,
      startBinding: { elementId: `canvas-${from.id}`, focus: 0, gap: 4 },
      endBinding: { elementId: `canvas-${to.id}`, focus: 0, gap: 4 },
      startArrowhead: edge.fromEnd === 'arrow' ? 'arrow' : null,
      endArrowhead: edge.toEnd === 'none' ? null : 'arrow',
      elbowed: false,
    }
    const color = normalizeColor(edge.color)
    if (color) arrow.strokeColor = color
    elements.push(arrow)
    seed += 1
  }
  return elements
}

export function excalidrawElementsToCanvas(elements: readonly SceneElement[]): JsonCanvas {
  const live = elements.filter((element) => element.isDeleted !== true)
  const textByContainer = new Map<string, string>()
  for (const element of live) {
    if (element.type === 'text' && typeof element.containerId === 'string') textByContainer.set(element.containerId, stringOr(element.text))
  }
  const allowed = new Set(['rectangle', 'ellipse', 'diamond', 'text', 'arrow', 'line', 'freedraw', 'image', 'frame'])
  const liveIds = new Set(live.filter((el) => allowed.has(stringOr(el.type))).map((el) => stringOr(el.id)))
  const nodes: JsonCanvasNode[] = []
  const edges: JsonCanvasEdge[] = []
  for (const element of live) {
    const id = stringOr(element.id)
    const type = stringOr(element.type)
    if (type === 'text' && element.containerId) continue
    if (type === 'arrow' || type === 'line') {
      const fromBinding = isRecord(element.startBinding) ? stringOr(element.startBinding.elementId) : ''
      const toBinding = isRecord(element.endBinding) ? stringOr(element.endBinding.elementId) : ''
      if (liveIds.has(fromBinding) && liveIds.has(toBinding)) {
        edges.push({
          id: `edge-${id}`,
          fromNode: fromBinding,
          toNode: toBinding,
          fromEnd: element.startArrowhead ? 'arrow' : 'none',
          toEnd: element.endArrowhead === null ? 'none' : 'arrow',
          color: typeof element.strokeColor === 'string' && element.strokeColor.startsWith('#') ? element.strokeColor : undefined,
        })
      }
      continue
    }
    if (!allowed.has(type) || id === '' || !liveIds.has(id)) continue
    const text = type === 'text' ? stringOr(element.text) : textByContainer.get(id) ?? ''
    nodes.push({
      id,
      type: 'text',
      x: finite(element.x),
      y: finite(element.y),
      width: Math.max(1, finite(element.width, 1)),
      height: Math.max(1, finite(element.height, 1)),
      text,
      color: typeof element.strokeColor === 'string' && /^#[0-9a-f]{6}$/i.test(element.strokeColor) && element.strokeColor.toLowerCase() !== '#1e1e1e' ? element.strokeColor : undefined,
    })
  }
  return { nodes, edges }
}

export function serializeJsonCanvas(canvas: JsonCanvas): string {
  return JSON.stringify({ nodes: canvas.nodes, edges: canvas.edges }, null, 2)
}