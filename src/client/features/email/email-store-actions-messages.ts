import type { EmailState, EmailStoreGet, EmailStoreSet } from './email-store-support'
import { createEmailBatchActions } from './email-store-actions-batch'
import { createEmailFlagActions } from './email-store-actions-flags'
import { createEmailMoveActions } from './email-store-actions-moves'
import { createEmailSelectionActions } from './email-store-actions-selection'

export function createEmailMessageActions(set: EmailStoreSet, get: EmailStoreGet): Pick<EmailState, 'openMessage' | 'clearOpenMessage' | 'toggleSelected' | 'selectRange' | 'selectAll' | 'clearSelection' | 'batchEmails' | 'batchEmailsWithUndo' | 'undoEmails' | 'tagEmails' | 'setEmailsImportant' | 'snoozeEmails' | 'collectMatchingIds' | 'markThreadRead' | 'setRead' | 'toggleStar' | 'toggleImportant' | 'setFocused' | 'muteThread' | 'setFollowUp' | 'moveMessage' | 'deleteMessage' | 'snoozeMessage' | 'unsnoozeMessage' | 'retrySend'> {
  return {
    ...createEmailSelectionActions(set, get),
    ...createEmailBatchActions(set, get),
    ...createEmailFlagActions(set, get),
    ...createEmailMoveActions(set, get),
  }
}