/** Database studio tab open, switch, and close actions. */
import { t } from '../../../lib/i18n'
import { nextTabId, queryTab, type StudioTabState } from './studio-app-support'
import type { StudioTab } from './types'
import type { Dispatch, SetStateAction } from 'react'

interface StudioTabActionsParams {
  tabs: StudioTabState[]
  activeTabId: string
  setTabs: Dispatch<SetStateAction<StudioTabState[]>>
  setActiveTabId: (id: string) => void
  isSmall: boolean
  setMobileSidebarOpen: (open: boolean) => void
  setMenuOpen: (open: boolean) => void
  cancelPendingDraft: (tabId?: string) => void
  clearQueryDraft: (id: string) => void
  setTabDirty: (id: string, dirty: boolean) => void
  confirmDiagramDiscard: () => Promise<boolean>
  confirmDiscardTab: (id?: string) => Promise<boolean>
}

export function useStudioTabActions({
  tabs,
  activeTabId,
  setTabs,
  setActiveTabId,
  isSmall,
  setMobileSidebarOpen,
  setMenuOpen,
  cancelPendingDraft,
  clearQueryDraft,
  setTabDirty,
  confirmDiagramDiscard,
  confirmDiscardTab,
}: StudioTabActionsParams) {
  const openTab = (tab: StudioTabState) => {
    const existing = tabs.find((entry) => entry.kind === tab.kind && entry.table === tab.table && tab.kind !== 'query')
    if (existing) {
      setActiveTabId(existing.id)
      if (isSmall) setMobileSidebarOpen(false)
      return
    }
    setTabs((current) => [...current, tab])
    setActiveTabId(tab.id)
    if (isSmall) setMobileSidebarOpen(false)
  }

  const openDataTab = (table: string) => {
    openTab({ id: nextTabId(), kind: 'data', table })
  }

  const openSchemaTab = (table: string) => {
    openTab({ id: nextTabId(), kind: 'schema', table })
  }

  const openQueryTab = (initialSql?: string) => {
    const tab = queryTab(initialSql)
    setTabs((current) => [...current, tab])
    setActiveTabId(tab.id)
    setMenuOpen(false)
  }

  const openToolsTab = () => {
    openTab({ id: nextTabId(), kind: 'tools' })
    setMenuOpen(false)
  }

  const openErdTab = () => {
    openTab({ id: nextTabId(), kind: 'erd' })
    setMenuOpen(false)
  }

  const focusTab = (id: string) => {
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)?.focus({ preventScroll: true })
    })
  }

  const closeTab = (id: string) => {
    void (async () => {
      const target = tabs.find((tab) => tab.id === id)
      if (!target) return
      if (target.kind === 'erd' && !(await confirmDiagramDiscard())) return
      if (target && !(await confirmDiscardTab(id))) return
      const index = tabs.findIndex((tab) => tab.id === id)
      if (index < 0) return
      cancelPendingDraft(id)
      if (target.kind === 'query') clearQueryDraft(id)
      else setTabDirty(id, false)
      const next = tabs.filter((tab) => tab.id !== id)
      if (next.length === 0) {
        const replacement = queryTab()
        setTabs([replacement])
        setActiveTabId(replacement.id)
        focusTab(replacement.id)
        return
      }
      const adjacent = next[Math.min(index, next.length - 1)]!
      if (activeTabId === id) setActiveTabId(adjacent.id)
      setTabs(next)
      focusTab(adjacent.id)
    })()
  }

  const tabTitle = (tab: StudioTab) => {
    if (tab.kind === 'query') return t('development.database.app.query')
    if (tab.kind === 'tools') return t('development.database.app.mass_ops')
    if (tab.kind === 'erd') return t('development.database.app.erd')
    if (tab.table) return t('development.database.app.tab_with_table', {
      title: tab.kind === 'data' ? t('development.database.app.data') : t('development.database.app.schema'),
      table: tab.table,
    })
    return t('development.database.app.query')
  }

  return { openTab, openDataTab, openSchemaTab, openQueryTab, openToolsTab, openErdTab, focusTab, closeTab, tabTitle }
}
