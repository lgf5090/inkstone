import { describe, expect, it } from 'vitest'
import { detectScanQuad } from './scan-enhance'

function line(gray: Float32Array, width: number, ax: number, ay: number, bx: number, by: number): void {
  const steps = Math.ceil(Math.hypot(bx - ax, by - ay))
  for (let step = 0; step <= steps; step += 1) {
    const x = Math.round(ax + (bx - ax) * step / steps)
    const y = Math.round(ay + (by - ay) * step / steps)
    for (let offset = -1; offset <= 1; offset += 1) {
      const index = (y + offset) * width + x
      if (index >= 0 && index < gray.length) gray[index] = 20
    }
  }
}

describe('scan quad detection', () => {
  it('finds a four-sided document in a synthetic perspective image', () => {
    const width = 200
    const height = 200
    const gray = new Float32Array(width * height).fill(255)
    const corners = [[30, 20], [170, 40], [160, 180], [20, 160]] as const
    for (let index = 0; index < corners.length; index += 1) {
      const first = corners[index]!
      const second = corners[(index + 1) % corners.length]!
      line(gray, width, first[0], first[1], second[0], second[1])
    }
    const quad = detectScanQuad(gray, width, height)
    expect(quad).not.toBeNull()
    expect(quad).toHaveLength(4)
    const xs = quad!.map((point) => point.x)
    const ys = quad!.map((point) => point.y)
    expect(Math.min(...xs)).toBeLessThan(45)
    expect(Math.max(...xs)).toBeGreaterThan(155)
    expect(Math.min(...ys)).toBeLessThan(35)
    expect(Math.max(...ys)).toBeGreaterThan(165)
  })

  it('does not invent a document in a blank image', () => {
    expect(detectScanQuad(new Float32Array(100 * 100).fill(255), 100, 100)).toBeNull()
  })
})
