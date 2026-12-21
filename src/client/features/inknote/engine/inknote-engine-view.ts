/** 墨记引擎的挂载、视图、渲染与手势方法。 */
import { INKNOTE_PAGE_HEIGHT, INKNOTE_PAGE_WIDTH } from '@shared/inknote/constants'
import type { InknotePageContent, InknotePaper, InknoteStroke, InknoteTextBox } from '@shared/inknote/types'
import { boundsOf, fromContentPoint as contentToDisplayPoint, selectionBounds, toContentPoint as displayToContentPoint, type Bounds, type Point } from '../../../lib/inknote/geometry'
import { scaleSelection as scalePageSelection } from '../../../lib/inknote/document-ops'
import { paperLineStep } from '../../../lib/inknote/paper'
import { isLayerVisible, layerIdOf, layersOf } from '@shared/inknote/layers'
import { drawShape, drawStroke, inknoteCanvasBudget, renderPage, renderPageToCanvas, RENDER_SCALE } from './renderer'
import type { InknoteEngineHost, InknotePageMetrics, InknoteToolState, InknoteViewport } from './inknote-engine-types'
import { MIN_ZOOM, MAX_ZOOM, FIT_PADDING, MIN_SAMPLE_DISTANCE, DEFAULT_ERASER_SIZE, TWO_FINGER_TAP_MS, TWO_FINGER_TAP_MOVE, TWO_FINGER_TAP_GAP_MS, TWO_FINGER_TAP_DISTANCE, TWO_FINGER_SCROLL_THRESHOLD, PAGE_TURN_DISTANCE, PAGE_TURN_LOCK_MS, PINCH_RATIO_THRESHOLD, AUTO_PAGE_RATIO, AUTO_PAGE_DELAY_MS, TEXT_TAP_TOLERANCE, SHADOW_OFFSET_X, SHADOW_OFFSET_Y, SELECTION_FILL, SELECTION_STROKE, SELECTION_HANDLE, LASSO_FILL, LASSO_STROKE, ERASER_PREVIEW_FILL, PIXEL_ERASER_PREVIEW_FILL, SHAPE_PREVIEW_ALPHA, SHADOW_FILL, newId, clamp, finite, pointInBox } from './inknote-engine-support'
import type { InknoteEngineHostExtras, InknoteTextLayerItem, PointerRecord, GestureState } from './inknote-engine-support'
import { InknoteEngineBase } from './inknote-engine-base'
export abstract class InknoteEngineView extends InknoteEngineBase {

  mount(canvas: HTMLCanvasElement, host: InknoteEngineHost): void {
    if (this.mounted) throw new Error('Inknote engine is already mounted')
    const extras = host as InknoteEngineHost & InknoteEngineHostExtras
    const ctx = canvas.getContext('2d')
    if (!ctx) {
      extras.onError?.('canvas-unavailable')
      throw new Error('Inknote engine requires a 2D canvas context')
    }
    const raster = document.createElement('canvas')
    const rasterCtx = raster.getContext('2d')
    if (!rasterCtx) {
      extras.onError?.('raster-unavailable')
      throw new Error('Inknote engine requires an off-screen 2D canvas context')
    }

    this.destroyed = false
    this.mounted = true
    this.fitted = false
    this.canvas = canvas
    this.ctx = ctx
    this.raster = raster
    this.rasterCtx = rasterCtx
    this.host = extras
    this.font = host.getFont()
    this.tool = host.getTool()
    this.paper = host.getPaper()
    const ratio = typeof window === 'undefined' ? 1 : window.devicePixelRatio
    this.dpr = Math.min(2.5, Math.max(1, finite(ratio, 1)))
    canvas.style.touchAction = 'none'

    canvas.addEventListener('pointerdown', this.onPointerDown, { passive: false })
    canvas.addEventListener('pointermove', this.onPointerMove, { passive: false })
    canvas.addEventListener('pointerup', this.onPointerUp, { passive: false })
    canvas.addEventListener('pointercancel', this.onPointerCancel, { passive: false })
    canvas.addEventListener('wheel', this.onWheel, { passive: false })
    canvas.addEventListener('contextmenu', this.onContextMenu)
    window.addEventListener('blur', this.onWindowBlur)
    if (typeof ResizeObserver === 'function') {
      this.resizeObserver = new ResizeObserver(() => this.resize())
      this.resizeObserver.observe(canvas)
    }
    this.resize()
  }

