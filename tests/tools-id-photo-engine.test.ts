import { describe, expect, it } from 'vitest'
import { BUILTIN_ID_PHOTO_SPECS, findSpecById } from '../src/shared/tools/id-photo/specs'
import { ID_PHOTO_BG_PRESETS, PRINT_SHEET_PRESETS } from '../src/shared/tools/id-photo/presets'
import { calculateOptimalCrop } from '../src/client/features/tools/id-photo/engine/face-align'
import { parseHexColor } from '../src/client/features/tools/id-photo/engine/background-matting'
import { calculatePrintLayout } from '../src/client/features/tools/id-photo/engine/print-layout-engine'
import { checkIdPhotoCompliance, effectiveUpscale } from '../src/client/features/tools/id-photo/engine/compliance-engine'
import { dataUrlByteLength } from '../src/client/features/tools/id-photo/engine/id-photo-engine'

describe('ID Photo Built-in Specifications & Presets', () => {
  it('contains comprehensive specifications with valid flag emojis and aspect ratios', () => {
    expect(BUILTIN_ID_PHOTO_SPECS.length).toBeGreaterThan(15)

    for (const spec of BUILTIN_ID_PHOTO_SPECS) {
      expect(spec.id).toBeTruthy()
      expect(spec.name).toBeTruthy()
      expect(spec.widthMm).toBeGreaterThan(0)
      expect(spec.heightMm).toBeGreaterThan(0)
      expect(spec.widthPx).toBeGreaterThan(0)
      expect(spec.heightPx).toBeGreaterThan(0)
      expect(spec.dpi).toBe(300)
      expect(spec.recommendedBgColors.length).toBeGreaterThan(0)

      // National standards should have flag emojis
      if (spec.category === 'cn_standard' || spec.category === 'intl_passport') {
        expect(spec.flagEmoji).toBeTruthy()
        expect(typeof spec.flagEmoji).toBe('string')
      }

      if (!spec.pixelAuthoritative) {
        expect(Math.abs(spec.widthPx - (spec.widthMm / 25.4) * spec.dpi)).toBeLessThanOrEqual(1)
        expect(Math.abs(spec.heightPx - (spec.heightMm / 25.4) * spec.dpi)).toBeLessThanOrEqual(1)
      }
    }
  })

  it('correctly retrieves specs by id', () => {
    const oneInch = findSpecById('cn_one_inch')
    expect(oneInch).toBeDefined()
    expect(oneInch?.widthMm).toBe(25)
    expect(oneInch?.heightMm).toBe(35)
    expect(oneInch?.flagEmoji).toBe('🇨🇳')

    const usPassport = findSpecById('intl_us_passport')
    expect(usPassport).toBeDefined()
    expect(usPassport?.widthMm).toBe(51)
    expect(usPassport?.heightMm).toBe(51)
    expect(usPassport?.flagEmoji).toBe('🇺🇸')
  })

  it('provides predefined background presets and print sheet presets', () => {
    expect(ID_PHOTO_BG_PRESETS.length).toBeGreaterThanOrEqual(8)
    const whitePreset = ID_PHOTO_BG_PRESETS.find((p) => p.id === 'pure_white')
    expect(whitePreset?.color).toBe('#ffffff')

    expect(PRINT_SHEET_PRESETS.length).toBe(3)
    const sheet6Inch = PRINT_SHEET_PRESETS.find((p) => p.id === '6inch')
    expect(sheet6Inch?.widthMm).toBe(102)
    expect(sheet6Inch?.heightMm).toBe(152)
  })
})

describe('Face Alignment & Intelligent Cropping', () => {
  it('computes center crop when no face box is supplied', () => {
    const crop = calculateOptimalCrop(1000, 1000, 295, 413)
    expect(crop.targetWidth).toBe(295)
    expect(crop.targetHeight).toBe(413)
    expect(crop.cropWidth).toBeLessThanOrEqual(1000)
    expect(crop.cropHeight).toBe(1000)
    expect(crop.cropX).toBeGreaterThan(0)
    expect(crop.cropY).toBe(0)
  })

  it('aligns to face bounding box respecting head ratio constraints', () => {
    const faceBox = { x: 300, y: 200, width: 200, height: 260 }
    const crop = calculateOptimalCrop(1200, 1600, 295, 413, faceBox, 0.72)

    expect(crop.cropX).toBeGreaterThanOrEqual(0)
    expect(crop.cropY).toBeGreaterThanOrEqual(0)
    expect(crop.cropX + crop.cropWidth).toBeLessThanOrEqual(1200)
    expect(crop.cropY + crop.cropHeight).toBeLessThanOrEqual(1600)
  })
})

