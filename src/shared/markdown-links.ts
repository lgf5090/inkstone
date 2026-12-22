/** Markdown link, attachment reference, and mention utilities. */
import { isSeq, parseDocument, Scalar } from 'yaml'
import { isPlainRecord, parseFrontMatter, splitFrontMatter, stringifyFrontMatter } from './markdown-frontmatter'
import { blankTabLabels, bodyTagOccurrences, frontMatterTags } from './markdown-tags'
import { stripCodeRegions } from './markdown-utils'
export const WIKI_RE = /\[\[([^[\]|\n]{1,400})(?:\|([^[\]\n]{0,200}))?\]\]/g

export interface WikiLink {
  target: string
  alias: string | null
  key: string
}

export function extractWikiLinks(content: string): WikiLink[] {
  const safe = blankTabLabels(stripCodeRegions(splitFrontMatter(content).body))
  const seen = new Set<string>()
  const out: WikiLink[] = []
  for (const m of safe.matchAll(WIKI_RE)) {
    const target = m[1]!.trim()
    if (!target) continue
    const noteTarget = wikiNoteTarget(target)
    if (!noteTarget || noteTarget.startsWith('project/')) continue
    const key = normalizeLinkKey(noteTarget)
    if (seen.has(key)) continue
    seen.add(key)
    out.push({ target, alias: m[2]?.trim() || null, key })
    if (out.length >= 200) break
  }
  return out
}

