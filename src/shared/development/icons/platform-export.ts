const SHAPE_PATTERN = /<(path|rect|circle|ellipse|line|polyline|polygon)\b([^>]*?)\/?>/g
const ATTRIBUTE_PATTERN = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g
const NAMED_COLORS: Record<string, string> = {
  black: '#FF000000',
  white: '#FFFFFFFF',
  red: '#FFFF0000',
  green: '#FF008000',
  blue: '#FF0000FF',
  yellow: '#FFFFFF00',
  orange: '#FFFFA500',
  purple: '#FF800080',
  gray: '#FF808080',
  grey: '#FF808080',
  transparent: '#00000000',
}

function parseAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {}
  for (const match of raw.matchAll(ATTRIBUTE_PATTERN)) {
    const key = match[1]?.toLowerCase()
    if (key) attributes[key] = match[2] ?? ''
  }
  return attributes
}

function numberAttr(attributes: Record<string, string>, key: string, fallback = 0): number {
  const value = Number.parseFloat(attributes[key] ?? '')
  return Number.isFinite(value) ? value : fallback
}

function formatNumber(value: number): string {
  const rounded = Math.round(value * 1000) / 1000
  return Number.isInteger(rounded) ? String(rounded) : String(rounded)
}

function androidColor(value: string | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'none') return '#00000000'
  if (trimmed.toLowerCase() === 'currentcolor') return '#FF000000'
  const named = NAMED_COLORS[trimmed.toLowerCase()]
  if (named) return named
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [r, g, b] = trimmed.slice(1).split('')
    return `#FF${r}${r}${g}${g}${b}${b}`.toUpperCase()
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return `#FF${trimmed.slice(1)}`.toUpperCase()
  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) {
    const hex = trimmed.slice(1).toUpperCase()
    return `#${hex.slice(6)}${hex.slice(0, 6)}`
  }
  return null
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function pointsToPath(points: string, close: boolean): string {
  const numbers = points.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []
  if (numbers.length < 4) return ''
  const pairs: string[] = []
  for (let index = 0; index + 1 < numbers.length; index += 2) pairs.push(`${numbers[index]},${numbers[index + 1]}`)
  return `M${pairs.join(' L')}${close ? ' Z' : ''}`
}

function shapePathData(tag: string, attributes: Record<string, string>): string {
  if (tag === 'path') return attributes.d ?? ''
  if (tag === 'rect') {
    const x = numberAttr(attributes, 'x')
    const y = numberAttr(attributes, 'y')
    const width = numberAttr(attributes, 'width')
    const height = numberAttr(attributes, 'height')
    if (width <= 0 || height <= 0) return ''
    return `M${formatNumber(x)},${formatNumber(y)} H${formatNumber(x + width)} V${formatNumber(y + height)} H${formatNumber(x)} Z`
  }
  if (tag === 'circle') {
    const cx = numberAttr(attributes, 'cx')
    const cy = numberAttr(attributes, 'cy')
    const radius = numberAttr(attributes, 'r')
    if (radius <= 0) return ''
    return `M${formatNumber(cx - radius)},${formatNumber(cy)} a${formatNumber(radius)},${formatNumber(radius)} 0 1,0 ${formatNumber(radius * 2)},0 a${formatNumber(radius)},${formatNumber(radius)} 0 1,0 ${formatNumber(-radius * 2)},0 Z`
  }
  if (tag === 'ellipse') {
    const cx = numberAttr(attributes, 'cx')
    const cy = numberAttr(attributes, 'cy')
    const rx = numberAttr(attributes, 'rx')
    const ry = numberAttr(attributes, 'ry')
    if (rx <= 0 || ry <= 0) return ''
    return `M${formatNumber(cx - rx)},${formatNumber(cy)} a${formatNumber(rx)},${formatNumber(ry)} 0 1,0 ${formatNumber(rx * 2)},0 a${formatNumber(rx)},${formatNumber(ry)} 0 1,0 ${formatNumber(-rx * 2)},0 Z`
  }
  if (tag === 'line') {
    const x1 = numberAttr(attributes, 'x1')
    const y1 = numberAttr(attributes, 'y1')
    const x2 = numberAttr(attributes, 'x2')
    const y2 = numberAttr(attributes, 'y2')
    return `M${formatNumber(x1)},${formatNumber(y1)} L${formatNumber(x2)},${formatNumber(y2)}`
  }
  if (tag === 'polyline' || tag === 'polygon') return pointsToPath(attributes.points ?? '', tag === 'polygon')
  return ''
}

