import { ApiError } from '../../lib/errors'
import {
  ICON_SVG_ATTRIBUTE_NAMES,
  ICON_SVG_FORBIDDEN_VALUE,
  ICON_SVG_ID_PATTERN,
  ICON_SVG_NAMESPACE,
  ICON_SVG_TAG_NAMES,
  ICON_SVG_URL_REFERENCE,
  ICON_SVG_XLINK_NAMESPACE,
} from '@shared/development/icons/svg-policy'

const MAX_DEPTH = 64
const MAX_ELEMENTS = 5000
const MAX_ATTRIBUTES = 64
const MAX_ATTRIBUTE_LENGTH = 64 * 1024
const MAX_TEXT_LENGTH = 512 * 1024
const ENTITY_PATTERN = /^&(amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);/
const CONTROL_PATTERN = /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/
const NUMERIC_VIEWBOX = /^-?\d+(?:\.\d+)? -?\d+(?:\.\d+)? -?\d+(?:\.\d+)? -?\d+(?:\.\d+)?$/

interface ParsedAttribute {
  name: string
  value: string
}

interface ParsedElement {
  name: string
  attrs: ParsedAttribute[]
  children: (ParsedElement | string)[]
}

interface ParsedDocument {
  root: ParsedElement
  ids: Set<string>
  hrefReferences: string[]
}

function reject(message: string, status: 400 | 413 = 400, code: 'icons_svg_rejected' | 'icons_file_too_large' = 'icons_svg_rejected'): never {
  throw new ApiError(status, code, message)
}

function isNameStart(char: string | undefined): boolean {
  return char !== undefined && /[A-Za-z]/.test(char)
}

function isNameChar(char: string): boolean {
  return /[A-Za-z0-9_:.-]/.test(char)
}

function decodeEntities(value: string): string {
  if (!value.includes('&')) return value
  let result = ''
  let index = 0
  while (index < value.length) {
    const amp = value.indexOf('&', index)
    if (amp < 0) {
      result += value.slice(index)
      break
    }
    result += value.slice(index, amp)
    const match = ENTITY_PATTERN.exec(value.slice(amp))
    if (!match) reject('The SVG contains an unsupported entity')
    const body = match[1] ?? ''
    if (body === 'amp') result += '&'
    else if (body === 'lt') result += '<'
    else if (body === 'gt') result += '>'
    else if (body === 'quot') result += '"'
    else if (body === 'apos') result += "'"
    else {
      const hex = body.startsWith('#x')
      const codePoint = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10)
      if (!Number.isFinite(codePoint) || codePoint <= 0 || codePoint > 0x10ffff || (codePoint >= 0xd800 && codePoint <= 0xdfff)) {
        reject('The SVG contains an invalid character reference')
      }
      result += String.fromCodePoint(codePoint)
    }
    index = amp + match[0].length
  }
  return result
}

function checkDecoded(value: string): string {
  if (CONTROL_PATTERN.test(value)) reject('The SVG contains a control character')
  if (ICON_SVG_FORBIDDEN_VALUE.test(value)) reject('The SVG contains an unsafe URL')
  return value
}

function validateUrlReferences(value: string): void {
  for (const match of value.matchAll(ICON_SVG_URL_REFERENCE)) {
    const target = (match[2] ?? '').trim()
    if (!target.startsWith('#')) reject('The SVG contains an external URL reference')
  }
}

function readAttributeValue(input: string, start: number): { value: string; next: number } {
  const quote = input[start]
  if (quote !== '"' && quote !== "'") reject('The SVG attribute must be quoted')
  let cursor = start + 1
  const valueStart = cursor
  while (cursor < input.length) {
    const char = input[cursor]
    if (char === '<') reject('The SVG contains an unsupported element')
    if (char === quote) break
    cursor += 1
  }
  if (cursor >= input.length) reject('The SVG attribute is not closed')
  const raw = input.slice(valueStart, cursor)
  if (raw.length > MAX_ATTRIBUTE_LENGTH) reject('The SVG attribute is too long')
  return { value: checkDecoded(decodeEntities(raw)), next: cursor + 1 }
}

