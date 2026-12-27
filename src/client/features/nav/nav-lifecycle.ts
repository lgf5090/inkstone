let installed = false

export function installNavListeners(flush: () => void, reload: () => void): void {
  if (installed || typeof window === 'undefined') return
  installed = true
  const onPageHide = () => flush()
  window.addEventListener('pagehide', onPageHide)
  window.addEventListener('online', reload)
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush()
  })
  // The store is a module singleton, so this listener is intentionally never removed; a page is the
  // lifetime of this app and a second one after a full reload starts from a new module graph.
}