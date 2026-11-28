// @vitest-environment jsdom
import { describe, expect, it } from 'vitest'
import { parseLyrics } from '../src/shared/music/lyrics'
import { lyricPosterLines } from '../src/client/features/music/lyrics/poster'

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
