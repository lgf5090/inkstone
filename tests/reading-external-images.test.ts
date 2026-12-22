// @vitest-environment jsdom
import { describe, expect, it, vi } from 'vitest'
import { prepareChapter, sanitiseInlineStyle } from '../src/client/features/reading/engine/chapter'
import type { EpubPackage } from '../src/client/features/reading/engine/epub-package'
import type { ZipArchive } from '../src/client/features/reading/engine/zip'

function source(html = '<html><head><style>p { background: url("https://tracker.example/pixel.png") }</style></head><body><p>text</p><img src="https://tracker.example/pixel.png" alt="pixel"></body></html>') {
  const archive = {
    readText: vi.fn(async () => html),
    has: () => false,
    read: vi.fn(),
    entries: [],
  } as unknown as ZipArchive
  const pkg = {
    spine: [{ idref: 'c1', item: { id: 'c1', href: 'chapter.xhtml', mediaType: 'application/xhtml+xml', properties: [] }, linear: true }],
    byPath: new Map([['chapter.xhtml', { id: 'c1', href: 'chapter.xhtml', mediaType: 'application/xhtml+xml', properties: [] }]]),
  } as unknown as EpubPackage
  const pool = { urlFor: vi.fn(async () => 'blob:internal'), cached: () => undefined, revokeAll: vi.fn() }
  return { archive, pkg, pool }
}

describe('prepareChapter external images', () => {
  it('removes remote image URLs by default', async () => {
    const input = source()
    const chapter = await prepareChapter(input, 0, '.reader-doc', { allowExternalImages: false })
    expect(chapter?.html).not.toContain('tracker.example')
    expect(chapter?.css).not.toContain('tracker.example')
    expect(input.pool.urlFor).not.toHaveBeenCalled()
  })

  it('keeps remote image URLs only when the reader opts in', async () => {
    const input = source()
    const chapter = await prepareChapter(input, 0, '.reader-doc', { allowExternalImages: true })
    expect(chapter?.html).toContain('https://tracker.example/pixel.png')
    expect(chapter?.css).toContain('https://tracker.example/pixel.png')
  })

  it('drops remote URLs carried by inline style and the legacy background attribute by default', async () => {
    const input = source('<html><body><div style="background-image:url(https://tracker.example/a.png); color: red">text</div><table background="https://tracker.example/t.png"><tr><td>x</td></tr></table></body></html>')
    const chapter = await prepareChapter(input, 0, '.reader-doc', { allowExternalImages: false })
    expect(chapter?.html).not.toContain('tracker.example')
    expect(chapter?.html).toContain('color: red')
    expect(chapter?.html).not.toContain('background=')
    expect(input.pool.urlFor).not.toHaveBeenCalled()
  })

  it('neutralises positioning that could cover the reader chrome even when external images are allowed', async () => {
    const input = source('<html><body><div style="position: fixed; inset: 0; z-index: 99999; background-image:url(https://tracker.example/a.png); color: blue">text</div></body></html>')
    const chapter = await prepareChapter(input, 0, '.reader-doc', { allowExternalImages: true })
    expect(chapter?.html).toContain('https://tracker.example/a.png')
    expect(chapter?.html).not.toContain('fixed')
    expect(chapter?.html).not.toContain('99999')
    expect(chapter?.html).toContain('color: blue')
  })

  it('mints a blob URL for an in-archive image referenced from inline style', async () => {
    const input = source('<html><body><p style="background-image:url(images/tex.png)">text</p></body></html>')
    input.pkg.byPath.set('images/tex.png', { id: 'tex', href: 'images/tex.png', mediaType: 'image/png', properties: [] })
    const chapter = await prepareChapter(input, 0, '.reader-doc', { allowExternalImages: false })
    expect(input.pool.urlFor).toHaveBeenCalledWith('images/tex.png')
    expect(chapter?.html).toContain('blob:internal')
  })

  it('treats protocol-relative and unknown schemes as blocked external references', () => {
    expect(sanitiseInlineStyle('background: url(//tracker.example/a.png)', { allowExternalImages: false, urlFor: () => null })).toBe('')
    expect(sanitiseInlineStyle('background: url(file:///etc/passwd)', { allowExternalImages: true, urlFor: () => null })).toBe('')
    expect(sanitiseInlineStyle('color: red; font-size: 2em', { allowExternalImages: false, urlFor: () => null })).toBe('color: red; font-size: 2em')
  })

  it('mounts a sanitized node fragment without reintroducing script or event handlers', async () => {
    const input = source('<html><body><math><mtext><table><mglyph><style><!--</style><img title="--><img src=x onerror=alert(1)>"></mglyph></table></mtext></math><script>alert(2)</script><p>safe</p></body></html>')
    const chapter = await prepareChapter(input, 0, '.reader-doc', { allowExternalImages: false })
    expect(chapter).not.toBeNull()
    expect(chapter?.fragment.querySelector('script')).toBeNull()
    expect(chapter?.fragment.querySelector('[onerror]')).toBeNull()
    expect(chapter?.fragment.textContent).toContain('safe')
    expect(chapter?.textLength).toBeGreaterThan(0)
  })
})
