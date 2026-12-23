const FAVICON_STORAGE_KEY = 'inkstone.password.favicon-enabled'
const listeners = new Set<() => void>()

/** Favicons load through this deployment's proxy, so the preference is opt-out. */
export function isFaviconEnabled(): boolean {
  try {
    return window.localStorage.getItem(FAVICON_STORAGE_KEY) !== '0'
  } catch (err) {
    // Private browsing or a locked-down webview can deny storage; keep the default on.
    console.warn('password: favicon preference unavailable', err)
    return true
  }
}

export function setFaviconEnabled(enabled: boolean): void {
  try {
    window.localStorage.setItem(FAVICON_STORAGE_KEY, enabled ? '1' : '0')
  } catch (err) {
    console.warn('password: failed to persist favicon preference', err)
  }
  for (const listener of listeners) listener()
}

export function subscribeFaviconPreference(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}