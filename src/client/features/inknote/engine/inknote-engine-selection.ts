/** Ink note engine content, history, selection, and clipboard methods. */
import { INKNOTE_LIMITS } from '@shared/inknote/constants'
import { serializePageContent } from '@shared/inknote/parse'
import type { InknotePageContent, InknoteStroke } from '@shared/inknote/types'
import { boundsOf, computeSelectionBox, fromContentPoint as contentToDisplayPoint, rotatedBounds, SELECTION_PADDING, selectionBounds, type Bounds, type Point } from '../../../lib/inknote/geometry'
import { moveSelection as movePageSelection, scaleSelection as scalePageSelection, type ScaleCorner } from '../../../lib/inknote/document-ops'
import { appendStrokeSnapshot } from '../../../lib/inknote/snapshot-delta'
import { LASSO_HANDLE_RADIUS, CLIPBOARD_OFFSET_RATIO, newId, cloneStroke } from './inknote-engine-support'
import type { ClipboardPayload } from './inknote-engine-support'
import { InknoteEngineView } from './inknote-engine-view'
export abstract class InknoteEngineSelection extends InknoteEngineView {

  selectionIds(): string[] {
    return [...this.selected]
  }

  getSelectionIds(): string[] {
    return this.selectionIds()
  }

  selectionBox(): Bounds | null {
    if (!this.selected.size) return null
    if (!this.selectionBoxCache) this.refreshSelectionBox()
    return this.selectionBoxCache ? { ...this.selectionBoxCache } : null
  }

  clearSelection(): void {
    const had = this.selected.size > 0
    this.selected.clear()
    this.selectionBoxCache = null
    this.selectionMove = null
    this.selectionScale = null
    this.host?.onSelectionChange([])
    if (had) this.requestRender()
  }

  applyContent(content: InknotePageContent): void {
    const page = this.page
    if (!page) {
      this.page = content
      this.invalidate()
      return
    }
    if (page === content) return
    page.strokes = content.strokes
    page.texts = content.texts
    page.images = content.images
    page.bg = content.bg
    page.layers = content.layers
    this.history.clear()
    this.cancelInteraction()
    this.clearSelection()
    this.invalidate()
  }

  /**
   * Swap in a page object the host replaced rather than mutated (clear, find/replace, restore).
   * The viewport stays where the reader left it; history goes because its snapshots name the old page.
   */
  loadContent(content: InknotePageContent): void {
    this.page = content
    this.history.clear()
    this.cancelInteraction()
    this.clearSelection()
    this.invalidate()
  }

  /**
   * Commit an edit the host made to the page object itself, such as a text box the DOM textarea owns.
   * The host captured `before` before it touched the page; identical snapshots are not an edit.
   */
  commitExternal(before: string, after: string, label: string): boolean {
    const page = this.page
    if (!page || before === after) return false
    if (!this.host?.ownsHistory) this.history.push({ before, after, label, page })
    this.host?.onCommit(before, after, label)
    this.host?.onContentChange('text')
    this.invalidate()
    return true
  }

  isInteracting(): boolean {
    return Boolean(this.activeStroke || this.curShape || this.lassoPath || this.selectionMove || this.selectionScale || this.gesture || this.pan || this.touchScroll || this.pointers.size)
  }

  setPlaybackLock(locked: boolean): void {
    this.playbackLock = locked
    if (locked) {
      if (this.selectionScale) this.finishSelectionScale()
      this.cancelInteraction()
    }
    this.requestRender()
  }

  /** The engine has no replay buffers of its own; releasing the lock and pending gesture is enough. */
  destroyRecordingReplay(): void {
    this.playbackLock = false
    this.cancelInteraction()
    this.requestRender()
  }

  isPlaybackLocked(): boolean {
    return this.playbackLock
  }

  /* ------------------------------ history and selection ------------------------------ */

  undo(): boolean {
    if (this.playbackLock) return false
    const entry = this.history.undo()
    if (!entry) return false
    if (entry.page !== this.page) {
      this.history.clear()
      return false
    }
    this.applySnapshot(entry.before)
    this.afterHistoryApply()
    return true
  }

  redo(): boolean {
    if (this.playbackLock) return false
    const entry = this.history.redo()
    if (!entry) return false
    if (entry.page !== this.page) {
      this.history.clear()
      return false
    }
    this.applySnapshot(entry.after)
    this.afterHistoryApply()
    return true
  }

  canUndo(): boolean {
    return this.history.canUndo
  }

  canRedo(): boolean {
    return this.history.canRedo
  }

  clearHistory(): void {
    this.history.clear()
  }

