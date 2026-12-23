import type { QrExportFormat } from '../../../../../shared/tools/qrcode/types'
import type { QrEngine } from './qr-engine'

export interface ExportOptions {
  width?: number
  format?: QrExportFormat
  quality?: number
  filename?: string
  /** Print resolution written into the PNG pHYs chunk. Defaults to 300 DPI. */
  dpi?: number
}

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10]
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array, start: number, end: number): number {
  let crc = 0xffffffff
  for (let i = start; i < end; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

function makeChunk(type: string, data: Uint8Array): Uint8Array {
  const chunk = new Uint8Array(12 + data.length)
  const view = new DataView(chunk.buffer)
  view.setUint32(0, data.length)
  for (let i = 0; i < 4; i++) chunk[4 + i] = type.charCodeAt(i)
  chunk.set(data, 8)
  view.setUint32(8 + data.length, crc32(chunk, 4, 8 + data.length))
  return chunk
}

/** Inserts a pHYs chunk right after IHDR so print software sees the intended physical size. */
export function withPngDpi(png: Uint8Array, dpi: number): Uint8Array {
  if (png.length < 33) return png
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (png[i] !== PNG_SIGNATURE[i]) return png
  }
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength)
  const ihdrLength = view.getUint32(8)
  const insertAt = 8 + 12 + ihdrLength
  if (insertAt > png.length) return png
  for (let offset = 8; offset + 8 <= png.length; ) {
    const length = view.getUint32(offset)
    const type = String.fromCharCode(png[offset + 4], png[offset + 5], png[offset + 6], png[offset + 7])
    if (type === 'pHYs') return png
    offset += 12 + length
  }
  const ppm = Math.max(1, Math.round(dpi / 0.0254))
  const data = new Uint8Array(9)
  const dataView = new DataView(data.buffer)
  dataView.setUint32(0, ppm)
  dataView.setUint32(4, ppm)
  data[8] = 1
  const chunk = makeChunk('pHYs', data)
  const out = new Uint8Array(png.length + chunk.length)
  out.set(png.subarray(0, insertAt), 0)
  out.set(chunk, insertAt)
  out.set(png.subarray(insertAt), insertAt + chunk.length)
  return out
}

export function dataUrlToBlob(dataUrl: string): Blob {
  const commaIdx = dataUrl.indexOf(',')
  if (commaIdx === -1) {
    throw new Error('Invalid Data URL: missing comma delimiter')
  }

  const header = dataUrl.slice(0, commaIdx)
  const data = dataUrl.slice(commaIdx + 1)

  const mimeMatch = header.match(/^data:([^;,]+)/)
  const mime = mimeMatch ? mimeMatch[1] : 'image/png'

  if (header.includes(';base64')) {
    const binary = atob(data)
    const array = new Uint8Array(binary.length)
    for (let i = 0; i < binary.length; i++) {
      array[i] = binary.charCodeAt(i)
    }
    return new Blob([array], { type: mime })
  }

  const decoded = decodeURIComponent(data)
  return new Blob([decoded], { type: mime })
}

export async function canvasToBlob(
  canvas: HTMLCanvasElement,
  format: 'image/png' | 'image/jpeg' | 'image/webp',
  quality = 0.92
): Promise<Blob> {
  const q = Math.max(0, Math.min(1, quality))
  if (typeof canvas.toBlob === 'function') {
    return new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
        (blob) => {
          if (blob) {
            resolve(blob)
          } else {
            try {
              const url = canvas.toDataURL(format, q)
              resolve(dataUrlToBlob(url))
            } catch (err) {
              reject(err)
            }
          }
        },
        format,
        q
      )
    })
  }

  const url = canvas.toDataURL(format, q)
  return dataUrlToBlob(url)
}

export function ensureSolidBackground(
  sourceCanvas: HTMLCanvasElement,
  bgColor = '#ffffff'
): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = sourceCanvas.width
  canvas.height = sourceCanvas.height
  const ctx = canvas.getContext('2d')
  if (!ctx) return sourceCanvas

  const effectiveBg =
    !bgColor || bgColor === 'transparent' || bgColor.toLowerCase() === 'rgba(0, 0, 0, 0)'
      ? '#ffffff'
      : bgColor

  ctx.fillStyle = effectiveBg
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(sourceCanvas, 0, 0)
  return canvas
}

