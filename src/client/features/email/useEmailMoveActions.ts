import type { EmailBatchAction, EmailSummary } from '@shared/email/model'
import { t } from '../../lib/i18n'
import { toastWithUndo, useUi } from '../../store/ui'
import { useEmailStore } from './store'

/** How long the archive/trash/move toast keeps the inverse action available. */
const UNDO_TOAST_MS = 6000

export interface EmailMoveActions {
  moveWithUndo: (action: 'archive' | 'trash' | 'move', ids: readonly string[], targetFolderId?: string) => Promise<boolean>
  moveTo: (summary: EmailSummary, folderIdTo: string) => void
  archive: (summary: EmailSummary) => void
  runBatch: (action: EmailBatchAction, folderIdTo?: string) => Promise<boolean>
}

/**
 * Moves messages and offers to take the move back. Undo is another batch call with the inverse
 * action, so "restored" means exactly what the server says it means.
 */
export function useEmailMoveActions(accountId: string, folderId: string | null): EmailMoveActions {
  const messages = useEmailStore((state) => state.messages)
  const thread = useEmailStore((state) => state.thread)
  const selectedMessage = useEmailStore((state) => state.selectedMessage)
  const selectedIds = useEmailStore((state) => state.selectedIds)
  const batchEmails = useEmailStore((state) => state.batchEmails)

  /** Where each message sits right now, so an undo can put it back rather than guess a folder. */
  const foldersById = (ids: readonly string[]): Map<string, string[]> => {
    const sources = new Map<string, string[]>()
    for (const id of ids) {
      const row = messages.find((entry) => entry.id === id)
        ?? thread.find((entry) => entry.id === id)
        ?? (selectedMessage?.id === id ? selectedMessage : null)
      const source = row?.folderId ?? folderId ?? 'inbox'
      const group = sources.get(source) ?? []
      group.push(id)
      sources.set(source, group)
    }
    return sources
  }

  const undoMove = async (action: 'archive' | 'trash' | 'move', sources: Map<string, string[]>): Promise<void> => {
    let failed = false
    if (action === 'trash') {
      // The server recorded the folder each message left, so restore is its decision, not ours.
      failed = !(await batchEmails(accountId, 'restore', undefined, [...sources.values()].flat()))
    } else {
      for (const [sourceFolder, group] of sources) {
        const restored = await batchEmails(accountId, 'move', sourceFolder, group)
        if (!restored) failed = true
      }
    }
    useUi.getState().toast({
      title: t(failed ? 'email.undo.failed' : 'email.undo.restored'),
      tone: failed ? 'danger' : 'success',
    })
  }

  const moveWithUndo = async (
    action: 'archive' | 'trash' | 'move',
    ids: readonly string[],
    targetFolderId?: string,
  ): Promise<boolean> => {
    const unique = [...new Set(ids)]
    if (unique.length === 0) return false
    const sources = foldersById(unique)
    const moved = await batchEmails(accountId, action, action === 'move' ? targetFolderId : undefined, unique)
    if (!moved) return false
    const count = unique.length
    const key = action === 'archive'
      ? count === 1 ? 'email.undo.archived_one' : 'email.undo.archived_other'
      : action === 'trash'
        ? count === 1 ? 'email.undo.trashed_one' : 'email.undo.trashed_other'
        : count === 1 ? 'email.undo.moved_one' : 'email.undo.moved_other'
    toastWithUndo(t(key, { count }), () => { void undoMove(action, sources) }, { duration: UNDO_TOAST_MS })
    return true
  }

  const moveTo = (summary: EmailSummary, folderIdTo: string): void => {
    void moveWithUndo('move', [summary.id], folderIdTo)
  }

  const archive = (summary: EmailSummary): void => {
    void moveWithUndo('archive', [summary.id])
  }

  const runBatch: EmailMoveActions['runBatch'] = (action, folderIdTo) => {
    if (action === 'archive' || action === 'trash' || action === 'move') {
      return moveWithUndo(action, [...selectedIds], folderIdTo)
    }
    return batchEmails(accountId, action, folderIdTo)
  }

  return { moveWithUndo, moveTo, archive, runBatch }
}
