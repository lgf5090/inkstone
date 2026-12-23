import { describe, expect, it } from 'vitest'
import { buildId3v23Tag, sniffCoverMime, stripExistingId3v2, writeMp3Tags } from '../src/client/features/music/player/mp3-tags'

const AUDIO = new Uint8Array([0xff, 0xfb, 0x90, 0x64, 0x00, 0x01, 0x02])

function concat(...parts: Uint8Array[]): Uint8Array {
  const result = new Uint8Array(parts.reduce((sum, part) => sum + part.byteLength, 0))
  let offset = 0
  for (const part of parts) {
    result.set(part, offset)
    offset += part.byteLength
  }
  return result
}

function text(bytes: Uint8Array): string {
  return new TextDecoder('latin1').decode(bytes)
}

describe('MP3 ID3v2.3 tag writer', () => {
  it('writes a valid ID3v2.3 header, text frames, cover and lyrics', () => {
    const cover = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02])
    const tag = buildId3v23Tag({
      title: '晴天',
      artists: '周杰伦',
      album: '叶惠美',
      lyrics: '[00:00.00]故事的小黄花',
      cover: { mime: sniffCoverMime(cover), data: cover },
    })
    expect(text(tag.slice(0, 3))).toBe('ID3')
    expect(tag[3]).toBe(3)
    const size = ((tag[6]! & 0x7f) << 21) | ((tag[7]! & 0x7f) << 14) | ((tag[8]! & 0x7f) << 7) | (tag[9]! & 0x7f)
    expect(size).toBe(tag.byteLength - 10)
    expect(text(tag)).toContain('TIT2')
    expect(text(tag)).toContain('TPE1')
    expect(text(tag)).toContain('TALB')
    expect(text(tag)).toContain('APIC')
    expect(text(tag)).toContain('image/png')
    expect(text(tag)).toContain('USLT')
  })

  it('replaces an existing ID3v2 tag without duplicating it', () => {
    const oldTag = buildId3v23Tag({ title: 'Old', artists: '', album: '' })
    const existing = concat(oldTag, AUDIO)
    expect(Array.from(stripExistingId3v2(existing))).toEqual(Array.from(AUDIO))

    const written = writeMp3Tags(existing, { title: 'New', artists: 'Artist', album: 'Album' })
    expect(text(written.slice(written.byteLength - AUDIO.byteLength))).not.toContain('Old')
    expect(Array.from(written.slice(written.byteLength - AUDIO.byteLength))).toEqual(Array.from(AUDIO))
    expect(written.byteLength).toBeGreaterThan(AUDIO.byteLength)
  })

  it('sniffs PNG and defaults other covers to JPEG', () => {
    expect(sniffCoverMime(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe('image/png')
    expect(sniffCoverMime(new Uint8Array([0xff, 0xd8, 0xff]))).toBe('image/jpeg')
  })
})