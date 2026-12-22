
import { EMAIL_PAGE_SIZE } from '@shared/email/model'
import { api, type EmailScheduledSendPage } from '../../lib/api'
import { emailErrorText } from './errors'
import type { EmailState, EmailStoreGet, EmailStoreSet } from './email-store-support'
import { emailSequences } from './email-store-sequences'

export function createEmailScheduledActions(set: EmailStoreSet, get: EmailStoreGet): Pick<EmailState, 'loadScheduledSends' | 'cancelScheduledSend' | 'rescheduleScheduledSend' | 'cleanupScheduledSends' | 'loadTrash' | 'restoreTrash' | 'purgeTrash' | 'emptyTrash'> {
  return {
loadScheduledSends: async (accountId, options) => {
    const history = options?.history === true
    const silent = options?.silent === true
    const cursor = options?.cursor
    const sequence = history ? ++emailSequences.scheduledHistory : ++emailSequences.scheduledActive
    const statusKey = history ? 'scheduledHistoryStatus' : 'scheduledActiveStatus'
    const errorKey = history ? 'scheduledHistoryError' : 'scheduledActiveError'
    set((state) => ({
      scheduledAccountId: accountId,
      ...(state.scheduledAccountId === accountId ? {} : {
        scheduledActive: [],
        scheduledHistory: [],
        scheduledHistoryCursor: null,
        scheduledHistoryRequestCursor: null,
      }),
      [statusKey]: silent ? (state.scheduledAccountId === accountId ? state[statusKey] : 'loading') : 'loading',
      [errorKey]: null,
      ...(history ? { scheduledHistoryRequestCursor: cursor ?? null } : {}),
    }))
    try {
      const page: EmailScheduledSendPage = await api.email.listScheduledSends(accountId, {
        status: history ? 'history' : 'active',
        limit: EMAIL_PAGE_SIZE,
        ...(cursor ? { cursor } : {}),
      })
      if (sequence !== (history ? emailSequences.scheduledHistory : emailSequences.scheduledActive) || get().scheduledAccountId !== accountId) return
      set((state) => ({
        [statusKey]: 'ready',
        [errorKey]: null,
        ...(history
          ? {
              scheduledHistory: cursor && options?.append !== false ? [...state.scheduledHistory, ...page.items] : page.items,
              scheduledHistoryCursor: page.nextCursor,
            }
          : { scheduledActive: page.items }),
      }))
    } catch (reason) {
      if (sequence !== (history ? emailSequences.scheduledHistory : emailSequences.scheduledActive) || get().scheduledAccountId !== accountId) return
      set({ [statusKey]: silent ? get()[statusKey] : 'error', [errorKey]: emailErrorText(reason) })
    }
  },

  cancelScheduledSend: async (accountId, jobId) => {
    try {
      const result = await api.email.cancelScheduledSend(accountId, jobId)
      const cursor = get().scheduledHistoryRequestCursor
      await Promise.all([
        get().loadScheduledSends(accountId, { silent: true }),
        get().loadScheduledSends(accountId, { silent: true, history: true, ...(cursor ? { cursor } : {}), append: false }),
      ])
      if (result.status !== 'cancelled') {
        set({
          scheduledActiveError: result.lastError ?? result.status,
        })
        return false
      }
      return true
    } catch (reason) {
      set({ scheduledActiveError: emailErrorText(reason) })
      return false
    }
  },

  rescheduleScheduledSend: async (accountId, jobId, sendAt) => {
    try {
      const updated = await api.email.rescheduleScheduledSend(accountId, jobId, sendAt)
      const cursor = get().scheduledHistoryRequestCursor
      await Promise.all([
        get().loadScheduledSends(accountId, { silent: true }),
        get().loadScheduledSends(accountId, { silent: true, history: true, ...(cursor ? { cursor } : {}), append: false }),
      ])
      return updated
    } catch (reason) {
      set({ scheduledActiveError: emailErrorText(reason) })
      return null
    }
  },

  cleanupScheduledSends: async (accountId, olderThan) => {
    try {
      const result = await api.email.cleanupScheduledSends(accountId, olderThan)
      await get().loadScheduledSends(accountId, { silent: true, history: true })
      return result.deleted
    } catch (reason) {
      set({ scheduledHistoryError: emailErrorText(reason) })
      return null
    }
  },

  loadTrash: async (accountId, page = 1) => {
    const sequence = ++emailSequences.trash
    set({ trashStatus: 'loading', trashError: null, trashPage: page })
    try {
      const result = await api.email.listTrash(accountId, { page, limit: EMAIL_PAGE_SIZE })
      if (sequence !== emailSequences.trash) return
      set({
        trash: result.emails,
        trashTotal: result.totalCount,
        trashStatus: 'ready',
        trashError: null,
        trashPage: page,
      })
    } catch (reason) {
      if (sequence !== emailSequences.trash) return
      set({ trashStatus: 'error', trashError: emailErrorText(reason) })
    }
  },

  restoreTrash: async (accountId, messageId) => {
    await api.email.restoreEmail(accountId, messageId)
    set((state) => ({
      trash: state.trash.filter((entry) => entry.id !== messageId),
      trashTotal: Math.max(0, state.trashTotal - 1),
      selectedId: state.selectedId === messageId ? null : state.selectedId,
      selectedMessage: state.selectedMessage?.id === messageId ? null : state.selectedMessage,
    }))
    await get().refresh()
  },

  purgeTrash: async (accountId, messageId) => {
    await api.email.deleteEmail(accountId, messageId, true)
    set((state) => ({
      trash: state.trash.filter((entry) => entry.id !== messageId),
      trashTotal: Math.max(0, state.trashTotal - 1),
      selectedId: state.selectedId === messageId ? null : state.selectedId,
      selectedMessage: state.selectedMessage?.id === messageId ? null : state.selectedMessage,
    }))
    await get().refresh()
  },

  emptyTrash: async (accountId) => {
    await api.email.emptyTrash(accountId)
    set({ trash: [], trashTotal: 0, trashStatus: 'ready' })
    await get().refresh()
  },
  }
}
