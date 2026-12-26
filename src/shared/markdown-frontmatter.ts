/** Markdown frontmatter parsing and rewriting utilities. */
import { isSeq, parseDocument, Scalar } from 'yaml'
import { frontMatterTags, tagNamesEqual } from './markdown-tags'
export interface FrontMatterResult {
  body: string
  data: Record<string, unknown>
  raw: string

  lineOffset: number
  errors: string[]
}

export const FRONT_MATTER_LIMIT = 64 * 1024

export const UTF8_ENCODER = new TextEncoder()

/**
 * The prefix of a note that can hold front matter: the opening delimiter, the block (bounded by
 * FRONT_MATTER_LIMIT), and a small slack for the byte-vs-character difference. Callers that only
 * display properties can parse this prefix instead of copying a multi-megabyte body on each key.
 */
export function frontMatterHead(content: string): string {
  const start = content.charCodeAt(0) === 0xFEFF ? 1 : 0
  if (!content.startsWith('---', start)) return ''
  return content.slice(0, FRONT_MATTER_LIMIT + 64)
}

export function parseFrontMatter(text: string): FrontMatterResult {
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text
  if (!/^---[ \t]*(?:\r?\n|$)/.test(source)) {
    return { body: source, data: {}, raw: '', lineOffset: 0, errors: [] }
  }

  // Walk the opening block line by line with indexOf instead of splitting the whole document:
  // the body of a large note never needs to be copied just to learn where front matter ends.
  const rawLines: string[] = []
  let closing = -1
  let bodyStart = source.length
  let bytes = 0
  let lineStart = 0
  let separatorBytes = 0
  for (let index = 0; lineStart <= source.length; index++) {
    const newline = source.indexOf('\n', lineStart)
    const rawEnd = newline < 0 ? source.length : newline
    const hasCr = newline >= 0 && rawEnd > lineStart && source.charCodeAt(rawEnd - 1) === 13
    const lineEnd = hasCr ? rawEnd - 1 : rawEnd
    const line = source.slice(lineStart, lineEnd)
    bytes += (index === 0 ? 0 : separatorBytes) + UTF8_ENCODER.encode(line).byteLength
    if (bytes > FRONT_MATTER_LIMIT) {
      return {
        body: source,
        data: {},
        raw: '',
        lineOffset: 0,
        errors: ['Front Matter exceeds the 64 KiB safety limit'],
      }
    }
    if (index > 0 && /^(?:---|\.\.\.)[ \t]*$/.test(line)) {
      closing = index
      bodyStart = newline < 0 ? source.length : newline + 1
      break
    }
    if (index > 0) rawLines.push(line)
    if (newline < 0) break
    separatorBytes = hasCr ? 2 : 1
    lineStart = newline + 1
  }
  if (closing < 0) return { body: source, data: {}, raw: '', lineOffset: 0, errors: [] }

  const raw = rawLines.join('\n')
  const rest = source.slice(bodyStart)
  // CRLF documents used to be rebuilt with LF joins; keep that normalization only when needed so
  // LF bodies (the common case) are sliced without allocating a line array.
  const body = rest.includes('\r') ? rest.split(/\r?\n/).join('\n') : rest
  try {
    const document = parseDocument(raw, {
      prettyErrors: false,
      uniqueKeys: true,
    })
    const errors = document.errors.map((error) => error.message)
    if (errors.length) {
      return {
        body,
        data: {},
        raw,
        lineOffset: closing + 1,
        errors,
      }
    }
    const value = document.toJS({ maxAliasCount: 20 }) as unknown
    const data = isPlainRecord(value) ? value : {}
    if (value != null && !isPlainRecord(value)) {
      errors.push('Front Matter root must be a YAML mapping')
    }
    return {
      body,
      data,
      raw,
      lineOffset: closing + 1,
      errors,
    }
  } catch (error) {
    return {
      body,
      data: {},
      raw,
      lineOffset: closing + 1,
      errors: [error instanceof Error ? error.message : String(error)],
    }
  }
}

export function splitFrontMatter(text: string): { body: string; meta: Record<string, string> } {
  const parsed = parseFrontMatter(text)
  const meta: Record<string, string> = {}
  for (const [key, value] of Object.entries(parsed.data)) {
    if (value == null) continue
    if (typeof value === 'string') meta[key] = value
    else if (typeof value === 'number' || typeof value === 'boolean') meta[key] = String(value)
    else meta[key] = JSON.stringify(value)
  }
  return { body: parsed.body, meta }
}

export function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

/**
 * `yaml` pads flow collections by default, so a round-trip would rewrite the user's own
 * `tags: [a, b]` into `tags: [ a, b ]` on every property edit.
 */
export function stringifyFrontMatter(document: FrontMatterDocument): string {
  return document.toString({ flowCollectionPadding: false }).replace(/\n$/, '')
}

