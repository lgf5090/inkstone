/** Markdown heading, summary, and plain-text statistics utilities. */
import { truncateText } from './text-utils'
import { splitFrontMatter } from './markdown-frontmatter'
import { wikiLinkText } from './markdown-tags'
import { stripCodeRegions } from './markdown-utils'
export function stripContainerMarkers(text: string): string {
  return text
    .replace(/^[ \t]{0,3}:{3,}.*$/gm, (line) => {
      // A layout block's remainder is its configuration, not a title, so the whole line goes; a
      // `::: details Some title` keeps its, because there the remainder is the title.
      if (/^[ \t]{0,3}:{3,}[ \t]*(?:cols|left|center|right|justify)(?![\w-])(?:[ \t].*)?$/.test(line)) return ''
      const afterColons = line.replace(/^[ \t]{0,3}:{3,}[ \t]*/, '')
      const keyword = /^(?:\{(?:tab-set|tab-item)\}|(?:details|tabs|tab-item|timeline)(?![\w-]))[ \t]*/.exec(afterColons)
      const label = keyword ? afterColons.slice(keyword[0].length) : afterColons
      return /^\[[^\]\n]*\]$/.test(label.trim()) ? label.trim().slice(1, -1) : label
    })
    .replace(/^[ \t]*@tab[ \t]+/gm, '')
    .replace(/^[ \t]*\[![A-Za-z][A-Za-z0-9_-]{0,31}\][+-]?[ \t]*/gm, '')
}

export function deriveTitle(content: string, fallback = "Untitled note"): string {
  const { body, meta } = splitFrontMatter(content)
  if (meta.title) return trimTitle(meta.title)
  const safe = stripContainerMarkers(stripCodeRegions(body))
  const lines = safe.split('\n')
  for (const line of lines) {
    const h = /^[ \t]{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (h) {
      const t = inlinePlain(h[2]!)
      if (t) return trimTitle(t)
    }
  }
  for (const line of lines) {
    const t = inlinePlain(line.replace(/^[ \t>*+\-]+/, '').replace(/^\d+[.)]\s*/, ''))
    if (t) return trimTitle(t)
  }
  return fallback
}

export function trimTitle(t: string): string {
  const clean = t.replace(/\s+/g, ' ').trim()
  return clean.length > 200 ? truncateText(clean, 200) + '…' : clean
}

/**
 * The title to drop from the start of an excerpt: front matter, the note's first heading, or a
 * container label that opens the note. Unlike `deriveTitle`, there is no "first plain line"
 * fallback — that line is real body text, and slicing it out left single-line notes with an empty
 * excerpt.
 */
function excerptTitleFrom(meta: Record<string, string>, codeStripped: string, safe: string): string {
  if (meta.title) return trimTitle(meta.title)
  const lines = safe.split('\n')
  for (const line of lines) {
    const h = /^[ \t]{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line)
    if (h) {
      const t = inlinePlain(h[2]!)
      if (t) return trimTitle(t)
    }
  }
  // A container fence at the top (tab set, details) contributes its label as the first text line.
  const rawFirst = codeStripped.split('\n').find((line) => line.trim() !== '')
  const firstText = lines.find((line) => line.trim() !== '')
  if (rawFirst && firstText && /^[ \t]{0,3}(:{3,}|@tab\b)/.test(rawFirst)) {
    const t = inlinePlain(firstText)
    if (t) return trimTitle(t)
  }
  return ''
}

function excerptFromPlain(plain: string, title: string, max: number): string {
  let text = plain
  if (title && text.startsWith(title)) text = text.slice(title.length)
  text = text.replace(/^[\s\n]+/, '').replace(/\s*\n\s*/g, ' ').trim()
  if (text.length <= max) return text
  return truncateText(text, max).replace(/\s+\S*$/, '') + '…'
}

export function deriveExcerpt(content: string, max = 220): string {
  const { body, meta } = splitFrontMatter(content)
  const codeStripped = stripCodeRegions(body)
  const safe = stripContainerMarkers(codeStripped)
  const plain = plainTextFromCodeStripped(codeStripped)
  return excerptFromPlain(plain, excerptTitleFrom(meta, codeStripped, safe), max)
}

export interface NoteTextSummary {
  excerpt: string
  words: number
  chars: number
}

/**
 * Computes the excerpt and word/character counts from one front matter parse and one code-region
 * pass. Saving a note used to run the full plain-text pipeline twice, once for the counts and once
 * again for the excerpt.
 */
export function summarizeNoteText(content: string, max = 220): NoteTextSummary {
  const { body, meta } = splitFrontMatter(content)
  const codeStripped = stripCodeRegions(body)
  const safe = stripContainerMarkers(codeStripped)
  const plain = plainTextFromCodeStripped(codeStripped)
  const title = excerptTitleFrom(meta, codeStripped, safe)
  return {
    excerpt: excerptFromPlain(plain, title, max),
    ...countPlainText(content, plain),
  }
}

