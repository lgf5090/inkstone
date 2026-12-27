import { describe, expect, it } from 'vitest'
import { renderMarkdown } from './renderer'
import { decodeDataValue } from './data-attr'

describe('button fence', () => {
  it('renders a native button with a sanitized whitelisted spec', () => {
    const source = '```button\nlabel: Append daily\nicon: "+"\nstyle: primary\nactions:\n  - type: appendTemplate\n    templateId: daily\n```\n'
    const html = renderMarkdown(source).html
    const host = document.createElement('div')
    host.innerHTML = html
    const button = host.querySelector<HTMLButtonElement>('button[data-note-button]')
    expect(button).not.toBeNull()
    expect(button?.type).toBe('button')
    expect(button?.textContent).toContain('Append daily')
    expect(button?.className).toContain('note-button-primary')
    expect(decodeDataValue(button?.dataset.buttonSpec)).toContain('"type":"appendTemplate"')
  })

  it('falls back to a code block when the declaration is invalid or script-like', () => {
    const html = renderMarkdown('```button\nlabel: Bad\nactions:\n  - type: eval\n    script: alert(1)\n```\n').html
    expect(html).not.toContain('data-note-button')
    expect(html).toContain('data-lang="button"')
  })
})