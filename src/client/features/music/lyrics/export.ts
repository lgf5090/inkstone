import { mergeLyricTranslation, parseLyrics, type LyricLine } from '@shared/music/lyrics'
import { convertScript } from '@shared/music/chinese-variant'

export type LyricExportMode = 'original' | 'translation' | 'bilingual'
export type LyricExportFormat = 'lrc' | 'yrc' | 'txt'
export type LyricLineEnding = 'lf' | 'crlf'
export type LyricExportScriptVariant = 'original' | 'simplified' | 'traditional'

export interface LyricExportOptions {
  mode: LyricExportMode
  format: LyricExportFormat
  lineEnding: LyricLineEnding
  bom: boolean
  /** Additive timestamp shift in ms, baked into line and word times (never also written as [offset:]). */
  offsetMs?: number
  /** Optional simplified/traditional conversion applied to exported text. */
  scriptVariant?: LyricExportScriptVariant
}

export interface LyricExportInput {
  lrc: string
  tlyric?: string
  yrc?: string
  roma?: string
}

const DEFAULT_YRC_LINE_DURATION_MS = 1_000
const MIN_YRC_LINE_DURATION_MS = 100
const MIN_YRC_WORD_DURATION_MS = 10

/** Keep untimed lines (startTime -1) so TXT and plain-text LRC exports never drop them. */
export function mergedLyricLines(input: LyricExportInput): LyricLine[] {
  const mainText = input.yrc?.trim() ? input.yrc : input.lrc
  const parsed = parseLyrics(mainText)
  if (!parsed.ok) return []
  return input.tlyric?.trim() ? mergeLyricTranslation(parsed.data.lines, input.tlyric) : parsed.data.lines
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
  const offsetMs = options.offsetMs !== undefined && Number.isFinite(options.offsetMs)
    ? Math.round(options.offsetMs)
    : 0
  const variant = options.scriptVariant ?? 'original'
  const shift = (ms: number): number => Math.max(0, Math.round(ms + offsetMs))
  const rows: Array<{ startTime: number; text: string; line: LyricLine; translated: boolean }> = []
  for (const line of lines) {
    const original = convertScript(line.fullText.trim(), variant)
    const translation = convertScript((line.translation ?? '').trim(), variant)
    const startTime = line.startTime >= 0 ? shift(line.startTime) : -1
    if (options.mode === 'original' && original) {
      rows.push({ startTime, text: original, line, translated: false })
    } else if (options.mode === 'translation' && translation) {
      rows.push({ startTime, text: translation, line, translated: true })
    } else if (options.mode === 'bilingual') {
      if (original) rows.push({ startTime, text: original, line, translated: false })
      if (translation && translation !== original) rows.push({ startTime, text: translation, line, translated: true })
    }
  }
  rows.sort((left, right) => left.startTime - right.startTime || Number(left.translated) - Number(right.translated))

  const out: string[] = []
  for (const row of rows) {
    // Untimed lines stay plain text in every format so no fake [00:00.00] or negative YRC box appears.
    if (options.format === 'txt' || row.startTime < 0) {
      out.push(row.text)
    } else if (options.format === 'lrc') {
      out.push(`[${timestampLrc(row.startTime)}]${row.text}`)
    } else {
      const nextStart = rows.find((entry) => entry.startTime > row.startTime)?.startTime
      const rawDuration = row.line.duration > 0
        ? row.line.duration
        : (nextStart !== undefined ? nextStart - row.startTime : DEFAULT_YRC_LINE_DURATION_MS)
      const lineDuration = Math.max(MIN_YRC_LINE_DURATION_MS, Math.round(rawDuration))
      const lineStart = Math.round(row.startTime)
      // Keep real word boxes when present; fallback whole-line tokens use absolute line time and duration.
      const body = !row.translated && row.line.words.length > 0
        ? row.line.words.map((word) => {
            const wordStart = shift(word.startTime)
            const wordDuration = Math.max(MIN_YRC_WORD_DURATION_MS, Math.round(word.duration))
            const wordText = convertScript(word.text, variant)
            return `(${wordStart},${wordDuration},0)${wordText}${word.space ? ' ' : ''}`
          }).join('').trimEnd()
        : `(${lineStart},${lineDuration},0)${row.text}`
      out.push(`[${lineStart},${lineDuration}]${body}`)
    }
  }
  const eol = options.lineEnding === 'crlf' ? '\r\n' : '\n'
  return (options.bom ? '\uFEFF' : '') + out.join(eol) + (out.length ? eol : '')
}

export function buildLyricExportText(input: LyricExportInput, options: LyricExportOptions): string {
  return serializeLyricLines(mergedLyricLines(input), options)
}

export { formatLineText as lyricExportLineText }
