/** Ink note engine rendering, scheduling, and coordinate helper methods. */
import type { InknoteStroke } from '@shared/inknote/types'
import { isLayerVisible, layerIdOf, layersOf } from '@shared/inknote/layers'
import { boundsOf, fromContentPoint as contentToDisplayPoint, type Bounds } from '../../../lib/inknote/geometry'
import { paperLineStep } from '../../../lib/inknote/paper'
import { drawShape, drawStroke, inknoteCanvasBudget, renderPage, RENDER_SCALE } from './renderer'
import { InknoteEngineBase } from './inknote-engine-base'
import { DEFAULT_ERASER_SIZE, ERASER_PREVIEW_FILL, LASSO_FILL, LASSO_STROKE, PIXEL_ERASER_PREVIEW_FILL, SELECTION_FILL, SELECTION_HANDLE, SELECTION_STROKE, SHAPE_PREVIEW_ALPHA, clamp, finite } from './inknote-engine-support'
import type { Point } from '../../../lib/inknote/geometry'

export abstract class InknoteEngineRender extends InknoteEngineBase {
  abstract fitView(): void
  abstract renderNow(): void

  renderRaster(): void {
    const raster = this.raster
    const ctx = this.rasterCtx
    const page = this.page
    if (!raster || !ctx || !page) return
    const budget = inknoteCanvasBudget(this.metrics.width, this.metrics.height, RENDER_SCALE)
    raster.width = budget.width
    raster.height = budget.height
    ctx.setTransform(budget.scale, 0, 0, budget.scale, 0, 0)
    renderPage(ctx, page, this.paper, this.metrics, { font: this.font, onMediaReady: this.onMediaReady })
    this.rasterReady = true
    this.dirtyRaster = false
  }

  /** A committed stroke is appended to the raster instead of re-rendering every earlier stroke. */
  drawStrokeOnRaster(stroke: InknoteStroke): void {
    const ctx = this.rasterCtx
    const page = this.page
    if (!ctx || !page || !this.rasterReady || this.dirtyRaster || !this.itemVisible(stroke)) return
    const layers = layersOf(page)
    const topLayer = layers.filter((layer) => layer.visible).at(-1)
    const hasTextAboveInk = page.texts.some((item) => layerIdOf(item, layers) === layerIdOf(stroke, layers))
    if (!topLayer || layerIdOf(stroke, layers) !== topLayer.id || hasTextAboveInk) {
      this.dirtyRaster = true
      return
    }
    drawStroke(ctx, stroke, this.metrics, this.paper)
  }

  drawLiveInk(ctx: CanvasRenderingContext2D): void {
    const page = this.page
    if (!page) return
    if (this.activeStroke && this.itemVisible(this.predictedStroke ?? this.activeStroke)) drawStroke(ctx, this.predictedStroke ?? this.activeStroke, this.metrics, this.paper)
    if (this.curShape && this.curShapeVisible()) {
      const tool = this.getTool()
      ctx.save()
      ctx.globalAlpha = SHAPE_PREVIEW_ALPHA
      drawShape(ctx, this.curShape.kind, [this.curShape.start, this.curShape.end], tool.color, Math.max(1, tool.width), tool.shapeFill)
      ctx.restore()
    }
    if (this.eraseIds.size) {
      ctx.save()
      ctx.fillStyle = ERASER_PREVIEW_FILL
      for (const id of this.eraseIds) {
        const stroke = page.strokes.find((entry) => entry.id === id)
        if (!stroke) continue
        const box = stroke.shape ? this.shapeBox(stroke) : this.strokeBox(stroke)
        if (box) ctx.fillRect(box.x, box.y, box.w, box.h)
      }
      ctx.restore()
    }
    if (this.erasePath && this.erasePath.length) {
      const radius = Math.max(1, this.getTool().eraserSize || DEFAULT_ERASER_SIZE)
      ctx.save()
      ctx.fillStyle = PIXEL_ERASER_PREVIEW_FILL
      ctx.beginPath()
      for (const point of this.erasePath) {
        ctx.moveTo(point.x + radius, point.y)
        ctx.arc(point.x, point.y, radius, 0, Math.PI * 2)
      }
      ctx.fill()
      ctx.restore()
    }
    if (this.lassoPath && this.lassoPath.length) {
      ctx.save()
      ctx.fillStyle = LASSO_FILL
      ctx.strokeStyle = LASSO_STROKE
      ctx.lineWidth = 1.6
      ctx.setLineDash([6, 5])
      ctx.beginPath()
      ctx.moveTo(this.lassoPath[0]!.x, this.lassoPath[0]!.y)
      for (let index = 1; index < this.lassoPath.length; index++) {
        ctx.lineTo(this.lassoPath[index]!.x, this.lassoPath[index]!.y)
      }
      ctx.closePath()
      ctx.fill()
      ctx.stroke()
      ctx.restore()
    }
    this.drawSelection(ctx)
  }

