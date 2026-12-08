import type { KeyboardEvent } from 'react'

/**
 * The arrow-key contract every `role="tree"` in this module answers to.
 *
 * A row is one tab stop, so the tree moves the caret itself instead of leaving the reader to tab
 * through every row. `event.target` has to be the treeitem: a row holds a rename field and a menu
 * button, and neither of those should answer to the tree's keys.
 */
export function treeItemKeyDown(
  event: KeyboardEvent<HTMLElement>,
  actions: { isFolder: boolean; expanded: boolean; toggle: () => void; activate: () => void },
): void {
  if (event.target !== event.currentTarget) return
  const tree = event.currentTarget.closest('[role="tree"]')
  if (!tree) return
  const items = [...tree.querySelectorAll<HTMLElement>('[role="treeitem"]')]
  const index = items.indexOf(event.currentTarget)
  if (index < 0) return

  const focus = (target: HTMLElement | undefined) => {
    if (!target) return
    event.preventDefault()
    target.focus()
  }

  switch (event.key) {
    case 'ArrowDown':
      focus(items[index + 1])
      return
    case 'ArrowUp':
      focus(items[index - 1])
      return
    case 'Home':
      focus(items[0])
      return
    case 'End':
      focus(items[items.length - 1])
      return
    case 'ArrowRight':
      if (!actions.isFolder) return
      event.preventDefault()
      if (actions.expanded) focus(items[index + 1])
      else actions.toggle()
      return
    case 'ArrowLeft':
      if (actions.isFolder && actions.expanded) {
        event.preventDefault()
        actions.toggle()
        return
      }
      focus(event.currentTarget.parentElement?.closest<HTMLElement>('[role="treeitem"]') ?? undefined)
      return
    case 'Enter':
    case ' ':
      event.preventDefault()
      actions.activate()
      return
    default:
  }
}
