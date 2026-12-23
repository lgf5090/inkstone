export interface SpritePlacement {
  id: string
  x: number
  y: number
}

export interface SpriteSheetStyleInput {
  icons: readonly SpritePlacement[]
  cell: number
  width: number
  height: number
  hasHigh: boolean
}

export function iconSlug(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60) || 'icon'
}

export function uniqueSlugs(names: readonly string[]): string[] {
  const used = new Set<string>()
  return names.map((name) => {
    const base = iconSlug(name)
    let candidate = base
    let index = 2
    while (used.has(candidate)) candidate = `${base}-${index++}`
    used.add(candidate)
    return candidate
  })
}

export function scopeSvgIds(inner: string, prefix: string): string {
  const ids = new Set<string>()
  for (const match of inner.matchAll(/\bid\s*=\s*["']([^"']+)["']/g)) {
    const id = match[1]
    if (id) ids.add(id)
  }
  if (!ids.size) return inner
  let output = inner
  for (const id of ids) {
    const scoped = `${prefix}-${id}`
    output = output
      .split(`id="${id}"`).join(`id="${scoped}"`)
      .split(`id='${id}'`).join(`id='${scoped}'`)
      .split(`url(#${id})`).join(`url(#${scoped})`)
      .split(`href="#${id}"`).join(`href="#${scoped}"`)
      .split(`href='#${id}'`).join(`href='#${scoped}'`)
  }
  return output
}

function positionRule(icon: SpritePlacement, scale: number): string {
  return `.icon-${icon.id}{background-position:-${icon.x * scale}px -${icon.y * scale}px}`
}

export function spriteSheetCss(input: SpriteSheetStyleInput): string {
  const baseRule = `.icon-sprite{display:inline-block;width:${input.cell}px;height:${input.cell}px;background-image:url('sprite.png');background-repeat:no-repeat}`
  const lines = [baseRule, ...input.icons.map((icon) => positionRule(icon, 1))]
  if (input.hasHigh) {
    const highRule = `@media (-webkit-min-device-pixel-ratio:2),(min-resolution:2dppx){.icon-sprite{background-image:url('sprite@2x.png');background-size:${input.width}px ${input.height}px}${input.icons.map((icon) => positionRule(icon, 2)).join('')}}`
    lines.push(highRule)
  }
  return lines.join('\n')
}

export function spriteSheetLess(input: SpriteSheetStyleInput): string {
  const lines = [
    "@sprite-url: 'sprite.png';",
    `@sprite-size: ${input.width}px ${input.height}px;`,
    `.icon-sprite{display:inline-block;width:${input.cell}px;height:${input.cell}px;background-image:url(@sprite-url);background-repeat:no-repeat}`,
    ...input.icons.map((icon) => positionRule(icon, 1)),
  ]
  if (input.hasHigh) {
    lines.push(
      '@media (-webkit-min-device-pixel-ratio:2),(min-resolution:2dppx){',
      "  .icon-sprite{background-image:url('sprite@2x.png');background-size:@sprite-size}",
      ...input.icons.map((icon) => `  ${positionRule(icon, 2)}`),
      '}',
    )
  }
  return `${lines.join('\n')}\n`
}

export function spriteSheetStyled(input: SpriteSheetStyleInput): string {
  const css = spriteSheetCss(input).replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')
  return `export const spriteCss = \`${css}\`\nexport function spriteClass(iconId: string): string { return \`icon-sprite icon-\${iconId}\` }\n`
}

export function spriteSheetReact(input: SpriteSheetStyleInput): string {
  return `export function useIconSprite(): { spriteCss: string; spriteClass: (iconId: string) => string } {\n  return { spriteCss: \`${spriteSheetCss(input).replace(/\\/g, '\\\\').replace(/`/g, '\\`').replace(/\$\{/g, '\\${')}\`, spriteClass: (iconId: string) => \`icon-sprite icon-\${iconId}\` }\n}\n`
}

export function spriteSheetScss(input: SpriteSheetStyleInput): string {
  const lines = [
    "$sprite-url: 'sprite.png';",
    `$sprite-size: ${input.width}px ${input.height}px;`,
    `.icon-sprite{display:inline-block;width:${input.cell}px;height:${input.cell}px;background-image:url($sprite-url);background-repeat:no-repeat}`,
    ...input.icons.map((icon) => positionRule(icon, 1)),
  ]
  if (input.hasHigh) {
    lines.push(
      "@media (-webkit-min-device-pixel-ratio:2),(min-resolution:2dppx){",
      "  .icon-sprite{background-image:url('sprite@2x.png');background-size:$sprite-size}",
      ...input.icons.map((icon) => `  ${positionRule(icon, 2)}`),
      '}',
    )
  }
  return `${lines.join('\n')}\n`
}