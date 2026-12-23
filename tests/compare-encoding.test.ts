import { describe, expect, it } from 'vitest'
import { decodeBytes, detectEncoding, encodingSample, looksBinary } from '../src/shared/tools/compare/encoding'

describe('detectEncoding', () => {
  it('reads a UTF-8 byte-order mark', () => {
    const bytes = new Uint8Array([0xef, 0xbb, 0xbf, 0x61])
    expect(detectEncoding(bytes)).toMatchObject({ encoding: 'utf-8', evidence: 'bom', confident: true })
  })

  it('reads a UTF-16 little-endian mark', () => {
    const bytes = new Uint8Array([0xff, 0xfe, 0x61, 0x00])
    expect(detectEncoding(bytes).encoding).toBe('utf-16le')
  })

  it('recognises UTF-16 by its null-byte pattern when there is no mark', () => {
    const text = 'abcdefgh'
    const bytes = new Uint8Array(text.length * 2)
    for (let index = 0; index < text.length; index++) {
      bytes[index * 2] = text.charCodeAt(index)
      bytes[index * 2 + 1] = 0
    }
    expect(detectEncoding(bytes)).toMatchObject({ encoding: 'utf-16le', evidence: 'utf16' })
  })

  it('falls back to GBK for bytes a strict UTF-8 decoder rejects', () => {
    const bytes = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4, 0x0a, 0xd6, 0xd0, 0xce, 0xc4])
    expect(detectEncoding(bytes)).toMatchObject({ encoding: 'gbk', evidence: 'gbk' })
    expect(decodeBytes(bytes, 'gbk')).toContain('中文')
  })

  it('answers null rather than a guess when nothing decodes', () => {
    const bytes = new Uint8Array([0xff, 0xff, 0xff, 0xff])
    expect(detectEncoding(bytes).encoding).toBe(null)
  })

  it('keeps plain ASCII as UTF-8', () => {
    expect(detectEncoding(new TextEncoder().encode('hello\nworld')).encoding).toBe('utf-8')
  })
})

describe('looksBinary', () => {
  it('calls a file full of nulls binary, but recognises UTF-16 text by its pattern', () => {
    expect(looksBinary(new Uint8Array([0, 1, 2, 3]))).toBe(true)
    expect(looksBinary(new Uint8Array([0x61, 0, 0x62, 0]))).toBe(false)
    expect(looksBinary(new Uint8Array([0xff, 0xfe, 0x61, 0]))).toBe(false)
  })

  it('keeps tabs, newlines and carriage returns as text', () => {
    expect(looksBinary(new TextEncoder().encode('a\tb\r\nc'))).toBe(false)
  })
})


describe('UTF-16 and sample boundaries (T-01, T-02)', () => {
  it('detects both UTF-16 byte orders with and without a BOM', () => {
    const beBom = new Uint8Array([0xfe, 0xff, 0x00, 0x61, 0x00, 0x62])
    expect(detectEncoding(beBom)).toMatchObject({ encoding: 'utf-16be', evidence: 'bom', confident: true })
    const leBom = new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0x62, 0x00])
    expect(detectEncoding(leBom)).toMatchObject({ encoding: 'utf-16le', evidence: 'bom', confident: true })
    const lePlain = new Uint8Array([0x61, 0x00, 0x62, 0x00, 0x63, 0x00, 0x64, 0x00])
    expect(detectEncoding(lePlain)).toMatchObject({ encoding: 'utf-16le', evidence: 'utf16', confident: false })
    const bePlain = new Uint8Array([0x00, 0x61, 0x00, 0x62, 0x00, 0x63, 0x00, 0x64])
    expect(detectEncoding(bePlain)).toMatchObject({ encoding: 'utf-16be', evidence: 'utf16', confident: false })
    expect(decodeBytes(leBom, 'utf-16le')).toBe('ab')
  })

  it('pulls the 64 KB sample back to a UTF-8 character boundary', () => {
    const build = (asciiCount: number): Uint8Array => {
      const prefix = new TextEncoder().encode('a'.repeat(asciiCount))
      const char = new TextEncoder().encode('中')
      const bytes = new Uint8Array(prefix.length + char.length)
      bytes.set(prefix, 0)
      bytes.set(char, prefix.length)
      return bytes
    }
    // 65535 ASCII bytes leave one byte short: the first byte of the next character would be cut off.
    const sampleA = encodingSample(build(65_535))
    expect(sampleA.byteLength).toBe(65_535)
    expect(new TextDecoder('utf-8', { fatal: true }).decode(sampleA)).toBe('a'.repeat(65_535))
    expect(detectEncoding(build(65_535))).toMatchObject({ encoding: 'utf-8', evidence: 'utf8', confident: true })

    // 65534 ASCII bytes: two continuation bytes sit before the limit and must also be dropped.
    const sampleB = encodingSample(build(65_534))
    expect(sampleB.byteLength).toBe(65_534)
    expect(detectEncoding(build(65_534)).encoding).toBe('utf-8')

    // 65533 ASCII bytes: the whole three-byte character fits, so nothing is discarded.
    expect(encodingSample(build(65_533)).byteLength).toBe(65_536)

    expect(encodingSample(new Uint8Array([1, 2, 3]))).toEqual(new Uint8Array([1, 2, 3]))
  })

  it('marks non-BOM detections as unconfirmed', () => {
    const gbk = new Uint8Array([0xd6, 0xd0, 0xce, 0xc4])
    expect(detectEncoding(gbk)).toMatchObject({ encoding: 'gbk', confident: false })
    expect(detectEncoding(new TextEncoder().encode('plain'))).toMatchObject({ encoding: 'utf-8', confident: true })
  })
})
