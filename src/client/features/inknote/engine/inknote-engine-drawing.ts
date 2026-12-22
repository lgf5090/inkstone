/** Ink note engine stroke, shape, erase, and lasso methods. */
import { INKNOTE_LIMITS, SHAPE_SNAP_SIZE } from '@shared/inknote/constants'
import type { InknoteShapeKind, InknoteStroke } from '@shared/inknote/types'
import { fromContentPoint as contentToDisplayPoint, pointInPolygon, type Point } from '../../../lib/inknote/geometry'
import { moveSelection as movePageSelection, pixelErase } from '../../../lib/inknote/document-ops'
import { detectShape, snapToGrid } from '../../../lib/inknote/shape-recognition'
import { pressureFilter } from '../../../lib/inknote/stroke-math'
import type { InknoteToolState } from './inknote-engine-types'
import { MIN_SAMPLE_DISTANCE, FAST_STROKE_GAP, ERASER_SAMPLE_STEP, PIXEL_ERASE_SAMPLE_STEP, DEFAULT_ERASER_SIZE, SHAPE_HOLD_MS, SHAPE_MIN_POINTS, MIN_SHAPE_DRAG, RECT_LIKE_SHAPES, newId, clamp, polygonIntersectsBox, sampleLine, nearestPointOnSegment } from './inknote-engine-support'
import { InknoteEngineSelection } from './inknote-engine-selection'
export abstract class InknoteEngineDrawing extends InknoteEngineSelection {

  /* ------------------------------ strokes, erasing and shapes ------------------------------ */

  finishActiveStroke(world: Point | null, holdMs: number, cancelled: boolean, pressure: number, event?: PointerEvent): void {
    const stroke = this.activeStroke
    if (!stroke) return
    if (world) this.appendStrokeSample(world, pressure, true, this.pointTilt(event))
    this.activeStroke = null
    this.predictedStroke = null
    this.activeLastDisplay = null
    this.clearDwell()
    if (!stroke.points.length) {
      this.discardEdit()
      return
    }
    const page = this.page
    if (!page) {
      this.discardEdit()
      return
    }
    const recognized = !cancelled && holdMs >= SHAPE_HOLD_MS ? this.recognizeStroke(stroke) : null
    this.beginEdit()
    if (recognized) {
      page.strokes.push(recognized)
      this.commitEdit('shape', 'shape', recognized)
      this.reportShape(recognized.shape)
      this.maybeAutoPage(recognized)
      return
    }
    page.strokes.push(stroke)
    this.commitEdit('stroke', 'stroke', stroke)
    this.maybeAutoPage(stroke)
  }

  appendStrokeSample(world: Point, rawPressure: number, final: boolean, tilt: { tx?: number; ty?: number } = {}): boolean {
    const stroke = this.activeStroke
    if (!stroke || !stroke.points.length) return false
    if (stroke.points.length >= INKNOTE_LIMITS.pointsPerStroke) return false
    const snapped = this.snapWorld(world, stroke.tool)
    const lastPoint = stroke.points[stroke.points.length - 1]!
    const lastDisplay = this.activeLastDisplay ?? contentToDisplayPoint(lastPoint, this.metrics)
    const gap = Math.hypot(snapped.x - lastDisplay.x, snapped.y - lastDisplay.y)
    if (gap < MIN_SAMPLE_DISTANCE) return false
    const filtered = pressureFilter(rawPressure, lastPoint.p ?? 1)
    const content = this.toContentPoint(snapped)
    if (gap > FAST_STROKE_GAP) {
      const steps = Math.max(2, Math.floor(gap / 4))
      for (let step = 1; step <= steps; step++) {
        if (stroke.points.length >= INKNOTE_LIMITS.pointsPerStroke) break
        const ratio = step / steps
        stroke.points.push({
          x: lastPoint.x + (content.x - lastPoint.x) * ratio,
          y: lastPoint.y + (content.y - lastPoint.y) * ratio,
          p: filtered,
          ...tilt,
        })
      }
    } else {
      stroke.points.push({ ...content, p: filtered, ...tilt })
    }
    this.activeLastDisplay = snapped
    this.lastSampleAt = Date.now()
    if (!final) this.armDwell()
    return true
  }

