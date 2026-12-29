/**
 * Local-only playlist screenshot OCR for the import pipeline.
 *
 * Reuses the already-vendored tesseract.js worker/WASM assets under `/vendor/tesseract/`, same as
 * the PDF OCR wrapper, but loads the Chinese model dynamically on first use and falls back to the
 * bundled English model with an explicit notice when chi_sim is unavailable. The screenshot stays in
 * the browser: only words with bounding boxes are extracted, clustered into lines by their y
 * centers, cleaned, and handed to the shared preview/matching flow.
 */
import { createWorker } from 'tesseract.js'
import { logger } from './logger'

export const PLAYLIST_OCR_VENDOR_BASE = '/vendor/tesseract/'
export const PLAYLIST_OCR_MAX_FILE_BYTES = 12 * 1024 * 1024
export const PLAYLIST_OCR_MAX_EDGE = 2400

export type PlaylistOcrErrorReason = 'invalid_image' | 'too_large' | 'ocr_unavailable' | 'empty' | 'decode_failed'

export class PlaylistOcrError extends Error {
  constructor(readonly reason: PlaylistOcrErrorReason, detail: string = reason) {
    super(detail)
    this.name = 'PlaylistOcrError'
  }
}

export interface PlaylistOcrWord {
  text: string
  x0: number
  y0: number
  x1: number
  y1: number
  confidence?: number
}

export interface PlaylistOcrResult {
  text: string
  language: 'chi_sim+eng' | 'eng'
  fallback: boolean
}

interface OcrWorkerLike {
  recognize: (
    image: HTMLCanvasElement,
    options?: Record<string, unknown>,
    output?: Record<string, unknown>,
  ) => Promise<{ data: { blocks?: unknown; text?: string } }>
}

interface OcrWorkerState {
  worker: OcrWorkerLike
  language: PlaylistOcrResult['language']
  fallback: boolean
}

let workerPromise: Promise<OcrWorkerState> | null = null
let activeProgress: ((ratio: number) => void) | null = null

function workerOptions(): Record<string, unknown> {
  return {
    workerPath: `${PLAYLIST_OCR_VENDOR_BASE}worker.min.js`,
    corePath: `${PLAYLIST_OCR_VENDOR_BASE}tesseract-core-relaxedsimd-lstm.wasm.js`,
    langPath: PLAYLIST_OCR_VENDOR_BASE,
    gzip: true,
    logger: (message: { progress?: number }) => {
      if (typeof message.progress === 'number') activeProgress?.(Math.min(1, Math.max(0, message.progress)))
    },
    errorHandler: (error: unknown) => {
      logger.warn('music/playlist-ocr', '[inkstone] Playlist OCR worker error:', error)
    },
  }
}

async function initWorker(): Promise<OcrWorkerState> {
  try {
    const worker = await createWorker('chi_sim+eng', 1, workerOptions()) as unknown as OcrWorkerLike
    return { worker, language: 'chi_sim+eng', fallback: false }
  } catch (error) {
    logger.warn('music/playlist-ocr', '[inkstone] chi_sim+eng OCR model unavailable; falling back to eng:', error)
  }
  try {
    const worker = await createWorker('eng', 1, workerOptions()) as unknown as OcrWorkerLike
    return { worker, language: 'eng', fallback: true }
  } catch (error) {
    logger.warn('music/playlist-ocr', '[inkstone] Local OCR worker unavailable:', error)
    throw new PlaylistOcrError('ocr_unavailable', error instanceof Error ? error.message : String(error))
  }
}

function getWorker(): Promise<OcrWorkerState> {
  if (!workerPromise) {
    workerPromise = initWorker().catch((error: unknown) => {
      workerPromise = null
      throw error
    })
  }
  return workerPromise
}

interface RawWordLike {
  text?: unknown
  confidence?: unknown
  bbox?: { x0?: unknown; y0?: unknown; x1?: unknown; y1?: unknown }
}

function extractWords(data: { blocks?: unknown }): PlaylistOcrWord[] {
  const words: PlaylistOcrWord[] = []
  const blocks = Array.isArray(data.blocks) ? data.blocks : []
  for (const block of blocks) {
    const paragraphs = Array.isArray((block as { paragraphs?: unknown }).paragraphs)
      ? (block as { paragraphs: unknown[] }).paragraphs
      : []
    for (const paragraph of paragraphs) {
      const lines = Array.isArray((paragraph as { lines?: unknown }).lines)
        ? (paragraph as { lines: unknown[] }).lines
        : []
      for (const line of lines) {
        const lineWords = Array.isArray((line as { words?: unknown }).words)
          ? (line as { words: unknown[] }).words
          : []
        for (const raw of lineWords as RawWordLike[]) {
          const text = typeof raw.text === 'string' ? raw.text.trim() : ''
          const bbox = raw.bbox
          if (!text || !bbox) continue
          const x0 = Number(bbox.x0)
          const y0 = Number(bbox.y0)
          const x1 = Number(bbox.x1)
          const y1 = Number(bbox.y1)
          if (![x0, y0, x1, y1].every(Number.isFinite)) continue
          words.push({
            text,
            x0,
            y0,
            x1,
            y1,
            ...(typeof raw.confidence === 'number' ? { confidence: raw.confidence } : {}),
          })
        }
      }
    }
  }
  return words
}

