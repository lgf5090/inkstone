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
})