// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseBookmarkHtml } from '../src/shared/nav/bookmark'
import { importIdFactory, importSeed } from '../src/shared/nav/import-id'

const HTML = '<DL><DT><H3>Tools</H3><DL><DT><A HREF="https://example.com/a">A</A></DL></DL>'

afterEach(() => vi.unstubAllGlobals())

describe('deterministic bookmark import ids', () => {
  it('gives repeated parses of the same content the same valid ids', () => {
    const first = parseBookmarkHtml(HTML, { newId: importIdFactory('same-seed'), now: 1 })
    const second = parseBookmarkHtml(HTML, { newId: importIdFactory('same-seed'), now: 1 })
    expect(first.categories.map((category) => category.id)).toEqual(second.categories.map((category) => category.id))
    expect(first.links.map((link) => link.id)).toEqual(second.links.map((link) => link.id))
    expect(first.links[0]?.categoryId).toBe(first.categories[0]?.id)
    expect([...first.categories, ...first.links].every((item) => /^[a-z0-9]{26}$/.test(item.id))).toBe(true)
  })

  it('changes ids with the source content and hashes the full content deterministically', async () => {
    expect(importIdFactory('one')()).not.toBe(importIdFactory('two')())
    await expect(importSeed(HTML)).resolves.toBe(await importSeed(HTML))
    await expect(importSeed(HTML)).resolves.not.toBe(await importSeed(`${HTML} `))

    vi.stubGlobal('crypto', {})
    await expect(importSeed(HTML)).resolves.toBe(await importSeed(HTML))
    await expect(importSeed(HTML)).resolves.not.toBe(await importSeed(`${HTML} `))
  })
})