  selectAll(): void {
    const page = this.page
    if (!page) return
    this.selected.clear()
    for (const stroke of page.strokes) if (this.itemVisible(stroke)) this.selected.add(stroke.id)
    for (const text of page.texts) if (this.itemVisible(text)) this.selected.add(`t:${text.id}`)
    for (const image of page.images) if (this.itemVisible(image)) this.selected.add(`i:${image.id}`)
    this.refreshSelectionBox()
    this.notifySelection()
    this.requestRender()
  }

  selectIds(ids: readonly string[]): void {
    const page = this.page
    if (!page) return
    const available = new Set<string>()
    for (const stroke of page.strokes) if (this.itemVisible(stroke)) available.add(stroke.id)
    for (const text of page.texts) if (this.itemVisible(text)) available.add(`t:${text.id}`)
    for (const image of page.images) if (this.itemVisible(image)) available.add(`i:${image.id}`)
    this.selected = new Set(ids.filter((id) => available.has(id)))
    this.refreshSelectionBox()
    this.notifySelection()
    this.requestRender()
  }

  deleteSelection(): boolean {
    const page = this.page
    if (!page || !this.selected.size || this.playbackLock) return false
    this.beginEdit()
    const ids = new Set(this.selected)
    page.strokes = page.strokes.filter((stroke) => !ids.has(stroke.id))
    page.texts = page.texts.filter((text) => !ids.has(`t:${text.id}`) && !ids.has(text.id))
    page.images = page.images.filter((image) => !ids.has(`i:${image.id}`) && !ids.has(image.id))
    this.selected.clear()
    this.selectionBoxCache = null
    this.selectionMove = null
    this.selectionScale = null
    const changed = this.commitEdit('delete', 'erase')
    this.notifySelection()
    this.requestRender()
    return changed
  }

  copySelection(): boolean {
    const page = this.page
    if (!page || !this.selected.size) return false
    const payload: ClipboardPayload = { strokes: [], texts: [], images: [] }
    for (const id of this.selected) {
      if (id.startsWith('t:')) {
        const text = page.texts.find((entry) => entry.id === id.slice(2))
        if (text) payload.texts.push({ ...text })
      } else if (id.startsWith('i:')) {
        const image = page.images.find((entry) => entry.id === id.slice(2))
        if (image) payload.images.push({ ...image })
      } else {
        const stroke = page.strokes.find((entry) => entry.id === id)
        if (stroke) payload.strokes.push(cloneStroke(stroke))
      }
    }
    const count = payload.strokes.length + payload.texts.length + payload.images.length
    if (count === 0) return false
    this.clipboard = payload
    return true
  }

  pasteSelection(): boolean {
    const page = this.page
    const payload = this.clipboard
    if (!page || !payload || this.playbackLock) return false
    this.beginEdit()
    const offsetX = this.metrics.width * CLIPBOARD_OFFSET_RATIO
    const offsetY = this.metrics.height * CLIPBOARD_OFFSET_RATIO
    const contentDx = offsetX * (this.metrics.contentWidth / Math.max(1, this.metrics.width))
    const contentDy = offsetY * (this.metrics.contentHeight / Math.max(1, this.metrics.height))
    const normalizedDx = offsetX / Math.max(1, this.metrics.width)
    const normalizedDy = offsetY / Math.max(1, this.metrics.height)
    const ids: string[] = []
    for (const stroke of payload.strokes) {
      const copy = cloneStroke(stroke)
      copy.id = newId()
      for (const point of copy.points) {
        point.x += contentDx
        point.y += contentDy
      }
      page.strokes.push(copy)
      ids.push(copy.id)
    }
    for (const text of payload.texts) {
      const copy = { ...text, id: newId(), x: text.x + normalizedDx, y: text.y + normalizedDy }
      page.texts.push(copy)
      ids.push(`t:${copy.id}`)
    }
    for (const image of payload.images) {
      const copy = { ...image, id: newId(), x: image.x + normalizedDx, y: image.y + normalizedDy }
      page.images.push(copy)
      ids.push(`i:${copy.id}`)
    }
    if (ids.length === 0) {
      this.discardEdit()
      return false
    }
    this.selected = new Set(ids)
    const changed = this.commitEdit('paste', 'stroke')
    this.refreshSelectionBox()
    this.notifySelection()
    this.requestRender()
    return changed
  }