export async function exportQrToBlob(
  engine: QrEngine,
  options?: ExportOptions
): Promise<Blob> {
  const width = Math.max(50, Math.min(4000, options?.width || 1000))
  const format = options?.format || 'png'
  const quality = Math.max(0, Math.min(1, options?.quality ?? 0.92))
  const isJpeg = format === 'jpeg' || format === 'jpg'

  if (format === 'svg') {
    const svgString = await engine.renderSvg(width, width)
    return new Blob([svgString], { type: 'image/svg+xml;charset=utf-8' })
  }

  let canvas = await engine.renderCanvas(width, width)

  if (isJpeg) {
    canvas = ensureSolidBackground(canvas, engine.getOptions().backgroundOptions?.color || '#ffffff')
    return canvasToBlob(canvas, 'image/jpeg', quality)
  }

  if (format === 'webp') {
    return canvasToBlob(canvas, 'image/webp', quality)
  }

  const png = await canvasToBlob(canvas, 'image/png')
  if (typeof png.arrayBuffer !== 'function') return png
  const dpi = Math.max(72, Math.min(1200, options?.dpi ?? 300))
  const bytes = withPngDpi(new Uint8Array(await png.arrayBuffer()), dpi)
  return new Blob([bytes], { type: 'image/png' })
}

export async function exportQrToDataUrl(
  engine: QrEngine,
  options?: ExportOptions
): Promise<string> {
  const width = Math.max(50, Math.min(4000, options?.width || 1000))
  const format = options?.format || 'png'
  const quality = Math.max(0, Math.min(1, options?.quality ?? 0.92))
  const isJpeg = format === 'jpeg' || format === 'jpg'

  if (format === 'svg') {
    const svgString = await engine.renderSvg(width, width)
    return `data:image/svg+xml;utf8,${encodeURIComponent(svgString)}`
  }

  let canvas = await engine.renderCanvas(width, width)

  if (isJpeg) {
    canvas = ensureSolidBackground(canvas, engine.getOptions().backgroundOptions?.color || '#ffffff')
    return canvas.toDataURL('image/jpeg', quality)
  }

  if (format === 'webp') {
    return canvas.toDataURL('image/webp', quality)
  }

  return canvas.toDataURL('image/png')
}

/**
 * Base64 data URL variant for the cloud record endpoint, which decodes base64 payloads only.
 * SVG goes through UTF-8 bytes so non-ASCII text in decorated labels survives the trip.
 */
export async function exportQrToBase64DataUrl(
  engine: QrEngine,
  options?: ExportOptions
): Promise<string> {
  const format = options?.format || 'png'
  if (format !== 'svg') {
    return exportQrToDataUrl(engine, { ...options, format })
  }
  const width = Math.max(50, Math.min(4000, options?.width || 1000))
  const svgString = await engine.renderSvg(width, width)
  const bytes = new TextEncoder().encode(svgString)
  const chunkSize = 0x8000
  let binary = ''
  for (let i = 0; i < bytes.length; i += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunkSize))
  }
  return `data:image/svg+xml;base64,${btoa(binary)}`
}

export async function downloadQrCode(
  engine: QrEngine,
  options?: ExportOptions
): Promise<void> {
  const format = options?.format || 'png'
  const ext = (format === 'jpeg' || format === 'jpg') ? 'jpg' : format
  const filename = options?.filename || `qrcode-${Date.now()}.${ext}`

  const blob = await exportQrToBlob(engine, options)
  saveBlobAsFile(blob, filename)
}

/** Same-origin files (a stored record's own image) download through the anchor's own name. */
export function saveUrlAsFile(url: string, filename: string): void {
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
}

/**
 * Saves a blob through a temporary anchor. Revoking in the same tick as the click is what cut
 * downloads short on some browsers, so the revoke waits for the task that follows.
 */
export function saveBlobAsFile(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = objectUrl
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  document.body.removeChild(anchor)
  setTimeout(() => URL.revokeObjectURL(objectUrl), 0)
}

function asciiBytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff
  return bytes
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

