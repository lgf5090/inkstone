/** Image decoding cache, page backgrounds and image item painting for Inknote canvases. */
import { layerIdOf, layersOf } from '@shared/inknote/layers'
import type { InknotePageBackground, InknotePageContent } from '@shared/inknote/types'
import { resolveInknoteAssetUrl } from '../offline-assets'
import { IMAGE_CACHE_LIMIT } from './renderer-constants'

interface ImageCacheEntry {
  image: HTMLImageElement
  status: 'loading' | 'loaded' | 'error'
  listeners: Set<(image: HTMLImageElement | null) => void>
  release?: () => void
}

const imageCache = new Map<string, ImageCacheEntry>()

function touchImage(url: string, entry: ImageCacheEntry): void {
  imageCache.delete(url)
  imageCache.set(url, entry)
}

function settleImage(entry: ImageCacheEntry, status: 'loaded' | 'error'): void {
  entry.release?.()
  entry.release = undefined
  entry.status = status
  const value = status === 'loaded' ? entry.image : null
  for (const listener of entry.listeners) listener(value)
  entry.listeners.clear()
}

function evictImage(): void {
  if (imageCache.size < IMAGE_CACHE_LIMIT) return
  for (const [url, entry] of imageCache) {
    if (entry.status !== 'loading') {
      entry.release?.()
      imageCache.delete(url)
      return
    }
  }
  const oldest = imageCache.keys().next().value
  if (oldest !== undefined) {
    imageCache.get(oldest)?.release?.()
    imageCache.delete(oldest)
  }
}

/**
 * Return a loaded image, or start loading it and register a one-shot listener.
 *
 * Assets are same-origin `/api/inknote/assets/:id` URLs; the browser HTTP cache still applies, this
 * map only avoids a second decode and keeps the LRU bounded.
 */
function requestImage(url: string, listener?: (image: HTMLImageElement | null) => void): ImageCacheEntry | null {
  if (!url || typeof Image === 'undefined') return null
  const existing = imageCache.get(url)
  if (existing) {
    touchImage(url, existing)
    if (listener) {
      if (existing.status === 'loading') existing.listeners.add(listener)
      else listener(existing.status === 'loaded' ? existing.image : null)
    }
    return existing
  }

  evictImage()
  const image = new Image()
  const entry: ImageCacheEntry = { image, status: 'loading', listeners: new Set() }
  if (listener) entry.listeners.add(listener)
  image.onload = () => settleImage(entry, 'loaded')
  image.onerror = () => settleImage(entry, 'error')
  void resolveInknoteAssetUrl(url).then((resolved) => {
    entry.release = resolved.release
    image.src = resolved.url
  }).catch(() => {
    image.src = url
  })
  imageCache.set(url, entry)
  return entry
}

/** Test/export hook: drop decoded images and listeners without touching the DOM. */
export function clearImageCache(): void {
  for (const entry of imageCache.values()) {
    entry.listeners.clear()
    entry.release?.()
  }
  imageCache.clear()
}

/** Draw the page background; it sits under every layer. */
export function drawPageBackground(
  ctx: CanvasRenderingContext2D,
  page: InknotePageContent,
  width: number,
  height: number,
  onReady?: () => void,
): void {
  if (page.bg) drawBackground(ctx, page.bg, width, height, onReady)
}

/** Draw the images of one layer, in page order. */
export function drawPageImages(
  ctx: CanvasRenderingContext2D,
  page: InknotePageContent,
  width: number,
  height: number,
  layerId: string,
  onReady?: () => void,
): void {
  const layers = layersOf(page)
  for (const item of page.images) {
    if (layerIdOf(item, layers) !== layerId) continue
    const entry = requestImage(item.url, onReady)
    if (entry?.status === 'loaded') drawImageItem(ctx, item, entry.image, width, height)
    else if (entry?.status === 'error') drawMissingImage(ctx, item, width, height)
  }
}

function drawBackground(
  ctx: CanvasRenderingContext2D,
  background: InknotePageBackground,
  width: number,
  height: number,
  onReady?: () => void,
): void {
  const entry = requestImage(background.url, onReady)
  if (entry?.status !== 'loaded') return
  const alpha = Number.isFinite(background.alpha) ? Math.min(1, Math.max(0.1, background.alpha)) : 1
  ctx.save()
  ctx.globalAlpha = alpha
  ctx.drawImage(entry.image, 0, 0, width, height)
  ctx.restore()
}

function drawImageItem(
  ctx: CanvasRenderingContext2D,
  item: InknotePageContent['images'][number],
  image: HTMLImageElement,
  width: number,
  height: number,
): void {
  const boxWidth = item.w * width
  const boxHeight = item.h * height
  const naturalWidth = image.naturalWidth || image.width || 1
  const naturalHeight = image.naturalHeight || image.height || 1
  const contain = Math.min(boxWidth / naturalWidth, boxHeight / naturalHeight) || 1
  const drawWidth = naturalWidth * contain
  const drawHeight = naturalHeight * contain
  const drawX = item.x * width + (boxWidth - drawWidth) / 2
  const drawY = item.y * height + (boxHeight - drawHeight) / 2

  ctx.save()
  if (item.rot) {
    ctx.translate(drawX + drawWidth / 2, drawY + drawHeight / 2)
    ctx.rotate((item.rot * Math.PI) / 180)
    ctx.drawImage(image, -drawWidth / 2, -drawHeight / 2, drawWidth, drawHeight)
  } else {
    ctx.drawImage(image, drawX, drawY, drawWidth, drawHeight)
  }
  ctx.restore()
}

function drawMissingImage(
  ctx: CanvasRenderingContext2D,
  item: { x: number; y: number; w: number; h: number },
  width: number,
  height: number,
): void {
  ctx.save()
  ctx.fillStyle = 'rgba(120,130,150,.10)'
  ctx.strokeStyle = 'rgba(120,130,150,.55)'
  ctx.lineWidth = 1.5
  ctx.setLineDash([6, 5])
  ctx.fillRect(item.x * width, item.y * height, item.w * width, item.h * height)
  ctx.strokeRect(item.x * width, item.y * height, item.w * width, item.h * height)
  ctx.restore()
}

function loadImage(url: string, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false
    let target: ImageCacheEntry | null = null
    const listener = (image: HTMLImageElement | null): void => finish(Boolean(image))
    const finish = (ok: boolean): void => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      target?.listeners.delete(listener)
      resolve(ok)
    }
    const timer = globalThis.setTimeout(() => finish(false), timeoutMs)
    target = requestImage(url, listener)
    if (!target) finish(false)
    else if (target.status !== 'loading') finish(target.status === 'loaded')
  })
}

/**
 * Wait for a page's background and images before exporting or snapshotting. Missing or timed-out
 * assets are reported so the caller can warn; they never block the export indefinitely.
 */
export async function preloadPageMedia(
  page: InknotePageContent,
  timeoutMs: number = 3_000,
): Promise<{ missing: string[] }> {
  const urls: string[] = []
  if (page.bg?.url) urls.push(page.bg.url)
  for (const image of page.images) if (image.url) urls.push(image.url)
  const unique = [...new Set(urls)]
  const results = await Promise.all(unique.map((url) => loadImage(url, timeoutMs)))
  return { missing: unique.filter((_url, index) => !results[index]) }
}
