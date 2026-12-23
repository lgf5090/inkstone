import type { IdPhotoAdjustOptions, IdPhotoExportFormat, IdPhotoSpec } from '@shared/tools/id-photo/types'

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

/** Triggers a browser download from a data or object URL without leaving a detached anchor. */
export function triggerAnchorDownload(href: string, filename: string): void {
  const anchor = document.createElement('a')
  anchor.href = href
  anchor.download = filename
  anchor.style.display = 'none'
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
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

/**
 * Identifies the exact studio inputs an export measured. Compliance reads a `lastExport`
 * only when this key still matches, so changing format, target, spec or adjustments
 * can never reuse a stale byte count.
 */
export function exportFingerprint(
  spec: IdPhotoSpec,
  options: IdPhotoAdjustOptions,
  format: IdPhotoExportFormat,
  targetMaxKb?: number,
): string {
  return JSON.stringify([
    spec.id,
    spec.widthPx,
    spec.heightPx,
    format,
    targetMaxKb ?? null,
    options.bgColor,
    options.bgType,
    options.bgGradientEndColor ?? null,
    options.feathering,
    options.brightness,
    options.contrast,
    options.smoothness,
    options.whitening,
    options.sharpness,
    options.attireId ?? null,
    options.attireScale ?? 1,
    options.attireOffsetX ?? 0,
    options.attireOffsetY ?? 0,
    options.cropX ?? null,
    options.cropY ?? null,
    options.cropWidth ?? null,
    options.cropHeight ?? null,
    options.rotation ?? 0,
  ])
}