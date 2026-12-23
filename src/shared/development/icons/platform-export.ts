const SHAPE_PATTERN = /<(path|rect|circle|ellipse|line|polyline|polygon)\b([^>]*?)\/?>/g
const ATTRIBUTE_PATTERN = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)="([^"]*)"/g
const NAMED_COLORS: Record<string, string> = {
  black: '#FF000000',
  white: '#FFFFFFFF',
  red: '#FFFF0000',
  green: '#FF008000',
  blue: '#FF0000FF',
  yellow: '#FFFFFF00',
  orange: '#FFFFA500',
  purple: '#FF800080',
  gray: '#FF808080',
  grey: '#FF808080',
  transparent: '#00000000',
}

function parseAttributes(raw: string): Record<string, string> {
  const attributes: Record<string, string> = {}
  for (const match of raw.matchAll(ATTRIBUTE_PATTERN)) {
    const key = match[1]?.toLowerCase()
    if (key) attributes[key] = match[2] ?? ''
  }
  return attributes
}

function numberAttr(attributes: Record<string, string>, key: string, fallback = 0): number {
  const value = Number.parseFloat(attributes[key] ?? '')
  return Number.isFinite(value) ? value : fallback
}

function formatNumber(value: number): string {
  const rounded = Math.round(value * 1000) / 1000
  return Number.isInteger(rounded) ? String(rounded) : String(rounded)
}