  previewPredictedStroke(event: PointerEvent): void {
    const stroke = this.activeStroke
    if (!stroke || typeof event.getPredictedEvents !== 'function') return
    const predicted = event.getPredictedEvents()
    if (!predicted.length) return
    const points = [...stroke.points]
    let lastDisplay = this.activeLastDisplay ?? contentToDisplayPoint(points[points.length - 1]!, this.metrics)
    for (const sample of predicted) {
      if (points.length >= INKNOTE_LIMITS.pointsPerStroke) break
      const local = this.local(sample)
      const world = this.snapWorld(this.screenToWorld(local.x, local.y), stroke.tool)
      if (Math.hypot(world.x - lastDisplay.x, world.y - lastDisplay.y) < MIN_SAMPLE_DISTANCE) continue
      points.push({
        ...this.toContentPoint(world),
        p: pressureFilter(this.pressure(sample), points[points.length - 1]!.p),
        ...this.pointTilt(sample),
      })
      lastDisplay = world
    }
    this.predictedStroke = points.length === stroke.points.length ? null : { ...stroke, points }
  }

  armDwell(): void {
    this.clearDwell()
    const stroke = this.activeStroke
    if (!stroke || (stroke.tool !== 'pen' && stroke.tool !== 'ballpen')) return
    this.dwellTimer = window.setTimeout(() => {
      this.dwellTimer = null
      this.handleDwell()
    }, SHAPE_HOLD_MS)
  }

  clearDwell(): void {
    if (this.dwellTimer !== null) window.clearTimeout(this.dwellTimer)
    this.dwellTimer = null
  }

  handleDwell(): void {
    const stroke = this.activeStroke
    if (!stroke) return
    const recognized = this.recognizeStroke(stroke)
    if (!recognized) return
    this.activeStroke = null
    this.predictedStroke = null
    this.activeLastDisplay = null
    const page = this.page
    if (!page) return
    this.beginEdit()
    page.strokes.push(recognized)
    this.commitEdit('shape', 'shape', recognized)
    this.reportShape(recognized.shape)
    this.maybeAutoPage(recognized)
    this.requestRender()
  }

  recognizeStroke(stroke: InknoteStroke): InknoteStroke | null {
    if (stroke.tool !== 'pen' && stroke.tool !== 'ballpen') return null
    if (stroke.points.length < SHAPE_MIN_POINTS) return null
    const display = stroke.points.map((point) => contentToDisplayPoint(point, this.metrics))
    const detected = detectShape(display)
    if (!detected) return null
    const detectedPoints = RECT_LIKE_SHAPES.has(detected.kind)
      ? snapToGrid(detected.points, SHAPE_SNAP_SIZE)
      : detected.points
    return {
      id: stroke.id,
      tool: 'pen',
      style: 'normal',
      shape: detected.kind,
      color: stroke.color,
      width: stroke.width,
      points: detectedPoints.map((point) => ({ ...this.toContentPoint(point), p: 1 })),
      ...(stroke.layer ? { layer: stroke.layer } : {}),
    }
  }

  reportShape(kind: InknoteShapeKind | null): void {
    if (kind) this.host?.onShapeRecognized?.(kind)
  }

  finishShape(cancelled: boolean): void {
    const shape = this.curShape
    this.curShape = null
    if (!shape || cancelled) return
    if (Math.hypot(shape.end.x - shape.start.x, shape.end.y - shape.start.y) <= MIN_SHAPE_DRAG) return
    const page = this.page
    if (!page) return
    const tool = this.getTool()
    this.beginEdit()
    const drawn: InknoteStroke = {
      id: newId(),
      tool: 'pen',
      style: 'normal',
      shape: shape.kind,
      color: tool.color,
      ...(tool.shapeFill ? { fill: tool.shapeFill } : {}),
      width: this.toContentWidth(tool.width),
      points: [
        { ...this.toContentPoint(shape.start), p: 1 },
        { ...this.toContentPoint(shape.end), p: 1 },
      ],
      layer: shape.layer ?? this.currentLayerId(),
    }
    page.strokes.push(drawn)
    this.commitEdit('shape', 'shape', drawn)
  }

