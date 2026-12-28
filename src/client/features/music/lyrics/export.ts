import { mergeLyricTranslation, parseLyrics, type LyricLine } from '@shared/music/lyrics'

export type LyricExportMode = 'original' | 'translation' | 'bilingual'
export type LyricExportFormat = 'lrc' | 'yrc' | 'txt'
export type LyricLineEnding = 'lf' | 'crlf'

export interface LyricExportOptions {
  mode: LyricExportMode
  format: LyricExportFormat
  lineEnding: LyricLineEnding
  bom: boolean
}

export interface LyricExportInput {
  lrc: string
  tlyric?: string
  yrc?: string
  roma?: string
}

/** Merge original/YRC lines with aligned translation lines (shared mergeLyricTranslation rules). */
export function mergedLyricLines(input: LyricExportInput): LyricLine[] {
  const mainText = input.yrc?.trim() ? input.yrc : input.lrc
  const parsed = parseLyrics(mainText)
  if (!parsed.ok) return []
  const merged = input.tlyric?.trim() ? mergeLyricTranslation(parsed.data.lines, input.tlyric) : parsed.data.lines
  return merged.filter((line) => line.startTime >= 0)
}

function timestampLrc(ms: number): string {
  const safe = Math.max(0, Math.round(ms))
  const minutes = Math.floor(safe / 60_000)
  const seconds = Math.floor((safe % 60_000) / 1000)
  const hundredths = Math.floor((safe % 1000) / 10)
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(hundredths).padStart(2, '0')}`
}

function formatLineText(line: LyricLine, mode: LyricExportMode): string[] {
  const original = line.fullText.trim()
  const translation = (line.translation ?? '').trim()
  if (mode === 'original') return original ? [original] : []
  if (mode === 'translation') return translation ? [translation] : []
  const rows: string[] = []
  if (original) rows.push(original)
  if (translation && translation !== original) rows.push(translation)
  return rows
}

/** Format merged lyric lines into LRC, Inkstone YRC word tokens, or plain TXT with BOM/EOL options. */
export function serializeLyricLines(lines: readonly LyricLine[], options: LyricExportOptions): string {
  const rows: Array<{ startTime: number; text: string; line: LyricLine; translated: boolean }> = []
  for (const line of lines) {
    const original = line.fullText.trim()
    const translation = (line.translation ?? '').trim()
    if (options.mode === 'original' && original) {
      rows.push({ startTime: line.startTime, text: original, line, translated: false })
    } else if (options.mode === 'translation' && translation) {
      rows.push({ startTime: line.startTime, text: translation, line, translated: true })
    } else if (options.mode === 'bilingual') {
      if (original) rows.push({ startTime: line.startTime, text: original, line, translated: false })
      if (translation && translation !== original) rows.push({ startTime: line.startTime, text: translation, line, translated: true })
    }
  }
  rows.sort((left, right) => left.startTime - right.startTime || Number(left.translated) - Number(right.translated))

  const out: string[] = []
  for (const row of rows) {
    if (options.format === 'txt') {
      out.push(row.text)
    } else if (options.format === 'lrc') {
      out.push(`[${timestampLrc(row.startTime)}]${row.text}`)
    } else {
      const duration = row.translated
        ? 0
        : Math.max(100, Math.round(row.line.duration || 1000))
      // For word-timed original lines keep the exact token boxes; translated lines without word boxes
      // fall back to one whole-line token with the line duration from the next lyric entry.
      const body = !row.translated && row.line.words.length > 0
        ? row.line.words.map((word) => `(${Math.max(0, Math.round(word.startTime))},${Math.max(10, Math.round(word.duration))},0)${word.text}${word.space ? ' ' : ''}`).join('').trimEnd()
        : `(0,${duration},0)${row.text}`
      const lineDuration = duration || (rows.find((entry) => entry.startTime > row.startTime)?.startTime ?? row.startTime + 1000) - row.startTime
      out.push(`[${Math.round(row.startTime)},${Math.max(100, Math.round(lineDuration))}]${body}`)
    }
  }
  const eol = options.lineEnding === 'crlf' ? '\r\n' : '\n'
  return (options.bom ? '\uFEFF' : '') + out.join(eol) + (out.length ? eol : '')
}

export function buildLyricExportText(input: LyricExportInput, options: LyricExportOptions): string {
  return serializeLyricLines(mergedLyricLines(input), options)
}

export { formatLineText as lyricExportLineText }