function androidColor(value: string | undefined): string | null {
  if (!value) return null
  const trimmed = value.trim()
  if (!trimmed || trimmed === 'none') return '#00000000'
  if (trimmed.toLowerCase() === 'currentcolor') return '#FF000000'
  const named = NAMED_COLORS[trimmed.toLowerCase()]
  if (named) return named
  if (/^#[0-9a-fA-F]{3}$/.test(trimmed)) {
    const [r, g, b] = trimmed.slice(1).split('')
    return `#FF${r}${r}${g}${g}${b}${b}`.toUpperCase()
  }
  if (/^#[0-9a-fA-F]{6}$/.test(trimmed)) return `#FF${trimmed.slice(1)}`.toUpperCase()
  if (/^#[0-9a-fA-F]{8}$/.test(trimmed)) {
    const hex = trimmed.slice(1).toUpperCase()
    return `#${hex.slice(6)}${hex.slice(0, 6)}`
  }
  return null
}

function escapeXml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function pointsToPath(points: string, close: boolean): string {
  const numbers = points.match(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi) ?? []
  if (numbers.length < 4) return ''
  const pairs: string[] = []
  for (let index = 0; index + 1 < numbers.length; index += 2) pairs.push(`${numbers[index]},${numbers[index + 1]}`)
  return `M${pairs.join(' L')}${close ? ' Z' : ''}`
}

function shapePathData(tag: string, attributes: Record<string, string>): string {
  if (tag === 'path') return attributes.d ?? ''
  if (tag === 'rect') {
    const x = numberAttr(attributes, 'x')
    const y = numberAttr(attributes, 'y')
    const width = numberAttr(attributes, 'width')
    const height = numberAttr(attributes, 'height')
    if (width <= 0 || height <= 0) return ''
    return `M${formatNumber(x)},${formatNumber(y)} H${formatNumber(x + width)} V${formatNumber(y + height)} H${formatNumber(x)} Z`
  }
  if (tag === 'circle') {
    const cx = numberAttr(attributes, 'cx')
    const cy = numberAttr(attributes, 'cy')
    const radius = numberAttr(attributes, 'r')
    if (radius <= 0) return ''
    return `M${formatNumber(cx - radius)},${formatNumber(cy)} a${formatNumber(radius)},${formatNumber(radius)} 0 1,0 ${formatNumber(radius * 2)},0 a${formatNumber(radius)},${formatNumber(radius)} 0 1,0 ${formatNumber(-radius * 2)},0 Z`
  }
  if (tag === 'ellipse') {
    const cx = numberAttr(attributes, 'cx')
    const cy = numberAttr(attributes, 'cy')
    const rx = numberAttr(attributes, 'rx')
    const ry = numberAttr(attributes, 'ry')
    if (rx <= 0 || ry <= 0) return ''
    return `M${formatNumber(cx - rx)},${formatNumber(cy)} a${formatNumber(rx)},${formatNumber(ry)} 0 1,0 ${formatNumber(rx * 2)},0 a${formatNumber(rx)},${formatNumber(ry)} 0 1,0 ${formatNumber(-rx * 2)},0 Z`
  }
  if (tag === 'line') {
    const x1 = numberAttr(attributes, 'x1')
    const y1 = numberAttr(attributes, 'y1')
    const x2 = numberAttr(attributes, 'x2')
    const y2 = numberAttr(attributes, 'y2')
    return `M${formatNumber(x1)},${formatNumber(y1)} L${formatNumber(x2)},${formatNumber(y2)}`
  }
  if (tag === 'polyline' || tag === 'polygon') return pointsToPath(attributes.points ?? '', tag === 'polygon')
  return ''
}

function rootAttributes(svg: string): Record<string, string> {
  const match = /<svg\b([^>]*)>/i.exec(svg)
  return match ? parseAttributes(match[1] ?? '') : {}
}

export function svgToAndroidVector(svg: string): string {
  const root = rootAttributes(svg)
  const viewBox = (root.viewbox ?? '').trim().split(/[\s,]+/).map((value) => Number.parseFloat(value))
  const viewportWidth = Number.isFinite(viewBox[2]) && (viewBox[2] ?? 0) > 0 ? viewBox[2]! : numberAttr(root, 'width', 24) || 24
  const viewportHeight = Number.isFinite(viewBox[3]) && (viewBox[3] ?? 0) > 0 ? viewBox[3]! : numberAttr(root, 'height', 24) || 24
  const rootFill = root.fill
  const rootStroke = root.stroke
  const rootStrokeWidth = root['stroke-width']
  const paths: string[] = []
  for (const match of svg.matchAll(SHAPE_PATTERN)) {
    const tag = match[1] ?? ''
    const attributes = parseAttributes(match[2] ?? '')
    const pathData = shapePathData(tag, attributes).trim()
    if (!pathData) continue
    const declaredFill = attributes.fill ?? rootFill
    const declaredStroke = attributes.stroke ?? rootStroke
    const fill = androidColor(declaredFill) ?? '#FF000000'
    const stroke = androidColor(declaredStroke)
    const strokeWidth = attributes['stroke-width'] ?? rootStrokeWidth
    const androidAttributes: string[] = []
    if (fill && fill !== '#00000000' && fill !== '#FF000000') androidAttributes.push(`android:fillColor="${fill}"`)
    else if (declaredFill === 'none') androidAttributes.push('android:fillColor="#00000000"')
    if (stroke && stroke !== '#00000000') {
      androidAttributes.push(`android:strokeColor="${stroke}"`)
      const width = strokeWidth ? Number.parseFloat(strokeWidth) : 1
      androidAttributes.push(`android:strokeWidth="${formatNumber(Number.isFinite(width) && width > 0 ? width : 1)}"`)
      if (attributes['stroke-linecap']) androidAttributes.push(`android:strokeLineCap="${escapeXml(attributes['stroke-linecap'])}"`)
      if (attributes['stroke-linejoin']) androidAttributes.push(`android:strokeLineJoin="${escapeXml(attributes['stroke-linejoin'])}"`)
      if (declaredFill === 'none') androidAttributes.push('android:fillColor="#00000000"')
    }
    const fillRule = attributes['fill-rule'] === 'evenodd' ? ' android:fillType="evenOdd"' : ''
    paths.push(`    <path${fillRule}${androidAttributes.length ? ` ${androidAttributes.join(' ')}` : ''} android:pathData="${escapeXml(pathData)}" />`)
  }
  if (!paths.length) throw new Error('The SVG has no vector shapes')
  return [
    '<?xml version="1.0" encoding="utf-8"?>',
    `<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="${formatNumber(viewportWidth)}dp" android:height="${formatNumber(viewportHeight)}dp" android:viewportWidth="${formatNumber(viewportWidth)}" android:viewportHeight="${formatNumber(viewportHeight)}">`,
    ...paths,
    '</vector>',
    '',
  ].join('\n')
}

export function xcodeContentsJson(files: readonly { filename: string; scale: string }[]): string {
  return JSON.stringify({
    images: files.map((file) => ({ idiom: 'universal', filename: file.filename, scale: file.scale })),
    info: { author: 'xcode', version: 1 },
  }, null, 2)
}