import { describe, expect, it } from 'vitest'
import { buildLyricExportText, mergedLyricLines } from '../src/client/features/music/lyrics/export'
import { alignRomanizationLines, convertScript } from '../src/client/features/music/lyrics/chinese-variant'

describe('lyric export engine (FG-07)', () => {
  const lrc = '[00:01.00]你好世界\n[00:05.00]第二行\n[00:10.00]第三行'
  const tlyric = '[00:01.00]Hello world\n[00:05.02]Second line'

  it('merges translation by timestamp and exports original, translation and bilingual modes', () => {
    expect(buildLyricExportText({ lrc, tlyric }, { mode: 'original', format: 'lrc', lineEnding: 'lf', bom: false }))
      .toBe('[00:01.00]你好世界\n[00:05.00]第二行\n[00:10.00]第三行\n')
    const translationOnly = buildLyricExportText({ lrc, tlyric }, { mode: 'translation', format: 'txt', lineEnding: 'crlf', bom: false })
    expect(translationOnly).toBe('Hello world\r\nSecond line\r\n')
    const bilingual = buildLyricExportText({ lrc, tlyric }, { mode: 'bilingual', format: 'lrc', lineEnding: 'lf', bom: true })
    expect(bilingual.startsWith('\uFEFF')).toBe(true)
    expect(bilingual).toContain('[00:01.00]你好世界\n[00:01.00]Hello world')
    expect(bilingual).toContain('[00:10.00]第三行')
  })

  it('exports word-timed YRC round-trip parseable through parseLyrics', () => {
    const input = { lrc: '', yrc: '[1000,2000](0,500,0)Hello (500,500,0)world', tlyric: '' }
    const yrc = buildLyricExportText(input, { mode: 'original', format: 'yrc', lineEnding: 'lf', bom: false })
    expect(yrc).toContain('[1000,2000]')
    const lines = mergedLyricLines({ lrc: yrc, yrc })
    expect(lines[0]?.fullText).toContain('Hello')
  })
})

describe('script variant and romanization alignment (FG-09)', () => {
  it('converts common simplified and traditional characters without losing non-CJK text', () => {
    expect(convertScript('我们的爱 later', 'traditional')).toBe('我們的愛 later')
    expect(convertScript('我們的愛 later', 'simplified')).toBe('我们的爱 later')
    expect(convertScript('保持原样', 'original')).toBe('保持原样')
  })

  it('aligns romalrc by timestamps and falls back to non-empty line order', () => {
    const lines = [{ startTime: 1000 }, { startTime: 5000 }]
    const roma = '[00:01.00]kimi no na wa\n[00:05.00]watashi no na wa'
    expect(alignRomanizationLines(lines, roma)).toEqual(['kimi no na wa', 'watashi no na wa'])
    expect(alignRomanizationLines(lines, 'line one\nline two')).toEqual(['line one', 'line two'])
  })
})
