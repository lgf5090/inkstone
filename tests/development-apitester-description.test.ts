import { describe, expect, it } from 'vitest'
import { renderRequestDescription } from '../src/client/features/development/api-tester/lib/description-markdown'

describe('API Tester description Markdown', () => {
  it('renders headings, lists and code', () => {
    const html = renderRequestDescription('## Usage\n\n- one\n- two\n\n```js\nconst a = 1\n```')
    expect(html).toContain('<h2>Usage</h2>')
    expect(html).toContain('<li>one</li>')
    expect(html).toContain('<code')
  })

  it('shows raw HTML as text instead of markup', () => {
    const html = renderRequestDescription('<img src=x onerror="alert(1)">')
    expect(html).not.toContain('<img')
    expect(html).toContain('&lt;img')
  })

  it('opens external links in a new tab and leaves unsafe targets unclickable', () => {
    const html = renderRequestDescription(
      '[docs](https://example.com) [mail](mailto:a@b.c) [bad](javascript:alert(1)) [rel](/admin)',
    )
    expect(html).toContain('target="_blank"')
    expect(html).toContain('rel="noopener noreferrer"')
    expect(html).toContain('href="mailto:a@b.c"')
    expect(html).not.toContain('href="javascript:')
    expect(html).not.toContain('href="/admin"')
  })

  it('keeps remote images lazy and drops data URLs', () => {
    const html = renderRequestDescription('![remote](https://example.com/a.png) ![inline](data:image/png;base64,AAAA)')
    expect(html).toContain('src="https://example.com/a.png"')
    expect(html).toContain('loading="lazy"')
    expect(html).not.toContain('data:image/png')
  })

  it('returns nothing for a blank description', () => {
    expect(renderRequestDescription('  \n ')).toBe('')
  })
})
