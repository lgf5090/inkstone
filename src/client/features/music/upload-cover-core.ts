/**
 * Client-side cover normalization: honors EXIF orientation through `createImageBitmap`, bounds the
 * long edge to 1200 px and re-encodes so a multi-megabyte phone photo becomes a small cover.
 */
import { normalizeMusicCoverMime } from '@shared/music/constants'
import type { MusicMessageKey } from '@shared/music/i18n-keys'

export const MUSIC_COVER_MAX_EDGE = 1200
export const MUSIC_COVER_TARGET_BYTES = 600 * 1024
export const MUSIC_COVER_THUMB_EDGE = 192

export function scaledCoverDimensions(
  width: number,
  height: number,
  maxEdge = MUSIC_COVER_MAX_EDGE,
): { width: number; height: number } {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return { width: 0, height: 0 }
  }
  const scale = Math.min(1, maxEdge / Math.max(width, height))
  return {
    width: Math.max(1, Math.round(width * scale)),
    height: Math.max(1, Math.round(height * scale)),
  }
}

function canvasToBlob(canvas: OffscreenCanvas | HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  if ('convertToBlob' in canvas) return canvas.convertToBlob({ type, quality })
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality))
}

async function renderCover(
  source: ImageBitmap | HTMLImageElement,
  width: number,
  height: number,
  type: string,
  quality: number,
): Promise<Blob | null> {
  if (typeof OffscreenCanvas !== 'undefined') {
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d')
    if (!context) return null
    context.drawImage(source, 0, 0, width, height)
    return canvasToBlob(canvas, type, quality)
  }
  if (typeof document !== 'undefined') {
    const canvas = document.createElement('canvas')
    canvas.width = width
    canvas.height = height
    const context = canvas.getContext('2d')
    if (!context) return null
    context.drawImage(source, 0, 0, width, height)
    return canvasToBlob(canvas, type, quality)
  }
  return null
}

/**
 * Normalize one cover candidate. Returns the original bytes when the browser cannot decode images
 * (tests or very old engines); otherwise produces a JPEG oriented by EXIF and capped at 1200 px.
 */
export async function prepareUploadCoverCore(
  blob: Blob | null,
): Promise<{ blob: Blob | null; note: MusicMessageKey | null; thumb: Blob | null }> {
  if (!blob || blob.size === 0) return { blob: null, note: null, thumb: null }
  if (!normalizeMusicCoverMime(blob.type)) return { blob: null, note: 'music.upload.cover_invalid', thumb: null }
  const decode = typeof createImageBitmap === 'function'
    ? () => createImageBitmap(blob, { imageOrientation: 'from-image' })
    : null
  if (!decode) return { blob, note: null, thumb: null }
  let bitmap: ImageBitmap
  try {
    bitmap = await decode()
  } catch {
    return { blob: null, note: 'music.upload.cover_invalid', thumb: null }
  }
  try {
    const width = bitmap.width
    const height = bitmap.height
    if (!width || !height) return { blob: null, note: 'music.upload.cover_invalid', thumb: null }
    const target = scaledCoverDimensions(width, height)
    const thumbTarget = scaledCoverDimensions(width, height, MUSIC_COVER_THUMB_EDGE)
    const thumb = thumbTarget.width > 0 && thumbTarget.height > 0
      ? await renderCover(bitmap, thumbTarget.width, thumbTarget.height, 'image/jpeg', 0.8)
      : null
    const needsResize = target.width < width || target.height < height
    const needsReencode = needsResize || blob.size > MUSIC_COVER_TARGET_BYTES || blob.type !== 'image/jpeg'
    if (!needsReencode) return { blob, note: null, thumb }
    const encoded = await renderCover(bitmap, target.width, target.height, 'image/jpeg', 0.85)
    if (!encoded || encoded.size === 0) return { blob: null, note: 'music.upload.cover_invalid', thumb: null }
    if (encoded.size > blob.size && !needsResize && blob.size <= MUSIC_COVER_TARGET_BYTES) {
      return { blob, note: null, thumb }
    }
    return { blob: encoded, note: null, thumb }
  } finally {
    bitmap.close()
  }
}
