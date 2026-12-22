/** Database studio query drafts, tab sessions and persistence state. */
import { useCallback, useEffect, useRef, useState } from 'react'
import { saveStudioLayout, DRAFT_MAX_CHARS } from './layout'
import { saveStudioSession } from './session'
import { DRAFT_DEBOUNCE_MS } from './studio-app-support'
import { queryTab, type StudioTabState } from './studio-app-support'
import type { QueryDraftState } from './QueryTab'
import type { StudioSelection } from './types'

interface StudioDraftParams {
  selection: StudioSelection | null
  localDirty: boolean
  sessionKeyRef: { current: string | null }
  sessionRestoredRef: { current: string | null }
}

export function useStudioDrafts({ selection, localDirty, sessionKeyRef, sessionRestoredRef }: StudioDraftParams) {
  const [dirtyTabs, setDirtyTabs] = useState<Record<string, boolean>>({})
  const [queryDrafts, setQueryDrafts] = useState<Record<string, QueryDraftState>>({})
  const [tabs, setTabs] = useState<StudioTabState[]>(() => [queryTab()])
  const [activeTabId, setActiveTabId] = useState('')
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const draftPending = useRef<{ tabId: string; connectionId: string; text: string } | null>(null)
  const draftHandlers = useRef(new Map<string, (text: string) => void>())
  const queryStateHandlers = useRef(new Map<string, (state: QueryDraftState) => void>())
  const queryDraftsRef = useRef(queryDrafts)
  const activeTabIdRef = useRef('')
  const tabsRef = useRef(tabs)
  const selectionRef = useRef<StudioSelection | null>(null)
  selectionRef.current = selection
  activeTabIdRef.current = activeTabId
  tabsRef.current = tabs

  const setTabDirty = useCallback((id: string, dirty: boolean) => {
    setDirtyTabs((current) => {
      if (Boolean(current[id]) === dirty) return current
      const next = { ...current }
      if (dirty) next[id] = true
      else delete next[id]
      return next
    })
  }, [])

  const setQueryDraftState = useCallback((id: string, state: QueryDraftState) => {
    const previous = queryDraftsRef.current[id]
    const next = { ...queryDraftsRef.current, [id]: state }
    queryDraftsRef.current = next
    // The tab strip and the close guard only read `dirty`; the SQL text and revision stay in the ref.
    // Updating state on every keystroke used to re-render the sidebar and every mounted tab.
    if (previous && previous.dirty === state.dirty) return
    setQueryDrafts(next)
    setTabDirty(id, state.dirty)
  }, [setTabDirty])

  const clearQueryDraft = useCallback((id: string) => {
    const next = { ...queryDraftsRef.current }
    delete next[id]
    queryDraftsRef.current = next
    setQueryDrafts(next)
    setTabDirty(id, false)
    draftHandlers.current.delete(id)
    queryStateHandlers.current.delete(id)
  }, [setTabDirty])

  const cancelPendingDraft = useCallback((tabId?: string) => {
    if (tabId && draftPending.current?.tabId !== tabId) return
    if (draftTimer.current) clearTimeout(draftTimer.current)
    draftTimer.current = null
    draftPending.current = null
  }, [])

  const persistSession = useCallback(() => {
    const key = sessionKeyRef.current
    if (!key || sessionRestoredRef.current !== key) return
    const currentTabs = tabsRef.current
    saveStudioSession(key, {
      tabs: currentTabs.map((tab) => ({
        kind: tab.kind,
        ...(tab.table ? { table: tab.table } : {}),
        ...(tab.kind === 'query' ? { sql: queryDraftsRef.current[tab.id]?.sql ?? tab.initialSql ?? '' } : {}),
      })),
      activeIndex: Math.max(0, currentTabs.findIndex((tab) => tab.id === activeTabIdRef.current)),
    })
  }, [])

  const persistDraft = useCallback((tabId: string, connectionId: string, text: string) => {
    const selection = selectionRef.current
    if (selection?.kind !== 'saved' || selection.id !== connectionId || activeTabIdRef.current !== tabId) return
    if (draftTimer.current) clearTimeout(draftTimer.current)
    draftPending.current = { tabId, connectionId, text }
    draftTimer.current = setTimeout(() => {
      const pending = draftPending.current
      draftPending.current = null
      draftTimer.current = null
      if (pending) saveStudioLayout({ activeConnectionId: pending.connectionId, draft: pending.text.slice(0, DRAFT_MAX_CHARS) })
      persistSession()
    }, DRAFT_DEBOUNCE_MS)
  }, [persistSession])

  const draftHandlerFor = (tabId: string, connectionId: string): ((text: string) => void) => {
    const existing = draftHandlers.current.get(tabId)
    if (existing) return existing
    const handler = (text: string) => persistDraft(tabId, connectionId, text)
    draftHandlers.current.set(tabId, handler)
    return handler
  }

  const queryStateHandlerFor = (tabId: string): ((state: QueryDraftState) => void) => {
    const existing = queryStateHandlers.current.get(tabId)
    if (existing) return existing
    const handler = (state: QueryDraftState) => setQueryDraftState(tabId, state)
    queryStateHandlers.current.set(tabId, handler)
    return handler
  }

  useEffect(() => () => {
    if (draftTimer.current) clearTimeout(draftTimer.current)
    draftTimer.current = null
    const pending = draftPending.current
    draftPending.current = null
    if (pending) saveStudioLayout({ activeConnectionId: pending.connectionId, draft: pending.text.slice(0, DRAFT_MAX_CHARS) })
  }, [])


  useEffect(() => {
    if (!localDirty) return
    // The page can disappear without an in-app exit, so the pending draft is flushed here. Raising the
    // browser's leave-page dialog is not an option: native prompts are banned across the app.
    const flushStudioDraftOnUnload = () => {
      const pending = draftPending.current
      if (!pending) return
      draftPending.current = null
      if (draftTimer.current) clearTimeout(draftTimer.current)
      draftTimer.current = null
      saveStudioLayout({
        activeConnectionId: pending.connectionId,
        draft: pending.text.slice(0, DRAFT_MAX_CHARS),
      })
    }
    window.addEventListener('beforeunload', flushStudioDraftOnUnload)
    window.addEventListener('pagehide', flushStudioDraftOnUnload)
    return () => {
      window.removeEventListener('beforeunload', flushStudioDraftOnUnload)
      window.removeEventListener('pagehide', flushStudioDraftOnUnload)
    }
  }, [localDirty])

  useEffect(() => {
    if (!activeTabId && tabs.length > 0) setActiveTabId(tabs[0]!.id)
  }, [activeTabId, tabs])

  useEffect(() => {
    const timer = setTimeout(persistSession, 400)
    return () => clearTimeout(timer)
  }, [tabs, activeTabId, persistSession])

  const [visitedTabIds, setVisitedTabIds] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    if (!activeTabId) return
    setVisitedTabIds((current) => {
      if (current.has(activeTabId)) return current
      const next = new Set(current)
      next.add(activeTabId)
      return next
    })
  }, [activeTabId])

  return {
    tabs,
    setTabs,
    activeTabId,
    setActiveTabId,
    dirtyTabs,
    setDirtyTabs,
    queryDrafts,
    setQueryDrafts,
    queryDraftsRef,
    draftHandlers,
    queryStateHandlers,
    setTabDirty,
    setQueryDraftState,
    clearQueryDraft,
    cancelPendingDraft,
    persistSession,
    draftHandlerFor,
    queryStateHandlerFor,
    visitedTabIds,
  }
}
