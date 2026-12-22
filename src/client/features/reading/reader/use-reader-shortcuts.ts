/**
 * The reader's keyboard shortcuts.
 *
 * Dispatched from the same table the shortcut sheet renders, and it bows out when the keystroke started
 * in a control that consumes Space or Escape — the rule the command palette follows. The handler reads
 * the current panel, selection and book on every render, but the window listener is bound once: the ref
 * carries the latest handler to the stable listener.
 */
import { useEffect, useRef, type Dispatch, type SetStateAction } from 'react'
import { navigateToPath } from '../../../lib/app-history'
import { ownsKey, shortcutAllowedWhilePanelOpen, shortcutFor } from './shortcuts'
import type { PanelName } from './reader-view-helpers'

export interface ReaderShortcutOptions {
  panel: PanelName
  /** True when something floats over the page that Escape should close. */
  overlayOpen: boolean
  onClose: () => void
  onPanel: Dispatch<SetStateAction<PanelName>>
  turn: (direction: 1 | -1) => void
  goToFraction: (fraction: number) => void
  toggleFullscreen: () => void
  addMark: () => void | Promise<void>
  stepHighlight: (direction: 1 | -1) => void
}

export function useReaderShortcuts({
  panel, overlayOpen, onClose, onPanel, turn, goToFraction, toggleFullscreen, addMark, stepHighlight,
}: ReaderShortcutOptions): void {
  const keyHandlerRef = useRef<(event: KeyboardEvent) => void>(() => {})

  const onKey = (event: KeyboardEvent) => {
    // Another handler already acted on this keystroke — respecting that is how a widget inside the
    // reader (a menu, a dialog's own shortcuts) keeps its keys.
    if (event.defaultPrevented) return
    // A field owns its keystrokes. The exception is Escape while something is open over the page:
    // that is the reader saying "get me out of here", and without it the search box would be a trap.
    // With nothing open, Escape belongs to the field itself — the page-number box uses it to cancel.
    if (ownsKey(event.target, event.key) && !(event.key === 'Escape' && overlayOpen)) return
    if (event.metaKey || event.ctrlKey || event.altKey) return
    const entry = shortcutFor(event.key)
    if (!entry) return
    if (panel && !shortcutAllowedWhilePanelOpen(entry, panel)) return
    event.preventDefault()
    switch (entry.action) {
      case 'next': turn(1); break
      case 'prev': turn(-1); break
      case 'first': goToFraction(0); break
      case 'last': goToFraction(1); break
      case 'close':
        if (overlayOpen) onClose()
        else navigateToPath('/reading')
        break
      case 'fullscreen': toggleFullscreen(); break
      case 'mark': void addMark(); break
      case 'prevHighlight': stepHighlight(-1); break
      case 'nextHighlight': stepHighlight(1); break
      default: {
        const panelName = entry.panel
        if (panelName) onPanel((current) => (current === panelName ? null : panelName))
      }
    }
  }
  useEffect(() => {
    keyHandlerRef.current = onKey
  }, [onKey])
  useEffect(() => {
    const listener = (event: KeyboardEvent) => keyHandlerRef.current(event)
    window.addEventListener('keydown', listener)
    return () => window.removeEventListener('keydown', listener)
  }, [])
}