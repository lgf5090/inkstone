import { boundsOf, contentBounds } from '../../lib/inkpad/geometry'
import { kindFromMime } from '../../lib/inkpad/element-kind'
import { serializeInkDocument } from '../../lib/inkpad/format'
import { classifyInkLink } from '../../lib/inkpad/link'
import { buildInkSvg } from '../../lib/inkpad/svg-export'
import {
    frameTransform,
    resetZoomTransform,
} from '../../lib/inkpad/transform'
import type { InkDocument, InkElement, InkShape, InkTool } from '../../lib/inkpad/types'
import { renderInkPng, renderSelectionPng } from './ink-export'
import type { InkEngine, InkEngineHost } from './ink-engine-types'
import { InkRenderer } from './ink-renderer'
import { InkEngineBase, lastOf, newId } from './ink-engine-base'

export class InkEngineImpl extends InkEngineBase implements InkEngine {
    constructor(host: InkEngineHost) {
        super(host)
    }

    mount(canvas: HTMLCanvasElement, hostEl: HTMLElement): void {
        if (this.canvas) throw new Error('InkEngine is already mounted')
        this.destroyed = false
        this.canvas = canvas
        this.hostEl = hostEl
        this.renderer = new InkRenderer(canvas)
        if (!this.renderer.available) this.host.onError('canvas_unavailable')
        canvas.addEventListener('pointerdown', this.onPointerDown, { passive: false })
        canvas.addEventListener('pointermove', this.onPointerMove, { passive: false })
        canvas.addEventListener('pointerup', this.onPointerUp, { passive: false })
        canvas.addEventListener('pointercancel', this.onPointerUp, { passive: false })
        canvas.addEventListener('wheel', this.onWheel, { passive: false })
        canvas.addEventListener('keydown', this.onKeyDown)
        canvas.addEventListener('contextmenu', this.onContextMenu)
        window.addEventListener('blur', this.onWindowBlur)
        this.resizeObserver = new ResizeObserver(() => this.resize())
        this.resizeObserver.observe(hostEl)
        this.resize()
    }

    destroy(): void {
        if (this.destroyed) return
        this.destroyed = true
        if (this.canvas) {
            this.canvas.removeEventListener('pointerdown', this.onPointerDown)
            this.canvas.removeEventListener('pointermove', this.onPointerMove)
            this.canvas.removeEventListener('pointerup', this.onPointerUp)
            this.canvas.removeEventListener('pointercancel', this.onPointerUp)
            this.canvas.removeEventListener('wheel', this.onWheel)
            this.canvas.removeEventListener('keydown', this.onKeyDown)
            this.canvas.removeEventListener('contextmenu', this.onContextMenu)
        }
        window.removeEventListener('blur', this.onWindowBlur)
        this.resizeObserver?.disconnect()
        this.resizeObserver = null
        if (this.navigationFrame !== null) cancelAnimationFrame(this.navigationFrame)
        if (this.mouseFrame !== null) cancelAnimationFrame(this.mouseFrame)
        if (this.viewportDirtyTimer !== null) window.clearTimeout(this.viewportDirtyTimer)
        this.navigationFrame = null
        this.mouseFrame = null
        this.viewportDirtyTimer = null
        this.pointers.clear()
        this.activePointer = null
        this.panPointer = null
        this.pinchStart = null
        this.activeStroke = null
        this.activeShape = null
        this.elementGesture = null
        this.renderer?.destroy()
        this.renderer = null
        this.canvas = null
        this.hostEl = null
    }

    load(document: InkDocument): void {
        this.document = document
        this.transform = document.viewport ? { ...document.viewport } : { x: 0, y: 0, zoom: 1 }
        this.history.clear()
        this.activeStroke = null
        this.activeShape = null
        this.lassoPoints = []
        this.selectionMove = null
        this.selectedStrokeIds.clear()
        this.selectedShapeIds.clear()
        this.renderer?.invalidate()
        this.render()
        this.host.onElementsChange()
        this.host.onSelectionChange(0, false)
        this.host.onViewportChange(this.transform.zoom)
    }

