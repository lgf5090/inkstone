export type IconQualityFlag = 'no_viewbox' | 'tiny_viewbox' | 'non_square' | 'inline_style' | 'too_many_paths' | 'large_file'

export interface IconQualityInput {
  format: string
  width: number | null
  height: number | null
  viewBox: string | null
  bytes: number
  source?: string
}

export function iconQualityFlags(input: IconQualityInput): IconQualityFlag[] {
  const flags: IconQualityFlag[] = []
  const box = (input.viewBox ?? '').trim().split(/[\s,]+/).map(Number)
  if (box.length === 4 && box.every((value) => Number.isFinite(value))) {
    if ((box[2] ?? 0) < 16 || (box[3] ?? 0) < 16) flags.push('tiny_viewbox')
  } else if (input.format === 'svg') {
    flags.push('no_viewbox')
  }
  const width = input.width ?? 0
  const height = input.height ?? 0
  if (width > 0 && height > 0 && Math.abs(width - height) > 0.5) flags.push('non_square')
  if (input.format === 'svg' && input.source) {
    if (/<style[\s>]|style\s*=\s*["'][^"']*(?:expression|@import|url\s*\()/i.test(input.source)) flags.push('inline_style')
    const pathCount = (input.source.match(/<(?:path|polygon|polyline|circle|ellipse|rect|line)\b/gi) ?? []).length
    if (pathCount > 120) flags.push('too_many_paths')
  }
  if (input.bytes > 256 * 1024) flags.push('large_file')
  return flags
}

function normalizePathData(source: string): string[] {
  const paths: string[] = []
  for (const match of source.matchAll(/<path\b[^>]*?\bd="([^"]+)"/gi)) {
    const raw = match[1] ?? ''
    const normalized = raw
      .replace(/-?\d*\.?\d+(?:e[-+]?\d+)?/gi, (number) => {
        const value = Math.round(Number(number) * 100) / 100
        return String(Object.is(value, -0) ? 0 : value)
      })
      .replace(/[\s,]+/g, ' ')
      .trim()
    if (normalized) paths.push(normalized)
  }
  return paths
}

export function svgFingerprint(source: string): string {
  return normalizePathData(source).join('|')
}

export function svgFingerprintsSimilar(left: string, right: string): boolean {
  if (!left || !right) return false
  if (left === right) return true
  const leftPaths = new Set(left.split('|'))
  const rightPaths = new Set(right.split('|'))
  if (!leftPaths.size || !rightPaths.size) return false
  let shared = 0
  for (const path of leftPaths) if (rightPaths.has(path)) shared += 1
  return shared / Math.max(leftPaths.size, rightPaths.size) >= 0.8
}