/** Builds a single-page PDF embedding the rendered JPEG through DCTDecode. */
export function buildPdfFromJpeg(jpeg: Uint8Array, width: number, height: number): Uint8Array {
  const pageW = Math.max(1, Math.round(width))
  const pageH = Math.max(1, Math.round(height))
  const header = asciiBytes('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')
  const objects: Uint8Array[] = []
  const addObject = (body: string, binary?: Uint8Array): number => {
    const id = objects.length + 1
    const prefix = asciiBytes(`${id} 0 obj\n`)
    const suffix = asciiBytes('\nendobj\n')
    objects.push(binary ? concatBytes([prefix, asciiBytes(body), binary, suffix]) : concatBytes([prefix, asciiBytes(body), suffix]))
    return id
  }
  addObject('<< /Type /Catalog /Pages 2 0 R >>')
  addObject('<< /Type /Pages /Kids [3 0 R] /Count 1 >>')
  addObject(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 4 0 R >> >> /Contents 5 0 R >>`,
  )
  const imageHeader = `<< /Type /XObject /Subtype /Image /Width ${pageW} /Height ${pageH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`
  const imageTrailer = `\nendstream`
  const imagePrefix = asciiBytes(imageHeader)
  const imageSuffix = asciiBytes(imageTrailer)
  objects.push(
    concatBytes([asciiBytes(`4 0 obj\n`), imagePrefix, jpeg, imageSuffix, asciiBytes('\nendobj\n')]),
  )
  const content = `q ${pageW} 0 0 ${pageH} 0 0 cm /Im0 Do Q`
  addObject(`<< /Length ${content.length} >>\nstream\n${content}\nendstream`)

  const offsets: number[] = []
  let cursor = header.length
  for (const obj of objects) {
    offsets.push(cursor)
    cursor += obj.length
  }
  const xrefOffset = cursor
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
  for (const offset of offsets) {
    xref += `${String(offset).padStart(10, '0')} 00000 n \n`
  }
  xref += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  return concatBytes([header, ...objects, asciiBytes(xref)])
}

/** Converts RGBA pixels into a Level 2 EPS colorimage document. */
export function buildEpsFromRgba(rgba: Uint8ClampedArray, width: number, height: number): string {
  const lines: string[] = [
    '%!PS-Adobe-3.0 EPSF-3.0',
    `%%BoundingBox: 0 0 ${width} ${height}`,
    '%%EndComments',
    'gsave',
    `${width} ${height} scale`,
    `${width} ${height} 8 [${width} 0 0 -${height} 0 ${height}]`,
    `{ currentfile ${width * 3} string readhexstring pop } false 3 colorimage`,
  ]
  for (let y = 0; y < height; y++) {
    const row: string[] = []
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4
      const r = rgba[i] ?? 255
      const g = rgba[i + 1] ?? 255
      const b = rgba[i + 2] ?? 255
      row.push(r.toString(16).padStart(2, '0'), g.toString(16).padStart(2, '0'), b.toString(16).padStart(2, '0'))
    }
    lines.push(row.join(''))
  }
  lines.push('grestore', 'showpage', '%%EOF', '')
  return lines.join('\n')
}

async function renderSolidCanvas(engine: QrEngine, width: number): Promise<HTMLCanvasElement> {
  return ensureSolidBackground(
    await engine.renderCanvas(width, width),
    engine.getOptions().backgroundOptions?.color || '#ffffff',
  )
}

export async function exportQrToPdf(engine: QrEngine, width = 1000): Promise<Blob> {
  const size = Math.max(100, Math.min(4000, width))
  const canvas = await renderSolidCanvas(engine, size)
  const jpeg = await canvasToBlob(canvas, 'image/jpeg', 0.95)
  const bytes = buildPdfFromJpeg(new Uint8Array(await jpeg.arrayBuffer()), size, size)
  return new Blob([bytes], { type: 'application/pdf' })
}

export async function exportQrToEps(engine: QrEngine, width = 1000): Promise<Blob> {
  const size = Math.max(100, Math.min(2000, width))
  const canvas = await renderSolidCanvas(engine, size)
  const ctx = canvas.getContext('2d')
  if (!ctx) throw new Error('2D canvas context is unavailable')
  const image = ctx.getImageData(0, 0, size, size)
  const eps = buildEpsFromRgba(image.data, size, size)
  return new Blob([eps], { type: 'application/postscript;charset=utf-8' })
}

export async function downloadQrDocument(
  engine: QrEngine,
  kind: 'pdf' | 'eps',
  options?: { width?: number; filename?: string },
): Promise<void> {
  const width = options?.width || 1000
  const blob =
    kind === 'pdf' ? await exportQrToPdf(engine, width) : await exportQrToEps(engine, width)
  saveBlobAsFile(blob, options?.filename || `qrcode-${Date.now()}.${kind}`)
}

export async function copyQrCodeToClipboard(
  engine: QrEngine,
  options?: { width?: number }
): Promise<boolean> {
  if (typeof navigator === 'undefined' || !navigator.clipboard) {
    throw new Error('Clipboard API is not supported in this environment')
  }

  const width = Math.max(50, Math.min(4000, options?.width || 1000))
  const blob = await exportQrToBlob(engine, { width, format: 'png' })

  if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard.write === 'function') {
    try {
      await navigator.clipboard.write([
        new ClipboardItem({
          'image/png': blob,
        }),
      ])
      return true
    } catch {
      const dataUrl = await exportQrToDataUrl(engine, { width, format: 'png' })
      await navigator.clipboard.writeText(dataUrl)
      return true
    }
  }

  const dataUrl = await exportQrToDataUrl(engine, { width, format: 'png' })
  await navigator.clipboard.writeText(dataUrl)
  return true
}
