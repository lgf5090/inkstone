/**
 * Extracts original and translated lyrics from parsed embedded lyric tags.
 *
 * Shape matches `music-metadata`'s `ILyricsTag`: `timeStampFormat` is `0` (`notSynchronized`) for
 * plain text and `2` (`milliseconds`) for timestamps in milliseconds. LRC tags carry stripped `text`
 * alongside timed `syncText`; ID3 `SYLT` tags omit `text` and emit one entry per syllable.
 */

export const EMBEDDED_LYRIC_MAX_CHARS = 20_000
/** Silence between syllables longer than this starts a new phrase line. */
export const SYLT_PHRASE_GAP_MS = 500

const TIMESTAMP_FORMAT_NOT_SYNCED = 0
const SYLT_MAX_PHRASE_CHARS = 90
const SYLT_SHORT_FRAGMENT_CHARS = 4
const SYLT_FRAGMENT_RATIO = 0.7
const SYLT_MAX_MEAN_GAP_MS = 300
const TRANSLATION_DESCRIPTOR = /translation|translated|tlyric|romaji|romaniz|\u7ffb\u8bd1|\u8bd1\u6587|\u7f57\u9a6c/iu
const PHRASE_END_PUNCTUATION = /[.!?\u3002\uff01\uff1f]$/u
const CJK_CHAR = /[\u3040-\u30ff\u3400-\u9fff]/u

export interface EmbeddedSyncEntry {
  text: string
  timestamp?: number
}

export interface EmbeddedLyricTagInput {
  text?: string
  syncText?: readonly EmbeddedSyncEntry[]
  timeStampFormat?: number
  descriptor?: string
  language?: string
}

export interface EmbeddedLyricsExtract {
  lrc: string
  tlyric: string
}

interface LyricLineStamp {
  timestamp: number
  text: string
}

interface LyricCandidate {
  lrc: string
  synced: boolean
  plainText: string
  descriptor: string
  language: string
}

function lrcStamp(timestampMs: number): string {
  const total = Math.max(0, Math.round(timestampMs))
  const minutes = Math.floor(total / 60_000)
  const seconds = Math.floor((total % 60_000) / 1_000)
  const centiseconds = Math.floor((total % 1_000) / 10)
  return `[${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(centiseconds).padStart(2, '0')}]`
}

function toLrc(lines: readonly LyricLineStamp[]): string {
  return lines
    .filter((line) => line.text.trim())
    .map((line) => `${lrcStamp(line.timestamp)}${line.text.trim()}`)
    .join('\n')
}

/**
 * A tag is syllable-shaped when it came from an ID3 SYLT frame (no unsynced `text` string) or holds
 * mostly tiny fragments spaced closer than normal LRC lines.
 */
function isSyllableShaped(tag: EmbeddedLyricTagInput, entries: readonly TimedEntry[]): boolean {
  if (tag.text === undefined) return true
  if (entries.length < 6) return false
  const shortCount = entries.filter((entry) => entry.text.trim().length <= SYLT_SHORT_FRAGMENT_CHARS).length
  let totalGap = 0
  for (let i = 1; i < entries.length; i++) totalGap += entries[i]!.timestamp - entries[i - 1]!.timestamp
  return shortCount / entries.length >= SYLT_FRAGMENT_RATIO && totalGap / (entries.length - 1) <= SYLT_MAX_MEAN_GAP_MS
}

interface TimedEntry {
  text: string
  timestamp: number
}

/**
 * Groups adjacent syllables into phrase lines: a pause over `SYLT_PHRASE_GAP_MS`, a sentence-ending
 * mark, a timestamp restart, an embedded newline or an overlong phrase starts the next line.
 */
function groupSyllables(entries: readonly TimedEntry[]): LyricLineStamp[] {
  const lines: LyricLineStamp[] = []
  let current: { timestamp: number, lastTimestamp: number, text: string } | null = null

  const flush = (): void => {
    if (!current) return
    const text = current.text.trim()
    if (text) lines.push({ timestamp: current.timestamp, text })
    current = null
  }

  for (const entry of entries) {
    if (!current) {
      if (entry.text.trim()) current = { timestamp: entry.timestamp, lastTimestamp: entry.timestamp, text: entry.text }
      continue
    }
    const gap = entry.timestamp - current.lastTimestamp
    const endsPhrase = PHRASE_END_PUNCTUATION.test(current.text.trimEnd()) || current.text.includes('\n')
    if (gap > SYLT_PHRASE_GAP_MS || gap < 0 || endsPhrase || current.text.length >= SYLT_MAX_PHRASE_CHARS) {
      flush()
      if (entry.text.trim()) current = { timestamp: entry.timestamp, lastTimestamp: entry.timestamp, text: entry.text }
      continue
    }
    current.text += entry.text
    current.lastTimestamp = entry.timestamp
  }
  flush()
  return lines
}

