
import type { InknoteLayer, InknotePageContent, InknotePaper, InknoteShapeKind, InknoteShapeTool, InknoteStroke, InknoteTextBox } from '@shared/inknote/types'
import { type Bounds, type Point } from '../../../lib/inknote/geometry'
import { type ScaleCorner } from '../../../lib/inknote/document-ops'
import { InknoteHistory } from './history'
import type { InknoteEngineHost, InknotePageMetrics, InknoteToolState, InknoteViewport } from './inknote-engine-types'
import { DEFAULT_PAPER, DEFAULT_TOOL, DEFAULT_METRICS } from './inknote-engine-support'
import type { InknoteEngineHostExtras, InknoteTextLayerItem, PointerRecord, GestureState, ClipboardPayload } from './inknote-engine-support'
export abstract class InknoteEngineBase {

  protected canvas: HTMLCanvasElement | null = null

  protected ctx: CanvasRenderingContext2D | null = null

  protected host: (InknoteEngineHost & InknoteEngineHostExtras) | null = null

  protected resizeObserver: ResizeObserver | null = null

  protected raster: HTMLCanvasElement | null = null

  protected rasterCtx: CanvasRenderingContext2D | null = null

  protected rasterReady = false

  protected page: InknotePageContent | null = null

  protected paper: InknotePaper = DEFAULT_PAPER

  protected metrics: InknotePageMetrics = DEFAULT_METRICS

  protected tool: InknoteToolState = DEFAULT_TOOL

  protected font = 'sans-serif'

  protected viewport: InknoteViewport = { scale: 1, offsetX: 0, offsetY: 0 }

  protected cw = 0

  protected ch = 0

  protected dpr = 1

  protected fitted = false

  protected mounted = false

  protected destroyed = false

  protected playbackLock = false

  protected dirtyRaster = true

  protected frame: number | null = null

  protected viewportFrame: number | null = null

  protected readonly pointers = new Map<number, PointerRecord>()

  protected readonly penPointers = new Set<number>()

  protected gesture: GestureState | null = null

  protected pan: { pointerId: number; x: number; y: number } | null = null

  protected touchScroll: { pointerId: number; x: number; y: number } | null = null

  protected lastPageTurnAt = 0

  protected activeStroke: InknoteStroke | null = null

  protected predictedStroke: InknoteStroke | null = null

  protected activeLastDisplay: Point | null = null

  protected lastSampleAt = 0

  protected lastPressure = 1

  protected lastPointerWorld: Point | null = null

  protected dwellTimer: number | null = null

  protected autoPageTimer: number | null = null

  protected beforeSnapshot: string | null = null

  protected curShape: { kind: InknoteShapeTool; start: Point; end: Point; layer?: string } | null = null

  protected lassoPath: Point[] | null = null

  protected eraseIds = new Set<string>()

  protected readonly strokeBoundsCache = new WeakMap<InknoteStroke, { points: InknoteStroke['points']; length: number; minX: number; minY: number; maxX: number; maxY: number }>()

  protected erasePath: Point[] | null = null

  protected erasePointer: Point | null = null

  protected textTap: { startLocal: Point; world: Point; moved: boolean } | null = null

  protected selected = new Set<string>()

  protected selectionBoxCache: Bounds | null = null

  protected selectionMove: { start: Point; last: Point; dx: number; dy: number } | null = null

  protected selectionScale: { corner: ScaleCorner; box: Bounds } | null = null

  protected clipboard: ClipboardPayload | null = null

  protected readonly history = new InknoteHistory()

  protected readonly onPointerDown = (event: PointerEvent): void => this.handlePointerDown(event)

  protected readonly onPointerMove = (event: PointerEvent): void => this.handlePointerMove(event)

  protected readonly onPointerUp = (event: PointerEvent): void => this.handlePointerUp(event)

  protected readonly onPointerCancel = (event: PointerEvent): void => this.handlePointerUp(event, true)

  protected readonly onWheel = (event: WheelEvent): void => this.handleWheel(event)

  protected readonly onContextMenu = (event: MouseEvent): void => event.preventDefault()

  protected readonly onWindowBlur = (): void => this.handleWindowBlur()

