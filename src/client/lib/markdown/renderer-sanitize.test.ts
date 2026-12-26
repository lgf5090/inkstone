import { describe, expect, it } from 'vitest'
import { renderMarkdown, sanitizeRenderedHtml } from './renderer'

describe('document sanitizer hooks', () => {
  it('adds noopener noreferrer to blank-target links it sanitizes', () => {
    const html = renderMarkdown('<a href="https://x.test" target="_blank">x</a>\n', {}).html

    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
  })

  it('keeps the rel on a sanitized rewrite and still drops unsafe tags', () => {
    const html = sanitizeRenderedHtml('<a href="https://x.test" target="_blank">x</a><script>alert(1)</script>')

    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).not.toContain('<script')
  })

  it('strips nested form and orphaned end tags that could reassemble markup', () => {
    const html = sanitizeRenderedHtml(
      '<form><form><math><mtext></form><form><mglyph><style></math><img src=x onerror=alert(1)>',
    )

    expect(html).not.toContain('<form')
    expect(html).not.toContain('<style')
    expect(html).not.toContain('onerror')
  })
})