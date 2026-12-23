import {
  ICON_SVG_ATTRIBUTE_NAMES,
  ICON_SVG_FORBIDDEN_VALUE,
  ICON_SVG_ID_PATTERN,
  ICON_SVG_NAMESPACE,
  ICON_SVG_TAG_NAMES,
  ICON_SVG_URL_REFERENCE,
} from '@shared/development/icons/svg-policy'

export type PreviewMode = 'stroke' | 'fill' | 'multi'

export interface SvgParts {
  body: string
  viewBox: string
  width: number
  height: number
}

const FALLBACK_VIEW_BOX = '0 0 24 24'
const VIEW_BOX_RE = /^\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*$/
const SAFE_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\([\d\s.,%/deg]+\)|oklch\([\d\s.,%/deg]+\)|currentColor)$/
const DEFAULT_COLOR = '#111827'
/** Elements whose subtree is dropped outright instead of being copied without the wrapper. */
const DROP_SUBTREE = new Set(['script', 'foreignobject', 'style', 'iframe', 'object', 'embed', 'animate', 'animatetransform', 'set'])

function safeColorValue(color: string): string {
  return SAFE_COLOR_RE.test(color.trim()) ? color.trim() : 'currentColor'
}

function resolveColor(color: string): string {
  return color === 'currentColor' ? DEFAULT_COLOR : color
}

function parseViewBox(value: string | null | undefined): string {
  const match = value ? VIEW_BOX_RE.exec(value) : null
  return match ? match.slice(1, 5).join(' ') : FALLBACK_VIEW_BOX
}

export function viewBoxAspect(viewBox: string): number {
  const match = VIEW_BOX_RE.exec(viewBox)
  if (!match) return 1
  const width = Number(match[3])
  const height = Number(match[4])
  return Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0 ? height / width : 1
}

function safeAttributeValue(name: string, raw: string): string | null {
  const value = raw.trim()
  if (ICON_SVG_FORBIDDEN_VALUE.test(value)) return null
  if (name === 'id' && !ICON_SVG_ID_PATTERN.test(value)) return null
  let allowed = true
  value.replace(ICON_SVG_URL_REFERENCE, (_match, _quote: string, target: string) => {
    if (!target.trim().startsWith('#')) allowed = false
    return ''
  })
  if (!allowed) return null
  if ((name === 'href' || name === 'xlink:href') && !value.startsWith('#')) return null
  return value
}

function copySafeElement(source: Element, target: Document, mode: PreviewMode, stroke: number, color: string): Element | null {
  const tagKey = source.localName.toLowerCase()
  const tagName = ICON_SVG_TAG_NAMES[tagKey]
  if (!tagName || tagKey === 'svg') return null
  const clone = target.createElementNS(ICON_SVG_NAMESPACE, tagName)
  for (const attribute of Array.from(source.attributes)) {
    const name = attribute.name.toLowerCase()
    if (name.startsWith('on')) continue
    const canonical = ICON_SVG_ATTRIBUTE_NAMES[name]
    if (!canonical) continue
    const value = safeAttributeValue(name, attribute.value)
    if (value === null) continue
    if (canonical === 'fill' || canonical === 'stroke') {
      const lower = value.toLowerCase()
      const none = lower === 'none' || lower === 'transparent'
      if (canonical === 'fill') {
        if (none) clone.setAttribute('fill', value)
        else if (mode === 'stroke' || mode === 'fill') clone.setAttribute('fill', resolveColor(color))
        else clone.setAttribute('fill', lower === 'currentcolor' ? resolveColor(color) : value)
      } else if (none) {
        clone.setAttribute('stroke', value)
      } else if (mode === 'stroke') {
        clone.setAttribute('stroke', resolveColor(color))
      } else if (mode === 'fill') {
        clone.setAttribute('stroke', 'none')
      } else {
        clone.setAttribute('stroke', lower === 'currentcolor' ? resolveColor(color) : value)
      }
      continue
    }
    if (canonical === 'stroke-width' && mode === 'stroke') {
      clone.setAttribute('stroke-width', String(stroke))
      continue
    }
    clone.setAttribute(canonical, value)
  }
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType === Node.TEXT_NODE) {
      clone.appendChild(target.createTextNode(child.textContent ?? ''))
    } else if (child.nodeType === Node.ELEMENT_NODE) {
      const element = child as Element
      if (DROP_SUBTREE.has(element.localName.toLowerCase())) continue
      const next = copySafeElement(element, target, mode, stroke, color)
      if (next) clone.appendChild(next)
    }
  }
  return clone
}

