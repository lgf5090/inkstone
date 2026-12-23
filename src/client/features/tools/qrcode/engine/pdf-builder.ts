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

export interface PdfJpegPage {
  jpeg: Uint8Array
  /** Raster dimensions used for the image XObject. */
  pixelWidth: number
  pixelHeight: number
  /** Page size in PDF points; defaults to pixel dimensions (1px = 1pt). */
  pageWidth?: number
  pageHeight?: number
}

/** Builds a PDF embedding one JPEG XObject per page through DCTDecode. */
export function buildPdfFromJpegPages(pages: PdfJpegPage[]): Uint8Array {
  if (pages.length === 0) throw new Error('PDF requires at least one page')
  const header = asciiBytes('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n')
  const objects: Uint8Array[] = []
  const addObject = (body: string, binary?: Uint8Array): number => {
    const id = objects.length + 1
    const prefix = asciiBytes(`${id} 0 obj\n`)
    const suffix = asciiBytes('\nendobj\n')
    objects.push(
      binary
        ? concatBytes([prefix, asciiBytes(body), binary, suffix])
        : concatBytes([prefix, asciiBytes(body), suffix]),
    )
    return id
  }

  // Object 1 catalog, object 2 pages tree; each page then owns page/image/content objects.
  addObject('<< /Type /Catalog /Pages 2 0 R >>')
  const pageIds = pages.map((_page, index) => 3 + index * 3)
  addObject(`<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`)

  for (let index = 0; index < pages.length; index++) {
    const page = pages[index]
    const pageId = 3 + index * 3
    const imageId = pageId + 1
    const contentId = pageId + 2
    const pageW = page.pageWidth ?? page.pixelWidth
    const pageH = page.pageHeight ?? page.pixelHeight
    const pageObj = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${pageW} ${pageH}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`
    objects[pageId - 1] = concatBytes([asciiBytes(`${pageId} 0 obj\n`), asciiBytes(pageObj), asciiBytes('\nendobj\n')])
    const imageHeader = `<< /Type /XObject /Subtype /Image /Width ${page.pixelWidth} /Height ${page.pixelHeight} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${page.jpeg.length} >>\nstream\n`
    objects[imageId - 1] = concatBytes([
      asciiBytes(`${imageId} 0 obj\n`),
      asciiBytes(imageHeader),
      page.jpeg,
      asciiBytes('\nendstream\nendobj\n'),
    ])
    const content = `q ${pageW} 0 0 ${pageH} 0 0 cm /Im0 Do Q`
    objects[contentId - 1] = concatBytes([
      asciiBytes(`${contentId} 0 obj\n<< /Length ${content.length} >>\nstream\n${content}\nendstream\nendobj\n`),
    ])
  }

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

export function buildPdfFromJpeg(jpeg: Uint8Array, width: number, height: number): Uint8Array {
  const pageW = Math.max(1, Math.round(width))
  const pageH = Math.max(1, Math.round(height))
  return buildPdfFromJpegPages([
    { jpeg, pixelWidth: pageW, pixelHeight: pageH, pageWidth: pageW, pageHeight: pageH },
  ])
}