  rotateSelection(angle = 90): boolean {
    const page = this.page
    const box = this.selectionBox()
    if (!page || !box || !this.selected.size || this.playbackLock || !Number.isFinite(angle) || angle === 0) return false
    const center = { x: box.x + box.w / 2, y: box.y + box.h / 2 }
    const radians = angle * Math.PI / 180
    const cos = Math.cos(radians)
    const sin = Math.sin(radians)
    const rotatePoint = <T extends Point>(point: T): T => ({
      ...point,
      x: center.x + (point.x - center.x) * cos - (point.y - center.y) * sin,
      y: center.y + (point.x - center.x) * sin + (point.y - center.y) * cos,
    })
    const normalize = (value: number): number => {
      const next = ((value + angle) % 360 + 360) % 360
      return next > 180 ? next - 360 : next
    }
    this.beginEdit()
    for (const stroke of page.strokes) {
      if (!this.selected.has(`s:${stroke.id}`) && !this.selected.has(stroke.id)) continue
      const points: InknoteStroke['points'] = []
      for (const point of stroke.points) {
        const rotated = rotatePoint(this.fromContentPoint(point))
        points.push({
          ...point,
          x: rotated.x * this.metrics.contentWidth / this.metrics.width,
          y: rotated.y * this.metrics.contentHeight / this.metrics.height,
        })
      }
      stroke.points = points
    }
    for (const text of page.texts) {
      if (!this.selected.has(`t:${text.id}`) && !this.selected.has(text.id)) continue
      const rotated = rotatePoint({ x: (text.x + text.w / 2) * this.metrics.width, y: (text.y + text.h / 2) * this.metrics.height })
      text.x = rotated.x / this.metrics.width - text.w / 2
      text.y = rotated.y / this.metrics.height - text.h / 2
      text.rot = normalize(text.rot ?? 0)
    }
    for (const image of page.images) {
      if (!this.selected.has(`i:${image.id}`) && !this.selected.has(image.id)) continue
      const rotated = rotatePoint({ x: (image.x + image.w / 2) * this.metrics.width, y: (image.y + image.h / 2) * this.metrics.height })
      image.x = rotated.x / this.metrics.width - image.w / 2
      image.y = rotated.y / this.metrics.height - image.h / 2
      image.rot = normalize(image.rot)
    }
    const changed = this.commitEdit('rotate', 'move')
    this.refreshSelectionBox()
    this.notifySelection()
    this.requestRender()
    return changed
  }

