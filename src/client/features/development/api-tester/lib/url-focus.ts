/**
 * A request to put the caret in the URL field, sent to whichever composer is on screen.
 *
 * The palette lives above the composer and the field lives below it, so a direct ref would tie the
 * two components together. One window event keeps the palette from knowing how a request is composed.
 */
const URL_FOCUS_EVENT = 'inkstone:apitester-focus-url'

export function requestUrlFocus(): void {
  window.dispatchEvent(new Event(URL_FOCUS_EVENT))
}

export function onRequestUrlFocus(handler: () => void): () => void {
  window.addEventListener(URL_FOCUS_EVENT, handler)
  return () => window.removeEventListener(URL_FOCUS_EVENT, handler)
}
