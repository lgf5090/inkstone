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
 * Moves messages and offers to take the move back. The server records where every moved message
 * came from, so undo restores those records atomically instead of the client guessing a folder.
 */
export function useEmailMoveActions(accountId: string, folderId: string | null): EmailMoveActions {
  const selectedIds = useEmailStore((state) => state.selectedIds)
  const batchEmails = useEmailStore((state) => state.batchEmails)
  const batchEmailsWithUndo = useEmailStore((state) => state.batchEmailsWithUndo)
  const undoEmails = useEmailStore((state) => state.undoEmails)

  const undoMove = async (tokens: readonly string[]): Promise<void> => {
    const restored = await undoEmails(accountId, tokens)
    useUi.getState().toast({
      title: t(restored ? 'email.undo.restored' : 'email.undo.failed'),
      tone: restored ? 'success' : 'danger',
    })
  }

  const moveWithUndo = async (
    action: 'archive' | 'trash' | 'move',
    ids: readonly string[],
    targetFolderId?: string,
  ): Promise<boolean> => {
    const unique = [...new Set(ids)]
    if (unique.length === 0) return false
    const result = await batchEmailsWithUndo(accountId, action, action === 'move' ? targetFolderId : undefined, unique)
    if (!result) return false
    const count = unique.length
    const key = action === 'archive'
      ? count === 1 ? 'email.undo.archived_one' : 'email.undo.archived_other'
      : action === 'trash'
        ? count === 1 ? 'email.undo.trashed_one' : 'email.undo.trashed_other'
        : count === 1 ? 'email.undo.moved_one' : 'email.undo.moved_other'
    if (result.undoTokens.length === 0) {
      useUi.getState().toast({ title: t(key, { count }), tone: 'success' })
      return true
    }
    toastWithUndo(t(key, { count }), () => { void undoMove(result.undoTokens) }, { duration: UNDO_TOAST_MS })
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