function cleanOcrLine(raw: string): string {
  let line = raw.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
  if (!line) return ''
  line = line.replace(/^[|\u2022\u00b7\u25cf\u25cb\u25a0\u25a1\u25c6\u25c7*~\-_=]+(?=\s|$)/, '').trim()
  line = line.replace(/^\d{1,2}:\d{2}(?:\s+|$)/, '').replace(/(?:\s*[\u00b7|]\s*)?\d{1,2}:\d{2}\s*$/, '').trim()
  if (!line) return ''
  if (/^(?:vip|sq|mv|\u9ad8\u6e05|\u65e0\u635f|\u64ad\u653e|\u8bc4\u8bba|\u5206\u4eab|\u4e0b\u8f7d|\u6536\u85cf|\d+(?:\.\d+)?\u4e07?)$/i.test(line)) return ''
  return line
}

/**
 * Cluster OCR words into visual lines by y-center, then sort each row left to right.
 *
 * Tesseract often splits a screenshot row into many boxes or merges adjacent rows; grouping by
 * vertical center with a height-relative tolerance keeps titles and artists on their own lines.
 */
export function clusterOcrLines(words: readonly PlaylistOcrWord[]): string[] {
  const cleaned = words
    .map((word) => ({ ...word, text: word.text.trim() }))
    .filter((word) => word.text !== '' && Number.isFinite(word.x0) && Number.isFinite(word.y0))
  if (cleaned.length === 0) return []

  interface Row {
    words: PlaylistOcrWord[]
    centerY: number
    height: number
  }
  const rows: Row[] = []
  for (const word of [...cleaned].sort((left, right) => ((left.y0 + left.y1) / 2) - ((right.y0 + right.y1) / 2))) {
    const centerY = (word.y0 + word.y1) / 2
    const height = Math.max(1, Math.abs(word.y1 - word.y0))
    let row = rows.find((candidate) => {
      const tolerance = Math.max(6, Math.min(height, candidate.height) * 0.6)
      return Math.abs(centerY - candidate.centerY) <= tolerance
    })
    if (!row) {
      row = { words: [], centerY, height }
      rows.push(row)
    }
    row.words.push(word)
    row.centerY = row.words.reduce((sum, item) => sum + (item.y0 + item.y1) / 2, 0) / row.words.length
    row.height = row.words.reduce((sum, item) => sum + Math.max(1, Math.abs(item.y1 - item.y0)), 0) / row.words.length
  }

  const lines: string[] = []
  for (const row of rows.sort((left, right) => left.centerY - right.centerY)) {
    const text = row.words
      .sort((left, right) => left.x0 - right.x0)
      .map((word) => word.text)
      .join(' ')
    const cleaned = cleanOcrLine(text)
    if (cleaned) lines.push(cleaned)
  }
  return lines
}

function textLinesToCleanText(raw: string): string {
  return raw.split(/\r?\n/).map(cleanOcrLine).filter(Boolean).join('\n')
}

function validateFile(file: File): void {
  if (!file.type.toLowerCase().startsWith('image/')) throw new PlaylistOcrError('invalid_image')
  if (file.size > PLAYLIST_OCR_MAX_FILE_BYTES) throw new PlaylistOcrError('too_large')
  if (file.size === 0) throw new PlaylistOcrError('invalid_image')
}

async function loadImageElement(file: File): Promise<{ image: HTMLImageElement; revoke: () => void }> {
  const url = URL.createObjectURL(file)
  try {
    const image = new Image()
    image.src = url
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new PlaylistOcrError('decode_failed'))
    })
    return { image, revoke: () => URL.revokeObjectURL(url) }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}

async function prepareCanvas(file: File): Promise<HTMLCanvasElement> {
  let source: CanvasImageSource
  let width = 0
  let height = 0
  let closeBitmap: (() => void) | null = null
  let revokeObjectUrl: (() => void) | null = null
  try {
    if (typeof createImageBitmap === 'function') {
      const bitmap = await createImageBitmap(file)
      source = bitmap
      width = bitmap.width
      height = bitmap.height
      closeBitmap = () => bitmap.close()
    } else {
      const loaded = await loadImageElement(file)
      source = loaded.image
      revokeObjectUrl = loaded.revoke
      width = loaded.image.naturalWidth || loaded.image.width
      height = loaded.image.naturalHeight || loaded.image.height
    }
  } catch (error) {
    if (error instanceof PlaylistOcrError) throw error
    throw new PlaylistOcrError('decode_failed', error instanceof Error ? error.message : String(error))
  }
  try {
    if (width <= 0 || height <= 0) throw new PlaylistOcrError('decode_failed')
    const scale = Math.min(1, PLAYLIST_OCR_MAX_EDGE / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const context = canvas.getContext('2d')
    if (!context) throw new PlaylistOcrError('decode_failed')
    context.drawImage(source, 0, 0, canvas.width, canvas.height)
    return canvas
  } finally {
    closeBitmap?.()
    revokeObjectUrl?.()
  }
}

export async function recognizePlaylistScreenshot(
  file: File,
  onProgress?: (ratio: number) => void,
): Promise<PlaylistOcrResult> {
  validateFile(file)
  activeProgress = onProgress ?? null
  onProgress?.(0)
  const canvas = await prepareCanvas(file)
  try {
    const state = await getWorker()
    const result = await state.worker.recognize(canvas, {}, { blocks: true, text: true })
    const words = extractWords(result.data)
    let lines = clusterOcrLines(words)
    if (lines.length === 0 && typeof result.data.text === 'string') {
      lines = textLinesToCleanText(result.data.text).split('\n').filter(Boolean)
    }
    if (lines.length === 0) throw new PlaylistOcrError('empty')
    onProgress?.(1)
    return {
      text: lines.join('\n'),
      language: state.language,
      fallback: state.fallback,
    }
  } finally {
    activeProgress = null
    canvas.width = 0
    canvas.height = 0
  }
}
