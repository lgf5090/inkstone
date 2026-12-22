// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { prepareChapter } from '../src/client/features/reading/engine/chapter'
import type { EpubPackage, EpubSpineItem } from '../src/client/features/reading/engine/epub-package'
import type { ZipArchive } from '../src/client/features/reading/engine/zip'

function source(body: string) {
  const html = `<html><body>${body}</body></html>`
  const item = (id: string, href: string): EpubSpineItem => ({
    idref: id,
    item: { id, href, mediaType: 'application/xhtml+xml', properties: [] },
    linear: true,
  })
  const archive = {
    readText: vi.fn(async () => html),
    has: (path: string) => path === 'ch2.xhtml',
    read: vi.fn(),
    entries: [],
  } as unknown as ZipArchive
  const pkg = {
    spine: [item('c1', 'chapter.xhtml'), item('c2', 'ch2.xhtml')],
    byPath: new Map([
      ['chapter.xhtml', { id: 'c1', href: 'chapter.xhtml', mediaType: 'application/xhtml+xml', properties: [] }],
      ['ch2.xhtml', { id: 'c2', href: 'ch2.xhtml', mediaType: 'application/xhtml+xml', properties: [] }],
    ]),
  } as unknown as EpubPackage
  const pool = { urlFor: vi.fn(async () => 'blob:internal'), cached: () => undefined, revokeAll: vi.fn() }
  return { pkg, archive, pool }
}

describe('cross-chapter links', () => {
  it('carries the fragment only when the href actually names one', async () => {
    const chapter = await prepareChapter(source('<a id="plain" href="ch2.xhtml">第二章</a><a id="note" href="ch2.xhtml#n1">注</a>'), 0, '.reader-doc', { allowExternalImages: false })
    const host = document.createElement('div')
    host.innerHTML = chapter!.html
    const plain = host.querySelector('#plain')!
    expect(plain.getAttribute('data-reader-href')).toBe('ch2.xhtml')
    expect(plain.hasAttribute('data-reader-fragment')).toBe(false)
    expect(plain.getAttribute('href')).toBe('#')
    const note = host.querySelector('#note')!
    expect(note.getAttribute('data-reader-href')).toBe('ch2.xhtml')
    expect(note.getAttribute('data-reader-fragment')).toBe('n1')
  })
})