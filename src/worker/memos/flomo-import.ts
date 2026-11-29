import { ElementType, parseDocument } from 'htmlparser2'
import type { MemoExportManifest } from '@shared/memos/export'

export interface FlomoMemo {
  uid: string
  content: string
  tags: string[]
  createdAt: number
  updatedAt: number
}

export interface ParsedFlomoArchive {
  manifest: MemoExportManifest
  memos: FlomoMemo[]
  warnings: string[]
}

interface HtmlNode {
  type: string
  name?: string
  data?: unknown
  attribs?: Record<string, string>
  children?: HtmlNode[]
}

function children(node: HtmlNode): HtmlNode[] {
  return node.children ?? []
}

function descendants(node: HtmlNode): HtmlNode[] {
  const result: HtmlNode[] = []
  for (const child of children(node)) {
    if (child.type === ElementType.Tag) {
      result.push(child)
      result.push(...descendants(child))
    } else if (children(child).length) {
      result.push(...descendants(child))
    }
  }
  return result
}

function hasClass(element: HtmlNode, name: string): boolean {
  return (element.attribs?.class ?? '').split(/\s+/).includes(name)
}

function plainText(node: HtmlNode): string {
  if (node.type === ElementType.Text) return 'data' in node ? String(node.data) : ''
  if (node.type === ElementType.Tag && node.name === 'br') return '\n'
  return children(node).map(plainText).join('')
}

function safeUrl(value: string): string {
  return /^https?:\/\//i.test(value) ? value : ''
}

function htmlToMarkdown(node: HtmlNode): string {
  if (node.type === ElementType.Text) return 'data' in node ? String(node.data) : ''
  if (node.type !== ElementType.Tag) return children(node).map(htmlToMarkdown).join('')
  const element = node
  const inner = children(element).map(htmlToMarkdown).join('')
  switch (element.name) {
    case 'br':
      return '\n'
    case 'a': {
      const href = safeUrl(element.attribs?.href ?? '')
      return href ? `[${inner}](${href})` : inner
    }
    case 'img': {
      const src = safeUrl(element.attribs?.src ?? '')
      return src ? `![${element.attribs?.alt ?? ''}](${src})` : ''
    }
    case 'strong':
    case 'b':
      return inner ? `**${inner}**` : ''
    case 'em':
    case 'i':
      return inner ? `*${inner}*` : ''
    case 'code':
      return inner ? `\`${inner}\`` : ''
    case 'p':
    case 'div':
    case 'section':
    case 'li':
      return inner ? `${inner}\n` : ''
    default:
      return inner
  }
}

function cleanContent(value: string): string {
  return value
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function parseTime(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.floor(value > 1_000_000_000_000 ? value / 1000 : value)
  }
  if (typeof value !== 'string' || !value.trim()) return null
  const raw = value.trim()
  if (/^\d+(?:\.\d+)?$/.test(raw)) return parseTime(Number(raw))
  const chinese = /^(\d{4})\u5e74(\d{1,2})\u6708(\d{1,2})\u65e5(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(raw)
  if (chinese) {
    const [, year, month, day, hour = '0', minute = '0', second = '0'] = chinese
    return Date.UTC(Number(year), Number(month) - 1, Number(day), Number(hour), Number(minute), Number(second)) / 1000
  }
  const normalized = /^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}(?::\d{2})?$/.test(raw)
    ? `${raw.replace(' ', 'T')}Z`
    : raw
  const parsed = Date.parse(normalized)
  return Number.isNaN(parsed) ? null : Math.floor(parsed / 1000)
}

function normalizeTags(value: unknown): string[] {
  const values = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[\s,\uff0c]+/)
      : []
  const tags: string[] = []
  for (const entry of values) {
    if (typeof entry !== 'string') continue
    const tag = entry.trim().replace(/^#+/, '').replace(/[/\-_\u00B7]+$/u, '')
    if (!tag || tags.includes(tag)) continue
    tags.push(tag)
  }
  return tags
}

function deterministicUid(content: string, createdAt: number, index: number): string {
  const input = `${createdAt}\n${index}\n${content}`
  let first = 0xcbf29ce484222325n
  let second = 0x84222325cbf29ce4n
  for (let offset = 0; offset < input.length; offset += 1) {
    const code = input.charCodeAt(offset)
    first ^= BigInt(code)
    first = BigInt.asUintN(64, first * 0x100000001b3n)
    second ^= BigInt(code + offset)
    second = BigInt.asUintN(64, second * 0x100000001b3n)
  }
  return `${first.toString(16).padStart(16, '0')}${second.toString(16).padStart(10, '0')}`.slice(0, 26)
}