/**
 * Drops a front matter block that a fixed-size text window happened to start inside.
 *
 * A mention excerpt is cut around the hit, and a hit near the top of a note reaches back
 * into the `created:` / `tags:` lines that open every note here, which reads as noise
 * rather than as the sentence the reader came for. Only a lead that really looks like
 * front matter is dropped: every line must be key-shaped, and the block must either open
 * with `---` or run to more than one line, so a horizontal rule after a paragraph — or a
 * sentence that merely begins with "Note:" — keeps its text.
 */
export function trimFrontMatterLead(text: string): string {
  const closed = text.indexOf('\n---')
  if (closed < 0)
    return text
  const lines = text.slice(0, closed).split('\n').filter((line) => line.trim() !== '')
  // A front matter line opens a key, continues an indented value, or is a list item
  // under one; prose is none of those.
  const isFrontMatterLine = (line: string) =>
    line === '---' || /^[A-Za-z][\w-]*:/.test(line) || /^\s/.test(line) || /^-\s/.test(line.trim())
  if (!lines.every(isFrontMatterLine))
    return text
  const fields = lines.filter((line) => line !== '---')
  if (fields.length === 1 && lines[0] !== '---')
    return text
  return text.slice(closed + 4).replace(/^\s+/, '')
}

/**
 * The text around a mention, for the panels that list one: `before` characters of
 * lead-in, `after` of tail, whitespace collapsed, and an ellipsis on whichever side
 * was cut. The worker reaches this through a SQL window instead, so both must keep the
 * same lead-in and tail or the same note reads differently in demo and in production.
 */
export function mentionContext(content: string, needle: string, before = 60, after = 90): string {
  const haystack = trimFrontMatterLead(content)
  const hit = foldIndexOf(haystack, needle)
  if (hit < 0) return truncateText(haystack, before + after).replace(/\s+/g, ' ').trim()
  const start = Math.max(0, hit - before)
  const end = Math.min(haystack.length, hit + needle.length + after)
  return (start > 0 ? '…' : '') + plainLinkText(haystack.slice(start, end)).replace(/\s+/g, ' ').trim() + (end < haystack.length ? '…' : '')
}

/**
 * Lowercase that never changes the string's length, so an index found in the folded text
 * still points at the same character in the original.
 *
 * Neither built-in will do: SQLite's `lower()` folds ASCII only, so it misses every
 * accented capital, and JavaScript's `toLowerCase()` can *grow* the string (`İ` becomes
 * two code units), which would cut the text at the wrong place afterwards. A character
 * whose lowercase form is longer is left alone, so it matches only itself — the same rule
 * the case-insensitive wikilink search in `linkFirstMention` follows.
 */
export function foldCase(text: string): string {
  return text.replace(/./gu, (char) => {
    const lower = char.toLowerCase()
    return lower.length === 1 ? lower : char
  })
}

/**
 * Where `needle` occurs in `haystack`, ignoring case the way a reader would.
 *
 * Both sides go through `foldCase`, so the returned index is usable on `haystack` itself.
 */
export function foldIndexOf(haystack: string, needle: string): number {
  if (!needle) return -1
  return foldCase(haystack).indexOf(foldCase(needle))
}

/**
 * The text a reader sees where the markup is: a wiki link by its alias or target, a
 * markdown link by its label, an embed by its file name.
 *
 * Excerpts are cut around a hit, so they used to carry the `[[…]]` the note happens to
 * contain, which reads as noise in a panel whose whole job is to point at that sentence.
 */
export function plainLinkText(text: string): string {
  return text
    .replace(/!?\[\[([^[\]|\n]+)(?:\|([^[\]\n]*))?\]\]/g, (_all, target: string, alias?: string) => wikiLinkText(target, alias))
    .replace(/\[([^\]\n]*)\]\([^)\n]*\)/g, (_all, label: string) => label)
}

// Same result as the /( ! )\[([^\]]*)\]\([^)]*\)/g pass, as one left-to-right scan:
// the regex backtracks across the rest of the text for every '[' whose '(' is never
// closed, which costs seconds on a note near the content size limit.
export function stripLinkTargets(text: string, requireBang: boolean): string {
  let out = ''
  let copied = 0
  let at = 0
  while (at < text.length) {
    const open = requireBang ? text.indexOf('![', at) : text.indexOf('[', at)
    if (open < 0) break
    const labelStart = open + (requireBang ? 2 : 1)
    const close = text.indexOf(']', labelStart)
    if (close < 0) break
    if (text[close + 1] !== '(') {
      at = open + 1
      continue
    }
    const urlEnd = text.indexOf(')', close + 2)
    if (urlEnd < 0) break
    out += text.slice(copied, open) + text.slice(labelStart, close)
    copied = urlEnd + 1
    at = copied
  }
  return out + text.slice(copied)
}