describe('Color & Hex Utilities', () => {
  it('parses 3-character and 6-character hex colors accurately', () => {
    expect(parseHexColor('#fff')).toEqual({ r: 255, g: 255, b: 255 })
    expect(parseHexColor('#000')).toEqual({ r: 0, g: 0, b: 0 })
    expect(parseHexColor('#438EDB')).toEqual({ r: 0x43, g: 0x8e, b: 0xdb })
    expect(parseHexColor('invalid')).toEqual({ r: 255, g: 255, b: 255 })
  })
})

describe('Print Layout Engine', () => {
  it('calculates optimal grid layout for 1-inch photos on 6-inch paper', () => {
    const layout = calculatePrintLayout(25, 35, {
      paperSize: '6inch',
      orientation: 'portrait',
      gapMm: 2,
      marginMm: 5,
      showCropMarks: true,
      dpi: 300,
    })

    expect(layout.cols).toBeGreaterThanOrEqual(3)
    expect(layout.rows).toBeGreaterThanOrEqual(3)
    expect(layout.totalCount).toBeGreaterThanOrEqual(8)
    expect(layout.startX).toBeGreaterThan(0)
    expect(layout.startY).toBeGreaterThan(0)
  })

  it('calculates print layout for 2-inch photos on 5-inch paper', () => {
    const layout = calculatePrintLayout(35, 49, {
      paperSize: '5inch',
      orientation: 'landscape',
      gapMm: 3,
      marginMm: 4,
      showCropMarks: true,
      dpi: 300,
    })

    expect(layout.totalCount).toBeGreaterThanOrEqual(2)
  })
})

