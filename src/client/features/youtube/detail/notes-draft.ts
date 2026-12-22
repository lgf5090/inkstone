const DRAFT_PREFIX = 'inkstone.youtube.note.v1:'

export function noteDraftKey(videoId: string): string {
  return `${DRAFT_PREFIX}${videoId}`
}

function storage(): Storage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  }
  catch {
    // Storage access can throw in privacy mode; callers fall back to memory.
    return null
  }
}

export function readNoteDraft(videoId: string, savedNotes: string): string | null {
  const raw = storage()?.getItem(noteDraftKey(videoId))
  if (!raw) return null
  try {
    const parsed = JSON.parse(raw) as unknown
    if (!parsed || typeof parsed !== 'object') return null
    const draft = (parsed as { draft?: unknown }).draft
    return typeof draft === 'string' && draft !== savedNotes ? draft : null
  }
  catch {
    // Malformed JSON is treated as no draft.
    return null
  }
}

export function writeNoteDraft(videoId: string, draft: string, savedNotes: string): void {
  if (!draft || draft === savedNotes) {
    clearNoteDraft(videoId)
    return
  }
  try {
    storage()?.setItem(noteDraftKey(videoId), JSON.stringify({ videoId, draft, at: Date.now() }))
  }
  catch {
    // Quota or privacy mode: keep the text in memory for this session.
    return
  }
}

export function clearNoteDraft(videoId: string): void {
  try {
    storage()?.removeItem(noteDraftKey(videoId))
  }
  catch {
    // Nothing to clear when storage is unavailable.
    return
  }
}

export function hasNoteDraft(videoId: string): boolean {
  try {
    return Boolean(storage()?.getItem(noteDraftKey(videoId)))
  }
  catch {
    // Unavailable storage cannot hold a draft.
    return false
  }
}

/**
 * `beforeunload` is the sanctioned forced-API exception to the no-native-dialog rule; this wrapper
 * keeps the listener encapsulated so callers never touch `window.confirm`.
 */
export function registerNoteLeaveGuard(active: boolean): () => void {
  if (!active || typeof window === 'undefined') return () => {}
  const onBeforeUnload = (event: BeforeUnloadEvent): void => {
    event.preventDefault()
    event.returnValue = ''
  }
  window.addEventListener('beforeunload', onBeforeUnload)
  return () => window.removeEventListener('beforeunload', onBeforeUnload)
}