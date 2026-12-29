// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseLyrics } from '../src/shared/music/lyrics'
import type { MusicTrack } from '../src/shared/music/model'
import { lyricPosterLines, renderLyricLinePoster } from '../src/client/features/music/lyrics/poster'

describe('lyric poster line selection', () => {
  it('keeps the active line centered and carries translation', () => {
    const parsed = parseLyrics(Array.from({ length: 9 }, (_, index) => `[00:0${index + 1}.00]line ${index + 1}`).join('\n'))
    if (!parsed.ok) throw new Error(parsed.error)
    parsed.data.lines[4]!.translation = 'translated'
    const lines = lyricPosterLines(parsed.data.lines, 4)
    expect(lines.map((line) => line.text)).toEqual(['line 3', 'line 4', 'line 5', 'line 6', 'line 7'])
    expect(lines[2]).toMatchObject({ active: true, translation: 'translated' })
  })

  it('shifts the window at the end and ignores blank lines', () => {
    const parsed = parseLyrics('[00:01.00]one\n[00:02.00]two\n[00:03.00]three')
    if (!parsed.ok) throw new Error(parsed.error)
    parsed.data.lines.push({ startTime: 4_000, duration: 1_000, fullText: '   ', words: [] })
    const lines = lyricPosterLines(parsed.data.lines, 99, 2)
    expect(lines.map((line) => line.text)).toEqual(['two', 'three'])
    expect(lines[1]?.active).toBe(true)
    expect(lyricPosterLines([], 0)).toEqual([])
  })
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('single-line lyric poster', () => {
  it('draws one highlighted line, translation and footer onto the shared poster surface', async () => {
    const texts: string[] = []
    const gradient = { addColorStop: vi.fn() }
    const context = {
      createLinearGradient: vi.fn(() => gradient),
      fillRect: vi.fn(),
      beginPath: vi.fn(),
      roundRect: vi.fn(),
      fill: vi.fn(),
      save: vi.fn(),
      restore: vi.fn(),
      drawImage: vi.fn(),
      clip: vi.fn(),
      fillText: vi.fn((text: string) => { texts.push(String(text)) }),
      measureText: vi.fn((text: string) => ({ width: String(text).length * 12 })),
      globalAlpha: 1,
      fillStyle: '',
      font: '',
      textAlign: 'left',
    }
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext')
      .mockReturnValue(context as unknown as CanvasRenderingContext2D)
    vi.spyOn(HTMLCanvasElement.prototype, 'toBlob')
      .mockImplementation(function mockToBlob(callback: BlobCallback) {
        callback(new Blob(['png'], { type: 'image/png' }))
      })
    const parsed = parseLyrics('[00:01.00]Hello single line')
    if (!parsed.ok) throw new Error(parsed.error)
    const line = parsed.data.lines[0]!
    line.translation = 'Single translation'
    const track: MusicTrack = {
      id: 'poster-track', provider: 'netease', providerId: '1', kind: 'song', title: 'Poster Song',
      artists: [{ id: 'a', name: 'Poster Artist' }], album: '', albumId: '', coverUrl: '', coverKey: '',
      durationMs: 180_000, format: 'mp3', bitrate: 320_000, size: 1_000, sha256: '', r2Key: null,
      source: 'netease', sourceQuality: 'exhigh', createdAt: 0, updatedAt: 1,
    }
    const blob = await renderLyricLinePoster({ track, line, showTranslation: true })
    expect(blob).toBeInstanceOf(Blob)
    expect(texts).toContain('Poster Song')
    expect(texts).toContain('Hello single line')
    expect(texts).toContain('Single translation')
    expect(texts).toContain('INKSTONE MUSIC')
    await expect(renderLyricLinePoster({
      track,
      line: { ...line, fullText: '   ' },
      showTranslation: false,
    })).rejects.toThrow('No lyric line')
  })
})
