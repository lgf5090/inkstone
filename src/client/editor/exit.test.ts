import type { EditorView } from '@codemirror/view'
import { afterEach, describe, expect, it } from 'vitest'
import { leaveEditor } from './exit'

function pane(label: string) {
  const root = document.createElement('section')
  const toolbar = document.createElement('div')
  toolbar.setAttribute('data-editor-toolbar', '')
  const bold = document.createElement('button')
  bold.textContent = label
  toolbar.append(bold)
  const editor = document.createElement('div')
  const content = document.createElement('div')
  content.contentEditable = 'true'
  content.tabIndex = 0
  editor.append(content)
  root.append(toolbar, editor)
  document.body.append(root)
  return { view: { dom: editor, contentDOM: content } as unknown as EditorView, bold }
}

afterEach(() => {
  document.body.replaceChildren()
})

describe('leaveEditor', () => {
  it('moves the caret from the content to the first control of the nearest toolbar', () => {
    const { view, bold } = pane('Bold')
    view.contentDOM.focus()
    expect(document.activeElement).toBe(view.contentDOM)

    expect(leaveEditor(view)).toBe(true)

    expect(document.activeElement).toBe(bold)
  })

  it('picks the toolbar of its own pane when a split view shows two editors', () => {
    pane('Left')
    const { view, bold } = pane('Right')
    view.contentDOM.focus()

    expect(leaveEditor(view)).toBe(true)

    expect(document.activeElement).toBe(bold)
  })

  it('declines the key when the editor has no toolbar above it', () => {
    const editor = document.createElement('div')
    const content = document.createElement('div')
    content.contentEditable = 'true'
    content.tabIndex = 0
    editor.append(content)
    document.body.append(editor)
    content.focus()
    const view = { dom: editor, contentDOM: content } as unknown as EditorView

    expect(leaveEditor(view)).toBe(false)

    expect(document.activeElement).toBe(content)
  })

  it('focuses the toolbar itself when it holds no enabled control', () => {
    const root = document.createElement('section')
    const toolbar = document.createElement('div')
    toolbar.setAttribute('data-editor-toolbar', '')
    const disabled = document.createElement('button')
    disabled.disabled = true
    toolbar.append(disabled)
    const editor = document.createElement('div')
    const content = document.createElement('div')
    content.contentEditable = 'true'
    content.tabIndex = 0
    editor.append(content)
    root.append(toolbar, editor)
    document.body.append(root)
    content.focus()

    expect(leaveEditor({ dom: editor, contentDOM: content } as unknown as EditorView)).toBe(true)

    expect(document.activeElement).toBe(toolbar)
  })
})
