// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { parseBuffer } from 'music-metadata'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { parseLyrics } from '../src/shared/music/lyrics'
import { musicTrackKey } from '../src/shared/music/model'
import { parseUploadMetadata } from '../src/client/features/music/upload-metadata'
import { MusicStore } from '../src/worker/music/store'
import { completeMusicUpload, startMusicUpload, uploadMusicPart } from '../src/worker/music/upload-store'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings, testR2Bucket } from './doubles/bindings'

const USER = '0123456789abcdefghjkmnpqrs'

function u32le(value: number): Buffer {
  const out = Buffer.alloc(4)
  out.writeUInt32LE(value)
  return out
}

function syncsafe(value: number): number[] {
  return [(value >> 21) & 0x7f, (value >> 14) & 0x7f, (value >> 7) & 0x7f, value & 0x7f]
}

function buildFlacWithLyrics(lrcValues: readonly string[]): Uint8Array {
  const entries = lrcValues.map((value) => {
    const field = Buffer.from(`LYRICS=${value}`, 'utf8')
    return Buffer.concat([u32le(field.length), field])
  })
  const vendor = Buffer.from('inkstone-test', 'utf8')
  const body = Buffer.concat([u32le(vendor.length), vendor, u32le(entries.length), ...entries])
  const blockHeader = Buffer.from([0x84, (body.length >> 16) & 255, (body.length >> 8) & 255, body.length & 255])
  const streamInfo = Buffer.concat([Buffer.from([0, 0, 0, 34]), Buffer.alloc(34)])
  return new Uint8Array(Buffer.concat([Buffer.from('fLaC', 'latin1'), streamInfo, blockHeader, body]))
}

function buildMp3WithSylt(tokens: readonly string[], baseTimestamp: number, stepMs: number): Uint8Array {
  // ID3v2.3 SYLT header: latin1 encoding (0), language 'eng', millisecond format (2), lyrics content (1), empty descriptor NUL.
  const header = Buffer.concat([Buffer.from([0]), Buffer.from('eng', 'latin1'), Buffer.from([2, 1, 0])])
  const items = tokens.map((token, index) => {
    const text = Buffer.from(`${token}\0`, 'latin1')
    const stamp = Buffer.alloc(4)
    stamp.writeUInt32BE(baseTimestamp + index * stepMs)
    return Buffer.concat([text, stamp])
  })
  const body = Buffer.concat([header, ...items])
  const size = Buffer.alloc(4)
  size.writeUInt32BE(body.length)
  const frame = Buffer.concat([Buffer.from('SYLT', 'latin1'), size, Buffer.from([0, 0]), body])
  const tag = Buffer.concat([
    Buffer.from('ID3', 'latin1'),
    Buffer.from([3, 0, 0, ...syncsafe(frame.length)]),
    frame,
  ])
  return new Uint8Array(Buffer.concat([tag, Buffer.from([0xff, 0xfb, 0x90, 0x64]), Buffer.alloc(512)]))
}

let sqlite: DatabaseSync

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
})

afterEach(() => {
  sqlite.close()
})

