/** Ink note engine constants, types, and geometry helpers. */
import { INKNOTE_PAGE_HEIGHT, INKNOTE_PAGE_WIDTH } from '@shared/inknote/constants'
import type { InknoteImage, InknotePageContent, InknotePaper, InknoteShapeKind, InknoteStroke, InknoteTextBox } from '@shared/inknote/types'
import { pointInPolygon, type Bounds, type Point } from '../../../lib/inknote/geometry'
import { type ScaleCorner } from '../../../lib/inknote/document-ops'
import type { InknoteEngine, InknotePageMetrics, InknoteToolState, InknoteViewport } from './inknote-engine-types'

export const MIN_ZOOM = 0.15

export const MAX_ZOOM = 4

export const FIT_PADDING = 40

export const MIN_SAMPLE_DISTANCE = 0.7

export const FAST_STROKE_GAP = 12

export const ERASER_SAMPLE_STEP = 8

export const PIXEL_ERASE_SAMPLE_STEP = 6

export const DEFAULT_ERASER_SIZE = 24

export const LASSO_HANDLE_RADIUS = 16

export const TWO_FINGER_TAP_MS = 320

export const TWO_FINGER_TAP_MOVE = 12

export const TWO_FINGER_TAP_GAP_MS = 180

export const TWO_FINGER_TAP_DISTANCE = 40

export const TWO_FINGER_SCROLL_THRESHOLD = 6

export const PAGE_TURN_DISTANCE = 40

export const PAGE_TURN_LOCK_MS = 400

export const PINCH_RATIO_THRESHOLD = 0.03

export const SHAPE_HOLD_MS = 250

export const SHAPE_MIN_POINTS = 5

export const AUTO_PAGE_RATIO = 0.94

export const AUTO_PAGE_DELAY_MS = 200

export const CLIPBOARD_OFFSET_RATIO = 0.02

export const TEXT_TAP_TOLERANCE = 5

export const MIN_SHAPE_DRAG = 4

export const SHADOW_OFFSET_X = 6

export const SHADOW_OFFSET_Y = 8

export const SELECTION_FILL = 'rgba(37,99,235,.10)'

export const SELECTION_STROKE = 'rgba(37,99,235,.80)'

export const SELECTION_HANDLE = '#2563eb'

export const LASSO_FILL = 'rgba(37,99,235,.10)'

export const LASSO_STROKE = 'rgba(37,99,235,.75)'

export const ERASER_PREVIEW_FILL = 'rgba(220,38,38,.15)'

export const PIXEL_ERASER_PREVIEW_FILL = 'rgba(220,38,38,.14)'

export const SHAPE_PREVIEW_ALPHA = 0.65

export const SHADOW_FILL = 'rgba(0,0,0,.13)'

export const RECT_LIKE_SHAPES: ReadonlySet<InknoteShapeKind> = new Set(['rect', 'square', 'circle', 'ellipse'])

export const DEFAULT_PAPER: InknotePaper = { style: 'line', color: 'white', spacing: 'normal' }

export const DEFAULT_TOOL: InknoteToolState = {
  tool: 'ballpen',
  color: '#1e293b',
  width: 5,
  style: 'normal',
  shape: 'line',
  eraserSize: DEFAULT_ERASER_SIZE,
  eraserMode: 'stroke',
}

export const DEFAULT_METRICS: InknotePageMetrics = {
  width: INKNOTE_PAGE_WIDTH,
  height: INKNOTE_PAGE_HEIGHT,
  contentWidth: INKNOTE_PAGE_WIDTH,
  contentHeight: INKNOTE_PAGE_HEIGHT,
}

export interface InknoteEngineHostExtras {
  /**
   * Scroll the page stack by a display-space delta. Used by one-finger touch and two-finger vertical
   * panning. Without it the engine pans its own viewport instead.
   */
  onScroll?: (dy: number, dx: number) => boolean | void
  /** Human-facing name i18n is the host's job; the engine only reports the recognized kind. */
  onShapeRecognized?: (kind: InknoteShapeKind) => void
  /** Optional behavioural settings that the frozen tool state does not carry. */
  getSettings?: () => {
    fingerDraw?: boolean
    autoPage?: boolean
    twoFingerAction?: 'undo' | 'redo' | 'off'
    threeFingerAction?: 'redo' | 'off'
  }
  /** Report an unavailable canvas instead of leaving the host with a blank surface. */
  onError?: (code: 'canvas-unavailable' | 'raster-unavailable') => void
  /**
   * The host owns the undo stack (the store's unified history). The engine still reports every
   * committed pair through `onCommit`, but no longer keeps a second copy of the same snapshots.
   */
  ownsHistory?: boolean
  /** The layer new ink is written to; absent means the page's first layer. */
  getActiveLayerId?: () => string | null
}

export interface InknoteTextLayerItem {
  id: string
  text: string
  world: Bounds
  screen: Bounds
  fontSizePx: number
  color: string
}