    serialize(): string {
        this.document.viewport = { ...this.transform }
        return serializeInkDocument(this.document)
    }

    elements(): readonly InkElement[] {
        return this.document.elements
    }

    bookmarks() {
        return this.document.bookmarks ?? []
    }

    zoom(): number {
        return this.transform.zoom
    }

    layoutElements(): void {
        const host = this.hostEl
        if (!host) return
        const zoom = this.transform.zoom
        const rects = this.document.elements.map((element) => ({
            left: this.transform.x + element.x * zoom,
            top: this.transform.y + element.y * zoom,
            width: element.width * zoom,
            height: element.height * zoom,
        }))
        const elements = new Map(this.document.elements.map((element, index) => [element.id, { element, index }]))
        for (const attr of ['data-element-body-id', 'data-element-control-id'] as const) {
            for (const node of host.querySelectorAll<HTMLElement>(`[${attr}]`)) {
                const entry = elements.get(node.dataset[attr === 'data-element-body-id' ? 'elementBodyId' : 'elementControlId'] ?? '')
                if (!entry) continue
                const { index } = entry
                const rect = rects[index]!
                node.style.left = `${rect.left}px`
                node.style.top = `${rect.top}px`
                node.style.width = `${rect.width}px`
                node.style.height = `${rect.height}px`
                node.style.zIndex = String(index + 1)
                if (attr === 'data-element-body-id') {
                    node.style.setProperty('--ink-card-zoom', String(zoom))
                } else {
                    // Controls live above the ink layer, so a control whose own header is covered
                    // by a higher card must stand down: otherwise its buttons float over that card.
                    const header = { left: rect.left, top: rect.top, width: rect.width, height: 42 }
                    const covered = rects.slice(index + 1).some((other) => other.width > 0 && other.height > 0
                        && other.left < header.left + header.width
                        && other.left + other.width > header.left
                        && other.top < header.top + header.height
                        && other.top + other.height > header.top)
                    node.style.visibility = covered ? 'hidden' : ''
                }
            }
        }
    }

    setTool(tool: InkTool): void {
        this.tool = tool
        this.host.onToolChange(tool)
    }

    setInk(color: string, width: number): void {
        this.color = color
        this.width = Math.min(16, Math.max(1, Number.isFinite(width) ? width : 3))
    }

    refreshAppearance(): void {
        this.render()
    }

    undo(): void {
        const previous = this.history.undo(this.document)
        if (!previous) return
        this.document = previous
        this.activeStroke = null
        this.activeShape = null
        this.clearSelection()
        this.renderer?.invalidate()
        this.render()
        this.host.onElementsChange()
        this.host.onDirty()
    }

    redo(): void {
        const next = this.history.redo(this.document)
        if (!next) return
        this.document = next
        this.activeStroke = null
        this.activeShape = null
        this.clearSelection()
        this.renderer?.invalidate()
        this.render()
        this.host.onElementsChange()
        this.host.onDirty()
    }

    canUndo(): boolean {
        return this.history.canUndo
    }

    canRedo(): boolean {
        return this.history.canRedo
    }

    frameContent(): boolean {
        const bounds = contentBounds(this.document)
        if (!bounds) return false
        const size = this.renderer?.logicalSize() ?? { width: 1, height: 1 }
        this.transform = frameTransform(bounds, { left: 0, top: 0, width: size.width, height: size.height })
        this.render()
        this.host.onViewportChange(this.transform.zoom)
        this.markDirty()
        return true
    }

    resetZoom(): void {
        const size = this.renderer?.logicalSize() ?? { width: 1, height: 1 }
        this.transform = resetZoomTransform(this.transform, { left: 0, top: 0, width: size.width, height: size.height })
        this.render()
        this.host.onViewportChange(this.transform.zoom)
        this.markDirty()
    }

