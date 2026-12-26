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

export function parseFrontMatter(text: string): FrontMatterResult {
  const source = text.startsWith('\uFEFF') ? text.slice(1) : text
  if (!/^---[ \t]*(?:\r?\n|$)/.test(source)) {
    return { body: source, data: {}, raw: '', lineOffset: 0, errors: [] }
  }

  const lines = source.split(/\r?\n/)
  const separators = source.match(/\r?\n/g) ?? []
  let closing = -1
  let bytes = UTF8_ENCODER.encode(lines[0]!).byteLength
  for (let index = 1; index < lines.length; index++) {
    bytes += UTF8_ENCODER.encode(separators[index - 1] ?? '').byteLength
    bytes += UTF8_ENCODER.encode(lines[index]!).byteLength
    if (bytes > FRONT_MATTER_LIMIT) {
      return {
        body: source,
        data: {},
        raw: '',
        lineOffset: 0,
        errors: ['Front Matter exceeds the 64 KiB safety limit'],
      }
    }
    if (/^(?:---|\.\.\.)[ \t]*$/.test(lines[index]!)) {
      closing = index
      break
    }
  }
  if (closing < 0) return { body: source, data: {}, raw: '', lineOffset: 0, errors: [] }

  const raw = lines.slice(1, closing).join('\n')
  try {
    const document = parseDocument(raw, {
      prettyErrors: false,
      uniqueKeys: true,
    })
    const errors = document.errors.map((error) => error.message)
    if (errors.length) {
      return {
        body: lines.slice(closing + 1).join('\n'),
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
      body: lines.slice(closing + 1).join('\n'),
      data,
      raw,
      lineOffset: closing + 1,
      errors,
    }
  } catch (error) {
    return {
      body: lines.slice(closing + 1).join('\n'),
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
