import { selectLasso, selectionBounds, type InkBounds } from '../../lib/inkpad/geometry'
import { canAcceptPoint, filterPressure } from '../../lib/inkpad/stroke-math'
import { pinchTransform, toWorldPoint, zoomAt, type InkTransform } from '../../lib/inkpad/transform'
import type { InkDocument, InkElement, InkPoint, InkShape, InkStroke, InkTool } from '../../lib/inkpad/types'
import type { InkEngineHost } from './ink-engine-types'
import { InkHistory } from './ink-history'
import { coalescedPointerEvents, isMiddleButton, isPenBarrelPress } from './ink-input'
import { InkRenderer } from './ink-renderer'

export interface PendingMouseInk {
    stroke: InkStroke
    first: InkPoint
    points: InkPoint[]
}

export interface SelectionMove {
    start: InkPoint
    strokes: InkStroke[]
    shapes: InkShape[]
}

export interface ElementGesture {
    id: string
    pointerId: number
    startClientX: number
    startClientY: number
    startX: number
    startY: number
    startWidth: number
    startHeight: number
    mode: 'move' | 'resize'
}

export const SHAPE_TOOLS: ReadonlySet<InkTool> = new Set(['line', 'arrow', 'rectangle', 'ellipse'])
export const BRUSH_TOOLS: ReadonlySet<InkTool> = new Set(['pen', 'pencil', 'marker', 'highlighter'])
export const VIEWPORT_DIRTY_DELAY_MS = 250