  destroy(): void {
    if (this.destroyed) return
    this.destroyed = true
    const canvas = this.canvas
    if (canvas) {
      canvas.removeEventListener('pointerdown', this.onPointerDown)
      canvas.removeEventListener('pointermove', this.onPointerMove)
      canvas.removeEventListener('pointerup', this.onPointerUp)
      canvas.removeEventListener('pointercancel', this.onPointerCancel)
      canvas.removeEventListener('wheel', this.onWheel)
      canvas.removeEventListener('contextmenu', this.onContextMenu)
    }
    window.removeEventListener('blur', this.onWindowBlur)
    this.resizeObserver?.disconnect()
    this.resizeObserver = null
    if (this.frame !== null) cancelAnimationFrame(this.frame)
    if (this.viewportFrame !== null) cancelAnimationFrame(this.viewportFrame)
    this.frame = null
    this.viewportFrame = null
    this.clearDwell()
    this.clearAutoPage()
    this.cancelInteraction()
    this.selected.clear()
    this.selectionBoxCache = null
    this.clipboard = null
    this.history.clear()
    this.canvas = null
    this.ctx = null
    this.host = null
    this.raster = null
    this.rasterCtx = null
    this.page = null
    this.mounted = false
  }

  setPage(page: InknotePageContent, paper: InknotePaper, metrics: InknotePageMetrics): void {
    if (this.destroyed) return
    const previous = this.page
    const sizeChanged = !previous
      || metrics.width !== this.metrics.width
      || metrics.height !== this.metrics.height
      || metrics.contentWidth !== this.metrics.contentWidth
      || metrics.contentHeight !== this.metrics.contentHeight
    // The same document and the same paper are not a new page. `setPage` cancels the stroke in flight
    // and clears the selection by design, so re-running it on a render that changed nothing (a saved
    // row coming back, a refresh returning the same revision) cut the reader's stroke and reset the
    // zoom. The early return keeps the reader's interaction; a real change still goes through below.
    const samePaper = paper.style === this.paper.style
      && paper.color === this.paper.color
      && paper.spacing === this.paper.spacing
    if (previous === page && samePaper && !sizeChanged && this.fitted) {
      this.requestRender()
      return
    }
    if (this.selectionScale) this.finishSelectionScale()
    this.page = page
    this.paper = paper
    this.metrics = {
      width: metrics.width > 0 ? metrics.width : INKNOTE_PAGE_WIDTH,
      height: metrics.height > 0 ? metrics.height : INKNOTE_PAGE_HEIGHT,
      contentWidth: metrics.contentWidth > 0 ? metrics.contentWidth : (metrics.width > 0 ? metrics.width : INKNOTE_PAGE_WIDTH),
      contentHeight: metrics.contentHeight > 0 ? metrics.contentHeight : (metrics.height > 0 ? metrics.height : INKNOTE_PAGE_HEIGHT),
    }
    if (previous !== page) this.history.clear()
    this.cancelInteraction()
    this.clearSelection()
    this.clearAutoPage()
    this.dirtyRaster = true
    if (sizeChanged || !this.fitted) this.fitView()
    this.requestRender()
  }

  setTool(tool: InknoteToolState): void {
    const switched = this.tool.tool !== tool.tool || this.tool.eraserMode !== tool.eraserMode
    this.tool = { ...tool }
    if (switched) {
      if (this.selectionScale) this.finishSelectionScale()
      this.cancelInteraction()
      this.clearSelection()
      this.requestRender()
    }
  }

  setFont(font: string): void {
    this.font = font
    this.invalidate()
  }

  refreshPaper(): void {
    if (this.host) this.paper = this.host.getPaper()
    this.invalidate()
  }

  invalidate(): void {
    this.dirtyRaster = true
    if (this.selected.size) this.selectionBoxCache = null
    this.requestRender()
  }

  fitView(): void {
    const pad = FIT_PADDING
    const availableWidth = Math.max(1, this.cw - pad * 2)
    const availableHeight = Math.max(1, this.ch - pad * 2)
    const width = Math.max(1, this.metrics.width)
    const height = Math.max(1, this.metrics.height)
    const scale = clamp(Math.min(availableWidth / width, availableHeight / height), MIN_ZOOM, MAX_ZOOM)
    this.viewport = {
      scale,
      offsetX: (this.cw - width * scale) / 2,
      offsetY: (this.ch - height * scale) / 2,
    }
    this.fitted = true
    this.notifyViewport()
    this.requestRender()
  }

