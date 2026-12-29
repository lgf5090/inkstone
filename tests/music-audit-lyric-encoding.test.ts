import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { decodeLyricBytes } from '../src/client/features/music/lyrics/lyric-import'
import { sanitizeLyricText } from '../src/shared/music/lyric-text'
import { MUSIC_SCHEMA_STATEMENTS } from '../src/worker/music/schema'
import { MusicStore } from '../src/worker/music/store'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

function utf16Bytes(text: string, littleEndian: boolean, withBom: boolean): Uint8Array {
  const out: number[] = []
  if (withBom) out.push(littleEndian ? 0xff : 0xfe, littleEndian ? 0xfe : 0xff)
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    const lo = code & 0xff
    const hi = (code >> 8) & 0xff
    out.push(...(littleEndian ? [lo, hi] : [hi, lo]))
  }
  return new Uint8Array(out)
}

const SAMPLE_LRC = '[ti:月光]\n[00:17.48]月光色女子香\n[00:22.00]泪断剑情多长'

describe('external LRC byte decoding (P2-02)', () => {
  it('decodes UTF-16LE BOM, UTF-16BE BOM and UTF-8 BOM without NUL residue or BOM characters', () => {
    for (const bytes of [
      utf16Bytes(SAMPLE_LRC, true, true),
      utf16Bytes(SAMPLE_LRC, false, true),
      new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(SAMPLE_LRC)]),
    ]) {
      const decoded = decodeLyricBytes(bytes)
      expect(decoded).not.toContain('\u0000')
      expect(decoded.startsWith('[ti:')).toBe(true)
      expect(decoded).toContain('[00:17.48]月光色女子香')
      expect(decoded).toContain('[00:22.00]泪断剑情多长')
    }
  })

  it('detects BOM-less UTF-16LE and UTF-16BE by NUL byte parity distribution', () => {
    const le = decodeLyricBytes(utf16Bytes(SAMPLE_LRC, true, false))
    expect(le).toContain('[00:17.48]月光色女子香')
    expect(le).not.toContain('\u0000')

    const be = decodeLyricBytes(utf16Bytes(SAMPLE_LRC, false, false))
    expect(be).toContain('[00:17.48]月光色女子香')
    expect(be).not.toContain('\u0000')
  })

  it('rejects garbage input that decodes to excessive U+FFFD replacement characters', () => {
    const garbage = new Uint8Array(400)
    for (let i = 0; i < garbage.length; i += 1) garbage[i] = i % 5 === 0 ? 0x5b : 0xff
    expect(() => decodeLyricBytes(garbage)).toThrow('music_lyric_encoding')
  })

  it('strips embedded NUL and illegal C0/C1 control characters on server lyric save', async () => {
    expect(sanitizeLyricText('a\u0000b\u0007c\t\n\u009bd\uFEFF')).toBe('abc\t\nd')

    const sqlite = new DatabaseSync(':memory:')
    for (const statement of MUSIC_SCHEMA_STATEMENTS) sqlite.exec(statement)
    const env = testBindings(makeD1(sqlite))
    const store = new MusicStore(env.DB, 'u1')
    try {
      const saved = await store.saveLyric({
        trackKey: 'upload:manual-ctrl',
        source: 'manual',
        lrc: '[00:01.00]第一句\u0000\u0007\n[00:02.00]第二\u009b句',
        tlyric: '',
        yrc: '',
      })
      expect(saved.lrc).not.toContain('\u0000')
      expect(saved.lrc).not.toContain('\u0007')
      expect(saved.lrc).not.toContain('\u009b')
      expect(saved.lrc).toContain('[00:01.00]第一句\n[00:02.00]第二句')
    } finally {
      sqlite.close()
    }
  })
})
