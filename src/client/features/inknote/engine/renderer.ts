/** Canvas painting for the Inknote engine, thumbnails and exports. */
import { INKNOTE_PAGE_WIDTH, INKNOTE_PAGE_HEIGHT } from '@shared/inknote/constants'
import type { InknotePageContent, InknotePaper } from '@shared/inknote/types'
import type { ContentMetrics } from '../../../lib/inknote/geometry'
import { layerIdOf, layersOf } from '@shared/inknote/layers'
import { drawPaper } from './renderer-paper'
import { drawPageBackground, drawPageImages } from './renderer-images'
import { drawStroke, drawText } from './renderer-shapes'

export { RENDER_SCALE, MAX_RASTER_PIXELS, IMAGE_CACHE_LIMIT, inknoteCanvasBudget } from './renderer-constants'
export type { InknoteCanvasBudget } from './renderer-constants'
export { drawPaper } from './renderer-paper'
export { clearImageCache, drawPageBackground, drawPageImages, preloadPageMedia } from './renderer-images'
export { drawStroke, drawShape, drawText } from './renderer-shapes'

export interface RenderPageOptions {
  font: string
  /** Called when a media asset finishes decoding; the live engine redraws its raster. */
  onMediaReady?: () => void
}

/** Full page in the reference order: paper, media, ink, text. */
export function renderPage(
  ctx: CanvasRenderingContext2D,
  page: InknotePageContent,
  paper: InknotePaper,
  metrics: ContentMetrics,
  options: RenderPageOptions,
): void {
  const width = metrics.width || INKNOTE_PAGE_WIDTH
  const height = metrics.height || INKNOTE_PAGE_HEIGHT
  drawPaper(ctx, paper, width, height)
  drawPageBackground(ctx, page, width, height, options.onMediaReady)
  const layers = layersOf(page)
  for (const layer of layers) {
    if (!layer.visible) continue
    drawPageImages(ctx, page, width, height, layer.id, options.onMediaReady)
    for (const stroke of page.strokes) {
      if (layerIdOf(stroke, layers) === layer.id) drawStroke(ctx, stroke, metrics, paper)
    }
    for (const text of page.texts) {
      if (layerIdOf(text, layers) === layer.id) drawText(ctx, text, metrics, options.font)
    }
  }
}

/**
 * Render a page into a fresh canvas at a target CSS width. Used by page thumbnails, covers and
 * exports; the caller owns the returned canvas.
 */
export function renderPageToCanvas(
  page: InknotePageContent,
  paper: InknotePaper,
  metrics: ContentMetrics,
  targetWidth: number,
  font: string,
  onMediaReady?: () => void,
): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null
  const width = metrics.width || INKNOTE_PAGE_WIDTH
  const height = metrics.height || INKNOTE_PAGE_HEIGHT
  const ratio = Number.isFinite(targetWidth) && targetWidth > 0 ? targetWidth / width : 1
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(width * ratio))
  canvas.height = Math.max(1, Math.round(height * ratio))
  const ctx = canvas.getContext('2d')
  if (!ctx) return null
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0)
  renderPage(ctx, page, paper, metrics, { font, onMediaReady })
  return canvas
}
