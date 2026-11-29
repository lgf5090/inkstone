import { useCallback, useRef, useState } from 'react'
import { createDiagramHistory, type DiagramHistory } from './diagram-history'
import type { DiagramDraft } from './diagram'

export type ErdDraftSignature = (draft: DiagramDraft) => string

export interface UseErdDraftHistoryResult {
  draft: DiagramDraft | null
  dirty: boolean
  canUndo: boolean
  canRedo: boolean
  getDraft(): DiagramDraft | null
  push(next: DiagramDraft, options?: { coalesceKey?: string }): void
  undo(): boolean
  redo(): boolean
  reset(next: DiagramDraft): void
  markSaved(): void
}

/** React state wrapper around the existing pure diagram history stack. */
export function useErdDraftHistory(signature: ErdDraftSignature): UseErdDraftHistoryResult {
  const historyRef = useRef<DiagramHistory<DiagramDraft> | null>(null)
  const [, setHistoryTick] = useState(0)
  const [baseline, setBaseline] = useState('')
  const bump = useCallback(() => setHistoryTick((tick) => tick + 1), [])

  const getDraft = useCallback(() => historyRef.current?.present ?? null, [])

  const push = useCallback((next: DiagramDraft, options?: { coalesceKey?: string }) => {
    const history = historyRef.current
    if (!history) return
    history.push(next, options)
    bump()
  }, [bump])

  const undo = useCallback(() => {
    if (!historyRef.current?.undo()) return false
    bump()
    return true
  }, [bump])

  const redo = useCallback(() => {
    if (!historyRef.current?.redo()) return false
    bump()
    return true
  }, [bump])

  const reset = useCallback((next: DiagramDraft) => {
    historyRef.current = createDiagramHistory(next)
    setBaseline(signature(next))
    bump()
  }, [bump, signature])

  const markSaved = useCallback(() => {
    const history = historyRef.current
    if (!history) return
    history.reset(history.present)
    setBaseline(signature(history.present))
    bump()
  }, [bump, signature])

  const draft = getDraft()
  const dirty = Boolean(draft && baseline && signature(draft) !== baseline)

  return {
    draft,
    dirty,
    canUndo: historyRef.current?.canUndo ?? false,
    canRedo: historyRef.current?.canRedo ?? false,
    getDraft,
    push,
    undo,
    redo,
    reset,
    markSaved,
  }
}