function parseSvg(input: string): ParsedDocument {
  let index = 0
  const length = input.length
  let root: ParsedElement | null = null
  const stack: ParsedElement[] = []
  const ids = new Set<string>()
  const hrefReferences: string[] = []
  let elements = 0

  if (input.startsWith('<?xml')) {
    const end = input.indexOf('?>')
    if (end < 0) reject('The SVG declaration is not closed')
    const declaration = input.slice(0, end + 2)
    if (!/^<\?xml(?:\s|\?>)/.test(declaration) || declaration.slice(2, end).includes('<')) reject('The SVG declaration is not valid')
    index = end + 2
  }

  while (index < length) {
    if (input[index] !== '<') {
      const next = input.indexOf('<', index)
      const end = next < 0 ? length : next
      const rawText = input.slice(index, end)
      if (rawText.length > MAX_TEXT_LENGTH) reject('The SVG text is too long')
      const text = checkDecoded(decodeEntities(rawText))
      const top = stack[stack.length - 1] ?? null
      if (top) top.children.push(text)
      else if (text.trim()) reject('The SVG contains text outside the root element')
      index = end
      continue
    }

    if (input.startsWith('<!--', index)) {
      const end = input.indexOf('-->', index + 4)
      if (end < 0) reject('The SVG has an unclosed comment')
      index = end + 3
      continue
    }
    if (input.startsWith('<!', index)) reject('The SVG contains a forbidden declaration')
    if (input.startsWith('<?', index)) reject('The SVG contains a processing instruction')

    const closing = input[index + 1] === '/'
    let cursor = index + (closing ? 2 : 1)
    if (!isNameStart(input[cursor])) reject('The SVG contains an unsupported element')
    const nameStart = cursor
    while (cursor < length && isNameChar(input[cursor]!)) cursor += 1
    const rawName = input.slice(nameStart, cursor)
    const tagName = ICON_SVG_TAG_NAMES[rawName.toLowerCase()]
    if (!tagName) reject('The SVG contains an unsupported element')

    if (closing) {
      while (cursor < length && /\s/.test(input[cursor]!)) cursor += 1
      if (input[cursor] !== '>') reject('The SVG is not well formed')
      const open = stack.pop()
      if (!open || open.name !== tagName) reject('The SVG is not well formed')
      index = cursor + 1
      continue
    }

    if (!root && stack.length === 0 && tagName !== 'svg') reject('The SVG root element is missing')
    elements += 1
    if (elements > MAX_ELEMENTS) reject('The SVG has too many elements')
    if (stack.length >= MAX_DEPTH) reject('The SVG is nested too deeply')

    const attrs: ParsedAttribute[] = []
    const seen = new Set<string>()
    let selfClosing = false
    while (true) {
      while (cursor < length && /\s/.test(input[cursor]!)) cursor += 1
      if (cursor >= length) reject('The SVG is not well formed')
      const token = input[cursor]!
      if (token === '>') {
        cursor += 1
        break
      }
      if (token === '/') {
        if (input[cursor + 1] !== '>') reject('The SVG has malformed tag syntax')
        cursor += 2
        selfClosing = true
        break
      }
      if (!/[A-Za-z_:]/.test(token)) reject('The SVG has malformed tag syntax')
      const attrStart = cursor
      while (cursor < length && isNameChar(input[cursor]!)) cursor += 1
      const rawAttr = input.slice(attrStart, cursor)
      const lowerAttr = rawAttr.toLowerCase()
      if (lowerAttr.startsWith('on')) reject('The SVG contains an event handler')
      const attrName = ICON_SVG_ATTRIBUTE_NAMES[lowerAttr]
      if (!attrName) reject('The SVG contains an unsupported attribute')
      if (seen.has(lowerAttr)) reject('The SVG repeats an attribute')
      if (attrs.length >= MAX_ATTRIBUTES) reject('The SVG has too many attributes')
      seen.add(lowerAttr)
      while (cursor < length && /\s/.test(input[cursor]!)) cursor += 1
      if (input[cursor] !== '=') reject('The SVG attribute is not valid')
      cursor += 1
      while (cursor < length && /\s/.test(input[cursor]!)) cursor += 1
      const parsed = readAttributeValue(input, cursor)
      cursor = parsed.next
      const value = parsed.value

      if (attrName === 'xmlns' && value !== ICON_SVG_NAMESPACE) reject('The SVG namespace is not valid')
      if (attrName === 'xmlns:xlink' && value !== ICON_SVG_XLINK_NAMESPACE) reject('The SVG namespace is not valid')
      if (attrName === 'id') {
        if (!ICON_SVG_ID_PATTERN.test(value)) reject('The SVG contains an invalid id')
        ids.add(value)
      }
      if (attrName === 'href' || attrName === 'xlink:href') {
        if (!value.startsWith('#') || value.length < 2) reject('The SVG contains an external reference')
        hrefReferences.push(value.slice(1))
      }
      validateUrlReferences(value)
      attrs.push({ name: attrName, value })
    }

    const element: ParsedElement = { name: tagName, attrs, children: [] }
    if (stack.length > 0) stack[stack.length - 1]!.children.push(element)
    else if (root) reject('The SVG must have a single root element')
    else root = element
    if (!selfClosing) stack.push(element)
    index = cursor
  }

  if (!root) reject('The SVG root element is missing')
  if (stack.length > 0) reject('The SVG is not well formed')
  if (root.name !== 'svg') reject('The SVG root element is missing')
  if (!root.attrs.some((attr) => attr.name === 'xmlns')) root.attrs.unshift({ name: 'xmlns', value: ICON_SVG_NAMESPACE })
  for (const target of hrefReferences) {
    if (!ids.has(target)) reject('The SVG references an unknown element')
  }
  return { root, ids, hrefReferences }
}