function parseDocument(svgText: string): Document | null {
  if (!svgText.trim()) return null
  const parsed = new DOMParser().parseFromString(svgText, 'image/svg+xml')
  if (parsed.getElementsByTagName('parsererror').length) return null
  const root = parsed.documentElement
  if (!root || root.localName.toLowerCase() !== 'svg') return null
  return parsed
}

/**
 * Parses untrusted SVG text through the browser's XML parser and returns only allowlisted nodes,
 * so previews never depend on regex rewriting or the dangerous HTML sink.
 */
export function extractSvgParts(svgText: string): SvgParts | null {
  const parsed = parseDocument(svgText)
  if (!parsed) return null
  const source = parsed.documentElement
  const target = document.implementation.createDocument(ICON_SVG_NAMESPACE, 'svg', null)
  const container = target.documentElement
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType !== Node.ELEMENT_NODE) continue
    const element = child as Element
    if (DROP_SUBTREE.has(element.localName.toLowerCase())) continue
    const next = copySafeElement(element, target, 'multi', 2, 'currentColor')
    if (next) container.appendChild(next)
  }
  const viewBox = parseViewBox(source.getAttribute('viewBox'))
  const width = Number(source.getAttribute('width')) || 24
  const height = Number(source.getAttribute('height')) || 24
  return {
    body: Array.from(container.childNodes).map((node) => new XMLSerializer().serializeToString(node)).join(''),
    viewBox,
    width: Number.isFinite(width) && width > 0 ? width : 24,
    height: Number.isFinite(height) && height > 0 ? height : 24,
  }
}

export function buildPreviewSvg(
  svgText: string,
  options: { size: number; stroke: number; color: string; mode: PreviewMode },
): string {
  const parsed = parseDocument(svgText)
  if (!parsed) return ''
  const { size, stroke, color, mode } = options
  const safeColor = safeColorValue(color)
  const source = parsed.documentElement
  const viewBox = parseViewBox(source.getAttribute('viewBox'))
  const width = Math.max(8, Math.min(1024, Math.round(size)))
  const height = Math.max(8, Math.round(width * viewBoxAspect(viewBox)))
  const target = document.implementation.createDocument(ICON_SVG_NAMESPACE, 'svg', null)
  const root = target.documentElement
  root.setAttribute('xmlns', ICON_SVG_NAMESPACE)
  root.setAttribute('width', String(width))
  root.setAttribute('height', String(height))
  root.setAttribute('viewBox', viewBox)
  if (mode === 'stroke') {
    root.setAttribute('fill', 'none')
    root.setAttribute('stroke', resolveColor(safeColor))
    root.setAttribute('stroke-width', String(stroke))
    root.setAttribute('stroke-linecap', 'round')
    root.setAttribute('stroke-linejoin', 'round')
  } else if (mode === 'fill') {
    root.setAttribute('fill', resolveColor(safeColor))
    root.setAttribute('stroke', 'none')
  }
  for (const child of Array.from(source.childNodes)) {
    if (child.nodeType !== Node.ELEMENT_NODE) continue
    const element = child as Element
    if (DROP_SUBTREE.has(element.localName.toLowerCase())) continue
    const next = copySafeElement(element, target, mode, stroke, safeColor)
    if (next) root.appendChild(next)
  }
  return new XMLSerializer().serializeToString(root)
}

export function pngBlobFromSvg(svg: string, size: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const source = new Blob([svg], { type: 'image/svg+xml' })
    const url = URL.createObjectURL(source)
    const image = new Image()
    image.decoding = 'async'
    image.onload = () => {
      const naturalWidth = image.naturalWidth || size
      const naturalHeight = image.naturalHeight || size
      const canvas = document.createElement('canvas')
      canvas.width = size
      canvas.height = Math.max(1, Math.round((size * naturalHeight) / Math.max(1, naturalWidth)))
      const context = canvas.getContext('2d')
      if (!context) {
        URL.revokeObjectURL(url)
        reject(new Error('Canvas is unavailable'))
        return
      }
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      canvas.toBlob((blob) => {
        URL.revokeObjectURL(url)
        if (blob) resolve(blob)
        else reject(new Error('PNG encoding failed'))
      }, 'image/png')
    }
    image.onerror = () => {
      URL.revokeObjectURL(url)
      reject(new Error('SVG decoding failed'))
    }
    image.src = url
  })
}

export function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = name
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

export function inferPreviewMode(body: string, collectionStyle?: 'line' | 'fill' | 'mixed' | 'brand'): PreviewMode {
  if (collectionStyle === 'brand') return 'multi'
  if (collectionStyle === 'line') return 'stroke'
  if (collectionStyle === 'fill') return 'fill'
  return /\bstroke=/.test(body) ? 'stroke' : 'fill'
}