  /** Anchor a zoom at a client-space point, as the contract names it. */
  zoomAt(clientX: number, clientY: number, factor: number): void {
    if (!Number.isFinite(clientX) || !Number.isFinite(clientY) || !Number.isFinite(factor) || factor <= 0) return
    const local = this.clientToLocal(clientX, clientY)
    const world = this.screenToWorld(local.x, local.y)
    const next = clamp(this.viewport.scale * factor, MIN_ZOOM, MAX_ZOOM)
    if (next === this.viewport.scale) return
    this.viewport.scale = next
    this.viewport.offsetX = local.x - world.x * next
    this.viewport.offsetY = local.y - world.y * next
    this.notifyViewport()
    this.requestRender()
  }

  frameContent(): boolean {
    if (!this.page) return false
    const ids: string[] = []
    for (const stroke of this.page.strokes) if (this.itemVisible(stroke)) ids.push(stroke.id)
    for (const text of this.page.texts) if (this.itemVisible(text)) ids.push(`t:${text.id}`)
    for (const image of this.page.images) if (this.itemVisible(image)) ids.push(`i:${image.id}`)
    const box = selectionBounds(this.page, ids, this.metrics)
    if (!box) return false
    const width = Math.max(1, box.w)
    const height = Math.max(1, box.h)
    const scale = clamp(
      Math.min(Math.max(1, this.cw - FIT_PADDING * 2) / width, Math.max(1, this.ch - FIT_PADDING * 2) / height),
      MIN_ZOOM,
      MAX_ZOOM,
    )
    this.viewport = {
      scale,
      offsetX: this.cw / 2 - (box.x + box.w / 2) * scale,
      offsetY: this.ch / 2 - (box.y + box.h / 2) * scale,
    }
    this.notifyViewport()
    this.requestRender()
    return true
  }

  getViewport(): InknoteViewport {
    return { ...this.viewport }
  }

  getScale(): number {
    return this.viewport.scale
  }

  getMetrics(): InknotePageMetrics {
    return { ...this.metrics }
  }

  getPaper(): InknotePaper {
    return this.paper
  }

  getTool(): InknoteToolState {
    return this.host?.getTool() ?? this.tool
  }

  /** Page display units to canvas-local CSS pixels, for DOM overlays such as the text layer. */
  worldToScreen(x: number, y: number): Point {
    return { x: x * this.viewport.scale + this.viewport.offsetX, y: y * this.viewport.scale + this.viewport.offsetY }
  }

  /** Canvas-local CSS pixels back to page display units. */
  screenToWorld(x: number, y: number): Point {
    return { x: (x - this.viewport.offsetX) / this.viewport.scale, y: (y - this.viewport.offsetY) / this.viewport.scale }
  }

  toContentPoint(point: Point): Point {
    return displayToContentPoint(point, this.metrics)
  }

  fromContentPoint<T extends Point>(point: T): T {
    return contentToDisplayPoint(point, this.metrics)
  }

  hitText(world: Point): InknoteTextBox | null {
    const page = this.page
    if (!page) return null
    for (let index = page.texts.length - 1; index >= 0; index--) {
      const text = page.texts[index]!
      if (!this.itemVisible(text)) continue
      const box = this.normalizedBox(text)
      if (pointInBox(world, box)) return text
    }
    return null
  }

  textLayerItems(): InknoteTextLayerItem[] {
    const page = this.page
    if (!page) return []
    return page.texts.filter((text) => this.itemVisible(text)).map((text) => {
      const box = this.normalizedBox(text)
      const topLeft = this.worldToScreen(box.x, box.y)
      const bottomRight = this.worldToScreen(box.x + box.w, box.y + box.h)
      return {
        id: text.id,
        text: text.text,
        world: box,
        screen: { x: topLeft.x, y: topLeft.y, w: bottomRight.x - topLeft.x, h: bottomRight.y - topLeft.y },
        fontSizePx: text.fontSize * this.viewport.scale,
        color: text.color,
      }
    })
  }

  renderThumbnail(
    page: InknotePageContent,
    width: number,
    paper: InknotePaper = this.paper,
    font: string = this.font,
  ): HTMLCanvasElement | null {
    return renderPageToCanvas(page, paper, this.metrics, width, font)
  }