describe('embedded lyric extraction from real music-metadata parses', () => {
  it('parseUploadMetadata keeps Vorbis syncText timestamps as real timed LRC lines', async () => {
    const bytes = buildFlacWithLyrics(['[ti:测试]\n[00:01.50]第一句\n[00:03.25]第二句'])
    const result = await parseUploadMetadata(new File([new Uint8Array(bytes)], 'song.flac', { type: 'audio/flac' }))
    expect(result.ok).toBe(true)
    if (!result.ok) throw new Error(result.error)

    expect(result.data.lyrics).toContain('[00:01.')
    expect(result.data.lyrics).toContain('[00:03.')
    const parsed = parseLyrics(result.data.lyrics)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.data.lines.map((line) => line.startTime)).toEqual([1_500, 3_250])
    expect(parsed.data.lines.map((line) => line.fullText)).toEqual(['第一句', '第二句'])
    expect(typeof result.data.tlyric).toBe('string')
  })

  it('maps two real Vorbis LYRICS candidates into original lrc and translated tlyric', async () => {
    const originalLrc = '[00:01.50]第一句\n[00:03.25]第二句'
    const translatedLrc = '[00:01.50]First line EN\n[00:03.25]Second line EN'
    const bytes = buildFlacWithLyrics([originalLrc, translatedLrc])
    const metadata = await parseBuffer(bytes, { mimeType: 'audio/flac' })
    expect(metadata.common.lyrics).toHaveLength(2)

    const { extractEmbeddedLyrics } = await import('../src/shared/music/embedded-lyrics')
    const extracted = extractEmbeddedLyrics(metadata.common.lyrics)
    expect(extracted.lrc).toContain('第一句')
    expect(extracted.lrc).not.toContain('First line EN')
    expect(extracted.tlyric).toContain('[00:01.50]First line EN')

    const explicitTags = [
      { ...metadata.common.lyrics![1]!, descriptor: 'translation' },
      { ...metadata.common.lyrics![0]!, descriptor: 'original' },
    ]
    const explicit = extractEmbeddedLyrics(explicitTags)
    expect(explicit.lrc).toContain('第一句')
    expect(explicit.tlyric).toContain('First line EN')
  })

  it('aggregates real ID3 SYLT syllables into phrase lines instead of one line per syllable', async () => {
    const bytes = buildMp3WithSylt(['Hel', 'lo ', 'wor', 'ld!', ' ', 'Again', ' now', '.'], 1_000, 200)
    const metadata = await parseBuffer(bytes, { mimeType: 'audio/mpeg' })
    const tag = metadata.common.lyrics?.[0]
    expect(tag?.syncText).toHaveLength(8)

    const { extractEmbeddedLyrics } = await import('../src/shared/music/embedded-lyrics')
    const extracted = extractEmbeddedLyrics(metadata.common.lyrics)
    const parsed = parseLyrics(extracted.lrc)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.data.lines.length).toBeLessThanOrEqual(2)
    expect(parsed.data.lines.length).toBeGreaterThanOrEqual(1)
    expect(parsed.data.lines.every((line) => line.startTime >= 0)).toBe(true)
    expect(parsed.data.lines[0]?.startTime).toBe(1_000)
    expect(parsed.data.lines[0]?.fullText).toContain('Hello')
  })

  it('truncates over-limit multi-line sync lyrics on complete line boundaries without half tags', async () => {
    const sourceLines = Array.from({ length: 700 }, (_, i) =>
      `[${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}.00]Sentence ${i} with padding words that make the lyric grow past twenty thousand chars`)
    const lrc = sourceLines.join('\n')
    expect(lrc.length).toBeGreaterThan(20_000)
    const bytes = buildFlacWithLyrics([lrc])
    const metadata = await parseBuffer(bytes, { mimeType: 'audio/flac' })

    const { extractEmbeddedLyrics } = await import('../src/shared/music/embedded-lyrics')
    const extracted = extractEmbeddedLyrics(metadata.common.lyrics)
    expect(extracted.lrc.length).toBeLessThanOrEqual(20_000)
    expect(extracted.lrc.length).toBeGreaterThan(15_000)
    const outLines = extracted.lrc.split('\n')
    for (const line of outLines) {
      expect(line).toMatch(/^\[\d{1,3}:\d{2}\.\d{2}\].+$/)
      expect(sourceLines).toContain(line)
    }
  })
})

describe('upload translation lyric plumbing to persistent lyrics', () => {
  it('carries tlyric through shared init metadata and complete writes it to music_track_lyric', async () => {
    const { buildUploadInitMetadata } = await import('../src/shared/music/upload-metadata')
    const lrc = '[00:01.50]第一句\n[00:03.25]第二句'
    const tlyric = '[00:01.50]First line EN\n[00:03.25]Second line EN'
    const wire = buildUploadInitMetadata({ title: 'Song', lyrics: lrc, tlyric })
    expect(wire.tlyric).toBe(tlyric)

    const env = testBindings(makeD1(sqlite), { FILES: testR2Bucket() })
    const store = new MusicStore(env.DB, USER)
    const mp3 = new Uint8Array([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0, 0])
    const init = await startMusicUpload(env, USER, {
      filename: 'lyric-song.mp3',
      mime: 'audio/mpeg',
      size: mp3.byteLength,
      format: 'mp3',
      metadata: { title: 'Lyric Song', lyrics: lrc, tlyric },
    })
    await uploadMusicPart(env, USER, init.uploadId, 1, mp3)
    const completion = await completeMusicUpload(env, USER, init.uploadId)

    const saved = await store.getLyric(musicTrackKey('upload', init.uploadId))
    expect(saved).toMatchObject({ lrc, tlyric, source: 'embedded' })
    const row = sqlite.prepare(`SELECT lrc, tlyric FROM music_track_lyric WHERE user_id = ? AND track_id = ?`)
      .get(USER, completion.track.id) as { lrc: string, tlyric: string } | undefined
    expect(row?.tlyric).toBe(tlyric)
  })
})
