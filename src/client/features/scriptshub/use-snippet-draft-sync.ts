import { useEffect } from 'react'
import type { Dispatch, MutableRefObject, SetStateAction } from 'react'
import type { ScriptSnippetDetail } from '@shared/scriptshub/types'
import { clearStoredDraft, draftFromDetail, draftKey, readStoredDraft, type Draft, type StoredDraft } from './snippet-editor-draft'

export function useSnippetDraftSync({ detail, draft, dirty, saving, onDirtyChange, setDraft, setActiveKey, setDirty, setConflict, syncedDetailRef, draftBaseRef, skipDraftPersistRef }: {
  detail: ScriptSnippetDetail
  draft: Draft
  dirty: boolean
  saving: boolean
  onDirtyChange?: (dirty: boolean) => void
  setDraft: Dispatch<SetStateAction<Draft>>
  setActiveKey: Dispatch<SetStateAction<string>>
  setDirty: Dispatch<SetStateAction<boolean>>
  setConflict: Dispatch<SetStateAction<boolean>>
  syncedDetailRef: MutableRefObject<string>
  draftBaseRef: MutableRefObject<{ rev: number; rowVersion: number }>
  skipDraftPersistRef: MutableRefObject<boolean>
}): void {
  useEffect(() => {
    const token = `${detail.id}:${detail.rev}:${detail.rowVersion}`
    const previous = syncedDetailRef.current
    if (previous === token) return
    const sameSnippet = previous.startsWith(`${detail.id}:`)
    // The store publishes the saved detail before the editor's save handler has cleared `dirty`.
    // While a save is in flight that revision bump is our own write, not a conflicting remote edit.
    if (sameSnippet && saving) return
    syncedDetailRef.current = token
    if (sameSnippet && dirty) {
      setConflict(true)
      return
    }
    skipDraftPersistRef.current = true
    const stored = sameSnippet ? null : readStoredDraft(detail)
    if (sameSnippet) clearStoredDraft(detail.id)
    const next = stored?.draft ?? draftFromDetail(detail)
    draftBaseRef.current = {
      rev: stored?.baseRev ?? detail.rev,
      rowVersion: stored?.baseRowVersion ?? detail.rowVersion,
    }
    setDraft(next)
    setActiveKey((current) => (next.files.some((file) => file.key === current) ? current : next.files[0]?.key ?? ''))
    setDirty(Boolean(stored))
    setConflict(false)
  }, [detail.id, detail.rev, detail.rowVersion, saving])

  useEffect(() => {
    onDirtyChange?.(dirty)
  }, [dirty, onDirtyChange])

  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange])

  useEffect(() => {
    if (skipDraftPersistRef.current) {
      skipDraftPersistRef.current = false
      return
    }
    if (!dirty) {
      clearStoredDraft(detail.id)
      return
    }
    try {
      const stored: StoredDraft = {
        draft,
        baseRev: draftBaseRef.current.rev,
        baseRowVersion: draftBaseRef.current.rowVersion,
        savedAt: Date.now(),
      }
      window.sessionStorage.setItem(draftKey(detail.id), JSON.stringify(stored))
    } catch (error) {
      console.warn('[inkstone] scriptshub draft could not be stored:', error instanceof Error ? error.message : error)
    }
  }, [detail.id, detail.rev, detail.rowVersion, draft, dirty])
}
