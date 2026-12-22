/** Confirmation flows for switching, closing, and discarding unsaved content in database studio. */
import { t } from '../../../lib/i18n'
import { confirm } from '../../../components/overlay'
import type { QueryDraftState } from './QueryTab'
import type { StudioTabState } from './studio-app-support'
import type { StudioSelection } from './types'

interface StudioDiscardConfirmParams {
  diagramDirty: boolean
  tabs: StudioTabState[]
  dirtyTabs: Record<string, boolean>
  queryDraftsRef: { current: Record<string, QueryDraftState> }
  selection: StudioSelection | null
  localDirty: boolean
}

export function useStudioDiscardConfirm({
  diagramDirty,
  tabs,
  dirtyTabs,
  queryDraftsRef,
  selection,
  localDirty,
}: StudioDiscardConfirmParams) {
  const confirmDiagramDiscard = async (): Promise<boolean> => {
    if (!diagramDirty) return true
    return await confirm({
      title: t('development.database.diagram.discard_title'),
      description: t('development.database.diagram.discard_description'),
      confirmLabel: t('development.database.diagram.exit'),
      tone: 'danger',
    })
  }

  const confirmDiscardTab = async (id?: string): Promise<boolean> => {
    const pending = tabs.filter((tab) => (
      (dirtyTabs[tab.id] || (tab.kind === 'query' && queryDraftsRef.current[tab.id]?.dirty))
      && (id === undefined || tab.id === id)
    ))
    if (pending.length === 0) return true
    const hasData = pending.some((tab) => tab.kind === 'data')
    const hasQuery = pending.some((tab) => tab.kind === 'query')
    const title = hasData
      ? t('development.database.table.uncommitted')
      : hasQuery ? t('shell.unsaved_changes') : t('development.database.diagram.discard_title')
    const description = hasData
      ? t('development.database.table.refresh_blocked')
      : hasQuery ? undefined : t('development.database.diagram.discard_description')
    return await confirm({
      title,
      ...(description ? { description } : {}),
      confirmLabel: t(hasData || hasQuery ? 'development.database.table.discard' : 'development.database.diagram.exit'),
      tone: 'danger',
    })
  }

  const confirmDiscardLocal = async (): Promise<boolean> => {
    if (!(await confirmDiscardTab())) return false
    if (!(await confirmDiagramDiscard())) return false
    if (selection?.kind !== 'local' || !localDirty) return true
    return await confirm({
      title: t('development.database.app.local_discard_title'),
      description: t('development.database.app.local_discard_description'),
      confirmLabel: t('development.database.app.local_discard'),
      tone: 'danger',
    })
  }

  return { confirmDiagramDiscard, confirmDiscardTab, confirmDiscardLocal }
}