function rootAttributes(svg: string): Record<string, string> {
  const match = /<svg\b([^>]*)>/i.exec(svg)
  return match ? parseAttributes(match[1] ?? '') : {}
}

export function svgToAndroidVector(svg: string): string {
  const root = rootAttributes(svg)
  const viewBox = (root.viewbox ?? '').trim().split(/[\s,]+/).map((value) => Number.parseFloat(value))
  const viewportWidth = Number.isFinite(viewBox[2]) && (viewBox[2] ?? 0) > 0 ? viewBox[2]! : numberAttr(root, 'width', 24) || 24
  const viewportHeight = Number.isFinite(viewBox[3]) && (viewBox[3] ?? 0) > 0 ? viewBox[3]! : numberAttr(root, 'height', 24) || 24
  const rootFill = root.fill
  const rootStroke = root.stroke
  const rootStrokeWidth = root['stroke-width']
  const paths: string[] = []
  for (const match of svg.matchAll(SHAPE_PATTERN)) {
    const tag = match[1] ?? ''
    const attributes = parseAttributes(match[2] ?? '')
    const pathData = shapePathData(tag, attributes).trim()
    if (!pathData) continue
    const declaredFill = attributes.fill ?? rootFill
    const declaredStroke = attributes.stroke ?? rootStroke
    const fill = androidColor(declaredFill) ?? '#FF000000'
    const stroke = androidColor(declaredStroke)
    const strokeWidth = attributes['stroke-width'] ?? rootStrokeWidth
    const androidAttributes: string[] = []
    if (fill && fill !== '#00000000' && fill !== '#FF000000') androidAttributes.push(`android:fillColor="${fill}"`)
    else if (declaredFill === 'none') androidAttributes.push('android:fillColor="#00000000"')
    if (stroke && stroke !== '#00000000') {
      androidAttributes.push(`android:strokeColor="${stroke}"`)
      const width = strokeWidth ? Number.parseFloat(strokeWidth) : 1
      androidAttributes.push(`android:strokeWidth="${formatNumber(Number.isFinite(width) && width > 0 ? width : 1)}"`)
      if (attributes['stroke-linecap']) androidAttributes.push(`android:strokeLineCap="${escapeXml(attributes['stroke-linecap'])}"`)
      if (attributes['stroke-linejoin']) androidAttributes.push(`android:strokeLineJoin="${escapeXml(attributes['stroke-linejoin'])}"`)
      if (declaredFill === 'none') androidAttributes.push('android:fillColor="#00000000"')
    }
    const fillRule = attributes['fill-rule'] === 'evenodd' ? ' android:fillType="evenOdd"' : ''
    paths.push(`    <path${fillRule}${androidAttributes.length ? ` ${androidAttributes.join(' ')}` : ''} android:pathData="${escapeXml(pathData)}" />`)
  }
  if (!paths.length) throw new Error('The SVG has no vector shapes')
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="${formatNumber(viewportWidth)}dp" android:height="${formatNumber(viewportHeight)}dp" android:viewportWidth="${formatNumber(viewportWidth)}" android:viewportHeight="${formatNumber(viewportHeight)}">`,
    ...paths,
    '</vector>',
    '',
  ].join('\n')
}

export function buildIcns(images: readonly { type: string; png: Uint8Array }[]): Uint8Array {
  const entryBytes = images.reduce((sum, item) => sum + 8 + item.png.byteLength, 0)
  const output = new Uint8Array(8 + entryBytes)
  const view = new DataView(output.buffer)
  output.set([0x69, 0x63, 0x6e, 0x73], 0)
  view.setUint32(4, output.byteLength, false)
  let offset = 8
  for (const image of images) {
    for (let index = 0; index < 4; index += 1) output[offset + index] = image.type.charCodeAt(index)
    view.setUint32(offset + 4, 8 + image.png.byteLength, false)
    output.set(image.png, offset + 8)
    offset += 8 + image.png.byteLength
  }
  return output
}

async function deflateBytes(input: Uint8Array): Promise<Uint8Array> {
  const buffer = new ArrayBuffer(input.byteLength)
  new Uint8Array(buffer).set(input)
  const stream = new Blob([buffer]).stream().pipeThrough(new CompressionStream('deflate'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

export async function buildIconsPdf(pages: readonly { width: number; height: number; rgba: Uint8Array }[]): Promise<Uint8Array> {
  if (!pages.length) throw new Error('A PDF needs at least one icon')
  const encoder = new TextEncoder()
  const chunks: Uint8Array[] = []
  let total = 0
  const append = (part: string | Uint8Array): void => {
    const bytes = typeof part === 'string' ? encoder.encode(part) : part
    chunks.push(bytes)
    total += bytes.byteLength
  }
  append('%PDF-1.4\n')
  append(new Uint8Array([0x25, 0xe2, 0xe3, 0xcf, 0xd3, 0x0a]))
  const offsets = new Map<number, number>()
  const pageIds = pages.map((_, index) => 3 + index * 4)
  const kids = pageIds.map((id) => `${id} 0 R`).join(' ')
  const writeObject = (num: number, parts: (string | Uint8Array)[]): void => {
    offsets.set(num, total)
    append(`${num} 0 obj\n`)
    for (const part of parts) append(part)
    append('\nendobj\n')
  }
  writeObject(1, ['<< /Type /Catalog /Pages 2 0 R >>'])
  writeObject(2, [`<< /Type /Pages /Count ${pages.length} /Kids [${kids}] >>`])
  for (let index = 0; index < pages.length; index += 1) {
    const page = pages[index]!
    const pageId = 3 + index * 4
    const imageId = 4 + index * 4
    const maskId = 5 + index * 4
    const contentId = 6 + index * 4
    const rgb = new Uint8Array(page.width * page.height * 3)
    const alpha = new Uint8Array(page.width * page.height)
    for (let pixel = 0; pixel < page.width * page.height; pixel += 1) {
      rgb[pixel * 3] = page.rgba[pixel * 4] ?? 0
      rgb[pixel * 3 + 1] = page.rgba[pixel * 4 + 1] ?? 0
      rgb[pixel * 3 + 2] = page.rgba[pixel * 4 + 2] ?? 0
      alpha[pixel] = page.rgba[pixel * 4 + 3] ?? 255
    }
    const rgbData = await deflateBytes(rgb)
    const alphaData = await deflateBytes(alpha)
    const content = `q\n${page.width} 0 0 ${page.height} 0 0 cm\n/Im0 Do\nQ\n`
    writeObject(pageId, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${page.width} ${page.height}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`])
    writeObject(imageId, [`<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /SMask ${maskId} 0 R /Length ${rgbData.byteLength} >>\nstream\n`, rgbData, '\nendstream'])
    writeObject(maskId, [`<< /Type /XObject /Subtype /Image /Width ${page.width} /Height ${page.height} /ColorSpace /DeviceGray /BitsPerComponent 8 /Filter /FlateDecode /Length ${alphaData.byteLength} >>\nstream\n`, alphaData, '\nendstream'])
    writeObject(contentId, [`<< /Length ${content.length} >>\nstream\n${content}endstream`])
  }
  const xrefOffset = total
  const count = 2 + pages.length * 4
  append(`xref\n0 ${count + 1}\n0000000000 65535 f \n`)
  for (let num = 1; num <= count; num += 1) append(`${String(offsets.get(num) ?? 0).padStart(10, '0')} 00000 n \n`)
  append(`trailer\n<< /Size ${count + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`)
  const output = new Uint8Array(total)
  let cursor = 0
  for (const chunk of chunks) {
    output.set(chunk, cursor)
    cursor += chunk.byteLength
  }
  return output
}

export function xcodeContentsJson(files: readonly { filename: string; scale: string }[]): string {
  return JSON.stringify({
    images: files.map((file) => ({ idiom: 'universal', filename: file.filename, scale: file.scale })),
    info: { author: 'xcode', version: 1 },
  }, null, 2)
}