  recordErasePath(world: Point): void {
    if (!this.erasePath) this.erasePath = []
    const tail = this.erasePath[this.erasePath.length - 1]
    if (!tail || Math.hypot(world.x - tail.x, world.y - tail.y) >= PIXEL_ERASE_SAMPLE_STEP) this.erasePath.push(world)
  }

  strokeContentBounds(stroke: InknoteStroke): { minX: number; minY: number; maxX: number; maxY: number } | null {
    const first = stroke.points[0]
    if (!first) return null
    const cached = this.strokeBoundsCache.get(stroke)
    if (cached && cached.points === stroke.points && cached.length === stroke.points.length) return cached
    let minX = first.x
    let maxX = first.x
    let minY = first.y
    let maxY = first.y
    for (let index = 1; index < stroke.points.length; index++) {
      const point = stroke.points[index]!
      if (point.x < minX) minX = point.x
      if (point.x > maxX) maxX = point.x
      if (point.y < minY) minY = point.y
      if (point.y > maxY) maxY = point.y
    }
    const bounds = { points: stroke.points, length: stroke.points.length, minX, minY, maxX, maxY }
    this.strokeBoundsCache.set(stroke, bounds)
    return bounds
  }

  hitErase(world: Point): void {
    const page = this.page
    if (!page) return
    const tool = this.getTool()
    const radius = Math.max(1, tool.eraserSize || DEFAULT_ERASER_SIZE)
    const last = this.erasePointer ?? world
    const samples = Math.hypot(world.x - last.x, world.y - last.y) > ERASER_SAMPLE_STEP
      ? sampleLine(last, world, ERASER_SAMPLE_STEP)
      : [world]
    const contentSamples = samples.map((point) => this.toContentPoint(point))
    const contentRadius = radius * (this.metrics.contentWidth / Math.max(1, this.metrics.width))
    this.erasePointer = world

    for (const stroke of page.strokes) {
      if (this.eraseIds.has(stroke.id)) continue
      if (!this.itemVisible(stroke)) continue
      if (stroke.shape) {
        const box = this.shapeBox(stroke)
        if (!box) continue
        const width = stroke.width * (this.metrics.width / Math.max(1, this.metrics.contentWidth))
        for (const point of samples) {
          const nearestX = clamp(point.x, box.x, box.x + box.w)
          const nearestY = clamp(point.y, box.y, box.y + box.h)
          if (Math.hypot(point.x - nearestX, point.y - nearestY) <= radius + width) {
            this.eraseIds.add(stroke.id)
            break
          }
        }
        continue
      }
      const bounds = this.strokeContentBounds(stroke)
      if (!bounds) continue
      const padding = contentRadius + stroke.width / 2
      if (!contentSamples.some((sample) =>
        sample.x >= bounds.minX - padding && sample.x <= bounds.maxX + padding
        && sample.y >= bounds.minY - padding && sample.y <= bounds.maxY + padding)) continue
      let hit = false
      for (const sample of contentSamples) {
        let previous = stroke.points[0]
        if (!previous) continue
        if (Math.hypot(sample.x - previous.x, sample.y - previous.y) <= padding) {
          hit = true
          break
        }
        for (let index = 1; index < stroke.points.length; index++) {
          const current = stroke.points[index]!
          const nearest = nearestPointOnSegment(sample, previous, current)
          if (Math.hypot(sample.x - nearest.x, sample.y - nearest.y) <= padding) {
            hit = true
            break
          }
          previous = current
        }
        if (hit) break
      }
      if (hit) this.eraseIds.add(stroke.id)
    }
  }

