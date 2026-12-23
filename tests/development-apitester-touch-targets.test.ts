import { readFileSync, readdirSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(path, 'utf8')

const DIR = 'src/client/features/development/api-tester/components'
const FILES = readdirSync(DIR).filter((file) => file.endsWith('.tsx'))

/**
 * A field or button that names its own height in a single class loses the mobile floor the shared
 * component carries, because `twMerge` resolves the caller's `h-7` over the base `h-11`. These cases
 * read the source rather than a rendered box: jsdom lays nothing out, so a measured height would be a
 * number this suite invented.
 */
describe('API Tester touch targets', () => {
  it('leaves no field or button with a bare height the shared component would lose', () => {
    const offenders: string[] = []
    for (const file of FILES) {
      const lines = read(`${DIR}/${file}`).split('\n')
      lines.forEach((line, index) => {
        const match = /className=(?:"|')([^"']*)(?:"|')/.exec(line)
        if (!match) return
        const classes = match[1]!
        if (!/(^|\s)h-[45678](\s|$)/.test(classes)) return
        // A hand-rolled control has to spell the floor itself; a shared one must not be overridden.
        if (/md:h-/.test(classes)) return
        const owner = findOwner(lines, index)
        if (owner === 'none') return
        offenders.push(`${file}:${index + 1} (${owner}) ${classes.trim()}`)
      })
    }
    expect(offenders).toEqual([])
  })

  it('keeps the 16px tab close button reachable with a tap pad', () => {
    expect(read(`${DIR}/TabBar.tsx`)).toContain('ink-tap-pad')
  })

  it('gives a compact collection row the height its 44px buttons need', () => {
    expect(read(`${DIR}/CollectionRow.tsx`)).toContain("compact ? 'min-h-11' : 'min-h-7'")
  })

  it('keeps the compact toolbar icon buttons at the 44px touch floor', () => {
    const source = read(`${DIR}/AppToolbar.tsx`)
    expect(source).not.toMatch(/(?<!md:)size-8\b/)
    expect((source.match(/size-11[^"']*md:size-8/g) ?? []).length).toBeGreaterThanOrEqual(3)
  })

  it('sizes every dense field through the shared density prop', () => {
    const dense = FILES.filter((file) => read(`${DIR}/${file}`).includes('density="sm"'))
    expect(dense.length).toBeGreaterThan(0)
    for (const file of dense) {
      expect(read(`${DIR}/${file}`), `${file} asks for a dense field`).not.toMatch(/density="sm"[\s\S]{0,80}className="[^"]*\bh-[45678]\b/)
    }
  })
})

function findOwner(lines: string[], index: number): string {
  for (let at = index; at >= 0 && at > index - 25; at -= 1) {
    const tag = /<(Input|Select|Textarea|VariableAutocomplete|Button|CopyButton|IconButton)\b/.exec(lines[at]!)
    if (tag) return tag[1]!
  }
  return 'none'
}
