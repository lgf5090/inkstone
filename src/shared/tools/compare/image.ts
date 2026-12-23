export interface ImageDimensions {
  width: number
  height: number
}

function be16(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! << 8) | bytes[offset + 1]!
}

function be32(bytes: Uint8Array, offset: number): number {
  return ((bytes[offset]! << 24) | (bytes[offset + 1]! << 16) | (bytes[offset + 2]! << 8) | bytes[offset + 3]!) >>> 0
}

function le16(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8)
}

function le24(bytes: Uint8Array, offset: number): number {
  return bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16)
}

function le32(bytes: Uint8Array, offset: number): number {
  return (bytes[offset]! | (bytes[offset + 1]! << 8) | (bytes[offset + 2]! << 16) | (bytes[offset + 3]! << 24)) >>> 0
}

function ascii(bytes: Uint8Array, offset: number, length: number): string {
  let out = ''
  for (let index = 0; index < length; index++) out += String.fromCharCode(bytes[offset + index] ?? 0)
  return out
}

function positive(width: number, height: number): ImageDimensions | null {
  return width > 0 && height > 0 ? { width, height } : null
}

function jpegDimensions(bytes: Uint8Array): ImageDimensions | null {
  let offset = 2
  while (offset + 3 < bytes.byteLength) {
    if (bytes[offset] !== 0xff) return null
    let marker = bytes[offset + 1]!
    while (marker === 0xff && offset + 2 < bytes.byteLength) {
      offset++
      marker = bytes[offset + 1]!
    }
    offset += 2
    if (marker === 0xd8 || marker === 0xd9 || (marker >= 0xd0 && marker <= 0xd7)) continue
    if (offset + 2 > bytes.byteLength) return null
    const length = be16(bytes, offset)
    if (length < 2) return null
    const isSof = marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc
    if (isSof) {
      if (offset + 7 > bytes.byteLength) return null
      return positive(be16(bytes, offset + 5), be16(bytes, offset + 3))
    }
    offset += length
  }
  return null
}

function webpDimensions(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.byteLength < 30) return null
  const chunk = ascii(bytes, 12, 4)
  if (chunk === 'VP8X') {
    return positive(le24(bytes, 24) + 1, le24(bytes, 27) + 1)
  }
  if (chunk === 'VP8 ') {
    if (bytes[23] !== 0x9d || bytes[24] !== 0x01 || bytes[25] !== 0x2a) return null
    return positive(le16(bytes, 26) & 0x3fff, le16(bytes, 28) & 0x3fff)
  }
  if (chunk === 'VP8L') {
    if (bytes[20] !== 0x2f) return null
    const bits = le32(bytes, 21)
    return positive((bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1)
  }
  return null
}

function avifDimensions(bytes: Uint8Array): ImageDimensions | null {
  const marker = [0x69, 0x73, 0x70, 0x65]
  for (let offset = 4; offset + 16 <= bytes.byteLength; offset++) {
    if (bytes[offset] !== marker[0] || bytes[offset + 1] !== marker[1] || bytes[offset + 2] !== marker[2] || bytes[offset + 3] !== marker[3]) continue
    const width = be32(bytes, offset + 8)
    const height = be32(bytes, offset + 12)
    const dims = positive(width, height)
    if (dims) return dims
  }
  return null
}

/**
 * Reads an image's intrinsic size from its header bytes alone, before any decode allocates pixels.
 *
 * A decompression bomb is a tiny, harmless upload whose decoded bitmap would exhaust memory; the
 * header says how large the bitmap is, so the size check can refuse it before decoding.
 */
export function imageDimensionsFromHeader(bytes: Uint8Array): ImageDimensions | null {
  if (bytes.byteLength < 10) return null
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    if (bytes.byteLength < 24) return null
    return positive(be32(bytes, 16), be32(bytes, 20))
  }
  if (ascii(bytes, 0, 3) === 'GIF') {
    return positive(le16(bytes, 6), le16(bytes, 8))
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return jpegDimensions(bytes)
  if (ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 4) === 'WEBP') return webpDimensions(bytes)
  if (bytes[0] === 0x42 && bytes[1] === 0x4d && bytes.byteLength >= 26) {
    const width = le32(bytes, 18) | 0
    const height = Math.abs(le32(bytes, 22) | 0)
    return positive(width, height)
  }
  if (bytes.byteLength >= 12 && ascii(bytes, 4, 4) === 'ftyp') return avifDimensions(bytes)
  return null
}

/** Whether decoded dimensions stay within the limits a browser bitmap is allowed to reach. */
export function imageSizeAllowed(dimensions: ImageDimensions, maxEdge: number, maxPixels: number): boolean {
  return dimensions.width > 0 && dimensions.height > 0 && dimensions.width <= maxEdge && dimensions.height <= maxEdge && dimensions.width * dimensions.height <= maxPixels
}

/** How two images of differing sizes line up in the shared comparison canvas. */
export type ImageAlign = 'fit' | 'center' | 'topleft'

/**
 * Pixel comparison for two images of the same size.
 *
 * The canvas is the only place that can read pixels, so the drawing lives in the client; what lives
 * here is the decision — which pixels differ, by how much, and what the highlight mask looks like —
 * so it can be tested without a browser and the screen only has to paint the result.
 */

export interface PixelDiff {
  /** The highlight layer: differing pixels in red, equal ones left as the dimmed source. */
  mask: Uint8ClampedArray
  differing: number
  total: number
}

/**
 * Compares two RGBA buffers.
 *
 * `tolerance` is a per-channel difference allowance: compression and re-encoding move a pixel by a
 * value or two, and a comparison that calls those different buries the real change under noise.
 * Alpha is compared with the same allowance, because a transparent pixel's colour is not visible.
 */
export function diffPixels(
  left: Uint8ClampedArray,
  right: Uint8ClampedArray,
  tolerance = 0,
): PixelDiff {
  const leftPixels = Math.floor(left.length / 4)
  const rightPixels = Math.floor(right.length / 4)
  const total = Math.min(leftPixels, rightPixels)
  const mask = new Uint8ClampedArray(left.length)
  let differing = 0
  // Only pixels present on both sides are judged; any tail beyond the shorter buffer is dimmed like
  // an unchanged pixel instead of reading `undefined` and producing NaN channel differences.
  for (let index = 0; index < left.length; index += 4) {
    const compare = index / 4 < total
    const red = compare ? Math.abs(left[index]! - right[index]!) : 0
    const green = compare ? Math.abs(left[index + 1]! - right[index + 1]!) : 0
    const blue = compare ? Math.abs(left[index + 2]! - right[index + 2]!) : 0
    const alpha = compare ? Math.abs(left[index + 3]! - right[index + 3]!) : 0
    const changed = red > tolerance || green > tolerance || blue > tolerance || alpha > tolerance
    if (changed) {
      differing++
      mask[index] = 255
      mask[index + 1] = 32
      mask[index + 2] = 32
      mask[index + 3] = 255
    } else {
      // The equal pixels stay as a faint grey copy of the left image, so the highlight is readable
      // against the picture rather than floating on an empty canvas.
      mask[index] = left[index] ?? 0
      mask[index + 1] = left[index + 1] ?? 0
      mask[index + 2] = left[index + 2] ?? 0
      mask[index + 3] = 56
    }
  }
  return { mask, differing, total }
}

/** How much of the picture changed, as a percentage with one decimal. */
export function diffPercent(diff: PixelDiff): number {
  if (diff.total <= 0) return 0
  return Math.round((diff.differing / diff.total) * 1000) / 10
}