  finishErase(tool: InknoteToolState, cancelled: boolean): void {
    const page = this.page
    const pixelMode = tool.tool === 'pixelEraser' || tool.eraserMode === 'pixel'
    const path = this.erasePath
    const ids = [...this.eraseIds]
    this.erasePath = null
    this.erasePointer = null
    this.eraseIds.clear()
    if (!page || cancelled) {
      this.discardEdit()
      return
    }
    if (pixelMode) {
      if (!path || path.length < 2) {
        this.discardEdit()
        return
      }
      const contentPath = path.map((point) => this.toContentPoint(point))
      const radius = Math.max(1, tool.eraserSize || DEFAULT_ERASER_SIZE)
        * (this.metrics.contentWidth / Math.max(1, this.metrics.width))
      const next = pixelErase({ strokes: page.strokes.filter((stroke) => this.itemVisible(stroke)) }, contentPath, radius, newId)
      if (!next) {
        this.discardEdit()
        return
      }
      this.beginEdit()
      // Hidden layers keep their ink; only the visible subset went through the eraser.
      page.strokes = [...page.strokes.filter((stroke) => !this.itemVisible(stroke)), ...next]
      this.commitEdit('pixel-erase', 'pixel-erase')
      return
    }
    if (!ids.length) {
      this.discardEdit()
      return
    }
    const erased = new Set(ids)
    this.beginEdit()
    page.strokes = page.strokes.filter((stroke) => !erased.has(stroke.id))
    this.commitEdit('erase', 'erase')
  }

  /* ------------------------------ lasso and selection ------------------------------ */

  finishLassoGesture(cancelled: boolean): void {
    if (this.lassoPath) {
      const path = this.lassoPath
      this.lassoPath = null
      if (!cancelled && path.length >= 3) this.finishLasso(path)
      return
    }
    if (this.selectionMove) {
      this.finishSelectionMove()
      return
    }
    if (this.selectionScale) this.finishSelectionScale()
  }

  finishLasso(path: Point[]): void {
    const page = this.page
    if (!page) return
    const contentPath = path.map((point) => this.toContentPoint(point))
    const ids: string[] = []
    for (const stroke of page.strokes) {
      if (!this.itemVisible(stroke)) continue
      if (stroke.shape) {
        const box = this.shapeBox(stroke)
        if (box && polygonIntersectsBox(path, box)) ids.push(stroke.id)
      } else {
        for (const point of stroke.points) {
          if (pointInPolygon(point, contentPath)) {
            ids.push(stroke.id)
            break
          }
        }
      }
    }
    for (const text of page.texts) {
      if (this.itemVisible(text) && polygonIntersectsBox(path, this.normalizedBox(text))) ids.push(`t:${text.id}`)
    }
    for (const image of page.images) {
      if (this.itemVisible(image) && polygonIntersectsBox(path, this.normalizedBox(image))) ids.push(`i:${image.id}`)
    }
    this.selected = new Set(ids)
    this.refreshSelectionBox()
    this.notifySelection()
    this.requestRender()
  }

  finishSelectionMove(): void {
    const move = this.selectionMove
    const page = this.page
    this.selectionMove = null
    if (!move || !page) {
      this.discardEdit()
      return
    }
    if (Math.abs(move.dx) < 0.5 && Math.abs(move.dy) < 0.5) {
      this.discardEdit()
      this.requestRender()
      return
    }
    this.beginEdit()
    movePageSelection(page, [...this.selected], move.dx, move.dy, this.metrics)
    this.commitEdit('move', 'move')
    this.refreshSelectionBox()
    this.notifySelection()
    this.requestRender()
  }

  finishSelectionScale(): void {
    const scale = this.selectionScale
    this.selectionScale = null
    if (!scale) {
      this.discardEdit()
      return
    }
    this.refreshSelectionBox()
    this.commitEdit('scale', 'scale')
    this.notifySelection()
    this.requestRender()
  }
}
