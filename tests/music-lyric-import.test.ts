import { describe, expect, it } from 'vitest'
import { decodeLyricBytes, MUSIC_LYRIC_IMPORT_MAX_BYTES } from '../src/client/features/music/lyrics/lyric-import'

describe('music lyric import decoding', () => {
  it('decodes UTF-8 lyric text', () => {
    const bytes = new TextEncoder().encode('[00:00.00]晴天 - 周杰伦')
    expect(decodeLyricBytes(bytes)).toBe('[00:00.00]晴天 - 周杰伦')
  })

  it('falls back to GB18030 for non-UTF-8 lyrics', () => {
    const gbk = new Uint8Array([0x5b, 0x30, 0x30, 0x3a, 0x30, 0x30, 0x5d, 0xb8, 0xe8])
    expect(decodeLyricBytes(gbk)).toBe('[00:00]歌')
  })

  it('rejects empty and oversized payloads', () => {
    expect(() => decodeLyricBytes(new Uint8Array())).toThrow('music_lyric_empty')
    expect(() => decodeLyricBytes(new Uint8Array(MUSIC_LYRIC_IMPORT_MAX_BYTES + 1))).toThrow('music_lyric_too_large')
  })
})