export function inlinePlain(line: string): string {
  return stripLinkTargets(stripLinkTargets(line, true), false)
    .replace(/!?\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g, (_s, a: string, b?: string) => wikiLinkText(a, b))
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
    .replace(/~~(.*?)~~/g, '$1')
    .replace(/==(.*?)==/g, '$1')
    .replace(/<[^>]{1,200}>/g, '')
    .replace(/`+/g, '')
    .trim()
}

export function toPlainText(md: string): string {
  return plainTextFromCodeStripped(stripCodeRegions(splitFrontMatter(md).body))
}

function plainTextFromCodeStripped(stripped: string): string {
  let t = stripped
  t = t.replace(/^ {0,3}(?:[-*_][ \t]*){3,}$/gm, '')
  t = t.replace(/^[ \t]{0,3}#{1,6}\s+/gm, '')
  t = t.replace(/^[ \t]{0,3}>[ \t]?/gm, '')
  t = stripContainerMarkers(t)
  t = t.replace(/^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+/gm, '')
  t = t.replace(/^[ \t]*[-*+][ \t]+/gm, '')
  t = t.replace(/^[ \t]*\d+[.)][ \t]+/gm, '')
  t = t.replace(/^[ \t]*\|.*\|[ \t]*$/gm, (row) =>
    /^[ \t]*\|[\s:|-]+\|[ \t]*$/.test(row) ? '' : row.replace(/\|/g, ' '),
  )
  t = stripLinkTargets(stripLinkTargets(t, true), false)
  t = t.replace(/!?\[\[([^[\]|]+)(?:\|([^[\]]+))?\]\]/g, (_s, a: string, b?: string) => wikiLinkText(a, b))
  t = t.replace(/\$\$([\s\S]*?)\$\$/g, ' $1 ')
  t = t.replace(/\$([^$\n]+)\$/g, ' $1 ')
  t = t.replace(/(\*\*|__)(.*?)\1/g, '$2')
  t = t.replace(/(\*|_)(.*?)\1/g, '$2')
  t = t.replace(/~~(.*?)~~/g, '$1')
  t = t.replace(/==(.*?)==/g, '$1')
  t = t.replace(/<[^>]{1,300}>/g, '')
  t = t.replace(/^\[\^[^\]]+\]:/gm, '')
  t = t.replace(/\[\^[^\]]+\]/g, '')
  return t.replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()
}

export const CJK_GLOBAL = /[\u2e80-\u9fff\uf900-\ufaff\uff01-\uffe0]/g

/** Code point count without materialising `[...text]`, which costs one array slot per character. */
export function codePointLength(text: string): number {
  let total = 0
  for (let index = 0; index < text.length; index++) {
    const code = text.charCodeAt(index)
    if (code >= 0xd800 && code <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1)
      if (next >= 0xdc00 && next <= 0xdfff) index++
    }
    total++
  }
  return total
}

function countPlainText(md: string, plain: string): { words: number; chars: number } {
  let cjk = 0
  // The CJK ranges are all BMP, so scanning UTF-16 units matches the per-code-point test
  // while surrogate pairs (which decode outside those ranges) stay uncounted either way.
  for (let index = 0; index < plain.length; index++) {
    const code = plain.charCodeAt(index)
    if ((code >= 0x2e80 && code <= 0x9fff) || (code >= 0xf900 && code <= 0xfaff)) cjk++
  }
  const latin = plain.match(/[A-Za-z0-9_'’-]+/g)?.length ?? 0
  return { words: cjk + latin, chars: codePointLength(md) }
}

export function countText(md: string): { words: number; chars: number } {
  return countPlainText(md, toPlainText(md))
}

export function segmentCJK(text: string): string {
  return text.replace(CJK_GLOBAL, ' $& ').replace(/\s{2,}/g, ' ')
}

/** The speed the status bar and the outline agree on when the reader has not chosen their own. */
export const DEFAULT_READING_SPEED_WPM = 300

export function readingMinutes(words: number, wordsPerMinute: number = DEFAULT_READING_SPEED_WPM): number {
  return Math.max(1, Math.round(words / wordsPerMinute))
}

export function slugifyHeading(text: string): string {
  return (
    text
      .trim()
      .toLowerCase()
      .replace(/[\s\u3000]+/g, '-')
      .replace(/[!-/:-@[-`{-~\uff01-\uff5e\uff0c\u3002\u3001\uff1b\uff1a\uff1f\uff08\uff09\u3010\u3011\u300c\u300d\u300e\u300f]/g, '')
      .replace(/-{2,}/g, '-')
      .replace(/^-+|-+$/g, '') || 'section'
  )
}