  setSelectionColor(color: string): boolean {
    const page = this.page
    if (!page || !this.selected.size || this.playbackLock || !/^#[0-9a-f]{6}$/i.test(color)) return false
    this.beginEdit()
    for (const stroke of page.strokes) {
      if (this.selected.has(`s:${stroke.id}`) || this.selected.has(stroke.id)) stroke.color = color
    }
    for (const text of page.texts) {
      if (this.selected.has(`t:${text.id}`) || this.selected.has(text.id)) text.color = color
    }
    const changed = this.commitEdit('recolor', 'move')
    this.requestRender()
    return changed
  }

  setSelectionOcrText(text: string): boolean {
    const page = this.page
    if (!page || !this.selected.size || this.playbackLock || typeof text !== 'string') return false
    const clean = text.trim().slice(0, INKNOTE_LIMITS.ocrTextMaxLength)
    this.beginEdit()
    for (const stroke of page.strokes) {
      if (!this.selected.has(`s:${stroke.id}`) && !this.selected.has(stroke.id)) continue
      if (clean) stroke.ocrText = clean
      else delete stroke.ocrText
    }
    const changed = this.commitEdit('ocr', 'move')
    this.requestRender()
    return changed
  }

  setSelectionWidth(width: number): boolean {
    const page = this.page
    if (!page || !this.selected.size || this.playbackLock || !Number.isFinite(width)) return false
    const next = Math.max(0.1, Math.min(100, width))
    this.beginEdit()
    for (const stroke of page.strokes) {
      if (this.selected.has(`s:${stroke.id}`) || this.selected.has(stroke.id)) stroke.width = next
    }
    const changed = this.commitEdit('line-width', 'move')
    this.requestRender()
    return changed
  }

  moveSelection(dx: number, dy: number): boolean {
    const page = this.page
    if (!page || !this.selected.size || this.playbackLock || !Number.isFinite(dx) || !Number.isFinite(dy)) return false
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return false
    this.beginEdit()
    movePageSelection(page, [...this.selected], dx, dy, this.metrics)
    const changed = this.commitEdit('move', 'move')
    this.refreshSelectionBox()
    this.notifySelection()
    this.requestRender()
    return changed
  }

  scaleSelection(corner: ScaleCorner, point: Point): boolean {
    const page = this.page
    const box = this.selectionBox()
    if (!page || !box || !this.selected.size || this.playbackLock || !Number.isFinite(point.x) || !Number.isFinite(point.y)) return false
    this.beginEdit()
    this.selectionBoxCache = scalePageSelection(page, [...this.selected], box, corner, point, this.metrics)
    const changed = this.commitEdit('scale', 'scale')
    this.refreshSelectionBox()
    this.notifySelection()
    this.requestRender()
    return changed
  }

  selectionHandlePoints(): Point[] | null {
    const box = this.selectionBox()
    if (!box || !this.selected.size) return null
    if (this.selected.size === 1) {
      const image = this.page?.images.find((entry) => this.selected.has(`i:${entry.id}`))
      if (image) {
        const width = image.w * this.metrics.width + SELECTION_PADDING * 2
        const height = image.h * this.metrics.height + SELECTION_PADDING * 2
        const centerX = (image.x + image.w / 2) * this.metrics.width
        const centerY = (image.y + image.h / 2) * this.metrics.height
        const angle = image.rot * Math.PI / 180
        const cos = Math.cos(angle)
        const sin = Math.sin(angle)
        return [
          { x: -width / 2, y: -height / 2 },
          { x: width / 2, y: -height / 2 },
          { x: -width / 2, y: height / 2 },
          { x: width / 2, y: height / 2 },
        ].map((point) => ({ x: centerX + point.x * cos - point.y * sin, y: centerY + point.x * sin + point.y * cos }))
      }
    }
    return [
      { x: box.x, y: box.y },
      { x: box.x + box.w, y: box.y },
      { x: box.x, y: box.y + box.h },
      { x: box.x + box.w, y: box.y + box.h },
    ]
  }

  hitHandle(world: Point): ScaleCorner | null {
    const points = this.selectionHandlePoints()
    if (!points) return null
    const corners: Array<[ScaleCorner, Point]> = [
      ['nw', points[0]!],
      ['ne', points[1]!],
      ['sw', points[2]!],
      ['se', points[3]!],
    ]
    for (const [corner, point] of corners) {
      if (Math.hypot(world.x - point.x, world.y - point.y) <= LASSO_HANDLE_RADIUS) return corner
    }
    return null
  }

  refreshSelectionBox(): Bounds | null {
    if (!this.page || !this.selected.size) {
      this.selectionBoxCache = null
      return null
    }
    this.selectionBoxCache = computeSelectionBox(selectionBounds(this.page, [...this.selected], this.metrics))
    return this.selectionBoxCache
  }

  notifySelection(): void {
    this.host?.onSelectionChange([...this.selected])
  }

  normalizedBox(item: { x: number; y: number; w: number; h: number; rot?: number }): Bounds {
    const box = {
      x: item.x * this.metrics.width,
      y: item.y * this.metrics.height,
      w: item.w * this.metrics.width,
      h: item.h * this.metrics.height,
    }
    return item.rot ? rotatedBounds(box, item.rot) : box
  }

  shapeBox(stroke: InknoteStroke): Bounds | null {
    if (!stroke.points.length) return null
    const display = stroke.points.map((point) => contentToDisplayPoint(point, this.metrics))
    return boundsOf(display)
  }

  /* ------------------------------ commits and history ------------------------------ */

  beginEdit(): void {
    if (!this.page) return
    this.beforeSnapshot = serializePageContent(this.page)
  }

  discardEdit(): void {
    this.beforeSnapshot = null
  }

  commitEdit(label: string, reason: 'stroke' | 'erase' | 'pixel-erase' | 'shape' | 'move' | 'scale' | 'text', appended?: InknoteStroke): boolean {
    const page = this.page
    const before = this.beforeSnapshot
    this.beforeSnapshot = null
    if (!page || before === null) {
      this.requestRender()
      return false
    }
    const after = appended ? appendStrokeSnapshot(before, appended) : serializePageContent(page)
    if (before === after) {
      this.requestRender()
      return false
    }
    if (!this.host?.ownsHistory) this.history.push({ before, after, label, page })
    this.host?.onCommit(before, after, label)
    this.host?.onContentChange(reason)
    if (appended) this.drawStrokeOnRaster(appended)
    else this.invalidate()
    this.requestRender()
    return true
  }

  applySnapshot(snapshot: string): void {
    const page = this.page
    if (!page) return
    let parsed: InknotePageContent
    try {
      parsed = JSON.parse(snapshot) as InknotePageContent
    } catch (error) {
      throw new Error('Inknote history snapshot is not valid JSON', { cause: error })
    }
    page.strokes = parsed.strokes
    page.texts = parsed.texts
    page.images = parsed.images
    page.bg = parsed.bg
    page.layers = parsed.layers
  }

  afterHistoryApply(): void {
    this.cancelInteraction()
    this.clearAutoPage()
    this.selected.clear()
    this.selectionBoxCache = null
    this.host?.onSelectionChange([])
    this.invalidate()
    this.host?.onContentChange('stroke')
  }
}