/**
 * What a property can hold. The list case is deliberately not `string[]`: a note that says
 * `nums: [1, 2]` has numbers in it, and a run that adds a third item must not rewrite the first two
 * as text. The reader sees the difference in the properties panel, which colors and sorts by type.
 */
export type FrontMatterListItem = string | number | boolean

export type FrontMatterValue = string | number | boolean | FrontMatterListItem[]

export type FrontMatterDocument = ReturnType<typeof parseDocument>

export function setFrontMatterValue(
  content: string,
  key: string,
  value: FrontMatterValue,
): string {
  return rewriteFrontMatter(content, (document) => {
    document.set(key, value)
    return true
  })
}

export function deleteFrontMatterValue(content: string, key: string): string {
  return rewriteFrontMatter(content, (document) => {
    if (!document.has(key)) return false
    document.delete(key)
    return true
  })
}

/** The note title a front matter `title` property declares, or undefined when it declares none. */
export function frontMatterTitleOf(content: string): string | undefined {
  const parsed = parseFrontMatter(content)
  const title = parsed.data.title
  if (typeof title === 'string') return title
  if (typeof title === 'number') return String(title)
  if (title === null && Object.prototype.hasOwnProperty.call(parsed.data, 'title')) return ''
  return undefined
}

/**
 * Rewrite the note's existing front matter `title` property, or return null when the note has no
 * front matter, never declared one, or already carries the same title. Renaming a plain note must
 * not bolt a metadata block onto it.
 */
export function rewriteFrontMatterTitle(content: string, title: string): string | null {
  const parsed = parseFrontMatter(content)
  if (!parsed.lineOffset || parsed.errors.length) return null
  if (!Object.prototype.hasOwnProperty.call(parsed.data, 'title')) return null
  const next = setFrontMatterValue(content, 'title', title)
  return next === content ? null : next
}

/**
 * The title a body edit just declared for itself, or null to leave the note's title alone. Only a
 * *change* in the front matter `title` counts: comparing against the previous content is what stops
 * a note whose title was renamed while the property stayed behind from snapping back on the next
 * keystroke.
 */
export function adoptedFrontMatterTitle(previous: string, next: string): string | null {
  const title = frontMatterTitleOf(next)
  if (title === undefined || title === frontMatterTitleOf(previous)) return null
  return title
}

export function renameFrontMatterValue(content: string, from: string, to: string): string {
  if (!from || from === to) return content
  return rewriteFrontMatter(content, (document) => {
    if (!document.has(from) || document.has(to)) return false
    document.set(to, document.get(from))
    document.delete(from)
    return true
  })
}

/**
 * Add a tag to the note's front matter `tags` list, creating the property when
 * it is missing. Returns `content` untouched when there is no front matter to
 * write into, when the tag is blank, or when the note already carries it. An
 * existing flow list keeps its flow spelling, so the default template's
 * `tags: []` becomes `tags: [daily]` rather than three rewritten lines.
 */
export function appendFrontMatterTag(content: string, tag: string): string {
  const parsed = parseFrontMatter(content)
  if (!parsed.lineOffset || parsed.errors.length) return content
  const clean = tag.trim().replace(/^#/, '').trim()
  if (!clean) return content
  const known = frontMatterTags(parsed.data)
    .map((item) => item.replace(/^#/, '').trim())
    .filter(Boolean)
  if (known.some((item) => tagNamesEqual(item, clean))) return content
  const key = !Object.prototype.hasOwnProperty.call(parsed.data, 'tags') &&
    Object.prototype.hasOwnProperty.call(parsed.data, 'tag')
    ? 'tag'
    : 'tags'
  return rewriteFrontMatter(content, (document) => {
    const next = [...known, clean]
    const node = document.get(key, true)
    if (isSeq(node)) node.items = next.map((item) => new Scalar(item))
    else document.set(key, next)
    return true
  })
}

export function rewriteFrontMatter(
  content: string,
  mutate: (document: FrontMatterDocument) => boolean,
): string {
  const parsed = parseFrontMatter(content)
  if (parsed.errors.length) return content
  const document = parseDocument(parsed.raw, { prettyErrors: false, uniqueKeys: true })
  if (document.errors.length) return content
  if (!mutate(document)) return content
  const lines = content.split('\n')
  const body = lines.slice(parsed.lineOffset)
  const remaining = document.toJS({ maxAliasCount: 20 }) as unknown
  if (remaining === null || remaining === undefined
    || (isPlainRecord(remaining) && !Object.keys(remaining).length)) {
    return body.join('\n')
  }
  const serialized = stringifyFrontMatter(document)
  if (!serialized.trim()) return body.join('\n')
  const opening = parsed.lineOffset ? lines[0] ?? '---' : '---'
  const closing = parsed.lineOffset ? lines[parsed.lineOffset - 1] ?? '---' : '---'
  return [opening, ...serialized.split('\n'), closing, ...body].join('\n')
}
