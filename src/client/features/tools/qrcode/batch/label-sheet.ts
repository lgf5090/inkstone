import type { QrStylingOptions } from '../../../../../shared/tools/qrcode/types'
import { QrEngine } from '../engine/qr-engine'
import { canvasToBlob } from '../engine/export-pipeline'
import { buildPdfFromJpegPages } from '../engine/pdf-builder'
import type { BatchItemConfig } from './batch-engine'

/** A4 rasterized at 150 DPI; PDF page itself uses standard 595.28 x 841.89 pt. */
const A4_PX_WIDTH = 1240
const A4_PX_HEIGHT = 1754
const A4_PT_WIDTH = 595.28
const A4_PT_HEIGHT = 841.89
const LABEL_HEIGHT = 22
const CELL_PADDING = 8
export const MAX_LABEL_ITEMS = 300

export interface LabelSheetOptions {
  items: BatchItemConfig[]
  baseOptions: QrStylingOptions
  columns?: number
  rows?: number
  marginMm?: number
  onProgress?: (current: number, total: number) => void
  isCancelled?: () => boolean
}

function clampInt(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, Math.round(value)))
}

function truncateLabel(text: string, max = 20): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`
}

/**
 * Lays out QR codes in an N×M A4 grid with crop guides and a caption under each code, then wraps
 * every page as a JPEG-backed PDF page.
 */
export async function runLabelSheetPdf(options: LabelSheetOptions): Promise<Blob> {
  const { items, baseOptions, onProgress, isCancelled } = options
  if (items.length === 0) throw new Error('LABEL_EMPTY')
  if (items.length > MAX_LABEL_ITEMS) throw new Error('LABEL_TOO_MANY')

  const columns = clampInt(options.columns ?? 3, 1, 6)
  const rows = clampInt(options.rows ?? 8, 1, 12)
  const margin = Math.round((Math.max(0, Math.min(30, options.marginMm ?? 8)) / 25.4) * 150)
  const gridW = A4_PX_WIDTH - margin * 2
  const gridH = A4_PX_HEIGHT - margin * 2
  const cellW = gridW / columns
  const cellH = gridH / rows
  const qrSize = Math.max(60, Math.floor(Math.min(cellW - CELL_PADDING * 2, cellH - LABEL_HEIGHT - CELL_PADDING * 2)))
  const perPage = columns * rows
  const pages: Array<{ jpeg: Uint8Array; pixelWidth: number; pixelHeight: number; pageWidth: number; pageHeight: number }> = []

  for (let pageStart = 0; pageStart < items.length; pageStart += perPage) {
    if (isCancelled?.()) throw new Error('BATCH_CANCELLED')
    const canvas = document.createElement('canvas')
    canvas.width = A4_PX_WIDTH
    canvas.height = A4_PX_HEIGHT
    const ctx = canvas.getContext('2d')
    if (!ctx) throw new Error('2D canvas context is unavailable')
    ctx.fillStyle = '#ffffff'
    ctx.fillRect(0, 0, A4_PX_WIDTH, A4_PX_HEIGHT)

    // Crop guides between cells help cutting printed sheets by hand.
    ctx.strokeStyle = '#cbd5e1'
    ctx.lineWidth = 1
    ctx.setLineDash([6, 6])
    for (let c = 0; c <= columns; c++) {
      const x = Math.round(margin + c * cellW)
      ctx.beginPath()
      ctx.moveTo(x, margin)
      ctx.lineTo(x, A4_PX_HEIGHT - margin)
      ctx.stroke()
    }
    for (let r = 0; r <= rows; r++) {
      const y = Math.round(margin + r * cellH)
      ctx.beginPath()
      ctx.moveTo(margin, y)
      ctx.lineTo(A4_PX_WIDTH - margin, y)
      ctx.stroke()
    }
    ctx.setLineDash([])

    const pageItems = items.slice(pageStart, pageStart + perPage)
    for (let index = 0; index < pageItems.length; index++) {
      if (isCancelled?.()) throw new Error('BATCH_CANCELLED')
      const item = pageItems[index]
      const col = index % columns
      const row = Math.floor(index / columns)
      const cellX = margin + col * cellW
      const cellY = margin + row * cellH
      const engine = new QrEngine(baseOptions, item.text)
      const qrCanvas = await engine.renderCanvas(qrSize, qrSize)
      const drawX = Math.round(cellX + (cellW - qrSize) / 2)
      const drawY = Math.round(cellY + (cellH - qrSize - LABEL_HEIGHT) / 2)
      ctx.drawImage(qrCanvas, drawX, drawY)
      ctx.fillStyle = '#111827'
      ctx.font = 'bold 14px sans-serif'
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      ctx.fillText(truncateLabel(item.filename), cellX + cellW / 2, drawY + qrSize + LABEL_HEIGHT / 2)
      onProgress?.(pageStart + index + 1, items.length)
      await new Promise((resolve) => setTimeout(resolve, 0))
    }

    const jpeg = await canvasToBlob(canvas, 'image/jpeg', 0.92)
    pages.push({
      jpeg: new Uint8Array(await jpeg.arrayBuffer()),
      pixelWidth: A4_PX_WIDTH,
      pixelHeight: A4_PX_HEIGHT,
      pageWidth: A4_PT_WIDTH,
      pageHeight: A4_PT_HEIGHT,
    })
  }

  const pdfBytes = buildPdfFromJpegPages(pages)
  return new Blob([pdfBytes.buffer as ArrayBuffer], { type: 'application/pdf' })
}