function makeMemo(value: Record<string, unknown>, index: number, fallbackTime: number): FlomoMemo | null {
  const content = cleanContent(typeof value.content === 'string' ? value.content : '')
  if (!content) return null
  const createdAt = parseTime(value.created_at ?? value.createdAt ?? value.time ?? value.timestamp) ?? fallbackTime
  const updatedAt = parseTime(value.updated_at ?? value.updatedAt) ?? createdAt
  const sourceId = value.id ?? value.uid ?? value.memo_id
  const uid = typeof sourceId === 'string' && /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,34}[a-zA-Z0-9])?$/.test(sourceId)
    ? sourceId
    : deterministicUid(content, createdAt, index)
  const tags = normalizeTags(value.tags)
  const withTags = tags.length ? `${content}\n\n${tags.map((tag) => `#${tag}`).join(' ')}` : content
  return { uid, content: withTags, tags, createdAt, updatedAt }
}

function manifest(memos: FlomoMemo[]): MemoExportManifest {
  const exportTime = new Date().toISOString().replace(/\.\d{3}Z$/, 'Z')
  return {
    format: 'memos-export',
    formatVersion: '1.0',
    generator: { name: 'flomo', version: '1.0' },
    exportTime,
    scope: { kind: 'USER', user: { username: 'flomo' } },
    counts: { memos: memos.length, attachments: 0 },
  }
}

export function parseFlomoHtml(html: string): ParsedFlomoArchive {
  const document = parseDocument(html, { decodeEntities: true })
  const memos: FlomoMemo[] = []
  const warnings: string[] = []
  const fallbackTime = Math.floor(Date.now() / 1000)
  for (const element of descendants(document)) {
    if (!hasClass(element, 'memo')) continue
    const nested = descendants(element)
    const contentNode = nested.find((node) => hasClass(node, 'content'))
    const timeNode = nested.find((node) => hasClass(node, 'time'))
    const tagsNode = nested.find((node) => hasClass(node, 'tags') || hasClass(node, 'tag'))
    const rawTime = timeNode?.attribs?.datetime ?? timeNode?.attribs?.['data-time'] ?? plainText(timeNode ?? element)
    const createdAt = parseTime(rawTime) ?? fallbackTime
    const record: Record<string, unknown> = {
      content: contentNode ? cleanContent(htmlToMarkdown(contentNode)) : '',
      created_at: createdAt,
      tags: tagsNode ? normalizeTags(plainText(tagsNode)) : normalizeTags((element.attribs?.['data-tags'] ?? '').split(',')),
    }
    const memo = makeMemo(record, memos.length, fallbackTime)
    if (memo) memos.push(memo)
    if (nested.some((node) => hasClass(node, 'files') || node.name === 'img')) {
      warnings.push('Flomo attachment URLs were preserved as Markdown links; files were not downloaded.')
    }
  }
  if (!memos.length) throw new Error('No flomo memo records were found')
  return { manifest: manifest(memos), memos, warnings }
}

export function parseFlomoJson(text: string): ParsedFlomoArchive {
  const parsed = JSON.parse(text) as unknown
  const rows = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object' && Array.isArray((parsed as { memos?: unknown }).memos)
      ? (parsed as { memos: unknown[] }).memos
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { data?: unknown }).data)
        ? (parsed as { data: unknown[] }).data
        : null
  if (!rows) throw new Error('No flomo memo records were found')
  const fallbackTime = Math.floor(Date.now() / 1000)
  const memos: FlomoMemo[] = []
  const warnings: string[] = []
  for (const [index, row] of rows.entries()) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue
    const memo = makeMemo(row as Record<string, unknown>, index, fallbackTime)
    if (memo) memos.push(memo)
    if (Array.isArray((row as { files?: unknown }).files) || Array.isArray((row as { images?: unknown }).images)) {
      warnings.push('Flomo attachment references were not downloaded; only memo text and tags were imported.')
    }
  }
  if (!memos.length) throw new Error('No flomo memo records were found')
  return { manifest: manifest(memos), memos, warnings }
}
