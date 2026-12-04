import { describe, expect, it } from 'vitest'
import { renderMarkdown, sanitizeRenderedHtml } from '../../lib/markdown/renderer'
import { enhanceCodeBlockToolbarsInRoot } from './code-block-toolbar'
import { enhancePanelToolbarsInRoot } from './panel-toolbar'
import { enhanceTabsToolbarsInRoot } from './tabs-toolbar'
import { enhanceExampleLayoutsInRoot } from './example-layout'

const payload = '0"><img id="audit-injected" src=x><div x="'

function rootWith(html: string): HTMLElement {
  const root = document.createElement('div')
  root.innerHTML = html
  return root
}

describe('preview toolbar attribute safety', () => {
  it('drops a non-numeric data-line during markdown purification', () => {
    const source = `<div class="code-block" data-line="0&quot;><img id=&quot;audit-injected&quot; src=x><div x=&quot;"><div class="code-block-head"></div></div>`
    const rendered = renderMarkdown(source).html
    const root = rootWith(rendered)
    expect(root.querySelector('.code-block')?.getAttribute('data-line')).toBeNull()
    enhanceCodeBlockToolbarsInRoot(root)
    expect(root.querySelector('#audit-injected')).toBeNull()
  })

  it('escapes crafted line values in every toolbar that builds an id from them', () => {
    const code = rootWith('<div class="code-block"><div class="code-block-head"></div></div>')
    const panel = rootWith('<div class="markdown-align"></div>')
    const tabs = rootWith('<div class="markdown-tabs" data-tabs="demo"></div>')
    const example = rootWith('<div class="markdown-example" data-example-family="md"><div class="markdown-example-head"></div><div class="markdown-example-grid"></div></div>')
    for (const root of [code, panel, tabs, example]) {
      const block = root.firstElementChild as HTMLElement
      block.dataset.line = payload
    }

    enhanceCodeBlockToolbarsInRoot(code)
    enhancePanelToolbarsInRoot(panel)
    enhanceTabsToolbarsInRoot(tabs)
    enhanceExampleLayoutsInRoot(example)

    for (const root of [code, panel, tabs, example]) {
      expect(root.querySelector('#audit-injected')).toBeNull()
      expect(root.querySelector('img')).toBeNull()
    }
  })

  it('strips a data attribute that names a UI contract instead of content', () => {
    const rendered = renderMarkdown(
      '<div data-preview-content data-preview-scroller data-owns-escape data-chat-anchor data-table-bubble data-drop-hint>text</div>',
    ).html
    const root = rootWith(rendered)
    const div = root.querySelector('div')!
    for (const name of ['data-preview-content', 'data-preview-scroller', 'data-owns-escape', 'data-chat-anchor', 'data-table-bubble', 'data-drop-hint'])
      expect(div.hasAttribute(name), name).toBe(false)
  })

  it('keeps a well-formed numeric index and drops one a note made up', () => {
    const kept = rootWith(renderMarkdown('<div data-kanban-index="3"></div>').html).querySelector('div')!
    expect(kept.getAttribute('data-kanban-index')).toBe('3')

    const dropped = rootWith(renderMarkdown('<div data-kanban-index="3;position:fixed"></div>').html).querySelector('div')!
    expect(dropped.hasAttribute('data-kanban-index')).toBe(false)
  })

  it('drops an over-long data value rather than carrying it into the DOM', () => {
    const rendered = renderMarkdown(`<div data-chart-style="${'x'.repeat(600)}"></div>`).html
    expect(rootWith(rendered).querySelector('div')!.hasAttribute('data-chart-style')).toBe(false)
  })

  it('keeps the rendered task boxes through a rewrite, and nothing else shaped like an input', () => {
    const html = sanitizeRenderedHtml([
      '<input type="checkbox" class="task-list-item-checkbox" data-task-line="3">',
      '<input type="checkbox" class="task-list-item-checkbox" disabled>',
      '<input type="password" name="pw">',
      '<input type="checkbox" class="lookalike" data-task-line="1">',
    ].join(''))
    const boxes = [...rootWith(html).querySelectorAll('input')]
    expect(boxes).toHaveLength(2)
    expect(boxes.every((box) => box.getAttribute('type') === 'checkbox')).toBe(true)
    expect(boxes.some((box) => box.hasAttribute('disabled'))).toBe(true)
  })
})
