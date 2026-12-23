import { zip } from 'fflate'
import type {
  QrExportFormat,
  QrStylingOptions,
  QrToolkitMarkerInnerShape,
  QrToolkitMarkerShape,
  QrToolkitPixelStyle,
} from '../../../../../shared/tools/qrcode/types'
import { QrEngine } from '../engine/qr-engine'
import { exportQrToBlob } from '../engine/export-pipeline'

export interface BatchItemConfig {
  text: string
  filename: string
}

/** A guard rail, not a quota: this many canvases is already minutes of main-thread work. */
export const MAX_BATCH_ITEMS = 500
/** Batch cards are scanned from a sheet or screen, so a larger canvas only burns memory. */
export const MAX_BATCH_SIZE = 800
/** Upper bound on the accumulated ZIP payload held in memory during a run. */
export const MAX_BATCH_TOTAL_BYTES = 64 * 1024 * 1024
/** Longest sanitized file-name part; leaves room for the index suffix and extension. */
export const MAX_BATCH_FILENAME_PART = 32

export interface BatchGenerateOptions {
  items: BatchItemConfig[]
  size?: number
  format?: QrExportFormat
  randomizeStyle?: boolean
  baseOptions: QrStylingOptions
  onProgress?: (current: number, total: number) => void
  /** Checked before each item, so a runaway batch can be stopped mid-run. */
  isCancelled?: () => boolean
}

const RANDOM_PIXELS: QrToolkitPixelStyle[] = [
  'square',
  'rounded',
  'dot',
  'squircle',
  'row',
  'column',
]

const RANDOM_MARKERS: QrToolkitMarkerShape[] = [
  'square',
  'circle',
  'plus',
  'box',
  'octagon',
  'random',
]

const RANDOM_INNER_MARKERS: QrToolkitMarkerInnerShape[] = [
  'square',
  'circle',
  'plus',
  'diamond',
  'eye',
]

/**
 * File names end up inside a ZIP that the reader extracts later, so path separators, control
 * characters and reserved characters are replaced before the name is ever stored.
 */
export function sanitizeFilenamePart(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+/, '')
    .slice(0, MAX_BATCH_FILENAME_PART)
    .replace(/[.\s]+$/, '')
  return cleaned || 'qr'
}

export function batchFileExtension(format: QrExportFormat): string {
  if (format === 'jpg' || format === 'jpeg') return 'jpg'
  if (format === 'svg') return 'svg'
  if (format === 'webp') return 'webp'
  return 'png'
}

const RANDOM_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'

export function generateRandomString(length: number): string {
  const target = Math.max(0, Math.floor(length))
  if (target === 0) return ''
  // Rejection sampling keeps every character equally likely instead of folding 256 into 62.
  const limit = Math.floor(256 / RANDOM_ALPHABET.length) * RANDOM_ALPHABET.length
  const chars: string[] = []
  const buffer = new Uint8Array(Math.max(16, target * 2))
  while (chars.length < target) {
    crypto.getRandomValues(buffer)
    for (let i = 0; i < buffer.length && chars.length < target; i++) {
      if (buffer[i] < limit) {
        chars.push(RANDOM_ALPHABET.charAt(buffer[i] % RANDOM_ALPHABET.length))
      }
    }
  }
  return chars.join('')
}

/** Sanitizes a batch filename part and adds a suffix when the archive already has that name. */
export function reserveBatchEntryName(rawBase: string, ext: string, used: Set<string>): string {
  const base = sanitizeFilenamePart(rawBase)
  let candidate = `${base}.${ext}`
  let suffix = 2
  while (used.has(candidate)) {
    candidate = `${base}-${suffix}.${ext}`
    suffix += 1
  }
  used.add(candidate)
  return candidate
}

export async function runBatchGeneration(options: BatchGenerateOptions): Promise<Blob> {
  const {
    items,
    format = 'png',
    randomizeStyle = false,
    baseOptions,
    onProgress,
    isCancelled,
  } = options
  if (items.length > MAX_BATCH_ITEMS) {
    throw new Error(`batch limit exceeded: ${MAX_BATCH_ITEMS}`)
  }
  const size = Math.min(MAX_BATCH_SIZE, Math.max(100, options.size ?? 600))
  const zipFiles: Record<string, Uint8Array> = {}
  const usedNames = new Set<string>()
  let totalBytes = 0

  for (let i = 0; i < items.length; i++) {
    if (isCancelled?.()) throw new Error('BATCH_CANCELLED')
    const item = items[i]
    let itemOptions = { ...baseOptions }

    if (randomizeStyle) {
      const randPixel = RANDOM_PIXELS[Math.floor(Math.random() * RANDOM_PIXELS.length)]
      const randMarker = RANDOM_MARKERS[Math.floor(Math.random() * RANDOM_MARKERS.length)]
      const randInner = RANDOM_INNER_MARKERS[Math.floor(Math.random() * RANDOM_INNER_MARKERS.length)]

      itemOptions = {
        ...itemOptions,
        toolkitOptions: {
          ...itemOptions.toolkitOptions,
          enabled: true,
          pixelStyle: randPixel,
          markerShape: randMarker,
          markerInnerShape: randInner,
          marginNoise: Math.random() > 0.5,
          marginNoiseRate: Math.random() * 0.4 + 0.1,
          effect: Math.random() > 0.6 ? 'crystalize' : 'none',
          effectCrystalizeRadius: Math.floor(Math.random() * 8) + 4,
          seed: Math.floor(Math.random() * 100000),
        },
      }
    }

    const engine = new QrEngine(itemOptions, item.text)
    const blob = await exportQrToBlob(engine, { width: size, format })
    const bytes = new Uint8Array(await blob.arrayBuffer())
    totalBytes += bytes.length
    if (totalBytes > MAX_BATCH_TOTAL_BYTES) {
      throw new Error('BATCH_TOO_LARGE')
    }

    const entryName = reserveBatchEntryName(
      item.filename,
      batchFileExtension(format),
      usedNames,
    )
    zipFiles[entryName] = bytes

    onProgress?.(i + 1, items.length)
    // Rendering, encoding and zipping share the main thread; without a yield the page is frozen for
    // the whole batch and the progress line never repaints.
    await new Promise((resolve) => setTimeout(resolve, 0))
  }

  const zipped = await new Promise<Uint8Array>((resolve, reject) => {
    zip(zipFiles, (err, data) => (err ? reject(err) : resolve(data)))
  })
  const buffer: ArrayBuffer =
    zipped.buffer instanceof ArrayBuffer ? zipped.buffer : zipped.slice().buffer
  return new Blob([buffer], { type: 'application/zip' })
}