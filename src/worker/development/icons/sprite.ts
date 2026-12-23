import { ICON_SPRITE_CELL, ICON_SPRITE_MAX_CANVAS } from '@shared/development/icons/limits'
import { iconSlug, scopeSvgIds, spriteSheetCss, spriteSheetLess, spriteSheetReact, spriteSheetScss, spriteSheetStyled, uniqueSlugs } from '@shared/development/icons/sprite-utils'
import { encodePngRgba } from './png'

export { iconSlug, uniqueSlugs }

export interface SpriteAsset {
  name: string
  svg: string
}

export interface SpriteIcon {
  name: string
  id: string
  x: number
  y: number
  width: number
  height: number
  viewBox?: string
}

export interface SpriteJson {
  version: 1
  sprite: string
  prefix: string
  cell: number
  padding: number
  columns: number
  rows: number
  width: number
  height: number
  icons: SpriteIcon[]
}

export function svgViewBox(svg: string): string {
  const match = /viewBox\s*=\s*["']([^"']+)["']/i.exec(svg)
  if (match?.[1]) return match[1]
  const width = /(?:^|\s)width\s*=\s*["']([\d.]+)/i.exec(svg)?.[1]
  const height = /(?:^|\s)height\s*=\s*["']([\d.]+)/i.exec(svg)?.[1]
  return width && height ? `0 0 ${width} ${height}` : '0 0 24 24'
}

/** The children of an outer `<svg>` element, with declarations, comments and the wrapper removed. */
export function svgInner(svg: string): string {
  const withoutHeader = svg
    .replace(/<\?xml[\s\S]*?\?>/gi, '')
    .replace(/<!DOCTYPE[\s\S]*?>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .trim()
  const start = withoutHeader.search(/<svg\b[^>]*>/i)
  if (start < 0) return withoutHeader
  const openEnd = withoutHeader.indexOf('>', start) + 1
  const close = withoutHeader.lastIndexOf('</svg>')
  if (close < openEnd) return withoutHeader.slice(openEnd)
  return withoutHeader.slice(openEnd, close)
}

export function prepareSpriteAssets(assets: readonly SpriteAsset[], prefix?: string, sort?: 'original' | 'name'): SpriteAsset[] {
  const ordered = sort === 'name' ? [...assets].sort((a, b) => a.name.localeCompare(b.name)) : [...assets]
  const cleanPrefix = (prefix ?? '').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '')
  return ordered.map((asset) => ({ ...asset, name: cleanPrefix ? `${cleanPrefix}-${asset.name}` : asset.name }))
}

export function buildSvgSymbolSprite(assets: readonly SpriteAsset[], spriteId: string): { svg: string; json: SpriteJson; icons: SpriteIcon[] } {
  const slugs = uniqueSlugs(assets.map((asset) => asset.name))
  const symbols = assets.map((asset, index) => {
    const slug = slugs[index]!
    const viewBox = svgViewBox(asset.svg)
    return `<symbol id="${slug}" viewBox="${viewBox}">${scopeSvgIds(svgInner(asset.svg), slug)}</symbol>`
  })
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="0" height="0" id="${spriteId}">${symbols.join('')}</svg>`
  const icons: SpriteIcon[] = assets.map((asset, index) => ({ name: slugs[index]!, id: slugs[index]!, x: 0, y: 0, width: 0, height: 0, viewBox: svgViewBox(asset.svg) }))
  return {
    svg,
    icons,
    json: {
      version: 1,
      sprite: spriteId,
      prefix: '',
      cell: 0,
      padding: 0,
      columns: 0,
      rows: 0,
      width: 0,
      height: 0,
      icons,
    },
  }
}

export interface PngSpriteResult {
  png: Uint8Array
  json: SpriteJson
  css: string
  scss: string
  templateFile: { name: string; content: string; contentType: string } | null
}

function gridFor(count: number, cell: number): { columns: number; rows: number; width: number; height: number } {
  let columns = Math.max(1, Math.ceil(Math.sqrt(count)))
  columns = Math.min(columns, Math.floor(ICON_SPRITE_MAX_CANVAS / cell))
  const rows = Math.ceil(count / columns)
  return { columns, rows, width: columns * cell, height: rows * cell }
}

export async function buildPngSprite(
  assets: readonly SpriteAsset[],
  spriteId: string,
  padding: number,
  scale: 1 | 2,
  scss: boolean,
  hasHigh = false,
  template: 'css' | 'scss' | 'less' | 'styled' | 'react' = 'css',
): Promise<PngSpriteResult> {
  const { rasterizeSvgPixels } = await import('./raster')
  const slugs = uniqueSlugs(assets.map((asset) => asset.name))
  const iconSize = ICON_SPRITE_CELL * scale
  const cell = iconSize + padding * 2 * scale
  const grid = gridFor(assets.length, cell)
  if (grid.width > ICON_SPRITE_MAX_CANVAS || grid.height > ICON_SPRITE_MAX_CANVAS) {
    throw new Error('The sprite sheet would exceed the canvas limit')
  }
  const sheet = new Uint8Array(grid.width * grid.height * 4)
  const icons: SpriteIcon[] = []

  for (let index = 0; index < assets.length; index += 1) {
    const asset = assets[index]!
    const rendered = await rasterizeSvgPixels(asset.svg, iconSize)
    const column = index % grid.columns
    const row = Math.floor(index / grid.columns)
    const originX = column * cell + padding * scale
    const originY = row * cell + padding * scale
    for (let y = 0; y < Math.min(rendered.height, iconSize); y += 1) {
      for (let x = 0; x < Math.min(rendered.width, iconSize); x += 1) {
        const source = (y * rendered.width + x) * 4
        const alpha = rendered.rgba[source + 3] ?? 0
        if (!alpha) continue
        const target = ((originY + y) * grid.width + originX + x) * 4
        sheet[target] = rendered.rgba[source]!
        sheet[target + 1] = rendered.rgba[source + 1]!
        sheet[target + 2] = rendered.rgba[source + 2]!
        sheet[target + 3] = alpha
      }
    }
    icons.push({ name: slugs[index]!, id: slugs[index]!, x: originX, y: originY, width: iconSize, height: iconSize })
  }

  const json: SpriteJson = {
    version: 1,
    sprite: spriteId,
    prefix: '',
    cell,
    padding,
    columns: grid.columns,
    rows: grid.rows,
    width: grid.width,
    height: grid.height,
    icons,
  }
  const styleInput = { icons, cell, width: grid.width, height: grid.height, hasHigh }
  const templateFile = template === 'less'
    ? { name: 'sprite.less', content: spriteSheetLess(styleInput), contentType: 'text/x-less' }
    : template === 'styled'
      ? { name: 'sprite.styled.ts', content: spriteSheetStyled(styleInput), contentType: 'text/typescript' }
      : template === 'react'
        ? { name: 'useIconSprite.ts', content: spriteSheetReact(styleInput), contentType: 'text/typescript' }
        : template === 'scss'
          ? { name: 'sprite.scss', content: spriteSheetScss(styleInput), contentType: 'text/x-scss' }
          : null
  return {
    png: encodePngRgba(grid.width, grid.height, sheet),
    json,
    css: spriteSheetCss(styleInput),
    scss: scss ? spriteSheetScss(styleInput) : '',
    templateFile,
  }
}
