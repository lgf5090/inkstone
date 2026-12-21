import { create } from 'zustand'
export * from './email-store-support'
import { bindEmailStore } from './email-store-ref'
import { createEmailPollingActions } from './email-store-actions-polling'
import { createEmailAccountActions } from './email-store-actions-accounts'
import { createEmailListActions } from './email-store-actions-list'
import { createEmailMessageActions } from './email-store-actions-messages'
import { createEmailScheduledActions } from './email-store-actions-scheduled'
import { INITIAL, POLL_INTERVAL_MS } from './email-store-support'
import type { EmailState } from './email-store-support'

export const useEmailStore = create<EmailState>((set, get) => ({
  ...INITIAL,
  ...createEmailPollingActions(set, get),
  ...createEmailAccountActions(set, get),
  ...createEmailListActions(set, get),
  ...createEmailMessageActions(set, get),
  ...createEmailScheduledActions(set, get),
  clearActionError: () => set({ actionError: null }),
}))

bindEmailStore(useEmailStore)

export const EMAIL_POLL_INTERVAL_MS = POLL_INTERVAL_MS
