import { useEffect } from 'react'

const DRAFT_KEY_PREFIX = 'inkstone:todo-editor-draft:'

/** One key per editor target: an existing task's id, or `new` for the create form. */
export function editorDraftKey(taskId?: string): string {
  return `${DRAFT_KEY_PREFIX}${taskId ?? 'new'}`
}

export function readEditorDraft(key: string): unknown {
  try {
    const raw = sessionStorage.getItem(key)
    return raw === null ? null : JSON.parse(raw)
  } catch {
    // Storage can be unavailable or hold a corrupt value; the editor simply opens without a draft.
    return null
  }
}

export function clearEditorDraft(key: string): void {
  try {
    sessionStorage.removeItem(key)
  } catch {
    // Nothing to clear if storage is unavailable.
  }
}

/**
 * Keeps a dirty editor's form in `sessionStorage` until it is saved or discarded.
 *
 * This is the browser-level leave guard without a native dialog: the repo's no-native-dialog guard
 * forbids raising `beforeunload`'s prompt (AGENTS.md §11 and tests/no-native-dialogs.test.ts), so the
 * snapshot is written as the reader types and offered back through the app's own restore prompt after
 * a reload. A storage failure (private mode, quota) is best-effort only: the in-app discard confirm
 * still guards every in-app exit, so the error is deliberately swallowed rather than shown.
 */
export function useUnsavedGuard(active: boolean, dirty: boolean, key: string, snapshot: unknown): void {
  const serialized = JSON.stringify(snapshot)
  useEffect(() => {
    if (!active) return
    if (!dirty) {
      clearEditorDraft(key)
      return
    }
    try {
      sessionStorage.setItem(key, serialized)
    } catch {
      // Best-effort persistence: the draft remains in memory and in-app exits still confirm.
    }
  }, [active, dirty, key, serialized])
}