    selectionCount(): number {
        return this.selectedStrokeIds.size + this.selectedShapeIds.size
    }

    hasSelectionLink(): boolean {
        return this.document.strokes.some((stroke) => this.selectedStrokeIds.has(stroke.id) && Boolean(stroke.link))
            || this.document.shapes.some((shape) => this.selectedShapeIds.has(shape.id) && Boolean(shape.link))
    }

    deleteSelection(): void {
        if (!this.selectionCount()) return
        this.history.snapshot(this.document)
        this.document.strokes = this.document.strokes.filter((stroke) => !this.selectedStrokeIds.has(stroke.id))
        this.document.shapes = this.document.shapes.filter((shape) => !this.selectedShapeIds.has(shape.id))
        this.clearSelection()
        this.renderer?.invalidate()
        this.render()
        this.markDirty()
    }

    duplicateSelection(): void {
        if (!this.selectionCount()) return
        this.history.snapshot(this.document)
        const offset = 24
        const strokes = this.document.strokes
            .filter((stroke) => this.selectedStrokeIds.has(stroke.id))
            .map((stroke) => ({
                ...stroke,
                id: newId(),
                points: stroke.points.map((point) => ({ ...point, x: point.x + offset, y: point.y + offset })),
            }))
        const shapes = this.document.shapes
            .filter((shape) => this.selectedShapeIds.has(shape.id))
            .map((shape) => ({
                ...shape,
                id: newId(),
                start: { x: shape.start.x + offset, y: shape.start.y + offset },
                end: { x: shape.end.x + offset, y: shape.end.y + offset },
            }))
        this.document.strokes.push(...strokes)
        this.document.shapes.push(...shapes)
        this.selectedStrokeIds = new Set(strokes.map((stroke) => stroke.id))
        this.selectedShapeIds = new Set(shapes.map((shape) => shape.id))
        this.renderer?.invalidate()
        this.render()
        this.notifySelection()
        this.markDirty()
    }

    applyColorToSelection(): void {
        if (!this.selectionCount()) return
        this.history.snapshot(this.document)
        this.document.strokes = this.document.strokes.map((stroke) => this.selectedStrokeIds.has(stroke.id) ? { ...stroke, color: this.color } : stroke)
        this.document.shapes = this.document.shapes.map((shape) => this.selectedShapeIds.has(shape.id) ? { ...shape, color: this.color } : shape)
        this.renderer?.invalidate()
        this.render()
        this.markDirty()
    }

    convertSelection(type: 'line' | 'rectangle' | 'ellipse'): void {
        const selected = this.document.strokes.filter((stroke) => this.selectedStrokeIds.has(stroke.id))
        if (!selected.length) return
        this.history.snapshot(this.document)
        const shapes: InkShape[] = []
        for (const stroke of selected) {
            const start = stroke.points[0]
            const end = lastOf(stroke.points)
            const bounds = boundsOf(stroke.points)
            if (!start || !end || !bounds) continue
            shapes.push(type === 'line'
                ? { id: newId(), type, color: stroke.color, width: stroke.width, link: stroke.link, start: { x: start.x, y: start.y }, end: { x: end.x, y: end.y } }
                : { id: newId(), type, color: stroke.color, width: stroke.width, link: stroke.link, start: { x: bounds.left, y: bounds.top }, end: { x: bounds.right, y: bounds.bottom } })
        }
        this.document.strokes = this.document.strokes.filter((stroke) => !this.selectedStrokeIds.has(stroke.id))
        this.document.shapes.push(...shapes)
        this.selectedStrokeIds.clear()
        this.selectedShapeIds = new Set([...this.selectedShapeIds, ...shapes.map((shape) => shape.id)])
        this.renderer?.invalidate()
        this.render()
        this.notifySelection()
        this.markDirty()
    }

