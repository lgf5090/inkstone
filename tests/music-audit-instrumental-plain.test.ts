import { describe, expect, it } from 'vitest'
import { isInstrumentalLyrics, parseLyrics } from '../src/shared/music/lyrics'

describe('untimed plain-text instrumental markers (P2-03)', () => {
  it('recognizes short untimed Chinese and English pure-music markers as instrumental', () => {
    for (const text of ['纯音乐', ' 纯音乐，请欣赏 ', 'Instrumental', '纯音乐\nInstrumental']) {
      const parsed = parseLyrics(text)
      expect(parsed.ok).toBe(true)
      if (parsed.ok) expect(isInstrumentalLyrics(parsed.data.lines)).toBe(true)
    }
  })

  it('does not misclassify multi-line untimed lyrics merely mentioning pure music', () => {
    const parsed = parseLyrics('这是一首关于纯音乐的歌\n第二句唱的是别的故事\n第三句还在继续唱\n第四句也不是器乐曲')
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(isInstrumentalLyrics(parsed.data.lines)).toBe(false)
  })

  it('keeps timed instrumental markers recognized and ignores credit rows', () => {
    const parsed = parseLyrics('作词：张三\n[00:10.00]纯音乐')
    expect(parsed.ok).toBe(true)
    if (parsed.ok) expect(isInstrumentalLyrics(parsed.data.lines)).toBe(true)
  })
})
