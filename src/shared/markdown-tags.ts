/** Markdown tag parsing, matching, and replacement utilities. */
import { parseFrontMatter } from './markdown-frontmatter'
/** Obsidian's `|600` / `|600x400` suffix: a size, never a label. */
export const EMBED_SIZE_RE = /^\d{1,5}(?:[xX]\d{1,5})?$/

export function parseEmbedSizeSpec(value: string | null | undefined): { width: number | null; height: number | null } | null {
  const spec = value?.trim()
  if (!spec || !EMBED_SIZE_RE.test(spec)) return null
  const [width, height] = spec.toLowerCase().split('x')
  return { width: Number(width) || null, height: Number(height) || null }
}

/** What a `[[target|alias]]` reads as in plain text: the alias, unless the alias is only a size. */
export function wikiLinkText(target: string, alias?: string | null): string {
  const value = alias && alias.trim() && !EMBED_SIZE_RE.test(alias.trim()) ? alias : target
  return (value.split(/[\\/]/).pop() ?? value).trim()
}

export const TAG_RE = /(^|[\s(\uff08[\u3010>\u300c\u300e\uff0c,\u3001;\uff1b])#([\p{L}\p{N}_\-/·]{1,60})(?![\p{L}\p{N}_\-/·])/gu

export const TAG_COLLATOR = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

export interface BodyTagOccurrence {
  name: string
  hashStart: number
  nameStart: number
  nameEnd: number
}

export function isEscaped(text: string, index: number): boolean {
  let slashes = 0
  for (let i = index - 1; i >= 0 && text[i] === '\\'; i--) slashes++
  return slashes % 2 === 1
}

/**
 * Tab labels render as plain text inside their buttons, so a `[[wikilink]]` or `#tag` written
 * on an item line is not a link anywhere else either. Blanked in place: the offsets that
 * `replaceTagInContent` splices with have to stay valid.
 */
export function blankTabLabels(text: string): string {
  return text
    .replace(/^([ \t]{0,3}:{3,}(?:\{tab-item\}|[ \t]*tab-item)(?![\w-]))[^\r\n]*$/gm, (whole, head: string) => head + ' '.repeat(whole.length - head.length))
    .replace(/^([ \t]*@tab)(?![\w-])[^\r\n]*$/gim, (whole, head: string) => head + ' '.repeat(whole.length - head.length))
}

export function tagSearchText(input: string): string {
  const text = blankTabLabels(input)
  const protectedChars = new Uint8Array(text.length)
  const protect = (start: number, end: number) => {
    const boundedStart = Math.max(0, start)
    const boundedEnd = Math.min(text.length, end)
    for (let i = boundedStart; i < boundedEnd; i++) protectedChars[i] = 1
  }

  let inFence = false
  let fenceChar = ''
  let fenceLen = 0
  let lineStart = 0
  while (lineStart < text.length) {
    const newline = text.indexOf('\n', lineStart)
    const lineEnd = newline < 0 ? text.length : newline + 1
    const line = text.slice(lineStart, newline < 0 ? text.length : newline).replace(/\r$/, '')
    const fence = /^[ \t]{0,3}(`{3,}|~{3,})/.exec(line)
    if (fence) {
      const marker = fence[1]!
      if (!inFence) {
        inFence = true
        fenceChar = marker[0]!
        fenceLen = marker.length
      } else if (marker[0] === fenceChar && marker.length >= fenceLen) {
        inFence = false
      }
      protect(lineStart, lineEnd)
    } else if (inFence) {
      protect(lineStart, lineEnd)
    }
    lineStart = lineEnd
  }

  const backticksByLength = new Map<number, number[]>()
  for (let position = 0; position < text.length;) {
    const start = text.indexOf('`', position)
    if (start < 0) break
    let end = start + 1
    while (text[end] === '`') end++
    const length = end - start
    const starts = backticksByLength.get(length)
    if (starts) starts.push(start)
    else backticksByLength.set(length, [start])
    position = end
  }
  for (let i = 0; i < text.length;) {
    if (protectedChars[i] || text[i] !== '`' || isEscaped(text, i)) {
      i++
      continue
    }
    let markerEnd = i + 1
    while (text[markerEnd] === '`') markerEnd++
    const markerLength = markerEnd - i
    const starts = backticksByLength.get(markerLength)
    let closing = -1
    if (starts) {
      let low = 0
      let high = starts.length
      while (low < high) {
        const mid = (low + high) >> 1
        if (starts[mid]! < markerEnd) low = mid + 1
        else high = mid
      }
      closing = low < starts.length ? starts[low]! : -1
    }
    if (closing >= 0) {
      protect(i, closing + markerLength)
      i = closing + markerLength
    } else {
      i = markerEnd
    }
  }

  const protectPattern = (pattern: RegExp) => {
    for (const match of text.matchAll(pattern)) {
      const start = match.index
      if (start === undefined) continue
      let overlaps = false
      for (let i = start; i < start + match[0].length; i++) {
        if (protectedChars[i]) {
          overlaps = true
          break
        }
      }
      if (!overlaps) protect(start, start + match[0].length)
    }
  }

  protectPattern(/<!--(?:[\s\S]*?-->|[\s\S]*$)/g)
  protectPattern(/\$\$(?:[\s\S]*?\$\$|[\s\S]*$)/g)
  protectPattern(/\$(?!\s)(?:[^$\\]|\\.)+?(?<!\s)\$/g)

  let commentStart = -1
  for (let index = 0; index < text.length - 1; index++) {
    if (protectedChars[index] || !text.startsWith('%%', index) || isEscaped(text, index)) continue
    if (commentStart < 0) commentStart = index
    else {
      protect(commentStart, index + 2)
      commentStart = -1
    }
    index++
  }
  if (commentStart >= 0) protect(commentStart, text.length)

  lineStart = 0
  while (lineStart < text.length) {
    const newline = text.indexOf('\n', lineStart)
    const lineEnd = newline < 0 ? text.length : newline + 1
    const line = text.slice(lineStart, newline < 0 ? text.length : newline)
    if (/^[ \t]{0,3}\[(?!\^)[^\]\n]+\]:/.test(line)) protect(lineStart, lineEnd)
    lineStart = lineEnd
  }

  const lastCloseParen = text.lastIndexOf(')')
  const bracketStack: Array<{ start: number; image: boolean }> = []
  for (let i = 0; i < text.length; i++) {
    if (protectedChars[i] || isEscaped(text, i)) continue

    if (text.startsWith('[[', i)) {
      const closing = text.indexOf(']]', i + 2)
      if (closing >= 0) {
        const pipe = text.indexOf('|', i + 2)
        const targetEnd = pipe >= 0 && pipe < closing ? pipe : closing
        protect(i, pipe >= 0 && pipe < closing ? targetEnd + 1 : targetEnd)
        protect(closing, closing + 2)
        i = targetEnd - 1
        continue
      }
    }

    if (text[i] === '<' && /[A-Za-z/!?]/.test(text[i + 1] ?? '')) {
      let end = i + 1
      let quote = ''
      while (end < text.length) {
        const ch = text[end]!
        if (quote) {
          if (ch === quote && !isEscaped(text, end)) quote = ''
        } else if (ch === '"' || ch === "'") {
          quote = ch
        } else if (ch === '>') {
          end++
          break
        }
        end++
      }
      if (end <= text.length && end > i + 1 && text[end - 1] === '>') {
        protect(i, end)
        i = end - 1
        continue
      }
    }

    if (text[i] === '[') {
      bracketStack.push({ start: i, image: i > 0 && text[i - 1] === '!' && !isEscaped(text, i - 1) })
      continue
    }
    if (text[i] !== ']' || bracketStack.length === 0) continue

    const opening = bracketStack.pop()!
    const destinationStart = i + 1
    if (text[destinationStart] === '(') {
      if (destinationStart > lastCloseParen) {
        if (opening.image) protect(opening.start - 1, i + 1)
        continue
      }
      let depth = 1
      let quote = ''
      let end = destinationStart + 1
      for (; end < text.length; end++) {
        if (protectedChars[end] || isEscaped(text, end)) continue
        const ch = text[end]!
        if (quote) {
          if (ch === quote) quote = ''
          continue
        }
        if (ch === '"' || ch === "'") {
          quote = ch
          continue
        }
        if (ch === '(') depth++
        else if (ch === ')' && --depth === 0) {
          end++
          break
        }
      }
      if (depth === 0) {
        protect(destinationStart, end)
        if (opening.image) protect(opening.start - 1, end)
        i = end - 1
      } else if (opening.image) {
        protect(opening.start - 1, i + 1)
      }
    } else if (opening.image) {
      protect(opening.start - 1, i + 1)
    }
  }

  protectPattern(/(?:https?|ftp):\/\/[^\s<>]+|mailto:[^\s<>]+|\bwww\.[^\s<>]+/giu)

  let masked = ''
  let copied = 0
  for (let i = 0; i < text.length; i++) {
    if (!protectedChars[i] || text[i] === '\n' || text[i] === '\r') continue
    let end = i + 1
    while (end < text.length && protectedChars[end] && text[end] !== '\n' && text[end] !== '\r') end++
    masked += text.slice(copied, i) + ' '.repeat(end - i)
    copied = end
    i = end - 1
  }
  return copied === 0 ? text : masked + text.slice(copied)
}

export function* iterateBodyTagOccurrences(content: string): Generator<BodyTagOccurrence> {
  const safe = tagSearchText(content)
  for (const match of safe.matchAll(TAG_RE)) {
    const raw = match[2]!
    const name = raw.replace(/[.,\uff0c\u3002;\uff1b:\uff1a!\uff01?\uff1f\u3001·/]+$/u, '')
    if (!name || /^\d+$/.test(name) || name.length > 60) continue
    const hashStart = match.index! + match[1]!.length
    const nameStart = hashStart + 1
    yield { name, hashStart, nameStart, nameEnd: nameStart + name.length }
  }
}

export function bodyTagOccurrences(content: string): BodyTagOccurrence[] {
  return [...iterateBodyTagOccurrences(content)]
}

export function compareTagNames(a: string, b: string): number {
  return TAG_COLLATOR.compare(a, b) || (a < b ? -1 : a > b ? 1 : 0)
}

export function sortTagNames(tags: Iterable<string>): string[] {
  return [...tags].sort(compareTagNames)
}

/**
 * The deduplication key `extractTags` uses: case- and width-insensitive. Listings call this once
 * per tag per keystroke, so the same handful of names are folded over and over; the bounded cache
 * follows the one in lib/fuzzy.ts.
 */
export const TAG_KEY_CACHE_LIMIT = 20_000

export const tagKeyCache = new Map<string, string>()

export function tagKey(name: string): string {
  const hit = tagKeyCache.get(name)
  if (hit !== undefined) return hit
  const key = name.normalize('NFKC').toLocaleLowerCase()
  if (tagKeyCache.size < TAG_KEY_CACHE_LIMIT) tagKeyCache.set(name, key)
  return key
}

export function keyInScope(tag: string, want: string): boolean {
  return tag === want
    || (tag.length > want.length && tag[want.length] === '/' && tag.startsWith(want))
}

/**
 * A tag covers its whole subtree, so filtering or counting `work` also means `work/meeting`.
 * The notes list route spells the same rule in SQL, but `COLLATE NOCASE` only folds ASCII, so a
 * non-ASCII case variant can match here and not there. The offline shell is the stricter side.
 */
export function tagInScope(tagName: string, scope: string): boolean {
  return keyInScope(tagKey(tagName), tagKey(scope))
}

/**
 * Whether two spellings name the same tag. `localeCompare(…, { sensitivity: 'base' })` looks
 * like the same question but also folds German expansions (`ß`/`ss`) and accent equivalences
 * the server's `COLLATE NOCASE` never folds, so it predicts a merge that will not happen.
 */
export function tagNamesEqual(left: string, right: string): boolean {
  return tagKey(left) === tagKey(right)
}

export function notesCarryEveryTag(tagLists: readonly string[], scopes: readonly string[]): boolean {
  const wants = cachedKeys(scopes)
  const tags = cachedKeys(tagLists)
  return wants.every((want) => tags.some((tag) => keyInScope(tag, want)))
}

export function notesCarryAnyTag(tagLists: readonly string[], scopes: readonly string[]): boolean {
  const wants = cachedKeys(scopes)
  const tags = cachedKeys(tagLists)
  return wants.some((want) => tags.some((tag) => keyInScope(tag, want)))
}

export function cachedKeys(names: readonly string[]): string[] {
  const out: string[] = []
  for (const name of names) {
    const key = tagKey(name)
    if (!out.includes(key)) out.push(key)
  }
  return out
}

/**
 * The LIKE pattern for a tag prefix: escapes the two wildcards and the escape character, then
 * appends `%`. Paired with `ESCAPE '\\'` in SQL and with tagInScope() in TypeScript, which spell
 * the same subtree rule for the offline shell.
 */
export function likePattern(value: string): string {
  return `${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`
}

export function extractTags(content: string): string[] {
  const frontMatter = parseFrontMatter(content)
  const out = new Map<string, string>()
  const add = (value: string) => {
    const key = tagKey(value)
    if (!out.has(key)) out.set(key, value)
  }
  for (const tag of [...frontMatterTags(frontMatter.data), ...frontMatterTagAliases(frontMatter.data)]) {
    const normalized = tag.replace(/^#/, '').trim()
    if (isUsableTagName(normalized) && normalized.length <= 60 && !/^\d+$/.test(normalized)) add(normalized)
    if (out.size >= 64) return sortTagNames(out.values())
  }
  for (const occurrence of iterateBodyTagOccurrences(frontMatter.body)) {
    add(occurrence.name)
    if (out.size >= 64) break
  }
  return sortTagNames(out.values())
}

/**
 * A tag list can be separated by ASCII or by the full-width punctuation a Chinese keyboard
 * produces. YAML only splits a flow sequence on the ASCII comma, so `tags: [a\uFF0Cb]` reaches us as
 * the single item `a\uFF0Cb`; splitting here is what stops that becoming one bogus tag.
 */
export const TAG_LIST_SEPARATOR = /[,\uFF0C\u3001;\uFF1B\s]+/

export function isUsableTagName(name: string): boolean {
  return name.length > 0 && !/[\s#]/.test(name) && !/[,\uFF0C\u3001;\uFF1B]/.test(name)
}

/**
 * A tag-shaped front-matter alias marks the note as that tag's page (the shape Tag Wrangler
 * uses), so it has to reach the tag list the same way `tags:` does. Plain aliases keep their
 * spaces and are dropped by `isUsableTagName` a few lines later, never by this filter.
 */
export function frontMatterTagAliases(data: Record<string, unknown>): string[] {
  const collected: unknown[] = []
  for (const [key, value] of Object.entries(data)) {
    if (!/^alias(?:es)?$/i.test(key)) continue
    if (Array.isArray(value)) collected.push(...value)
    else if (typeof value === 'string') collected.push(...value.split(/[,\n]/))
  }
  return collected
    .filter((item): item is string => typeof item === 'string')
    .map((item) => item.trim())
    .filter((item) => item.startsWith('#'))
}

export function frontMatterTags(data: Record<string, unknown>): string[] {
  const value = data.tags ?? data.tag
  const raw = Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : typeof value === 'string'
      ? [value.replace(/^\[|\]$/g, '')]
      : []
  return raw.flatMap((item) => item.split(TAG_LIST_SEPARATOR)).map((item) => item.trim()).filter(Boolean)
}