    linkSelection(link: string | null): void {
        if (link === null || !this.selectionCount()) return
        const trimmed = link.trim()
        if (trimmed && classifyInkLink(trimmed).kind === 'invalid') return
        this.history.snapshot(this.document)
        const value = trimmed || undefined
        this.document.strokes = this.document.strokes.map((stroke) => this.selectedStrokeIds.has(stroke.id) ? { ...stroke, link: value } : stroke)
        this.document.shapes = this.document.shapes.map((shape) => this.selectedShapeIds.has(shape.id) ? { ...shape, link: value } : shape)
        this.notifySelection()
        this.markDirty()
    }

    openSelectionLink(): void {
        const link = this.document.strokes.find((stroke) => this.selectedStrokeIds.has(stroke.id) && stroke.link)?.link
            ?? this.document.shapes.find((shape) => this.selectedShapeIds.has(shape.id) && shape.link)?.link
        if (!link) return
        const target = classifyInkLink(link)
        if (target.kind === 'url') this.host.openUrl(target.url)
        else if (target.kind === 'note') this.host.openNote(target.note)
    }

    addBookmark(name: string): void {
        const trimmed = name.trim().slice(0, 80)
        if (!trimmed) return
        this.history.snapshot(this.document)
        this.document.bookmarks = [...(this.document.bookmarks ?? []), { id: newId(), name: trimmed, ...this.transform }]
        this.markDirty()
    }

    goToBookmark(id: string): void {
        const bookmark = this.document.bookmarks?.find((item) => item.id === id)
        if (!bookmark) return
        this.transform = { x: bookmark.x, y: bookmark.y, zoom: bookmark.zoom }
        this.render()
        this.host.onViewportChange(this.transform.zoom)
        this.markDirty()
    }

    deleteBookmark(id: string): void {
        if (!this.document.bookmarks?.some((item) => item.id === id)) return
        this.history.snapshot(this.document)
        this.document.bookmarks = this.document.bookmarks.filter((item) => item.id !== id)
        this.markDirty()
    }

    insertNote(note: { id: string; title: string }): void {
        const center = this.viewportCenter()
        this.insertElement({
            id: newId(), kind: 'markdown', path: note.title, noteId: note.id,
            x: center.x - 220, y: center.y - 180, width: 440, height: 360,
        })
    }

    insertFile(file: { id: string; filename: string; mime: string; url: string }): void {
        const kind = kindFromMime(file.mime, file.filename)
        if (!kind) {
            this.host.onError('unsupported_file')
            return
        }
        const center = this.viewportCenter()
        const size = kind === 'pdf' ? { width: 560, height: 720 } : kind === 'image' ? { width: 480, height: 360 } : { width: 440, height: 100 }
        const url = file.url.startsWith('/api/files/') ? file.url : `/api/files/${encodeURIComponent(file.id)}`
        this.insertElement({
            id: newId(), kind, path: file.filename, fileId: file.id, url, mime: file.mime,
            x: center.x - size.width / 2, y: center.y - size.height / 2, ...size,
        })
    }

    insertText(text: string): void {
        const value = text.trim()
        if (!value) return
        const center = this.viewportCenter()
        this.insertElement({
            id: newId(), kind: 'text', path: '', text: value,
            x: center.x - 160, y: center.y - 50, width: 320, height: 100,
        })
    }

    removeElement(id: string): void {
        if (!this.document.elements.some((element) => element.id === id)) return
        this.history.snapshot(this.document)
        this.document.elements = this.document.elements.filter((element) => element.id !== id)
        this.afterElementChange()
    }

    toggleElementLock(id: string): void {
        const element = this.document.elements.find((item) => item.id === id)
        if (!element) return
        this.history.snapshot(this.document)
        element.locked = !element.locked
        this.afterElementChange()
    }

