/** Canvas raster budgets, scale limits and shared page ratio helper. */
import { INKNOTE_PAGE_WIDTH } from '@shared/inknote/constants'
import type { ContentMetrics } from '../../../lib/inknote/geometry'

export const RENDER_SCALE = 2.5
export const MAX_RASTER_PIXELS = 16_000_000
export const IMAGE_CACHE_LIMIT = 20

export interface InknoteCanvasBudget {
  /** Pixel scale that honours the requested ratio and the raster pixel ceiling. */
  scale: number
  width: number
  height: number
}

/**
 * Clamp an off-screen raster to a pixel budget, reducing its scale rather than allocating hundreds
 * of megabytes for a very large page on a high-DPR display.
 */
export function inknoteCanvasBudget(
  width: number,
  height: number,
  ratio: number = RENDER_SCALE,
  maxPixels: number = MAX_RASTER_PIXELS,
): InknoteCanvasBudget {
  const logicalWidth = Number.isFinite(width) && width > 0 ? width : 1
  const logicalHeight = Number.isFinite(height) && height > 0 ? height : 1
  const requested = Number.isFinite(ratio) && ratio > 0 ? ratio : 1
  const ceiling = Number.isFinite(maxPixels) && maxPixels > 0 ? maxPixels : MAX_RASTER_PIXELS
  const limit = Math.sqrt(ceiling / (logicalWidth * logicalHeight))
  const scale = Math.max(0.01, Math.min(requested, limit))
  return {
    scale,
    width: Math.max(1, Math.floor(logicalWidth * scale)),
    height: Math.max(1, Math.floor(logicalHeight * scale)),
  }
}

export function displayRatio(metrics: ContentMetrics): number {
  return metrics.contentWidth > 0 && Number.isFinite(metrics.contentWidth)
    ? (metrics.width || INKNOTE_PAGE_WIDTH) / metrics.contentWidth
    : 1
}