export const ATTACHMENT_REFERENCE_RE =
  /(?:^|[\s(<"'=])(?:https?:\/\/[^/\s<>"']+)?\/api\/files\/([0-9a-hjkmnp-tv-z]{26})(?=$|[\s>)\]"'?#])/g

export interface AttachmentScanLimits {
  maxDepth?: number
  maxChars?: number
}

export interface AttachmentScan {
  ids: string[]
  truncated: boolean
}

// Each nesting level re-scans its own subtree, so uncapped md-example nesting makes
// the work quadratic in depth: one note can cost seconds of CPU per read, per save
// and per backup. Callers that only gate a read pass tighter limits than the ones
// whose counts decide deletion or backup completeness.
export const ATTACHMENT_SCAN_MAX_DEPTH = 8

export const ATTACHMENT_SCAN_MAX_CHARS = 12_000_000

export function scanAttachmentReferences(
  content: string,
  limits: AttachmentScanLimits = {},
): AttachmentScan {
  const maxDepth = limits.maxDepth ?? ATTACHMENT_SCAN_MAX_DEPTH
  const maxChars = limits.maxChars ?? ATTACHMENT_SCAN_MAX_CHARS
  const ids = new Set<string>()
  let frontier: string[] = [content]
  let scanned = 0
  let truncated = false
  // md-example fences are rendered as live markdown by the client renderer,
  // so references inside them count even though stripCodeRegions discards
  // them as ordinary code regions.
  for (let depth = 0; frontier.length > 0 && !truncated; depth++) {
    if (depth >= maxDepth) {
      truncated = true
      break
    }
    const next: string[] = []
    for (const entry of frontier) {
      const body = splitFrontMatter(entry).body
      for (const match of stripCodeRegions(body).matchAll(ATTACHMENT_REFERENCE_RE)) ids.add(match[1]!)
      scanned += body.length
      if (scanned > maxChars) {
        truncated = true
        break
      }
      next.push(...markdownExampleBodies(body))
    }
    frontier = next
  }
  if (truncated) {
    // A partial result would under-report references, and both attachment pruning and
    // backups delete or omit files on the strength of those counts. One flat pass over
    // the body is linear and over-counts code samples instead of missing a reference.
    const flat = new Set<string>()
    for (const match of splitFrontMatter(content).body.matchAll(ATTACHMENT_REFERENCE_RE)) {
      flat.add(match[1]!)
    }
    return { ids: [...flat], truncated: true }
  }
  return { ids: [...ids], truncated: false }
}

export function extractAttachmentIds(content: string, limits?: AttachmentScanLimits): string[] {
  return scanAttachmentReferences(content, limits).ids
}

export function markdownExampleBodies(text: string): string[] {
  const bodies: string[] = []
  const lines = text.split('\n')
  let fenceChar = ''
  let fenceLen = 0
  let collecting: string[] | null = null
  for (const line of lines) {
    const fence = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      const marker = fence[1]!
      if (!fenceChar && !(marker[0] === '`' && fence[2]!.includes('`'))) {
        fenceChar = marker[0]!
        fenceLen = marker.length
        if (/^\s*(?:md-example|markdown-example)\b/.test(fence[2] ?? '')) collecting = []
        continue
      } else if (marker[0]! === fenceChar && marker.length >= fenceLen && !(fence[2] ?? '').trim()) {
        // A closing fence may only be followed by spaces or tabs.
        if (collecting !== null) bodies.push(collecting.join('\n'))
        collecting = null
        fenceChar = ''
        fenceLen = 0
        continue
      }
    }
    if (collecting !== null) collecting.push(line)
  }
  if (collecting) bodies.push(collecting.join('\n'))
  return bodies
}

export function normalizeLinkKey(title: string): string {
  return title.trim().toLowerCase().replace(/\s+/g, ' ')
}

export function wikiNoteTarget(target: string): string {
  const value = target.trim()
  if (!value || value.startsWith('#') || value.startsWith('^')) return ''
  const hash = value.indexOf('#')
  return (hash >= 0 ? value.slice(0, hash) : value).trim()
}

export function replaceTagInContent(content: string, from: string, to: string | null): string {
  const frontMatter = parseFrontMatter(content)
  const hasFrontMatter = frontMatter.lineOffset > 0
  const normalized = content.replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  const header = hasFrontMatter ? lines.slice(0, frontMatter.lineOffset) : []
  const body = hasFrontMatter ? lines.slice(frontMatter.lineOffset).join('\n') : normalized
  const rewrittenFrontMatter = hasFrontMatter && frontMatter.errors.length === 0
    ? replaceTagInFrontMatter(header, frontMatter.raw, from, to)
    : header
  const rewrittenBody = replaceInlineTag(body, from, to)
  return [...rewrittenFrontMatter, rewrittenBody].join('\n')
}

export function replaceInlineTag(content: string, from: string, to: string | null): string {
  const matches = bodyTagOccurrences(content).filter((occurrence) => occurrence.name === from)
  let rewritten = content
  for (let i = matches.length - 1; i >= 0; i--) {
    const match = matches[i]!
    if (to) {
      rewritten = rewritten.slice(0, match.nameStart) + to + rewritten.slice(match.nameEnd)
    } else {
      rewritten = rewritten.slice(0, match.hashStart) + rewritten.slice(match.nameEnd)
    }
  }
  return rewritten
}

export function replaceTagInFrontMatter(
  header: string[],
  raw: string,
  from: string,
  to: string | null,
): string[] {
  const document = parseDocument(raw, { prettyErrors: false, uniqueKeys: true })
  if (document.errors.length) return header
  const data = document.toJS({ maxAliasCount: 20 }) as unknown
  if (!isPlainRecord(data)) return header
  const tagKeys = Object.keys(data).filter((key) => /^tags?$/i.test(key))
  const aliasKeys = Object.keys(data).filter((key) => /^alias(?:es)?$/i.test(key))
  const keys = [...tagKeys, ...aliasKeys]
  if (!keys.length) return header
  // An alias only names a tag page when it is spelled like a tag; `aliases: [Note B]` is an
  // ordinary alias and must survive a rename of an unrelated tag untouched.
  const rewrite = (tag: string): string | null => {
    const hash = tag.trim().startsWith('#') ? '#' : ''
    const name = tag.trim().replace(/^#/, '')
    if (name !== from) return tag
    return to ? `${hash}${to}` : null
  }
  const rewriteAlias = (value: string): string | null => (value.trim().startsWith('#') ? rewrite(value) : value)
  let changed = false
  for (const key of keys) {
    const isAlias = aliasKeys.includes(key)
    const map = isAlias ? rewriteAlias : rewrite
    const value = data[key]
    let next: string[] | string | null
    if (Array.isArray(value)) {
      const values = value
        .filter((item): item is string => typeof item === 'string')
        .map((item) => map(item))
        .filter((item): item is string => item !== null)
      if (values.length === value.length && values.every((item, index) => item === value[index])) continue
      next = values.length ? values : null
    } else if (typeof value === 'string') {
      const separator = value.includes(',') ? ', ' : ' '
      const parts = isAlias ? [value.trim()] : frontMatterTags({ [key]: value })
      const values = parts
        .map((item) => map(item))
        .filter((item): item is string => item !== null)
      const joined = values.join(separator)
      if (values.length === parts.length && values.every((item, index) => item === parts[index])) continue
      next = joined || null
    } else {
      continue
    }
    changed = true
    if (next === null) document.delete(key)
    else if (Array.isArray(next)) {
      // Replace the sequence's items in place: `document.set` builds a fresh node that always
      // stringifies as a block list, which would turn the user's `tags: [a, b]` into three lines.
      // Assigning `flow` on the new node is ignored by yaml, and so is createNode({ type: 'flow' }).
      const node = document.get(key, true)
      if (isSeq(node)) node.items = next.map((item) => new Scalar(item))
      else document.set(key, next)
    }
    else document.set(key, next)
  }
  if (!changed) return header
  const closing = header.at(-1) ?? '---'
  const serialized = stringifyFrontMatter(document)
  return [header[0] ?? '---', ...(serialized ? serialized.split('\n') : []), closing]
}

export function replaceWikiLinkTargetLine(content: string, from: string, to: string): string {
  const fromKey = normalizeLinkKey(from)
  return content.replace(
    /\[\[([^[\]|\n]{1,400})(\|[^[\]\n]{0,200})?\]\]/g,
    (whole, target: string, alias?: string) => {
      const note = wikiNoteTarget(target)
      if (normalizeLinkKey(note) !== fromKey) return whole
      const fragment = target.slice(note.length)
      return `[[${to}${fragment}${alias ?? ''}]]`
    },
  )
}

export function replaceWikiLinkTarget(content: string, from: string, to: string): string {
  const frontMatter = parseFrontMatter(content)
  const lines = content.split('\n')
  let inFence = false
  let fenceChar = ''
  let fenceLength = 0
  for (let index = frontMatter.lineOffset; index < lines.length; index++) {
    const line = lines[index]!
    const fence = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)
    if (fence) {
      const marker = fence[1]!
      if (!inFence) {
        inFence = true
        fenceChar = marker[0]!
        fenceLength = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLength) {
        inFence = false
      }
      continue
    }
    if (inFence) continue
    const safe = line.replace(/`+[^`\n]*`+/g, (value) => ' '.repeat(value.length))
    if (safe === line) {
      lines[index] = replaceWikiLinkTargetLine(line, from, to)
      continue
    }
    const replacements: Array<{ start: number; end: number; value: string }> = []
    for (const match of safe.matchAll(WIKI_RE)) {
      const original = line.slice(match.index!, match.index! + match[0].length)
      const value = replaceWikiLinkTargetLine(original, from, to)
      if (value !== original) replacements.push({ start: match.index!, end: match.index! + match[0].length, value })
    }
    let next = line
    for (const replacement of replacements.reverse()) {
      next = next.slice(0, replacement.start) + replacement.value + next.slice(replacement.end)
    }
    lines[index] = next
  }
  return lines.join('\n')
}

/**
 * Turns the first plain mention of `title` into a `[[wikilink]]`.
 *
 * This is the link the backlinks panel offers for its "mentions" half: the reader said
 * the note's name in prose without wrapping it. Only one occurrence is taken per call,
 * so pressing the button again links the next mention rather than rewriting the one the
 * reader already dealt with.
 *
 * The scan skips the same regions `replaceWikiLinkTarget` refuses to touch — front matter,
 * fenced and inline code — and additionally blanks existing wiki links, embeds and
 * markdown links, so a title that only appears inside someone else's link text or alias
 * is not mistaken for a bare mention. Latin neighbours are checked because `AI` should
 * not be cut out of `AINT`; CJK has no such boundaries and needs none.
 */
export function linkFirstMention(content: string, title: string): string {
  const needle = title.trim()
  if (!needle) return content
  // A case-insensitive regex rather than `toLowerCase()` on both sides: lowercasing can
  // change a string's length (`İ` becomes two code units), and every index below has to
  // mean the same position in the line as it does in the blanked copy of it.
  const pattern = new RegExp(needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi')
  const boundaryAt = (text: string, index: number, end: number) => {
    const before = index > 0 ? text[index - 1]! : ''
    const after = end < text.length ? text[end]! : ''
    if (/^[A-Za-z0-9]/.test(needle) && /[A-Za-z0-9]/.test(before)) return false
    if (/[A-Za-z0-9]$/.test(needle) && /[A-Za-z0-9]/.test(after)) return false
    return true
  }
  const frontMatter = parseFrontMatter(content)
  const lines = content.split('\n')
  let inFence = false
  let fenceChar = ''
  let fenceLength = 0
  for (let index = frontMatter.lineOffset; index < lines.length; index++) {
    const line = lines[index]!
    const fence = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)
    if (fence) {
      const marker = fence[1]!
      if (!inFence) {
        inFence = true
        fenceChar = marker[0]!
        fenceLength = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLength) {
        inFence = false
      }
      continue
    }
    if (inFence) continue
    const haystack = line
      .replace(/!?\[\[[^\]\n]*\]\]/g, (value) => ' '.repeat(value.length))
      .replace(/!?\[[^\]\n]*\]\([^)\n]*\)/g, (value) => ' '.repeat(value.length))
      .replace(/`+[^`\n]*`+/g, (value) => ' '.repeat(value.length))
    pattern.lastIndex = 0
    for (let found = pattern.exec(haystack); found; found = pattern.exec(haystack)) {
      const from = found.index
      const end = from + found[0].length
      if (!boundaryAt(haystack, from, end)) continue
      const edited = line.slice(0, from) + `[[${needle}]]` + line.slice(end)
      // Ask the link parser whether the text we just wrote really is a link to this note.
      // A title holding a character the grammar reads as syntax (`]`, `|`, a heading `#`)
      // would otherwise save a span that renders as prose, or points at some other note,
      // and never counts as a backlink — the reader clicks a button that does nothing.
      const landsHere = extractWikiLinks(edited).some((link) => link.target === needle && wikiNoteTarget(link.target) === needle)
      if (!landsHere) return content
      lines[index] = edited
      return lines.join('\n')
    }
  }
  return content
}
