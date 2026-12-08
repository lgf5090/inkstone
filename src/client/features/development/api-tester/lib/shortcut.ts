import { isImeComposing } from '../../../../lib/ime'

/**
 * Cmd/Ctrl+Enter sends the active request from anywhere in the module.
 *
 * The URL field's own Enter handler answers the bare key only, so the two paths cannot both fire
 * for one keystroke. An IME frame is excluded the same way every other bare-key handler here is.
 */
export function isSendShortcut(event: KeyboardEvent): boolean {
  if (event.key !== 'Enter' || (!event.metaKey && !event.ctrlKey)) return false
  if (event.defaultPrevented || isImeComposing(event)) return false
  return true
}

/**
 * Cmd/Ctrl+K opens the command palette — the single entry point to the shortcuts on offer, so a new
 * action does not need a memorable key combination of its own.
 *
 * The modified key is checked on the letter rather than the layout, and Alt is excluded because on
 * Windows AltGr arrives as Ctrl+Alt (typing `k` on such a layout must not open a palette).
 */
export function isPaletteShortcut(event: KeyboardEvent): boolean {
  if (event.key.toLowerCase() !== 'k' || (!event.metaKey && !event.ctrlKey)) return false
  if (event.altKey || event.shiftKey || event.defaultPrevented || isImeComposing(event)) return false
  return true
}
