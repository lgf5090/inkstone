import type { IdPhotoExportFormat } from '@shared/tools/id-photo/types'

const EXPORT_MIME: Record<IdPhotoExportFormat, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
}

/** The MIME an export format asks the canvas to encode. */
export function mimeForExportFormat(format: IdPhotoExportFormat): string {
  return EXPORT_MIME[format]
}

/** The file extension a downloaded or archived export should carry. */
export function extensionForExportFormat(format: IdPhotoExportFormat): string {
  return format === 'jpeg' ? 'jpg' : format
}

/**
 * Encodes a rendered print sheet in the same format as the archived portrait.
 * The archive route refuses a print sheet whose bytes disagree with `fileType`.
 */
export function encodePrintSheet(
  canvas: HTMLCanvasElement,
  format: IdPhotoExportFormat,
  quality = 0.92,
): string {
  return canvas.toDataURL(mimeForExportFormat(format), quality)
}