// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest'
import { parseCsv, resolveCsvTemplate } from '../src/client/features/tools/qrcode/batch/batch-engine'
import { buildEpsFromRgba, buildPdfFromJpeg, withPngDpi } from '../src/client/features/tools/qrcode/engine/export-pipeline'
import { batchScanToCsv } from '../src/client/features/tools/qrcode/scanner/batch-scan'
import {
  readRecentContentType,
  readRecentExport,
  writeRecentContentType,
  writeRecentExport,
} from '../src/client/features/tools/qrcode/preferences'

describe('qrcode roadmap helpers', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('persists and validates recent content and export preferences', () => {
    expect(readRecentContentType()).toBeNull()
    expect(readRecentExport()).toBeNull()
    writeRecentContentType('wifi')
    writeRecentExport({ format: 'svg', size: 1800, transparent: true })
    expect(readRecentContentType()).toBe('wifi')
    expect(readRecentExport()).toEqual({ format: 'svg', size: 1800, transparent: true })

    window.localStorage.setItem('inkstone.qr.recentContentType', 'unknown')
    window.localStorage.setItem('inkstone.qr.recentExport', JSON.stringify({ format: 'bmp', size: 1800 }))
    expect(readRecentContentType()).toBeNull()
    expect(readRecentExport()).toBeNull()
  })
  it('parses CSV with quoted commas, quotes and newlines', () => {
    const parsed = parseCsv('name,content\n"Ada, L",https://a.test\n"quote ""x""",https://b.test\n"multi\nline",https://c.test\n')
    expect(parsed.headers).toEqual(['name', 'content'])
    expect(parsed.rows).toEqual([
      ['Ada, L', 'https://a.test'],
      ['quote "x"', 'https://b.test'],
      ['multi\nline', 'https://c.test'],
    ])
  })

  it('resolves CSV template placeholders by header and index', () => {
    const headers = ['name', 'url']
    const row = ['Ada', 'https://example.com']
    expect(resolveCsvTemplate('{{name}} <{{url}}> {{2}} {{missing}}', headers, row)).toBe(
      'Ada <https://example.com> https://example.com ',
    )
  })

  it('injects a pHYs chunk into a PNG without replacing an existing one', () => {
    const signature = [137, 80, 78, 71, 13, 10, 26, 10]
    const ihdr = new Uint8Array(25)
    new DataView(ihdr.buffer).setUint32(0, 13)
    ihdr.set([73, 72, 68, 82], 4)
    const png = new Uint8Array([...signature, ...ihdr])
    const withDpi = withPngDpi(png, 300)
    expect(withDpi.length).toBe(png.length + 21)
    expect(String.fromCharCode(...withDpi.slice(37, 41))).toBe('pHYs')
    const view = new DataView(withDpi.buffer)
    expect(view.getUint32(41)).toBe(Math.round(300 / 0.0254))
    expect(withPngDpi(withDpi, 600)).toBe(withDpi)
  })

  it('builds printable PDF and EPS documents', () => {
    const jpeg = new Uint8Array([255, 216, 255, 217])
    const pdf = new TextDecoder('latin1').decode(buildPdfFromJpeg(jpeg, 200, 200))
    expect(pdf.startsWith('%PDF-1.4')).toBe(true)
    expect(pdf).toContain('/MediaBox [0 0 200 200]')
    expect(pdf).toContain('startxref')
    expect(pdf.trimEnd().endsWith('%%EOF')).toBe(true)

    const rgba = new Uint8ClampedArray([255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255, 255, 255, 255, 255])
    const eps = buildEpsFromRgba(rgba, 2, 2)
    expect(eps).toContain('%%BoundingBox: 0 0 2 2')
    expect(eps).toContain('ff000000ff00\n0000ffffffff')
    expect(eps).toContain('colorimage')
  })

  it('exports batch scan results as escaped CSV', () => {
    const csv = batchScanToCsv([
      { filename: 'a.png', text: 'https://example.com/?a=1,2', status: 'found' },
      { filename: 'b "x".png', text: '', status: 'not_found' },
    ])
    expect(csv.startsWith('\uFEFFfilename,status,content\r\n')).toBe(true)
    expect(csv).toContain('"a.png",found,"https://example.com/?a=1,2"')
    expect(csv).toContain('"b ""x"".png",not_found,""')
  })
})