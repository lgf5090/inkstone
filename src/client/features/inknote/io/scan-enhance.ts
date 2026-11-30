export interface ScanPoint {
  x: number
  y: number
}

const DETECT_STRIDE = 3
const WARP_STEPS = 20
const MAX_SCAN_SIDE = 1600

function cross(origin: ScanPoint, first: ScanPoint, second: ScanPoint): number {
  return (first.x - origin.x) * (second.y - origin.y) - (first.y - origin.y) * (second.x - origin.x)
}

function hull(points: ScanPoint[]): ScanPoint[] {
  const sorted = points.toSorted((a, b) => a.x - b.x || a.y - b.y)
  const lower: ScanPoint[] = []
  for (const point of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, point) <= 0) lower.pop()
    lower.push(point)
  }
  const upper: ScanPoint[] = []
  for (const point of sorted.toReversed()) {
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, point) <= 0) upper.pop()
    upper.push(point)
  }
  lower.pop()
  upper.pop()
  return [...lower, ...upper]
}

function triangleArea(first: ScanPoint, second: ScanPoint, third: ScanPoint): number {
  return Math.abs(cross(first, second, third))
}

function simplifyQuad(points: ScanPoint[]): ScanPoint[] | null {
  const quad = [...points]
  while (quad.length > 4) {
    let removeAt = 0
    let smallest = Number.POSITIVE_INFINITY
    for (let index = 0; index < quad.length; index += 1) {
      const area = triangleArea(quad[(index - 1 + quad.length) % quad.length]!, quad[index]!, quad[(index + 1) % quad.length]!)
      if (area < smallest) {
        smallest = area
        removeAt = index
      }
    }
    quad.splice(removeAt, 1)
  }
  return quad.length === 4 ? quad : null
}

export function detectScanQuad(gray: Float32Array, width: number, height: number): [ScanPoint, ScanPoint, ScanPoint, ScanPoint] | null {
  if (width < 32 || height < 32 || gray.length !== width * height) return null
  const candidates: ScanPoint[] = []
  for (let y = 2; y < height - 2; y += DETECT_STRIDE) {
    for (let x = 2; x < width - 2; x += DETECT_STRIDE) {
      const index = y * width + x
      const value = gray[index]!
      const gx = Math.abs(gray[index - 1]! - gray[index + 1]!)
      const gy = Math.abs(gray[index - width]! - gray[index + width]!)
      if (value < 225 && gx + gy > 55) candidates.push({ x, y })
    }
  }
  if (candidates.length < 40) return null
  const outline = hull(candidates)
  const quad = simplifyQuad(outline)
  if (!quad) return null
  const center = quad.reduce((sum, point) => ({ x: sum.x + point.x / quad.length, y: sum.y + point.y / quad.length }), { x: 0, y: 0 })
  const ordered = quad.toSorted((a, b) => Math.atan2(a.y - center.y, a.x - center.x) - Math.atan2(b.y - center.y, b.x - center.x))
  let area = 0
  let minEdge = Number.POSITIVE_INFINITY
  for (let index = 0; index < 4; index += 1) {
    const first = ordered[index]!
    const second = ordered[(index + 1) % 4]!
    area += first.x * second.y - second.x * first.y
    minEdge = Math.min(minEdge, Math.hypot(second.x - first.x, second.y - first.y))
  }
  if (Math.abs(area) / 2 < width * height * 0.2 || minEdge < Math.min(width, height) * 0.15) return null
  return ordered as [ScanPoint, ScanPoint, ScanPoint, ScanPoint]
}

function normalizeGray(data: Uint8ClampedArray): Float32Array {
  const histogram = new Uint32Array(256)
  const gray = new Float32Array(data.length / 4)
  for (let index = 0; index < data.length; index += 4) {
    const value = Math.round(data[index]! * 0.299 + data[index + 1]! * 0.587 + data[index + 2]! * 0.114)
    gray[index / 4] = value
    histogram[value] = (histogram[value] ?? 0) + 1
  }
  const total = gray.length
  const cutoff = Math.max(1, Math.floor(total * 0.01))
  let low = 0
  let high = 255
  let count = 0
  for (let value = 0; value < 256; value += 1) {
    count += histogram[value] ?? 0
    if (count >= cutoff) { low = value; break }
  }
  count = 0
  for (let value = 255; value >= 0; value -= 1) {
    count += histogram[value] ?? 0
    if (count >= cutoff) { high = value; break }
  }
  const range = Math.max(1, high - low)
  for (let index = 0; index < data.length; index += 4) {
    const value = Math.max(0, Math.min(255, Math.round((gray[index / 4]! - low) * 255 / range)))
    data[index] = value
    data[index + 1] = value
    data[index + 2] = value
    gray[index / 4] = value
  }
  return gray
}

function mapQuad(quad: readonly ScanPoint[], u: number, v: number): ScanPoint {
  const top = { x: quad[0]!.x + (quad[1]!.x - quad[0]!.x) * u, y: quad[0]!.y + (quad[1]!.y - quad[0]!.y) * u }
  const bottom = { x: quad[3]!.x + (quad[2]!.x - quad[3]!.x) * u, y: quad[3]!.y + (quad[2]!.y - quad[3]!.y) * u }
  return { x: top.x + (bottom.x - top.x) * v, y: top.y + (bottom.y - top.y) * v }
}

