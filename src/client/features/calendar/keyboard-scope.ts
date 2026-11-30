const EDITABLE_SELECTOR = 'input, textarea, select, [contenteditable="true"]'
const INTERACTIVE_SELECTOR = 'button, a, [role="button"]'
const OVERLAY_SELECTOR = '[role="dialog"], [role="menu"]'

export function calendarShortcutsBlocked(active: Element | null, overlayOpen: boolean): boolean {
  if (overlayOpen || !active) return overlayOpen
  if (active.matches(EDITABLE_SELECTOR) || active.closest(OVERLAY_SELECTOR)) return true
  const interactive = active.closest(INTERACTIVE_SELECTOR)
  return interactive !== null && !interactive.classList.contains('df-event')
}

export function calendarOverlayOpen(): boolean {
  return Boolean(document.querySelector(OVERLAY_SELECTOR))
}