export interface InknoteEngineApi extends InknoteEngine {
  undo(): boolean
  redo(): boolean
  canUndo(): boolean
  canRedo(): boolean
  clearHistory(): void
  selectionBox(): Bounds | null
  getSelectionIds(): string[]
  selectIds(ids: readonly string[]): void
  selectAll(): void
  deleteSelection(): boolean
  copySelection(): boolean
  pasteSelection(): boolean
  rotateSelection(angle?: number): boolean
  setSelectionColor(color: string): boolean
  setSelectionOcrText(text: string): boolean
  setSelectionWidth(width: number): boolean
  moveSelection(dx: number, dy: number): boolean
  scaleSelection(corner: ScaleCorner, point: Point): boolean
  commitExternal(before: string, after: string, label: string): boolean
  loadContent(content: InknotePageContent): void
  getViewport(): InknoteViewport
  getScale(): number
  getMetrics(): InknotePageMetrics
  getPaper(): InknotePaper
  getTool(): InknoteToolState
  worldToScreen(x: number, y: number): Point
  screenToWorld(x: number, y: number): Point
  toContentPoint(point: Point): Point
  fromContentPoint<T extends Point>(point: T): T
  hitText(world: Point): InknoteTextBox | null
  textLayerItems(): InknoteTextLayerItem[]
  renderNow(): void
  renderThumbnail(page: InknotePageContent, width: number, paper?: InknotePaper, font?: string): HTMLCanvasElement | null
  isPlaybackLocked(): boolean
}

export interface PointerRecord {
  id: number
  x: number
  y: number
  t: number
  pointerType: string
  /** Position when the current multi-finger gesture began. */
  gestureStart?: Point
}

export interface GestureState {
  count: number
  tGap: number
  dist: number
  mid: Point
  startMid: Point
  scale: number
  offsetX: number
  offsetY: number
  startTime: number
  maxMove: number
  hadStroke: boolean
  turned: boolean
  lastScroll: Point
}

export interface ClipboardPayload {
  strokes: InknoteStroke[]
  texts: InknoteTextBox[]
  images: InknoteImage[]
}

export function newId(): string {
  const uuid = globalThis.crypto?.randomUUID?.()
  if (uuid) return uuid
  return `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

export function finite(value: number, fallback: number): number {
  return Number.isFinite(value) ? value : fallback
}

export function pointInBox(point: Point, box: Bounds): boolean {
  return point.x >= box.x && point.x <= box.x + box.w && point.y >= box.y && point.y <= box.y + box.h
}

export function segmentsIntersect(a: Point, b: Point, c: Point, d: Point): boolean {
  const denominator = (b.x - a.x) * (d.y - c.y) - (b.y - a.y) * (d.x - c.x)
  if (Math.abs(denominator) < 1e-9) return false
  const t = ((c.x - a.x) * (d.y - c.y) - (c.y - a.y) * (d.x - c.x)) / denominator
  const u = ((c.x - a.x) * (b.y - a.y) - (c.y - a.y) * (b.x - a.x)) / denominator
  return t >= 0 && t <= 1 && u >= 0 && u <= 1
}

export function polygonIntersectsBox(path: readonly Point[], box: Bounds): boolean {
  for (const point of path) if (pointInBox(point, box)) return true
  const corners: readonly Point[] = [
    { x: box.x, y: box.y },
    { x: box.x + box.w, y: box.y },
    { x: box.x + box.w, y: box.y + box.h },
    { x: box.x, y: box.y + box.h },
  ]
  // A lasso drawn around an object never crosses its edges; containment is a hit too.
  for (const corner of corners) if (pointInPolygon(corner, path)) return true
  for (let index = 0; index < corners.length; index++) {
    const a = corners[index]!
    const b = corners[(index + 1) % corners.length]!
    for (let step = 0; step < path.length; step++) {
      const start = path[step]!
      const end = path[(step + 1) % path.length]!
      if (segmentsIntersect(a, b, start, end)) return true
    }
  }
  return false
}

export function sampleLine(from: Point, to: Point, step: number): Point[] {
  const distance = Math.hypot(to.x - from.x, to.y - from.y)
  const count = Math.max(1, Math.floor(distance / step))
  const points: Point[] = []
  for (let index = 0; index <= count; index++) {
    const ratio = index / count
    points.push({ x: from.x + (to.x - from.x) * ratio, y: from.y + (to.y - from.y) * ratio })
  }
  return points
}

export function cloneStroke(stroke: InknoteStroke): InknoteStroke {
  return { ...stroke, points: stroke.points.map((point) => ({ ...point })) }
}

export function nearestPointOnSegment(point: Point, start: Point, end: Point): Point {
  const dx = end.x - start.x
  const dy = end.y - start.y
  const lengthSquared = dx * dx + dy * dy
  if (!lengthSquared) return { x: start.x, y: start.y }
  const t = clamp(((point.x - start.x) * dx + (point.y - start.y) * dy) / lengthSquared, 0, 1)
  return { x: start.x + dx * t, y: start.y + dy * t }
}


