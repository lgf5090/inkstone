import { describe, expect, it } from 'vitest'
import { renderMarkdown } from '../src/client/lib/markdown/renderer'

describe('code block gutter contract', () => {
  it('renders a numbered, wrapped fence with the attributes the layout reads', () => {
    const html = renderMarkdown('```ts title="demo.ts" line-numbers wrap\nconst a = 1\n```').html
    expect(html).toContain('has-line-numbers')
    expect(html).toContain('data-line-numbers="true"')
    expect(html).toContain('data-code-wrap="true"')
    expect(html).toContain('data-code-start="1"')
  })
})