  protected readonly onMediaReady = (): void => {
    if (!this.destroyed) this.invalidateRasterOnly()
  }
  abstract mount(canvas: HTMLCanvasElement, host: InknoteEngineHost): void;
  abstract destroy(): void;
  abstract setPage(page: InknotePageContent, paper: InknotePaper, metrics: InknotePageMetrics): void;
  abstract setTool(tool: InknoteToolState): void;
  abstract setFont(font: string): void;
  abstract refreshPaper(): void;
  abstract invalidate(): void;
  abstract fitView(): void;
  abstract zoomAt(clientX: number, clientY: number, factor: number): void;
  abstract frameContent(): boolean;
  abstract selectionIds(): string[];
  abstract getSelectionIds(): string[];
  abstract selectionBox(): Bounds | null;
  abstract clearSelection(): void;
  abstract applyContent(content: InknotePageContent): void;
  abstract loadContent(content: InknotePageContent): void;
  abstract commitExternal(before: string, after: string, label: string): boolean;
  abstract isInteracting(): boolean;
  abstract setPlaybackLock(locked: boolean): void;
  abstract destroyRecordingReplay(): void;
  abstract isPlaybackLocked(): boolean;
  abstract getViewport(): InknoteViewport;
  abstract getScale(): number;
  abstract getMetrics(): InknotePageMetrics;
  abstract getPaper(): InknotePaper;
  abstract getTool(): InknoteToolState;
  abstract worldToScreen(x: number, y: number): Point;
  abstract screenToWorld(x: number, y: number): Point;
  abstract toContentPoint(point: Point): Point;
  abstract fromContentPoint<T extends Point>(point: T): T;
  abstract hitText(world: Point): InknoteTextBox | null;
  abstract textLayerItems(): InknoteTextLayerItem[];
  abstract renderThumbnail(page: InknotePageContent, width: number, paper?: InknotePaper, font?: string): HTMLCanvasElement | null;
  abstract renderNow(): void;
  abstract undo(): boolean;
  abstract redo(): boolean;
  abstract canUndo(): boolean;
  abstract canRedo(): boolean;
  abstract clearHistory(): void;
  abstract selectAll(): void;
  abstract selectIds(ids: readonly string[]): void;
  abstract deleteSelection(): boolean;
  abstract copySelection(): boolean;
  abstract pasteSelection(): boolean;
  abstract rotateSelection(angle?: number): boolean;
  abstract setSelectionColor(color: string): boolean;
  abstract setSelectionOcrText(text: string): boolean;
  abstract setSelectionWidth(width: number): boolean;
  abstract moveSelection(dx: number, dy: number): boolean;
  abstract scaleSelection(corner: ScaleCorner, point: Point): boolean;
  abstract handlePointerDown(event: PointerEvent): void;
  abstract handlePointerMove(event: PointerEvent): void;
  abstract handlePointerUp(event: PointerEvent, cancelled?: boolean): void;
  abstract handleWheel(event: WheelEvent): void;
  abstract evaluateTap(gesture: GestureState): void;
  abstract beginGesture(): void;
  abstract trackGestureMove(pointer: PointerRecord): void;
  abstract updateGesture(): void;
  abstract scrollHost(dy: number, dx: number): void;
  abstract handleWindowBlur(): void;
  abstract finishActiveStroke(world: Point | null, holdMs: number, cancelled: boolean, pressure: number, event?: PointerEvent): void;
  abstract appendStrokeSample(world: Point, rawPressure: number, final: boolean, tilt?: { tx?: number; ty?: number }): boolean;
  abstract previewPredictedStroke(event: PointerEvent): void;
  abstract armDwell(): void;
  abstract clearDwell(): void;
  abstract handleDwell(): void;
  abstract recognizeStroke(stroke: InknoteStroke): InknoteStroke | null;
  abstract reportShape(kind: InknoteShapeKind | null): void;
  abstract finishShape(cancelled: boolean): void;
  abstract recordErasePath(world: Point): void;
  abstract strokeContentBounds(stroke: InknoteStroke): { minX: number; minY: number; maxX: number; maxY: number } | null;
  abstract hitErase(world: Point): void;
  abstract finishErase(tool: InknoteToolState, cancelled: boolean): void;
  abstract finishLassoGesture(cancelled: boolean): void;
  abstract finishLasso(path: Point[]): void;
  abstract finishSelectionMove(): void;
  abstract finishSelectionScale(): void;
  abstract selectionHandlePoints(): Point[] | null;
  abstract hitHandle(world: Point): ScaleCorner | null;
  abstract refreshSelectionBox(): Bounds | null;
  abstract notifySelection(): void;
  abstract normalizedBox(item: { x: number; y: number; w: number; h: number; rot?: number }): Bounds;
  abstract shapeBox(stroke: InknoteStroke): Bounds | null;
  abstract beginEdit(): void;
  abstract discardEdit(): void;
  abstract commitEdit(label: string, reason: 'stroke' | 'erase' | 'pixel-erase' | 'shape' | 'move' | 'scale' | 'text', appended?: InknoteStroke): boolean;
  abstract applySnapshot(snapshot: string): void;
  abstract afterHistoryApply(): void;
  abstract maybeAutoPage(stroke: InknoteStroke): void;
  abstract clearAutoPage(): void;
  abstract cancelInteraction(): void;
  abstract renderRaster(): void;
  abstract drawStrokeOnRaster(stroke: InknoteStroke): void;
  abstract drawLiveInk(ctx: CanvasRenderingContext2D): void;
  abstract drawSelection(ctx: CanvasRenderingContext2D): void;
  abstract strokeBox(stroke: InknoteStroke): Bounds | null;
  abstract requestRender(): void;
  abstract invalidateRasterOnly(): void;
  abstract notifyViewport(): void;
  abstract resize(): void;
  abstract local(event: { clientX: number; clientY: number }): Point;
  abstract clientToLocal(clientX: number, clientY: number): Point;
  abstract layerList(): readonly InknoteLayer[];
  abstract itemVisible(item: { layer?: string; searchOnly?: boolean }): boolean;
  abstract currentLayerId(): string | undefined;
  abstract curShapeVisible(): boolean;
  abstract fingerDraw(): boolean;
  abstract pressure(event: PointerEvent): number;
  abstract pointTilt(event?: PointerEvent): { tx?: number; ty?: number };
  abstract snapWorld(point: Point, tool: InknoteStroke['tool']): Point;
  abstract toContentWidth(width: number): number;
}