  drawSelection(ctx: CanvasRenderingContext2D): void {
    const points = this.selectionHandlePoints()
    if (!points) return
    const moved = this.selectionMove
    const visible = points.map((point) => ({ x: point.x + (moved?.dx ?? 0), y: point.y + (moved?.dy ?? 0) }))
    const polygon = [visible[0]!, visible[1]!, visible[3]!, visible[2]!]
    ctx.save()
    ctx.beginPath()
    ctx.moveTo(polygon[0]!.x, polygon[0]!.y)
    for (const point of polygon.slice(1)) ctx.lineTo(point.x, point.y)
    ctx.closePath()
    ctx.fillStyle = SELECTION_FILL
    ctx.fill()
    ctx.strokeStyle = SELECTION_STROKE
    ctx.lineWidth = 1.5
    ctx.setLineDash([5, 4])
    ctx.stroke()
    ctx.setLineDash([])
    ctx.fillStyle = SELECTION_HANDLE
    for (const point of visible) {
      ctx.beginPath()
      ctx.arc(point.x, point.y, 5, 0, Math.PI * 2)
      ctx.fill()
    }
    ctx.restore()
  }

  strokeBox(stroke: InknoteStroke): Bounds | null {
    if (!stroke.points.length) return null
    const box = boundsOf(stroke.points.map((point) => contentToDisplayPoint(point, this.metrics)))
    if (!box) return null
    return { x: box.x - 4, y: box.y - 4, w: box.w + 8, h: box.h + 8 }
  }

  /* ------------------------------ scheduling and helpers ------------------------------ */

  requestRender(): void {
    if (this.destroyed || !this.canvas) return
    if (this.frame !== null) return
    if (typeof requestAnimationFrame !== 'function') {
      this.renderNow()
      return
    }
    this.frame = requestAnimationFrame(() => {
      this.frame = null
      this.renderNow()
    })
  }

  invalidateRasterOnly(): void {
    this.dirtyRaster = true
    this.requestRender()
  }

  notifyViewport(): void {
    if (!this.canvas) return
    if (this.viewportFrame !== null) return
    if (typeof requestAnimationFrame !== 'function') {
      this.host?.onViewportChange(this.viewport.scale)
      return
    }
    this.viewportFrame = requestAnimationFrame(() => {
      this.viewportFrame = null
      this.host?.onViewportChange(this.viewport.scale)
    })
  }

  resize(): void {
    const canvas = this.canvas
    if (!canvas) return
    const rect = canvas.getBoundingClientRect()
    const first = this.cw <= 0 || this.ch <= 0
    this.cw = Math.max(0, finite(rect.width, 0))
    this.ch = Math.max(0, finite(rect.height, 0))
    canvas.width = Math.max(1, Math.round(this.cw * this.dpr))
    canvas.height = Math.max(1, Math.round(this.ch * this.dpr))
    if (first || !this.fitted) this.fitView()
    else this.requestRender()
  }

  local(event: { clientX: number; clientY: number }): Point {
    const rect = this.canvas?.getBoundingClientRect()
    if (!rect) return { x: event.clientX, y: event.clientY }
    return { x: event.clientX - rect.left, y: event.clientY - rect.top }
  }

  clientToLocal(clientX: number, clientY: number): Point {
    return this.local({ clientX, clientY })
  }

  layerList() {
    return this.page ? layersOf(this.page) : []
  }

  itemVisible(item: { layer?: string; searchOnly?: boolean }): boolean {
    return !item.searchOnly && isLayerVisible(item, this.layerList())
  }

  currentLayerId(): string | undefined {
    const active = this.host?.getActiveLayerId?.()
    const layers = this.layerList()
    if (active) {
      const chosen = layers.find((layer) => layer.id === active)
      if (chosen?.visible) return active
    }
    const visible = layers.filter((layer) => layer.visible)
    return visible[visible.length - 1]?.id
  }

  curShapeVisible(): boolean {
    const layer = this.curShape?.layer
    if (!layer) return true
    return this.layerList().some((entry) => entry.id === layer && entry.visible)
  }

  fingerDraw(): boolean {
    return this.host?.getSettings?.().fingerDraw === true
  }

  pressure(event: PointerEvent): number {
    if (event.pointerType === 'pen') return clamp(event.pressure || 0.6, 0.15, 1)
    return 1
  }

  pointTilt(event?: PointerEvent): { tx?: number; ty?: number } {
    if (!event || event.pointerType !== 'pen') return {}
    return {
      ...(Number.isFinite(event.tiltX) ? { tx: clamp(event.tiltX, -90, 90) } : {}),
      ...(Number.isFinite(event.tiltY) ? { ty: clamp(event.tiltY, -90, 90) } : {}),
    }
  }

  snapWorld(point: Point, tool: InknoteStroke['tool']): Point {
    if (tool !== 'highlighter' || this.paper.style !== 'line') return point
    const step = paperLineStep('line', this.paper.spacing)
    if (!(step > 0)) return point
    return { x: point.x, y: Math.round(point.y / step) * step }
  }

  toContentWidth(width: number): number {
    const ratio = this.metrics.contentWidth / Math.max(1, this.metrics.width)
    return Math.max(0.1, finite(width, 1) * ratio)
  }
}