export function newId(): string {
    return crypto.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`
}

export function lastOf<T>(items: readonly T[]): T | undefined {
    return items.length ? items[items.length - 1] : undefined
}


export abstract class InkEngineBase {
    protected readonly host: InkEngineHost
    protected readonly history = new InkHistory()
    protected document: InkDocument = { format: 'inkpad', version: 1, strokes: [], shapes: [], elements: [] }
    protected transform: InkTransform = { x: 0, y: 0, zoom: 1 }
    protected tool: InkTool = 'pen'
    protected color = '#ffffff'
    protected width = 3

    protected canvas: HTMLCanvasElement | null = null
    protected hostEl: HTMLElement | null = null
    protected renderer: InkRenderer | null = null
    protected resizeObserver: ResizeObserver | null = null
    protected navigationFrame: number | null = null
    protected navigationZoomChanged = false
    protected mouseFrame: number | null = null
    protected viewportDirtyTimer: number | null = null
    protected destroyed = false

    protected activeStroke: InkStroke | null = null
    protected activeShape: InkShape | null = null
    protected lassoPoints: InkPoint[] = []
    protected selectedStrokeIds = new Set<string>()
    protected selectedShapeIds = new Set<string>()
    protected selectionMove: SelectionMove | null = null

    protected pointers = new Map<number, PointerEvent>()
    protected activePointer: number | null = null
    protected panPointer: number | null = null
    protected panStart: { x: number; y: number; transform: InkTransform } | null = null
    protected pinchStart: { distance: number; centerX: number; centerY: number; transform: InkTransform } | null = null
    protected pendingMouseInk: PendingMouseInk | null = null
    protected elementGesture: ElementGesture | null = null

    protected readonly onPointerDown = (event: PointerEvent): void => this.handlePointerDown(event)
    protected readonly onPointerMove = (event: PointerEvent): void => this.handlePointerMove(event)
    protected readonly onPointerUp = (event: PointerEvent): void => this.handlePointerUp(event)
    protected readonly onWheel = (event: WheelEvent): void => this.handleWheel(event)
    protected readonly onKeyDown = (event: KeyboardEvent): void => this.handleKeyDown(event)
    protected readonly onContextMenu = (event: MouseEvent): void => event.preventDefault()
    protected readonly onWindowBlur = (): void => this.handleWindowBlur()


    protected constructor(host: InkEngineHost) {
        this.host = host
    }

    abstract layoutElements(): void
    abstract frameContent(): boolean
    abstract resetZoom(): void
    abstract setTool(tool: InkTool): void
    abstract undo(): void
    abstract redo(): void
    abstract selectionCount(): number
    abstract hasSelectionLink(): boolean

    protected viewportCenter(): InkPoint {
        const size = this.renderer?.logicalSize() ?? { width: 1, height: 1 }
        return {
            x: (size.width / 2 - this.transform.x) / this.transform.zoom,
            y: (size.height / 2 - this.transform.y) / this.transform.zoom,
            p: 0.5,
            t: 0,
        }
    }

    protected insertElement(element: InkElement): void {
        this.history.snapshot(this.document)
        this.document.elements.push(element)
        this.afterElementChange()
    }

    protected afterElementChange(): void {
        this.host.onElementsChange()
        this.layoutElements()
        this.markDirty()
    }

    protected moveElementGesture(event: PointerEvent): void {
        const gesture = this.elementGesture
        if (!gesture || event.pointerId !== gesture.pointerId) return
        event.preventDefault()
        event.stopPropagation()
        const element = this.document.elements.find((item) => item.id === gesture.id)
        if (!element) return
        const dx = (event.clientX - gesture.startClientX) / this.transform.zoom
        const dy = (event.clientY - gesture.startClientY) / this.transform.zoom
        if (gesture.mode === 'move') {
            element.x = gesture.startX + dx
            element.y = gesture.startY + dy
        } else if (element.kind === 'image') {
            const aspect = element.aspectRatio ?? gesture.startWidth / gesture.startHeight
            const widthDelta = Math.abs(dx) >= Math.abs(dy * aspect) ? dx : dy * aspect
            this.applyResize(element, gesture.startWidth + widthDelta, gesture.startHeight, aspect)
        } else {
            this.applyResize(element, gesture.startWidth + dx, gesture.startHeight + dy)
        }
        this.layoutElements()
    }

    protected applyResize(element: InkElement, width: number, height: number, fixedAspect?: number): void {
        if (element.kind === 'image') {
            const aspect = fixedAspect ?? element.aspectRatio ?? (element.height ? element.width / element.height : 1)
            element.width = Math.max(100, width)
            element.height = element.width / aspect
            return
        }
        element.width = Math.max(160, width)
        element.height = Math.max(120, height)
        element.fitPdfPages = false
    }

    protected resize(): void {
        const host = this.hostEl
        const renderer = this.renderer
        if (!host || !renderer) return
        const rect = host.getBoundingClientRect()
        renderer.resize({ width: rect.width, height: rect.height }, navigator.userAgent.includes('Windows'))
        this.render()
    }

    protected render(): void {
        const renderer = this.renderer
        if (!renderer) {
            this.layoutElements()
            return
        }
        const selection = this.selectionBoundsNow()
        renderer.render(
            this.document,
            this.transform,
            this.host.settings(),
            this.activeStroke,
            this.activeShape,
            this.lassoPoints,
            selection,
            this.selectionMove !== null,
        )
        this.layoutElements()
    }

    protected requestNavigationRender(zoomChanged: boolean): void {
        this.navigationZoomChanged ||= zoomChanged
        if (this.navigationFrame !== null) return
        this.navigationFrame = requestAnimationFrame(() => {
            this.navigationFrame = null
            this.render()
            if (this.navigationZoomChanged) this.host.onViewportChange(this.transform.zoom)
            this.navigationZoomChanged = false
        })
    }

    protected markDirty(): void {
        this.host.onDirty()
    }

    protected markViewportDirty(): void {
        if (this.viewportDirtyTimer !== null) window.clearTimeout(this.viewportDirtyTimer)
        this.viewportDirtyTimer = window.setTimeout(() => {
            this.viewportDirtyTimer = null
            this.markDirty()
        }, VIEWPORT_DIRTY_DELAY_MS)
    }

    protected clearSelection(): void {
        this.selectedStrokeIds.clear()
        this.selectedShapeIds.clear()
        this.host.onSelectionChange(0, false)
    }

    protected notifySelection(): void {
        this.host.onSelectionChange(this.selectionCount(), this.hasSelectionLink())
    }

    protected selectionBoundsNow(): InkBounds | null {
        if (!this.selectionCount()) return null
        return selectionBounds(this.document, this.selectedStrokeIds, this.selectedShapeIds)
    }

    protected pointInSelection(point: InkPoint): boolean {
        const bounds = this.selectionBoundsNow()
        return Boolean(bounds
            && point.x >= bounds.left - 12
            && point.x <= bounds.right + 12
            && point.y >= bounds.top - 12
            && point.y <= bounds.bottom + 12)
    }

    protected applyLasso(): void {
        const selected = selectLasso(this.document, this.lassoPoints)
        this.selectedStrokeIds = selected.strokeIds
        this.selectedShapeIds = selected.shapeIds
        this.lassoPoints = []
        this.notifySelection()
        this.render()
    }

    protected pressure(): 'fixed' | 'subtle' | 'natural' {
        return this.host.settings().pressureResponse
    }

    protected toPoint(event: PointerEvent | WheelEvent): InkPoint {
        const canvas = this.canvas!
        const rect = canvas.getBoundingClientRect()
        const world = toWorldPoint(event.clientX, event.clientY, rect, this.transform)
        return {
            x: world.x,
            y: world.y,
            p: 'pressure' in event && event.pressure > 0 ? event.pressure : 0.5,
            t: event.timeStamp,
        }
    }

    protected appendPoint(stroke: InkStroke, point: InkPoint): boolean {
        const previous = lastOf(stroke.points)
        if (!canAcceptPoint(previous, point, this.transform.zoom)) return false
        point.p = filterPressure(previous?.p, point.p)
        stroke.points.push(point)
        return true
    }

    protected handlePointerDown(event: PointerEvent): void {
        if (isPenBarrelPress(event) || (event.pointerType === 'mouse' && event.button === 2)) {
            event.preventDefault()
            this.host.onQuickMenu(event.clientX, event.clientY)
            return
        }
        event.preventDefault()
        this.canvas?.focus({ preventScroll: true })
        this.canvas?.setPointerCapture?.(event.pointerId)
        this.pointers.set(event.pointerId, event)
        if (isMiddleButton(event)) {
            this.activePointer = null
            this.panPointer = event.pointerId
            this.panStart = { x: event.clientX, y: event.clientY, transform: { ...this.transform } }
            return
        }
        if (this.pointers.size >= 2 || event.pointerType === 'touch') {
            this.activePointer = null
            if (this.pointers.size >= 2) this.beginPinch()
            else {
                this.panPointer = event.pointerId
                this.panStart = { x: event.clientX, y: event.clientY, transform: { ...this.transform } }
            }
            return
        }
        this.activePointer = event.pointerId
        const first = this.toPoint(event)
        if (this.tool === 'lasso') {
            if (this.pointInSelection(first)) {
                this.history.snapshot(this.document)
                this.selectionMove = {
                    start: first,
                    strokes: this.document.strokes.filter((stroke) => this.selectedStrokeIds.has(stroke.id)).map((stroke) => ({ ...stroke, points: stroke.points.map((point) => ({ ...point })) })),
                    shapes: this.document.shapes.filter((shape) => this.selectedShapeIds.has(shape.id)).map((shape) => ({ ...shape, start: { ...shape.start }, end: { ...shape.end } })),
                }
                return
            }
            this.clearSelection()
            this.lassoPoints = [first]
            this.render()
            return
        }
        if (SHAPE_TOOLS.has(this.tool)) {
            this.history.snapshotForAppend(this.document)
            this.activeShape = {
                id: newId(),
                type: this.tool as InkShape['type'],
                color: this.color,
                width: this.width,
                start: { x: first.x, y: first.y },
                end: { x: first.x, y: first.y },
            }
            this.document.shapes.push(this.activeShape)
            this.render()
            return
        }
        if (this.tool === 'eraser') {
            this.history.snapshot(this.document)
            this.eraseAt(first)
            return
        }
        if (!BRUSH_TOOLS.has(this.tool)) return
        this.history.snapshotForAppend(this.document)
        this.activeStroke = {
            id: newId(),
            tool: this.tool,
            color: this.color,
            width: this.width,
            points: [first],
        }
        this.document.strokes.push(this.activeStroke)
        this.render()
    }

    protected handlePointerMove(event: PointerEvent): void {
        if (!this.pointers.has(event.pointerId)) return
        event.preventDefault()
        this.pointers.set(event.pointerId, event)
        if (this.pinchStart && this.pointers.size >= 2) {
            this.updatePinch()
            return
        }
        if (this.activePointer === event.pointerId && this.selectionMove) {
            const point = this.toPoint(event)
            const dx = point.x - this.selectionMove.start.x
            const dy = point.y - this.selectionMove.start.y
            for (const original of this.selectionMove.strokes) {
                const stroke = this.document.strokes.find((item) => item.id === original.id)
                if (stroke) stroke.points = original.points.map((item) => ({ ...item, x: item.x + dx, y: item.y + dy }))
            }
            for (const original of this.selectionMove.shapes) {
                const shape = this.document.shapes.find((item) => item.id === original.id)
                if (shape) {
                    shape.start = { x: original.start.x + dx, y: original.start.y + dy }
                    shape.end = { x: original.end.x + dx, y: original.end.y + dy }
                }
            }
            this.render()
            return
        }
        if (this.activePointer === event.pointerId && this.lassoPoints.length) {
            this.lassoPoints.push(this.toPoint(event))
            this.render()
            return
        }
        if (this.activePointer === event.pointerId && this.activeShape) {
            this.activeShape.end = this.toPoint(event)
            this.render()
            return
        }
        if (this.activePointer === event.pointerId && this.tool === 'eraser') {
            let changed = false
            for (const sample of coalescedPointerEvents(event)) changed = this.eraseAt(this.toPoint(sample), false) || changed
            if (changed) this.render()
            return
        }
        if (this.activePointer === event.pointerId && this.activeStroke) {
            let first: InkPoint | null = null
            const added: InkPoint[] = []
            for (const sample of coalescedPointerEvents(event)) {
                const before = lastOf(this.activeStroke.points)
                const point = this.toPoint(sample)
                if (this.appendPoint(this.activeStroke, point) && before) {
                    first ??= before
                    added.push(point)
                }
            }
            if (first && added.length) {
                if (event.pointerType === 'mouse') this.queueMouseInk(this.activeStroke, first, added)
                else this.renderer?.drawCoalescedSegment(this.activeStroke, first, added, this.transform, this.pressure())
            }
            return
        }
        if (this.panStart && this.panPointer === event.pointerId) {
            this.transform.x = this.panStart.transform.x + (event.clientX - this.panStart.x)
            this.transform.y = this.panStart.transform.y + (event.clientY - this.panStart.y)
            this.requestNavigationRender(false)
        }
    }

    protected handlePointerUp(event: PointerEvent): void {
        if (!this.pointers.has(event.pointerId)) return
        event.preventDefault()
        const wasNavigating = event.pointerId === this.panPointer || this.pinchStart !== null
        this.pointers.delete(event.pointerId)
        if (event.pointerId === this.panPointer) this.panPointer = null
        if (event.pointerId === this.activePointer && this.selectionMove) {
            this.selectionMove = null
            this.activePointer = null
            this.renderer?.invalidate()
            this.render()
            this.markDirty()
        } else if (event.pointerId === this.activePointer && this.lassoPoints.length) {
            this.lassoPoints.push(this.toPoint(event))
            this.applyLasso()
            this.activePointer = null
        } else if (event.pointerId === this.activePointer && this.activeShape) {
            this.activeShape.end = this.toPoint(event)
            const completed = this.activeShape
            this.activeShape = null
            this.activePointer = null
            if (!this.renderer?.commitInk(undefined, completed, this.transform, this.pressure())) this.renderer?.invalidate()
            this.render()
            this.markDirty()
        } else if (event.pointerId === this.activePointer && this.tool === 'eraser') {
            this.eraseAt(this.toPoint(event))
            this.activePointer = null
            this.renderer?.invalidate()
            this.render()
            this.markDirty()
        } else if (event.pointerId === this.activePointer && this.activeStroke) {
            this.flushMouseInk()
            const before = lastOf(this.activeStroke.points)
            const point = this.toPoint(event)
            if (this.appendPoint(this.activeStroke, point) && before) this.renderer?.drawSegment(this.activeStroke, before, point, this.transform, this.pressure())
            const completed = this.activeStroke
            this.activeStroke = null
            this.activePointer = null
            if (!this.renderer?.commitInk(completed, undefined, this.transform, this.pressure())) this.renderer?.invalidate()
            this.render()
            this.markDirty()
        }
        if (this.pointers.size < 2) {
            this.pinchStart = null
            const remaining = this.pointers.values().next().value as PointerEvent | undefined
            if (remaining?.pointerType === 'touch') {
                this.panPointer = remaining.pointerId
                this.panStart = { x: remaining.clientX, y: remaining.clientY, transform: { ...this.transform } }
            } else {
                this.panStart = null
            }
        }
        if (wasNavigating) this.markViewportDirty()
    }

    protected beginPinch(): void {
        const pair = [...this.pointers.values()].filter((pointer) => pointer.pointerType === 'touch').slice(0, 2)
        if (pair.length !== 2) return
        const first = pair[0]!
        const second = pair[1]!
        const distance = Math.hypot(second.clientX - first.clientX, second.clientY - first.clientY)
        if (!distance) return
        this.panStart = null
        this.panPointer = null
        this.pinchStart = {
            distance,
            centerX: (first.clientX + second.clientX) / 2,
            centerY: (first.clientY + second.clientY) / 2,
            transform: { ...this.transform },
        }
    }

    protected updatePinch(): void {
        const start = this.pinchStart
        const pair = [...this.pointers.values()].filter((pointer) => pointer.pointerType === 'touch').slice(0, 2)
        if (!start || pair.length !== 2) return
        const rect = this.canvas!.getBoundingClientRect()
        this.transform = pinchTransform(start, pair[0]!, pair[1]!, rect)
        this.requestNavigationRender(true)
    }

    protected handleWheel(event: WheelEvent): void {
        event.preventDefault()
        const canvas = this.canvas
        if (!canvas) return
        const rect = canvas.getBoundingClientRect()
        const factor = Math.exp(-event.deltaY * 0.0015)
        this.transform = zoomAt(this.transform, { x: event.clientX, y: event.clientY }, factor, rect)
        this.requestNavigationRender(true)
        this.markViewportDirty()
    }

    protected handleKeyDown(event: KeyboardEvent): void {
        if (event.metaKey || event.ctrlKey) {
            if (event.key.toLowerCase() === 'z') {
                event.preventDefault()
                if (event.shiftKey) this.redo()
                else this.undo()
            } else if (event.key.toLowerCase() === 'y') {
                event.preventDefault()
                this.redo()
            }
            return
        }
        const key = event.key.toLowerCase()
        const tools: Record<string, InkTool> = { p: 'pen', b: 'pencil', m: 'marker', h: 'highlighter', e: 'eraser', l: 'lasso' }
        const tool = tools[key]
        if (tool) {
            event.preventDefault()
            this.setTool(tool)
            return
        }
        if (key === 'f') {
            event.preventDefault()
            if (!this.frameContent()) this.host.onError('empty_content')
            return
        }
        if (key === '0') {
            event.preventDefault()
            this.resetZoom()
        }
    }

    protected handleWindowBlur(): void {
        this.flushMouseInk()
        if (this.activeStroke) {
            this.activeStroke = null
            this.renderer?.invalidate()
        }
        if (this.activeShape) {
            this.activeShape = null
            this.renderer?.invalidate()
        }
        this.selectionMove = null
        this.activePointer = null
        this.pointers.clear()
        this.panStart = null
        this.pinchStart = null
        this.panPointer = null
        this.render()
        this.markDirty()
    }

    protected queueMouseInk(stroke: InkStroke, first: InkPoint, points: InkPoint[]): void {
        const pending = this.pendingMouseInk
        if (pending && pending.stroke === stroke) pending.points.push(...points)
        else this.pendingMouseInk = { stroke, first, points: [...points] }
        if (this.mouseFrame !== null) return
        this.mouseFrame = requestAnimationFrame(() => {
            this.mouseFrame = null
            this.flushMouseInk()
        })
    }

    protected flushMouseInk(): void {
        const pending = this.pendingMouseInk
        this.pendingMouseInk = null
        if (pending?.points.length) {
            this.renderer?.drawCoalescedSegment(pending.stroke, pending.first, pending.points, this.transform, this.pressure())
        }
    }

    protected eraseAt(point: InkPoint, redraw = true): boolean {
        const radius = Math.max(10, this.width * 3)
        let changed = false
        const result: InkStroke[] = []
        for (const stroke of this.document.strokes) {
            let fragment: InkPoint[] = []
            for (const sample of stroke.points) {
                if (Math.hypot(sample.x - point.x, sample.y - point.y) > radius + stroke.width / 2) {
                    fragment.push(sample)
                } else {
                    if (fragment.length) result.push({ ...stroke, id: `${stroke.id}-${result.length}`, points: fragment })
                    fragment = []
                    changed = true
                }
            }
            if (fragment.length) result.push({ ...stroke, points: fragment })
        }
        if (changed) {
            this.document.strokes = result
            this.renderer?.invalidate()
            if (redraw) this.render()
        }
        return changed
    }}