describe('ID Photo Compliance Analyzer', () => {
  const spec = BUILTIN_ID_PHOTO_SPECS.find((s) => s.id === 'cn_one_inch')!

  it('scores 100 for perfectly compliant photo', () => {
    const report = checkIdPhotoCompliance({
      spec,
      actualWidthPx: 295,
      actualHeightPx: 413,
      fileSizeBytes: 80 * 1024,
      sourceWidthPx: 1000,
      sourceHeightPx: 1400,
      faceBox: { x: 47, y: 80, width: 200, height: 235 },
      bgColorHex: '#ffffff',
    })

    expect(report.passed).toBe(true)
    expect(report.score).toBe(100)
    expect(report.checks.every((c) => c.passed)).toBe(true)
  })

  it('reports unmeasured checks instead of inventing them', () => {
    const report = checkIdPhotoCompliance({
      spec,
      actualWidthPx: 295,
      actualHeightPx: 413,
      bgColorHex: '#ffffff',
    })

    const unknown = report.checks.filter((c) => c.level === 'unknown')
    expect(unknown.map((c) => c.id).sort()).toEqual(['face_centering', 'face_ratio', 'file_size', 'source_scale'])
    unknown.forEach((c) => expect(c.passed).toBe(false))
    // Unmeasured checks never add up to a perfect score or a pass verdict.
    expect(report.score).toBeNull()
    expect(report.passed).toBe(false)
    expect(report.verdict).toBe('incomplete')
  })

  it('warns when the source has to be upscaled to reach the spec', () => {
    const report = checkIdPhotoCompliance({
      spec,
      actualWidthPx: 295,
      actualHeightPx: 413,
      fileSizeBytes: 80 * 1024,
      sourceWidthPx: 100,
      sourceHeightPx: 140,
      faceBox: { x: 47, y: 80, width: 200, height: 235 },
      bgColorHex: '#ffffff',
    })

    const scale = report.checks.find((c) => c.id === 'source_scale')
    expect(scale?.level).toBe('warning')
    expect(Number(String(scale?.currentValue).replace('×', ''))).toBeGreaterThan(2.9)
    expect(report.score).toBeLessThan(100)
    expect(report.verdict).toBe('pass')
  })

  it('passes the upscale check once the source is large enough', () => {
    const report = checkIdPhotoCompliance({
      spec,
      actualWidthPx: 295,
      actualHeightPx: 413,
      sourceWidthPx: 600,
      sourceHeightPx: 840,
      bgColorHex: '#ffffff',
    })
    expect(report.checks.find((c) => c.id === 'source_scale')?.level).toBe('pass')
  })

  it('detects dimension mismatches and deducts score', () => {
    const report = checkIdPhotoCompliance({
      spec,
      actualWidthPx: 400,
      actualHeightPx: 400, // 1:1 instead of 5:7
      fileSizeBytes: 80 * 1024,
      sourceWidthPx: 1000,
      sourceHeightPx: 1000,
      faceBox: { x: 100, y: 60, width: 200, height: 240 },
      bgColorHex: '#ffffff',
    })

    expect(report.passed).toBe(false)
    expect(report.verdict).toBe('fail')
    expect(report.score).toBeLessThan(80)
    const dimCheck = report.checks.find((c) => c.id === 'dimensions')
    expect(dimCheck?.passed).toBe(false)
  })

  it('rejects a same-aspect photo that is smaller than the official pixel size', () => {
    const report = checkIdPhotoCompliance({
      spec,
      hasImage: true,
      actualWidthPx: 236,
      actualHeightPx: 330,
      fileSizeBytes: 80 * 1024,
      sourceWidthPx: 1000,
      sourceHeightPx: 1400,
      faceBox: { x: 47, y: 80, width: 200, height: 235 },
      bgColorHex: '#ffffff',
    })
    expect(report.checks.find((c) => c.id === 'dimensions')?.level).toBe('fail')
    expect(report.verdict).toBe('fail')
  })

  it('returns an incomplete empty audit when there is no photo', () => {
    const report = checkIdPhotoCompliance({ spec, hasImage: false })
    expect(report.verdict).toBe('incomplete')
    expect(report.passed).toBe(false)
    expect(report.score).toBeNull()
    expect(report.checks.every((c) => c.level === 'unknown')).toBe(true)
  })

  it('accounts for a manual crop when measuring upscale', () => {
    const scale = effectiveUpscale(1000, 1400, 295, 413, {
      cropX: 0,
      cropY: 0,
      cropWidth: 295,
      cropHeight: 413,
    })
    expect(scale).toBeCloseTo(1, 3)
  })

  it('warns when a gradient background is selected', () => {
    const report = checkIdPhotoCompliance({
      spec,
      actualWidthPx: 295,
      actualHeightPx: 413,
      fileSizeBytes: 80 * 1024,
      sourceWidthPx: 1000,
      sourceHeightPx: 1400,
      faceBox: { x: 47, y: 80, width: 200, height: 235 },
      bgGradient: true,
    })
    expect(report.checks.find((c) => c.id === 'bg_color')?.level).toBe('warning')
    expect(report.score).toBeLessThan(100)
  })

  it('warns when file size exceeds official standard limit', () => {
    const examSpec = BUILTIN_ID_PHOTO_SPECS.find((s) => s.id === 'exam_postgraduate')!
    const report = checkIdPhotoCompliance({
      spec: examSpec,
      actualWidthPx: 480,
      actualHeightPx: 640,
      fileSizeBytes: 250 * 1024, // 250KB exceeds 100KB limit
    })

    const sizeCheck = report.checks.find((c) => c.id === 'file_size')
    expect(sizeCheck?.passed).toBe(false)
    expect(sizeCheck?.level).toBe('fail')
  })

  it('leaves face checks unknown and does not invent a score when no face is detected', () => {
    const report = checkIdPhotoCompliance({
      spec,
      hasImage: true,
      actualWidthPx: 295,
      actualHeightPx: 413,
      fileSizeBytes: 80 * 1024,
      sourceWidthPx: 1000,
      sourceHeightPx: 1400,
      bgColorHex: '#ffffff',
    })
    const unknown = report.checks.filter((check) => check.level === 'unknown').map((check) => check.id).sort()
    expect(unknown).toEqual(['face_centering', 'face_ratio'])
    expect(report.score).toBeNull()
    expect(report.verdict).toBe('incomplete')
  })

  it('uses the manual crop and rotation when judging effective upscale', () => {
    const cropped = checkIdPhotoCompliance({
      spec,
      hasImage: true,
      actualWidthPx: 295,
      actualHeightPx: 413,
      fileSizeBytes: 80 * 1024,
      sourceWidthPx: 1000,
      sourceHeightPx: 1400,
      manualCrop: { cropX: 0, cropY: 0, cropWidth: 147, cropHeight: 206 },
      bgColorHex: '#ffffff',
    })
    const cropScale = cropped.checks.find((check) => check.id === 'source_scale')
    expect(cropScale?.level).toBe('warning')
    expect(Number(String(cropScale?.currentValue).replace('×', ''))).toBeGreaterThan(1.9)

    const rotated = checkIdPhotoCompliance({
      spec,
      hasImage: true,
      actualWidthPx: 295,
      actualHeightPx: 413,
      fileSizeBytes: 80 * 1024,
      sourceWidthPx: 300,
      sourceHeightPx: 600,
      rotation: 90,
      bgColorHex: '#ffffff',
    })
    const rotatedScale = rotated.checks.find((check) => check.id === 'source_scale')
    expect(rotatedScale?.level).toBe('warning')
    expect(Number(String(rotatedScale?.currentValue).replace('×', ''))).toBeGreaterThan(1.2)
  })

  it('marks face checks as estimated when the box came from the estimator', () => {
    const report = checkIdPhotoCompliance({
      spec,
      hasImage: true,
      actualWidthPx: 295,
      actualHeightPx: 413,
      fileSizeBytes: 80 * 1024,
      sourceWidthPx: 1000,
      sourceHeightPx: 1400,
      faceBox: { x: 47, y: 80, width: 200, height: 235 },
      faceBoxEstimated: true,
      bgColorHex: '#ffffff',
    })
    expect(report.checks.find((check) => check.id === 'face_ratio')?.estimated).toBe(true)
    expect(report.checks.find((check) => check.id === 'face_centering')?.estimated).toBe(true)
  })
})