function drawTriangle(
  context: CanvasRenderingContext2D,
  source: HTMLCanvasElement,
  s0: ScanPoint,
  s1: ScanPoint,
  s2: ScanPoint,
  d0: ScanPoint,
  d1: ScanPoint,
  d2: ScanPoint,
): void {
  const determinant = s0.x * (s1.y - s2.y) + s1.x * (s2.y - s0.y) + s2.x * (s0.y - s1.y)
  if (Math.abs(determinant) < 0.0001) return
  const a = (d0.x * (s1.y - s2.y) + d1.x * (s2.y - s0.y) + d2.x * (s0.y - s1.y)) / determinant
  const c = (d0.x * (s2.x - s1.x) + d1.x * (s0.x - s2.x) + d2.x * (s1.x - s0.x)) / determinant
  const e = (d0.x * (s1.x * s2.y - s2.x * s1.y) + d1.x * (s2.x * s0.y - s0.x * s2.y) + d2.x * (s0.x * s1.y - s1.x * s0.y)) / determinant
  const b = (d0.y * (s1.y - s2.y) + d1.y * (s2.y - s0.y) + d2.y * (s0.y - s1.y)) / determinant
  const d = (d0.y * (s2.x - s1.x) + d1.y * (s0.x - s2.x) + d2.y * (s1.x - s0.x)) / determinant
  const f = (d0.y * (s1.x * s2.y - s2.x * s1.y) + d1.y * (s2.x * s0.y - s0.x * s2.y) + d2.y * (s0.x * s1.y - s1.x * s0.y)) / determinant
  context.save()
  context.beginPath()
  context.moveTo(d0.x, d0.y)
  context.lineTo(d1.x, d1.y)
  context.lineTo(d2.x, d2.y)
  context.closePath()
  context.clip()
  context.transform(a, b, c, d, e, f)
  context.drawImage(source, 0, 0)
  context.restore()
}

function warp(source: HTMLCanvasElement, quad: readonly ScanPoint[]): HTMLCanvasElement {
  const top = Math.hypot(quad[1]!.x - quad[0]!.x, quad[1]!.y - quad[0]!.y)
  const bottom = Math.hypot(quad[2]!.x - quad[3]!.x, quad[2]!.y - quad[3]!.y)
  const left = Math.hypot(quad[3]!.x - quad[0]!.x, quad[3]!.y - quad[0]!.y)
  const right = Math.hypot(quad[2]!.x - quad[1]!.x, quad[2]!.y - quad[1]!.y)
  const scale = Math.min(1, MAX_SCAN_SIDE / Math.max(top, bottom, left, right))
  const width = Math.max(1, Math.round((top + bottom) / 2 * scale))
  const height = Math.max(1, Math.round((left + right) / 2 * scale))
  const output = document.createElement('canvas')
  output.width = width
  output.height = height
  const context = output.getContext('2d')
  if (!context) throw new Error('Canvas unavailable')
  context.fillStyle = '#ffffff'
  context.fillRect(0, 0, width, height)
  for (let row = 0; row < WARP_STEPS; row += 1) {
    for (let column = 0; column < WARP_STEPS; column += 1) {
      const u0 = column / WARP_STEPS
      const u1 = (column + 1) / WARP_STEPS
      const v0 = row / WARP_STEPS
      const v1 = (row + 1) / WARP_STEPS
      const s0 = mapQuad(quad, u0, v0)
      const s1 = mapQuad(quad, u1, v0)
      const s2 = mapQuad(quad, u1, v1)
      const s3 = mapQuad(quad, u0, v1)
      const d0 = { x: u0 * width, y: v0 * height }
      const d1 = { x: u1 * width, y: v0 * height }
      const d2 = { x: u1 * width, y: v1 * height }
      const d3 = { x: u0 * width, y: v1 * height }
      drawTriangle(context, source, s0, s1, s2, d0, d1, d2)
      drawTriangle(context, source, s0, s2, s3, d0, d2, d3)
    }
  }
  return output
}

export async function enhanceScanImage(file: File, maxSide = 1400): Promise<{ blob: Blob; width: number; height: number }> {
  const bitmap = await createImageBitmap(file)
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(bitmap.width * scale))
    canvas.height = Math.max(1, Math.round(bitmap.height * scale))
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('Canvas unavailable')
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    const image = context.getImageData(0, 0, canvas.width, canvas.height)
    const gray = normalizeGray(image.data)
    context.putImageData(image, 0, 0)
    const quad = detectScanQuad(gray, canvas.width, canvas.height)
    const output = quad ? warp(canvas, quad) : canvas
    const blob = await new Promise<Blob | null>((resolve) => output.toBlob(resolve, 'image/jpeg', 0.9))
    if (!blob) throw new Error('Image encoding failed')
    return { blob, width: output.width, height: output.height }
  } finally {
    bitmap.close()
  }
}