  renderNow(): void {
    const canvas = this.canvas
    const ctx = this.ctx
    if (!canvas || !ctx) return
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0)
    ctx.clearRect(0, 0, this.cw, this.ch)
    const page = this.page
    if (!page) return
    if (this.dirtyRaster) this.renderRaster()
    if (!this.page) return
    const width = this.metrics.width
    const height = this.metrics.height
    const { scale, offsetX, offsetY } = this.viewport
    ctx.setTransform(this.dpr * scale, 0, 0, this.dpr * scale, this.dpr * offsetX, this.dpr * offsetY)
    ctx.fillStyle = SHADOW_FILL
    ctx.fillRect(SHADOW_OFFSET_X, SHADOW_OFFSET_Y, width, height)
    if (this.raster) ctx.drawImage(this.raster, 0, 0, width, height)
    this.drawLiveInk(ctx)
    ctx.setTransform(1, 0, 0, 1, 0, 0)
  }

  /* ------------------------------ input ------------------------------ */

  handlePointerDown(event: PointerEvent): void {
    const canvas = this.canvas
    if (!canvas || this.destroyed) return
    event.preventDefault()
    if (this.playbackLock) return
    if (event.pointerType === 'pen') this.penPointers.add(event.pointerId)
    // A stylus is already writing: a touch that lands on the glass is a palm, not a second gesture.
    // Ignoring it keeps the stroke intact instead of turning it into a pinch and cancelling it.
    if (event.pointerType === 'touch' && this.penPointers.size > 0) return
    if (this.pointers.size >= 3) return
    this.clearAutoPage()
    if (typeof canvas.setPointerCapture === 'function') canvas.setPointerCapture(event.pointerId)
    const local = this.local(event)
    this.pointers.set(event.pointerId, {
      id: event.pointerId,
      x: local.x,
      y: local.y,
      t: Date.now(),
      pointerType: event.pointerType,
    })
    if (this.pointers.size >= 2) {
      this.beginGesture()
      return
    }
    if (event.pointerType === 'mouse' && (event.button === 1 || event.button === 2)) {
      this.pan = { pointerId: event.pointerId, x: local.x, y: local.y }
      return
    }
    if (event.pointerType === 'touch' && !this.fingerDraw()) {
      this.touchScroll = { pointerId: event.pointerId, x: local.x, y: local.y }
      return
    }

    const world = this.screenToWorld(local.x, local.y)
    this.lastPointerWorld = world
    const tool = this.getTool()
    switch (tool.tool) {
      case 'pen':
      case 'ballpen':
      case 'highlighter': {
        const snapped = this.snapWorld(world, tool.tool)
        const content = this.toContentPoint(snapped)
        this.lastPressure = this.pressure(event)
        this.activeStroke = {
          id: newId(),
          tool: tool.tool,
          style: tool.tool === 'highlighter' ? 'normal' : tool.style,
          shape: null,
          color: tool.color,
          width: this.toContentWidth(tool.width),
          points: [{ ...content, p: this.lastPressure, ...this.pointTilt(event) }],
          layer: this.currentLayerId(),
        }
        this.activeLastDisplay = snapped
        this.lastSampleAt = Date.now()
        break
      }
      case 'eraser':
      case 'pixelEraser': {
        this.eraseIds = new Set()
        this.erasePath = tool.tool === 'pixelEraser' || tool.eraserMode === 'pixel' ? [world] : null
        this.erasePointer = world
        if (tool.tool === 'eraser' && tool.eraserMode !== 'pixel') this.hitErase(world)
        break
      }
      case 'lasso': {
        if (this.selected.size) {
          const handle = this.hitHandle(world)
          const box = this.selectionBox()
          if (handle && box) {
            // Scaling mutates the page during the drag; the one unavoidable snapshot is taken here.
            this.beginEdit()
            this.selectionScale = { corner: handle, box }
            break
          }
          if (box && pointInBox(world, box)) {
            this.selectionMove = { start: world, last: world, dx: 0, dy: 0 }
            break
          }
        }
        this.lassoPath = [world]
        break
      }
      case 'text': {
        this.textTap = { startLocal: local, world, moved: false }
        break
      }
      case 'shape': {
        this.curShape = { kind: tool.shape, start: world, end: world, layer: this.currentLayerId() }
        break
      }
      default:
        break
    }
    this.requestRender()
  }

  handlePointerMove(event: PointerEvent): void {
    const pointer = this.pointers.get(event.pointerId)
    if (!pointer) return
    event.preventDefault()
    this.predictedStroke = null
    const local = this.local(event)
    const previous = { x: pointer.x, y: pointer.y }
    pointer.x = local.x
    pointer.y = local.y

    if (this.pointers.size >= 2) {
      this.updateGesture()
      return
    }
    if (this.gesture) {
      this.trackGestureMove(pointer)
      return
    }
    if (this.pan && this.pan.pointerId === event.pointerId) {
      this.viewport.offsetX += local.x - previous.x
      this.viewport.offsetY += local.y - previous.y
      this.pan.x = local.x
      this.pan.y = local.y
      this.notifyViewport()
      this.requestRender()
      return
    }
    if (this.touchScroll && this.touchScroll.pointerId === event.pointerId) {
      const dy = local.y - previous.y
      const dx = local.x - previous.x
      this.touchScroll.x = local.x
      this.touchScroll.y = local.y
      this.scrollHost(dy, dx)
      return
    }

    const world = this.screenToWorld(local.x, local.y)
    this.lastPointerWorld = world
    const tool = this.getTool()
    if (this.activeStroke) {
      const coalesced = typeof event.getCoalescedEvents === 'function' ? event.getCoalescedEvents() : []
      const samples = coalesced.length ? coalesced : [event]
      for (const sample of samples) {
        const sampleLocal = this.local(sample)
        this.lastPressure = this.pressure(sample)
        this.appendStrokeSample(this.screenToWorld(sampleLocal.x, sampleLocal.y), this.lastPressure, false, this.pointTilt(sample))
      }
      this.previewPredictedStroke(event)
      this.requestRender()
      return
    }
    if (tool.tool === 'eraser' || tool.tool === 'pixelEraser') {
      if (tool.tool === 'eraser' && tool.eraserMode !== 'pixel') this.hitErase(world)
      else this.recordErasePath(world)
      this.requestRender()
      return
    }
    if (tool.tool === 'lasso') {
      if (this.lassoPath) {
        const last = this.lassoPath[this.lassoPath.length - 1]!
        if (Math.hypot(world.x - last.x, world.y - last.y) >= MIN_SAMPLE_DISTANCE) this.lassoPath.push(world)
      } else if (this.selectionMove) {
        this.selectionMove.last = world
        this.selectionMove.dx = world.x - this.selectionMove.start.x
        this.selectionMove.dy = world.y - this.selectionMove.start.y
      } else if (this.selectionScale) {
        this.selectionBoxCache = scalePageSelection(
          this.page!,
          [...this.selected],
          this.selectionScale.box,
          this.selectionScale.corner,
          world,
          this.metrics,
        )
        this.selectionScale.box = this.selectionBoxCache
      }
      this.requestRender()
      return
    }
    if (tool.tool === 'text' && this.textTap) {
      const dx = local.x - this.textTap.startLocal.x
      const dy = local.y - this.textTap.startLocal.y
      if (Math.hypot(dx, dy) > TEXT_TAP_TOLERANCE) this.textTap.moved = true
      return
    }
    if (tool.tool === 'shape' && this.curShape) {
      this.curShape.end = world
      this.requestRender()
    }
  }

  handlePointerUp(event: PointerEvent, cancelled = false): void {
    if (event.pointerType === 'pen') this.penPointers.delete(event.pointerId)
    const pointer = this.pointers.get(event.pointerId)
    if (!pointer) return
    event.preventDefault()
    this.clearDwell()
    this.predictedStroke = null
    const local = this.local(event)
    const world = this.screenToWorld(local.x, local.y)
    this.lastPointerWorld = world
    this.pointers.delete(event.pointerId)

    if (this.pointers.size >= 2) {
      this.updateGesture()
      return
    }
    if (this.gesture) {
      if (this.pointers.size === 0) {
        const gesture = this.gesture
        this.gesture = null
        if (!cancelled) this.evaluateTap(gesture)
      }
      return
    }
    if (this.pan && this.pan.pointerId === event.pointerId) {
      this.pan = null
      this.requestRender()
      return
    }
    if (this.touchScroll && this.touchScroll.pointerId === event.pointerId) {
      this.touchScroll = null
      return
    }

    const tool = this.getTool()
    if (this.activeStroke) {
      this.finishActiveStroke(world, Math.max(0, Date.now() - this.lastSampleAt), cancelled, this.pressure(event), event)
    } else if (tool.tool === 'eraser' || tool.tool === 'pixelEraser') {
      this.finishErase(tool, cancelled)
    } else if (tool.tool === 'lasso') {
      this.finishLassoGesture(cancelled)
    } else if (tool.tool === 'text') {
      const tap = this.textTap
      this.textTap = null
      if (tap && !tap.moved && !cancelled) this.host?.onTextTap(tap.world)
    } else if (tool.tool === 'shape') {
      this.finishShape(cancelled)
    }
    this.textTap = null
    this.requestRender()
  }

  handleWheel(event: WheelEvent): void {
    if (!this.canvas) return
    event.preventDefault()
    if (event.ctrlKey || event.metaKey) {
      this.zoomAt(event.clientX, event.clientY, Math.exp(-event.deltaY * 0.002))
    } else if (event.shiftKey && event.deltaX === 0) {
      this.viewport.offsetX -= event.deltaY
      this.requestRender()
    } else {
      this.viewport.offsetX -= event.deltaX
      this.viewport.offsetY -= event.deltaY
      this.requestRender()
    }
  }

  evaluateTap(gesture: GestureState): void {
    const elapsed = Date.now() - gesture.startTime
    const tap = elapsed < TWO_FINGER_TAP_MS
      && gesture.maxMove < TWO_FINGER_TAP_MOVE
      && gesture.tGap < TWO_FINGER_TAP_GAP_MS
      && gesture.dist > TWO_FINGER_TAP_DISTANCE
      && !gesture.hadStroke
    if (!tap) return
    const settings = this.host?.getSettings?.()
    if (gesture.count >= 3) {
      if (settings?.threeFingerAction !== 'off') this.host?.onGesture('redo')
      return
    }
    if (gesture.count !== 2) return
    const action = settings?.twoFingerAction ?? 'undo'
    if (action === 'off') return
    this.host?.onGesture(action)
  }

  beginGesture(): void {
    const pointers = [...this.pointers.values()]
    const first = pointers[0]
    const second = pointers[1]
    if (!first || !second) return
    const now = Date.now()
    const mid = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 }
    for (const pointer of pointers) pointer.gestureStart = { x: pointer.x, y: pointer.y }
    this.gesture = {
      count: pointers.length,
      tGap: Math.max(...pointers.map((pointer) => pointer.t)) - Math.min(...pointers.map((pointer) => pointer.t)),
      dist: Math.hypot(first.x - second.x, first.y - second.y),
      mid,
      startMid: { ...mid },
      scale: this.viewport.scale,
      offsetX: this.viewport.offsetX,
      offsetY: this.viewport.offsetY,
      startTime: now,
      maxMove: 0,
      hadStroke: this.activeStroke !== null,
      turned: false,
      lastScroll: { ...mid },
    }
    this.activeStroke = null
    this.predictedStroke = null
    this.activeLastDisplay = null
    this.lassoPath = null
    this.curShape = null
    this.textTap = null
    this.eraseIds.clear()
    this.erasePath = null
    this.erasePointer = null
    this.selectionMove = null
    // A scale gesture mutates the page on every move; commit it before a second finger turns the
    // interaction into a pinch so the partial transform is not silently lost.
    if (this.selectionScale) this.finishSelectionScale()
    else this.selectionScale = null
    this.pan = null
    this.touchScroll = null
    this.beforeSnapshot = null
    this.clearDwell()
    this.requestRender()
  }

  trackGestureMove(pointer: PointerRecord): void {
    const gesture = this.gesture
    if (!gesture || !pointer.gestureStart) return
    gesture.maxMove = Math.max(
      gesture.maxMove,
      Math.hypot(pointer.x - pointer.gestureStart.x, pointer.y - pointer.gestureStart.y),
    )
  }

  updateGesture(): void {
    const gesture = this.gesture
    if (!gesture) return
    const pointers = [...this.pointers.values()]
    for (const pointer of pointers) this.trackGestureMove(pointer)
    const first = pointers[0]
    const second = pointers[1]
    if (!first || !second) return
    const distance = Math.hypot(first.x - second.x, first.y - second.y)
    const mid = { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2 }
    const ratio = gesture.dist > 0 ? distance / gesture.dist : 1

    if (Math.abs(ratio - 1) > PINCH_RATIO_THRESHOLD) {
      const nextScale = clamp(gesture.scale * ratio, MIN_ZOOM, MAX_ZOOM)
      const anchorX = (gesture.mid.x - gesture.offsetX) / gesture.scale
      const anchorY = (gesture.mid.y - gesture.offsetY) / gesture.scale
      this.viewport.scale = nextScale
      this.viewport.offsetX = mid.x - anchorX * nextScale
      this.viewport.offsetY = mid.y - anchorY * nextScale
      this.notifyViewport()
      this.requestRender()
      return
    }

    const dx = mid.x - gesture.startMid.x
    const dy = mid.y - gesture.startMid.y
    if (gesture.maxMove <= TWO_FINGER_SCROLL_THRESHOLD || gesture.turned) {
      this.requestRender()
      return
    }
    if (Math.abs(dx) > Math.abs(dy) && Math.abs(dx) > PAGE_TURN_DISTANCE) {
      const now = Date.now()
      if (now - this.lastPageTurnAt >= PAGE_TURN_LOCK_MS) {
        this.lastPageTurnAt = now
        this.host?.onGesture(dx < 0 ? 'page-next' : 'page-prev')
      }
      gesture.turned = true
      this.requestRender()
      return
    }
    const scrollDy = mid.y - gesture.lastScroll.y
    const scrollDx = mid.x - gesture.lastScroll.x
    if (Math.abs(scrollDy) + Math.abs(scrollDx) > 0.5) {
      this.scrollHost(scrollDy, scrollDx)
      gesture.lastScroll = { ...mid }
    }
    this.requestRender()
  }

  scrollHost(dy: number, dx: number): void {
    const onScroll = this.host?.onScroll
    if (onScroll && onScroll(dy, dx) !== false) return
    this.viewport.offsetY += dy
    this.viewport.offsetX += dx
    this.notifyViewport()
    this.requestRender()
  }

  handleWindowBlur(): void {
    if (this.activeStroke) {
      this.finishActiveStroke(this.lastPointerWorld, Math.max(0, Date.now() - this.lastSampleAt), false, this.lastPressure)
    }
    if (this.selectionScale) this.finishSelectionScale()
    if (this.selectionMove) {
      this.selectionMove = null
      this.beforeSnapshot = null
      this.refreshSelectionBox()
    }
    this.pointers.clear()
    this.penPointers.clear()
    this.gesture = null
    this.pan = null
    this.touchScroll = null
    this.textTap = null
    this.curShape = null
    this.lassoPath = null
    this.eraseIds.clear()
    this.erasePath = null
    this.erasePointer = null
    this.beforeSnapshot = null
    this.clearAutoPage()
    this.requestRender()
  }

  maybeAutoPage(stroke: InknoteStroke): void {
    if (!this.host) return
    const settings = this.host.getSettings?.()
    if (settings?.autoPage === false) return
    if (!stroke.points.length) return
    let maxY = 0
    for (const point of stroke.points) {
      const display = contentToDisplayPoint(point, this.metrics)
      if (display.y > maxY) maxY = display.y
    }
    if (maxY < this.metrics.height * AUTO_PAGE_RATIO) return
    this.clearAutoPage()
    this.autoPageTimer = window.setTimeout(() => {
      this.autoPageTimer = null
      if (!this.destroyed) this.host?.onAutoPage()
    }, AUTO_PAGE_DELAY_MS)
  }

  clearAutoPage(): void {
    if (this.autoPageTimer !== null) window.clearTimeout(this.autoPageTimer)
    this.autoPageTimer = null
  }

  cancelInteraction(): void {
    this.activeStroke = null
    this.predictedStroke = null
    this.activeLastDisplay = null
    this.curShape = null
    this.lassoPath = null
    this.eraseIds.clear()
    this.erasePath = null
    this.erasePointer = null
    this.textTap = null
    this.selectionMove = null
    this.selectionScale = null
    this.gesture = null
    this.pan = null
    this.touchScroll = null
    this.pointers.clear()
    this.penPointers.clear()
    this.clearDwell()
    this.clearAutoPage()
    this.beforeSnapshot = null
  }

  /* ------------------------------ rendering ------------------------------ */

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
