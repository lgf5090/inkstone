// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { mergeLyricTranslation, parseLyrics } from '../src/shared/music/lyrics'
import {
  buildLyricExportText,
  mergedLyricLines,
  serializeLyricLines,
} from '../src/client/features/music/lyrics/export'

const LRC_OPTIONS = { mode: 'original', format: 'lrc', lineEnding: 'lf', bom: false } as const
const YRC_OPTIONS = { mode: 'original', format: 'yrc', lineEnding: 'lf', bom: false } as const

describe('P2-01 translation pairing', () => {
  it('pairs nearest unused translation rows monotonically without sharing one row across lines', () => {
    const original = parseLyrics('[00:01.00]one\n[00:01.30]two')
    if (!original.ok) throw new Error('original parse failed')
    const merged = mergeLyricTranslation(original.data.lines, '[00:00.60]early\n[00:01.40]late')
    expect(merged.map((line) => line.translation)).toEqual(['early', 'late'])
  })

  it('keeps a missing middle translation empty rather than borrowing a distant line', () => {
    const original = parseLyrics('[00:00.00]first\n[00:10.00]second\n[00:20.00]third')
    if (!original.ok) throw new Error('original parse failed')
    const merged = mergeLyricTranslation(original.data.lines, '[00:00.10]uno\n[00:20.10]tres')
    expect(merged.map((line) => line.translation)).toEqual(['uno', undefined, 'tres'])
  })

  it('honours the 500 ms window boundary and never falls back to line index pairing', () => {
    const original = parseLyrics('[00:01.00]at window\n[00:02.00]outside window\nplain label')
    if (!original.ok) throw new Error('original parse failed')
    const merged = mergeLyricTranslation(original.data.lines, '[00:01.50]in window\n[00:02.501]outside window')
    expect(merged.find((line) => line.fullText === 'at window')?.translation).toBe('in window')
    expect(merged.find((line) => line.fullText === 'outside window')?.translation).toBeUndefined()
    const label = merged.find((line) => line.fullText === 'plain label')
    expect(label?.startTime).toBe(-1)
    expect(label?.translation).toBeUndefined()
  })

  it('keeps pairing indices monotonic when the translation text lists rows out of order', () => {
    const original = parseLyrics('[00:01.00]one\n[00:05.00]five\n[00:09.00]nine')
    if (!original.ok) throw new Error('original parse failed')
    const merged = mergeLyricTranslation(original.data.lines, '[00:09.10]nine-t\n[00:01.05]one-t\n[00:05.05]five-t')
    expect(merged.map((line) => line.translation)).toEqual(['one-t', 'five-t', 'nine-t'])
  })
})

describe('P2-01 YRC fallback export', () => {
  it('exports a non-word YRC line with a fallback token anchored at the line start', () => {
    const yrc = buildLyricExportText({ lrc: '[00:01.00]Hello world\n[00:05.00]Next line' }, YRC_OPTIONS)
    const parsed = parseLyrics(yrc)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.data.lines[0]?.startTime).toBe(1_000)
    expect(parsed.data.lines[0]?.words).toHaveLength(1)
    expect(parsed.data.lines[0]?.words[0]?.startTime).toBe(1_000)
    expect(parsed.data.lines[0]?.words[0]?.duration).toBeGreaterThan(0)
    expect(parsed.data.lines[0]?.fullText).toBe('Hello world')
  })

  it('gives a zero-duration fallback line a positive box and token duration', () => {
    const yrc = serializeLyricLines(
      [{ startTime: 2_500, duration: 0, fullText: 'Solo phrase', words: [] }],
      YRC_OPTIONS,
    )
    const parsed = parseLyrics(yrc)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const line = parsed.data.lines[0]
    expect(line?.startTime).toBe(2_500)
    expect(line?.duration).toBeGreaterThan(0)
    expect(line?.words[0]?.startTime).toBe(2_500)
    expect(line?.words[0]?.duration).toBeGreaterThan(0)
  })
})

describe('P2-01 unsynced lyric export', () => {
  const unsynced = { lrc: '\u7b2c\u4e00\u53e5\u7eaf\u6587\u672c\n\u7b2c\u4e8c\u53e5\u7eaf\u6587\u672c\n\u7b2c\u4e09\u53e5\u7eaf\u6587\u672c' }

  it('exports TXT with every plain text line intact', () => {
    const text = buildLyricExportText(unsynced, { mode: 'original', format: 'txt', lineEnding: 'lf', bom: false })
    expect(text).toBe('\u7b2c\u4e00\u53e5\u7eaf\u6587\u672c\n\u7b2c\u4e8c\u53e5\u7eaf\u6587\u672c\n\u7b2c\u4e09\u53e5\u7eaf\u6587\u672c\n')
  })

  it('exports untimed LRC without fabricated [00:00.00] tags and round-trips the text', () => {
    const lrc = buildLyricExportText(unsynced, LRC_OPTIONS)
    expect(lrc).not.toContain('[00:00.00]')
    expect(lrc.trim()).toBe(unsynced.lrc)
    const parsed = parseLyrics(lrc)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.data.lines.map((line) => line.fullText)).toEqual(unsynced.lrc.split('\n'))
  })
})

describe('P2-01 lyric offset handling', () => {
  it('applies [offset:] to LRC lines, YRC lines and every word token', () => {
    const parsed = parseLyrics([
      '[offset:500]',
      '[00:01.00]plain line',
      '[2000,1000](2000,400,0)Hello (2400,600,0)world',
    ].join('\n'))
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    const [plain, timed] = parsed.data.lines
    expect(plain?.startTime).toBe(1_500)
    expect(timed?.startTime).toBe(2_500)
    expect(timed?.words.map((word) => [word.startTime, word.startTime + word.duration])).toEqual([
      [2_500, 2_900],
      [2_900, 3_500],
    ])
  })

  it('bakes export offsetMs into LRC timestamps without a double-applying [offset:] tag', () => {
    const lrc = buildLyricExportText(
      { lrc: '[00:01.00]first\n[00:03.00]second' },
      { ...LRC_OPTIONS, offsetMs: 500 },
    )
    expect(lrc).toBe('[00:01.50]first\n[00:03.50]second\n')
    expect(lrc.toLowerCase()).not.toContain('[offset:')
    const roundTrip = parseLyrics(lrc)
    expect(roundTrip.ok).toBe(true)
    if (!roundTrip.ok) return
    expect(roundTrip.data.lines.map((line) => line.startTime)).toEqual([1_500, 3_500])
  })

  it('clamps negative offsetMs at zero and shifts YRC word tokens consistently', () => {
    const clamped = buildLyricExportText({ lrc: '[00:01.00]first' }, { ...LRC_OPTIONS, offsetMs: -1_500 })
    expect(clamped).toBe('[00:00.00]first\n')

    const merged = mergedLyricLines({ lrc: '', yrc: '[1000,2000](1000,500,0)Hello (1500,500,0)world' })
    const yrc = serializeLyricLines(merged, { ...YRC_OPTIONS, offsetMs: 250 })
    const parsed = parseLyrics(yrc)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.data.lines[0]?.startTime).toBe(1_250)
    expect(parsed.data.lines[0]?.words.map((word) => word.startTime)).toEqual([1_250, 1_750])
  })

  it('applies the selected script variant to exported text', () => {
    const text = buildLyricExportText(
      { lrc: '[00:01.00]\u6211\u4eec\u7684\u7231' },
      { ...LRC_OPTIONS, scriptVariant: 'traditional' },
    )
    expect(text).toBe('[00:01.00]\u6211\u5011\u7684\u611b\n')
  })
})
