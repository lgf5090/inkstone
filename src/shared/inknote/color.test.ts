import { describe, expect, it } from 'vitest'
import { paperForegroundFor } from './color'

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => parseInt(hex.slice(offset, offset + 2), 16) / 255)
    .map((value) => value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!
}

function contrast(background: string, foreground: string): number {
  const a = luminance(background)
  const b = luminance(foreground)
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)
}

describe('paperForegroundFor', () => {
  it('chooses an AA foreground for mid-gray paper', () => {
    expect(paperForegroundFor('#999999')).toBe('#111827')
    expect(contrast('#999999', paperForegroundFor('#999999'))).toBeGreaterThanOrEqual(4.5)
  })

  it('keeps light text on dark paper and dark text on light paper', () => {
    expect(paperForegroundFor('#111827')).toBe('#f8fafc')
    expect(paperForegroundFor('#ffffff')).toBe('#111827')
    expect(contrast('#111827', paperForegroundFor('#111827'))).toBeGreaterThanOrEqual(4.5)
    expect(contrast('#ffffff', paperForegroundFor('#ffffff'))).toBeGreaterThanOrEqual(4.5)
  })
})