function escapeText(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

function escapeAttribute(value: string): string {
  return escapeText(value).replace(/"/g, '&quot;')
}

function serializeElement(element: ParsedElement): string {
  const attrs = element.attrs.map((attr) => ` ${attr.name}="${escapeAttribute(attr.value)}"`).join('')
  const children = element.children.map((child) => (typeof child === 'string' ? escapeText(child) : serializeElement(child))).join('')
  return children ? `<${element.name}${attrs}>${children}</${element.name}>` : `<${element.name}${attrs}/>`
}

export function sanitizeSvgText(input: string, maxBytes: number): string {
  const text = input.trim()
  if (!text) reject('The SVG is empty')
  if (new TextEncoder().encode(text).byteLength > maxBytes) reject('The SVG is too large', 413, 'icons_file_too_large')
  const parsed = parseSvg(text)
  return serializeElement(parsed.root)
}

export type SvgOptimizeMode = 'safe' | 'aggressive'

const ROUNDED_ATTRS = new Set([
  'width', 'height', 'x', 'y', 'x1', 'y1', 'x2', 'y2', 'cx', 'cy', 'r', 'rx', 'ry',
  'fill-opacity', 'stroke-opacity', 'opacity', 'stroke-width', 'stroke-miterlimit', 'stroke-dashoffset',
  'offset', 'stop-opacity', 'flood-opacity', 'stddeviation', 'dx', 'dy', 'k1', 'k2', 'k3', 'k4', 'radius',
])
const PATH_LIKE_ATTRS = new Set(['d', 'points', 'transform', 'gradienttransform', 'stroke-dasharray'])
const DROPPED_ATTRS = new Set(['aria-hidden', 'focusable'])

function roundDimension(raw: string): string {
  const value = Number(raw)
  if (!Number.isFinite(value)) return raw
  const rounded = Number(value.toFixed(2))
  return String(Object.is(rounded, -0) ? 0 : rounded)
}

function optimizeAttributeValue(name: string, value: string): string {
  const lower = name.toLowerCase()
  const trimmed = value.trim().replace(/\s+/g, ' ')
  if (PATH_LIKE_ATTRS.has(lower)) {
    return trimmed.replace(/-?\d+(?:\.\d+)?(?:e[-+]?\d+)?/gi, (match) => roundDimension(match))
  }
  if (ROUNDED_ATTRS.has(lower) && /^-?\d+(?:\.\d+)?(?:e[-+]?\d+)?$/i.test(trimmed)) return roundDimension(trimmed)
  return trimmed
}

function optimizeElement(element: ParsedElement, mode: SvgOptimizeMode): boolean {
  if (mode === 'aggressive' && (element.name === 'title' || element.name === 'desc')) return false
  element.attrs = element.attrs
    .filter((attr) => !(mode === 'aggressive' && DROPPED_ATTRS.has(attr.name.toLowerCase())))
    .map((attr) => ({ name: attr.name, value: optimizeAttributeValue(attr.name, attr.value) }))
  const children = element.children.filter((child) => (typeof child === 'string' ? true : optimizeElement(child, mode)))
  element.children = children
  if (element.name === 'g' && element.attrs.length === 0 && element.children.length === 0) return false
  return true
}

export function optimizeSvgText(input: string, maxBytes: number, mode: SvgOptimizeMode = 'safe'): { svg: string; before: number; after: number } {
  const before = new TextEncoder().encode(input).byteLength
  if (before > maxBytes) reject('The SVG is too large', 413, 'icons_file_too_large')
  const parsed = parseSvg(input)
  optimizeElement(parsed.root, mode)
  const svg = serializeElement(parsed.root)
  const after = new TextEncoder().encode(svg).byteLength
  if (after > maxBytes) reject('The SVG is too large', 413, 'icons_file_too_large')
  return { svg, before, after }
}

export interface SvgGeometry {
  width: number | null
  height: number | null
  viewBox: string | null
}

function parseLength(value: string | undefined): number | null {
  if (!value) return null
  const match = /^\s*(\d+(?:\.\d+)?)(?:px)?\s*$/.exec(value)
  if (!match) return null
  const parsed = Number(match[1])
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 16384 ? Math.round(parsed) : null
}

/** Reads the root geometry from an already-sanitized, canonical SVG string. */
export function readSvgGeometry(svg: string): SvgGeometry {
  const open = /^<svg\b([^>]*)>/.exec(svg.trim())
  if (!open) return { width: null, height: null, viewBox: null }
  const attrs = new Map<string, string>()
  for (const match of open[1]!.matchAll(/([A-Za-z:]+)="([^"]*)"/g)) attrs.set(match[1]!, match[2] ?? '')
  const viewBoxRaw = attrs.get('viewBox') ?? ''
  const viewBox = NUMERIC_VIEWBOX.test(viewBoxRaw) ? viewBoxRaw.trim() : null
  let width = parseLength(attrs.get('width'))
  let height = parseLength(attrs.get('height'))
  if ((!width || !height) && viewBox) {
    const parts = viewBox.split(/\s+/).map(Number)
    const boxWidth = parts[2] ?? 0
    const boxHeight = parts[3] ?? 0
    if (boxWidth > 0 && boxHeight > 0) {
      width = width ?? Math.round(boxWidth)
      height = height ?? Math.round(boxHeight)
    }
  }
  return { width, height, viewBox }
}
export type SvgTransformMode = 'stroke' | 'fill' | 'multi'

export interface SvgTransformOptions {
  mode: SvgTransformMode
  color: string
  stroke: number
  size?: number
}

const SAFE_TRANSFORM_COLOR = /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\([\d\s.,%/deg]+\)|oklch\([\d\s.,%/deg]+\)|currentColor)$/

function transformColor(value: string): string {
  return value === 'currentColor' ? '#111827' : value
}

function setAttribute(element: ParsedElement, name: string, value: string): void {
  const existing = element.attrs.find((attr) => attr.name.toLowerCase() === name.toLowerCase())
  if (existing) existing.value = value
  else element.attrs.push({ name, value })
}

function removeAttribute(element: ParsedElement, name: string): void {
  element.attrs = element.attrs.filter((attr) => attr.name.toLowerCase() !== name.toLowerCase())
}

function getAttribute(element: ParsedElement, name: string): string | undefined {
  return element.attrs.find((attr) => attr.name.toLowerCase() === name.toLowerCase())?.value
}

function transformElementColors(element: ParsedElement, options: SvgTransformOptions, color: string): void {
  if (element.name !== 'svg') {
    const fill = getAttribute(element, 'fill')
    if (fill !== undefined) {
      const lower = fill.trim().toLowerCase()
      const none = lower === 'none' || lower === 'transparent'
      if (none) {
        if (options.mode === 'fill') removeAttribute(element, 'fill')
      } else if (options.mode === 'stroke' || options.mode === 'fill') setAttribute(element, 'fill', color)
      else if (lower === 'currentcolor') setAttribute(element, 'fill', color)
    }
    const stroke = getAttribute(element, 'stroke')
    if (stroke !== undefined) {
      const lower = stroke.trim().toLowerCase()
      const none = lower === 'none' || lower === 'transparent'
      if (none) {
        if (options.mode === 'stroke') removeAttribute(element, 'stroke')
      } else if (options.mode === 'stroke') setAttribute(element, 'stroke', color)
      else if (options.mode === 'fill') setAttribute(element, 'stroke', 'none')
      else if (lower === 'currentcolor') setAttribute(element, 'stroke', color)
    }
    if (options.mode === 'stroke') setAttribute(element, 'stroke-width', String(options.stroke))
  }
  for (const child of element.children) {
    if (typeof child !== 'string') transformElementColors(child, options, color)
  }
}

export function transformSvgText(input: string, maxBytes: number, options: SvgTransformOptions): string {
  const text = input.trim()
  if (!text) reject('The SVG is empty')
  if (new TextEncoder().encode(text).byteLength > maxBytes) reject('The SVG is too large', 413, 'icons_file_too_large')
  const color = SAFE_TRANSFORM_COLOR.test(options.color.trim()) ? options.color.trim() : 'currentColor'
  const parsed = parseSvg(text)
  const root = parsed.root
  const resolved = transformColor(color)
  if (options.mode === 'stroke') {
    setAttribute(root, 'fill', 'none')
    setAttribute(root, 'stroke', resolved)
    setAttribute(root, 'stroke-width', String(options.stroke))
    setAttribute(root, 'stroke-linecap', 'round')
    setAttribute(root, 'stroke-linejoin', 'round')
  } else if (options.mode === 'fill') {
    setAttribute(root, 'fill', resolved)
    setAttribute(root, 'stroke', 'none')
  }
  transformElementColors(root, options, resolved)
  if (options.size) {
    const size = Math.max(8, Math.min(1024, Math.round(options.size)))
    const viewBox = getAttribute(root, 'viewBox')?.trim().split(/[\s,]+/).map(Number)
    const boxWidth = viewBox && viewBox.length === 4 && Number.isFinite(viewBox[2]) ? viewBox[2]! : 0
    const boxHeight = viewBox && viewBox.length === 4 && Number.isFinite(viewBox[3]) ? viewBox[3]! : 0
    const width = Number(getAttribute(root, 'width')) || boxWidth || 24
    const height = Number(getAttribute(root, 'height')) || boxHeight || 24
    const ratio = width > 0 && height > 0 ? height / width : 1
    setAttribute(root, 'width', String(size))
    setAttribute(root, 'height', String(Math.max(8, Math.round(size * ratio))))
  }
  return serializeElement(root)
}

export function extractSvgMarkup(svg: string): { body: string; viewBox: string } {
  const parsed = parseSvg(svg)
  const attrs = new Map(parsed.root.attrs.map((attr) => [attr.name.toLowerCase(), attr.value]))
  const viewBox = attrs.get('viewbox')?.trim() || '0 0 24 24'
  const body = parsed.root.children
    .map((child) => typeof child === 'string' ? child.trim() : serializeElement(child))
    .join('')
  return { body, viewBox }
}
