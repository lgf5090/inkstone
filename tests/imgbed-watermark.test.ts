// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { applyUploadWatermark, watermarkCoordinates } from '../src/client/features/imgbed/upload/watermark'

describe('imgbed web upload watermark', () => {
  it('places text inside each configured corner and the center', () => {
    expect(watermarkCoordinates(800, 600, 100, 40, 'top-left', 16)).toEqual({ x: 16, y: 56 })
    expect(watermarkCoordinates(800, 600, 100, 40, 'top-right', 16)).toEqual({ x: 684, y: 56 })
    expect(watermarkCoordinates(800, 600, 100, 40, 'bottom-left', 16)).toEqual({ x: 16, y: 584 })
    expect(watermarkCoordinates(800, 600, 100, 40, 'bottom-right', 16)).toEqual({ x: 684, y: 584 })
    expect(watermarkCoordinates(800, 600, 100, 40, 'center', 16)).toEqual({ x: 350, y: 320 })
  })

  it('leaves non-raster files untouched', async () => {
    const file = new File(['notes'], 'notes.txt', { type: 'text/plain' })
    expect(await applyUploadWatermark(file, { enabled: true, text: '© Inkstone', position: 'bottom-right', opacity: 0.65, size: 32 })).toBe(file)
  })
})
