// @vitest-environment node
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)))
const NAV_DIR = join(ROOT, 'src/client/features/nav')

function walk(dir: string, extensions: string[]): string[] {
  const files: string[] = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...walk(path, extensions))
    else if (extensions.some((extension) => entry.name.endsWith(extension))) files.push(path)
  }
  return files
}

describe('navigation style tokens', () => {
  it('defines every CSS custom property the nav client references', () => {
    const defined = new Set<string>()
    for (const file of walk(join(ROOT, 'src'), ['.css'])) {
      const css = readFileSync(file, 'utf8')
      for (const match of css.matchAll(/(--[A-Za-z0-9_-]+)\s*:/g)) defined.add(match[1]!)
    }
    const missing: string[] = []
    for (const file of walk(NAV_DIR, ['.ts', '.tsx'])) {
      const source = readFileSync(file, 'utf8')
      for (const match of source.matchAll(/var\(\s*(--[A-Za-z0-9_-]+)/g)) {
        if (!defined.has(match[1]!)) missing.push(`${relative(ROOT, file)}: ${match[1]}`)
      }
    }
    expect(missing).toEqual([])
  })
})