/**
 * Bounds lyric text without ever cutting through a `[mm:ss.xx]` time tag. Multi-line text is cut at
 * the last full newline inside the budget; a single oversized line keeps complete leading tags and
 * drops any trailing unclosed bracket fragment.
 */
export function truncateLyricToLimit(text: string, maxChars = EMBEDDED_LYRIC_MAX_CHARS): string {
  if (text.length <= maxChars) return text
  const windowText = text.slice(0, maxChars)
  const lastBreak = windowText.lastIndexOf('\n')
  if (lastBreak > 0) {
    return windowText.slice(0, lastBreak).trimEnd().slice(0, maxChars)
  }

  const leadingTags = /^((?:\[\d{1,3}:\d{2}\.\d{2,3}\])+)/.exec(windowText)?.[1] ?? ''
  const budget = maxChars - leadingTags.length
  let body = windowText.slice(leadingTags.length, leadingTags.length + budget)
  const lastOpen = body.lastIndexOf('[')
  if (lastOpen >= 0 && body.indexOf(']', lastOpen) === -1) body = body.slice(0, lastOpen)
  return (leadingTags + body).trimEnd().slice(0, maxChars)
}

function plainTextOf(text: string): string {
  return text.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim()
}

function candidateOf(tag: EmbeddedLyricTagInput): LyricCandidate | null {
  const canTime = tag.timeStampFormat !== TIMESTAMP_FORMAT_NOT_SYNCED
  const timed: TimedEntry[] = canTime
    ? (tag.syncText ?? []).flatMap((entry) =>
      typeof entry.timestamp === 'number' && Number.isFinite(entry.timestamp)
        ? [{ text: entry.text, timestamp: Math.max(0, Math.round(entry.timestamp)) }]
        : [])
    : []

  let lrc = ''
  let synced = false
  if (timed.length > 0) {
    const lines = isSyllableShaped(tag, timed)
      ? groupSyllables(timed)
      : timed.filter((entry) => entry.text.trim())
    lrc = truncateLyricToLimit(toLrc(lines))
    synced = lines.length > 0 && lrc.length > 0
  }
  if (!lrc) {
    const rawText = typeof tag.text === 'string' ? tag.text.trim() : ''
    lrc = truncateLyricToLimit(rawText)
  }
  if (!lrc) return null

  return {
    lrc,
    synced,
    plainText: plainTextOf(lrc),
    descriptor: (tag.descriptor ?? '').trim(),
    language: (tag.language ?? '').toLowerCase(),
  }
}

function cjkRatio(lrc: string): number {
  const text = plainTextOf(lrc)
  if (!text) return 0
  let cjk = 0
  for (const char of text) if (CJK_CHAR.test(char)) cjk++
  return cjk / text.length
}

/**
 * Unlabeled second candidates count as a translation only when they do not duplicate the primary
 * text and either declare another language tag or use a clearly different script (CJK vs Latin).
 */
function isDistinctScriptCandidate(primary: LyricCandidate, other: LyricCandidate): boolean {
  if (!other.plainText || other.plainText === primary.plainText) return false
  if (primary.language && other.language && primary.language !== other.language) return true
  return (cjkRatio(primary.lrc) >= 0.2) !== (cjkRatio(other.lrc) >= 0.2)
}

/**
 * Chooses the primary lyric and translation across all embedded lyric tags.
 *
 * Primary: the first non-translation candidate with timed lines (falling back to its untimed text),
 * never an array index 0 `tag.text` shortcut. Translation: a tag labeled in `descriptor` with
 * translation/romanization keywords, or a second distinct-language/script candidate.
 */
export function extractEmbeddedLyrics(tags: readonly EmbeddedLyricTagInput[] | undefined): EmbeddedLyricsExtract {
  const candidates = (tags ?? [])
    .map((tag) => candidateOf(tag))
    .filter((candidate): candidate is LyricCandidate => candidate !== null)
  if (candidates.length === 0) return { lrc: '', tlyric: '' }

  const isTranslationTag = (candidate: LyricCandidate): boolean => TRANSLATION_DESCRIPTOR.test(candidate.descriptor)
  const nonTranslation = candidates.filter((candidate) => !isTranslationTag(candidate))
  const explicitTranslations = candidates.filter(isTranslationTag)
  const primaryPool = nonTranslation.length > 0 ? nonTranslation : candidates
  const primary = primaryPool.find((candidate) => candidate.synced) ?? primaryPool[0]!

  const labeled = explicitTranslations.find((candidate) => (
    candidate !== primary && candidate.plainText !== primary.plainText
  ))
  const secondary = candidates.find((candidate) => (
    candidate !== primary && !isTranslationTag(candidate) && isDistinctScriptCandidate(primary, candidate)
  ))
  return { lrc: primary.lrc, tlyric: (labeled ?? secondary)?.lrc ?? '' }
}