describe('Export format encoding', () => {
  it('encodes the print sheet with the same MIME as the archived format', async () => {
    const { encodePrintSheet, extensionForExportFormat, mimeForExportFormat } = await import(
      '../src/client/features/tools/id-photo/engine/export-format'
    )
    expect(mimeForExportFormat('jpg')).toBe('image/jpeg')
    expect(mimeForExportFormat('jpeg')).toBe('image/jpeg')
    expect(mimeForExportFormat('png')).toBe('image/png')
    expect(mimeForExportFormat('webp')).toBe('image/webp')
    expect(extensionForExportFormat('jpeg')).toBe('jpg')
    const calls: string[] = []
    const canvas = { toDataURL: (mime: string) => (calls.push(mime), `data:${mime};base64,AA==`) } as unknown as HTMLCanvasElement
    expect(encodePrintSheet(canvas, 'png')).toMatch(/^data:image\/png;base64,/)
    expect(encodePrintSheet(canvas, 'webp')).toMatch(/^data:image\/webp;base64,/)
    expect(calls).toEqual(['image/png', 'image/webp'])
  })
})

describe('Blob encoding size target', () => {
  const canvasWithSize = (sizeOf: (quality: number) => number): HTMLCanvasElement =>
    ({
      toBlob: (callback: (blob: Blob | null) => void, _mime?: string, quality?: number) => {
        const size = sizeOf(quality ?? 0.92)
        callback({ size } as Blob)
      },
    }) as unknown as HTMLCanvasElement

  it('keeps a fitting lower-quality candidate when the search later overshoots', async () => {
    const { IdPhotoEngine } = await import('../src/client/features/tools/id-photo/engine/id-photo-engine')
    const spec = BUILTIN_ID_PHOTO_SPECS.find((s) => s.id === 'cn_one_inch')!
    const engine = new IdPhotoEngine(spec, { specId: spec.id } as never)
    // 0.95 -> 200KB, 0.625 -> 90KB (fits 100KB), lower probes stay under 100KB.
    const canvas = canvasWithSize((q) => (q > 0.7 ? 200 * 1024 : 90 * 1024))
    const blob = await engine.encodeBlob(canvas, 'jpg', 100)
    expect(blob.size).toBeLessThanOrEqual(100 * 1024)
  })

  it('returns the smallest overshoot when no quality fits', async () => {
    const { IdPhotoEngine } = await import('../src/client/features/tools/id-photo/engine/id-photo-engine')
    const spec = BUILTIN_ID_PHOTO_SPECS.find((s) => s.id === 'cn_one_inch')!
    const engine = new IdPhotoEngine(spec, { specId: spec.id } as never)
    const canvas = canvasWithSize((q) => Math.round((150 + q * 100) * 1024))
    const blob = await engine.encodeBlob(canvas, 'jpg', 10)
    expect(blob.size).toBeGreaterThan(10 * 1024)
    expect(blob.size).toBeLessThan(200 * 1024)
  })
})

describe('Export size measurement', () => {
  it('counts the bytes a data url carries', () => {
    expect(dataUrlByteLength(`data:image/jpeg;base64,${btoa('a'.repeat(300))}`)).toBe(300)
    expect(dataUrlByteLength(`data:image/jpeg;base64,${btoa('ab')}`)).toBe(2)
  })

  it('reports how much the crop has to be enlarged to reach the spec', () => {
    expect(effectiveUpscale(295, 413, 295, 413)).toBeCloseTo(1, 5)
    expect(effectiveUpscale(100, 140, 295, 413)).toBeGreaterThan(2.9)
    expect(effectiveUpscale(600, 840, 295, 413)).toBeLessThan(1)
  })
})
