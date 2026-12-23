import { describe, expect, it } from 'vitest'
import { diffPercent, diffPixels, imageDimensionsFromHeader, imageSizeAllowed } from '../src/shared/tools/compare/image'

const pixel = (red: number, green: number, blue: number, alpha = 255): number[] => [red, green, blue, alpha]

describe('diffPixels', () => {
  it('counts nothing when the pixels match', () => {
    const left = new Uint8ClampedArray([...pixel(10, 20, 30), ...pixel(40, 50, 60)])
    const result = diffPixels(left, left, 0)
    expect(result.differing).toBe(0)
    expect(result.total).toBe(2)
    expect(diffPercent(result)).toBe(0)
  })

  it('counts the one pixel that changed', () => {
    const left = new Uint8ClampedArray([...pixel(10, 20, 30), ...pixel(40, 50, 60)])
    const right = new Uint8ClampedArray([...pixel(10, 20, 30), ...pixel(40, 250, 60)])
    const result = diffPixels(left, right, 0)
    expect(result.differing).toBe(1)
    expect(diffPercent(result)).toBe(50)
  })

  it('honours the tolerance that compression noise needs', () => {
    const left = new Uint8ClampedArray(pixel(10, 20, 30))
    const right = new Uint8ClampedArray(pixel(14, 22, 31))
    expect(diffPixels(left, right, 0).differing).toBe(1)
    expect(diffPixels(left, right, 12).differing).toBe(0)
  })

  it('paints differing pixels in the mask and leaves equal ones faint', () => {
    const left = new Uint8ClampedArray([...pixel(10, 20, 30), ...pixel(40, 50, 60)])
    const right = new Uint8ClampedArray([...pixel(10, 20, 30), ...pixel(250, 50, 60)])
    const result = diffPixels(left, right, 0)
    expect([...result.mask.slice(0, 4)]).toEqual([10, 20, 30, 56])
    expect([...result.mask.slice(4, 8)]).toEqual([255, 32, 32, 255])
  })
})


describe('diffPixels edge cases (T-10)', () => {
  it('never reads past the shorter buffer when image lengths differ', () => {
    const left = new Uint8ClampedArray([...pixel(10, 20, 30), ...pixel(40, 50, 60)])
    const right = new Uint8ClampedArray(pixel(10, 20, 30))
    const result = diffPixels(left, right, 0)
    expect(result.total).toBe(1)
    expect(result.differing).toBe(0)
    expect([...result.mask].every((value) => Number.isFinite(value))).toBe(true)
    expect([...result.mask.slice(4)]).toEqual([40, 50, 60, 56])
  })

  it('handles fully transparent pixels and extreme tolerances', () => {
    const transparent = new Uint8ClampedArray(pixel(0, 0, 0, 0))
    const opaque = new Uint8ClampedArray(pixel(255, 255, 255, 255))
    expect(diffPixels(transparent, transparent, 0).differing).toBe(0)
    expect(diffPixels(transparent, opaque, 0).differing).toBe(1)
    expect(diffPixels(transparent, opaque, 255).differing).toBe(0)
    expect(diffPixels(transparent, opaque, 12).differing).toBe(1)
  })

  it('reports 0 percent for empty buffers', () => {
    const empty = new Uint8ClampedArray()
    expect(diffPercent(diffPixels(empty, empty, 0))).toBe(0)
  })
})

describe('image header dimensions and size guard (T-10)', () => {
  const png = (width: number, height: number): Uint8Array => {
    const bytes = new Uint8Array(24)
    bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0)
    new DataView(bytes.buffer).setUint32(16, width)
    new DataView(bytes.buffer).setUint32(20, height)
    return bytes
  }
  const gif = (width: number, height: number): Uint8Array => new Uint8Array([0x47, 0x49, 0x46, 0x38, 0x39, 0x61, width & 255, width >> 8, height & 255, height >> 8])
  const jpeg = (width: number, height: number): Uint8Array => new Uint8Array([
    0xff, 0xd8,
    0xff, 0xc0, 0x00, 0x0b, 0x08, height >> 8, height & 255, width >> 8, width & 255, 0x01, 0x01, 0x11, 0x00,
  ])
  const webp = (width: number, height: number): Uint8Array => {
    const bytes = new Uint8Array(30)
    bytes.set([0x52, 0x49, 0x46, 0x46, 0x1a, 0, 0, 0, 0x57, 0x45, 0x42, 0x50], 0)
    bytes.set([0x56, 0x50, 0x38, 0x58], 12)
    const w = width - 1
    const h = height - 1
    bytes.set([w & 255, (w >> 8) & 255, (w >> 16) & 255], 24)
    bytes.set([h & 255, (h >> 8) & 255, (h >> 16) & 255], 27)
    return bytes
  }
  const bmp = (width: number, height: number): Uint8Array => {
    const bytes = new Uint8Array(26)
    bytes.set([0x42, 0x4d], 0)
    new DataView(bytes.buffer).setUint32(18, width, true)
    new DataView(bytes.buffer).setUint32(22, height, true)
    return bytes
  }

  it('reads dimensions without decoding pixels or allocating a bitmap', () => {
    expect(imageDimensionsFromHeader(png(640, 480))).toEqual({ width: 640, height: 480 })
    expect(imageDimensionsFromHeader(gif(320, 200))).toEqual({ width: 320, height: 200 })
    expect(imageDimensionsFromHeader(jpeg(800, 600))).toEqual({ width: 800, height: 600 })
    expect(imageDimensionsFromHeader(webp(700, 500))).toEqual({ width: 700, height: 500 })
    expect(imageDimensionsFromHeader(bmp(123, 45))).toEqual({ width: 123, height: 45 })
    expect(imageDimensionsFromHeader(new Uint8Array([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]))).toBeNull()
  })

  it('rejects decompression bombs by edge and pixel budget', () => {
    expect(imageSizeAllowed({ width: 8192, height: 8192 }, 8192, 40_000_000)).toBe(false)
    expect(imageSizeAllowed({ width: 4000, height: 4000 }, 8192, 40_000_000)).toBe(true)
    expect(imageSizeAllowed({ width: 8193, height: 2 }, 8192, 40_000_000)).toBe(false)
    expect(imageSizeAllowed({ width: 0, height: 10 }, 8192, 40_000_000)).toBe(false)
  })
})