    bringElementToFront(id: string): void {
        const index = this.document.elements.findIndex((item) => item.id === id)
        if (index < 0 || index === this.document.elements.length - 1) return
        this.history.snapshot(this.document)
        const [element] = this.document.elements.splice(index, 1)
        if (!element) return
        this.document.elements.push(element)
        this.afterElementChange()
    }

    sendElementToBack(id: string): void {
        const index = this.document.elements.findIndex((item) => item.id === id)
        if (index <= 0) return
        this.history.snapshot(this.document)
        const [element] = this.document.elements.splice(index, 1)
        if (!element) return
        this.document.elements.unshift(element)
        this.afterElementChange()
    }

    patchElement(
        id: string,
        patch: Partial<Pick<InkElement, 'noteId' | 'fileId' | 'url' | 'mime' | 'text' | 'aspectRatio' | 'fitPdfPages' | 'height' | 'pageCount' | 'pageAspect'>>,
        options: { history?: boolean } = {},
    ): void {
        const element = this.document.elements.find((item) => item.id === id)
        if (!element) return
        const keys = Object.keys(patch) as Array<keyof typeof patch>
        const changed = keys.some((key) => patch[key] !== undefined && element[key] !== patch[key])
        if (!changed) return
        if (options.history) this.history.snapshot(this.document)
        for (const key of keys) {
            const value = patch[key]
            if (value === undefined) continue
            ;(element as unknown as Record<string, unknown>)[key] = value
        }
        this.afterElementChange()
    }

    startElementGesture(id: string, mode: 'move' | 'resize', event: PointerEvent, captureTarget: HTMLElement): void {
        const element = this.document.elements.find((item) => item.id === id)
        if (!element || element.locked || this.elementGesture) return
        event.preventDefault()
        event.stopPropagation()
        this.history.snapshot(this.document)
        captureTarget.setPointerCapture?.(event.pointerId)
        this.elementGesture = {
            id,
            pointerId: event.pointerId,
            startClientX: event.clientX,
            startClientY: event.clientY,
            startX: element.x,
            startY: element.y,
            startWidth: element.width,
            startHeight: element.height,
            mode,
        }
        const move = (moveEvent: PointerEvent): void => this.moveElementGesture(moveEvent)
        const end = (endEvent: PointerEvent): void => {
            if (endEvent.pointerId !== event.pointerId) return
            captureTarget.removeEventListener('pointermove', move)
            captureTarget.removeEventListener('pointerup', end)
            captureTarget.removeEventListener('pointercancel', end)
            this.elementGesture = null
            this.markDirty()
        }
        captureTarget.addEventListener('pointermove', move)
        captureTarget.addEventListener('pointerup', end)
        captureTarget.addEventListener('pointercancel', end)
    }

    moveElementBy(id: string, dx: number, dy: number): void {
        const element = this.document.elements.find((item) => item.id === id)
        if (!element || element.locked) return
        this.history.snapshot(this.document)
        element.x += dx
        element.y += dy
        this.layoutElements()
        this.markDirty()
    }

    resizeElementBy(id: string, dx: number, dy: number): void {
        const element = this.document.elements.find((item) => item.id === id)
        if (!element || element.locked) return
        this.history.snapshot(this.document)
        this.applyResize(element, element.width + dx, element.height + dy)
        this.layoutElements()
        this.markDirty()
    }

    exportSvgString(): string | null {
        if (!this.document.strokes.length && !this.document.shapes.length) return null
        return buildInkSvg(this.document, this.host.settings().pressureResponse)
    }

    exportPngBlob(): Promise<Blob | null> {
        return renderInkPng(this.document, this.host.settings().pressureResponse)
    }

    exportSelectionPngBlob(): Promise<Blob | null> {
        const bounds = this.selectionBoundsNow()
        if (!bounds) return Promise.resolve(null)
        return renderSelectionPng(
            this.document,
            bounds,
            this.selectedStrokeIds,
            this.selectedShapeIds,
            this.host.settings().pressureResponse,
        )
    }


}

