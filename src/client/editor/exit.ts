import type { EditorView } from '@codemirror/view'

const EXIT_SELECTOR = 'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/**
 * Hands the keyboard back to the toolbar that belongs to this editor.
 *
 * The editor claims Tab for indentation, so a reader who arrived by keyboard has no other way out of
 * the content. Escape is bound below the completion and search keymaps, which pass on the key when
 * they have nothing open, so this only runs when nothing else wanted it. The search for the toolbar
 * starts at the editor and climbs, because a split view puts two of them on one page and the one
 * above *this* editor is the one the reader expects.
 */
export function leaveEditor(view: EditorView): boolean {
  const toolbar = nearestToolbar(view.dom)
  if (!toolbar)
    return false
  const first = toolbar.querySelector<HTMLElement>(EXIT_SELECTOR)
  view.contentDOM.blur()
  if (first) {
    first.focus()
    return true
  }
  toolbar.tabIndex = -1
  toolbar.focus()
  return true
}

function nearestToolbar(from: HTMLElement): HTMLElement | null {
  for (let node: HTMLElement | null = from; node; node = node.parentElement) {
    const toolbar = node.querySelector<HTMLElement>('[data-editor-toolbar]')
    if (toolbar)
      return toolbar
  }
  return null
}
