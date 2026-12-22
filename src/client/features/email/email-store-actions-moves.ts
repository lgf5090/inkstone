import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { emailErrorText } from './errors'
import { adjustFolderUnread, findSummary, updateSummary } from './email-store-support'
import type { EmailState, EmailStoreGet, EmailStoreSet } from './email-store-support'
import { emailSequences } from './email-store-sequences'

export function createEmailMoveActions(set: EmailStoreSet, get: EmailStoreGet): Pick<EmailState, 'moveMessage' | 'deleteMessage' | 'snoozeMessage' | 'unsnoozeMessage' | 'retrySend'> {
  return {
    moveMessage: async (accountId, messageId, folderId) => {
      const state = get()
      const summary = findSummary(state, messageId)
      if (!summary) return false
      if (summary.folderId === folderId) return true
      const version = ++emailSequences.structuralMutation
      const removeFromList = state.listMode === 'folder' && state.folderId === summary.folderId
      const clearsSelection = state.selectedId === messageId
        || state.thread.some((entry) => entry.id === messageId)
      set({
        messages: removeFromList
          ? state.messages.filter((entry) => entry.id !== messageId)
          : state.messages,
        total: removeFromList ? Math.max(0, state.total - 1) : state.total,
        selectedId: clearsSelection ? null : state.selectedId,
        selectedMessage: clearsSelection ? null : state.selectedMessage,
        selectedStatus: clearsSelection ? 'idle' : state.selectedStatus,
        selectedError: clearsSelection ? null : state.selectedError,
        thread: clearsSelection ? [] : state.thread,
        threadStatus: clearsSelection ? 'idle' : state.threadStatus,
        threadError: clearsSelection ? null : state.threadError,
        selectedIds: new Set([...state.selectedIds].filter((id) => id !== messageId)),
        selectionAnchorId: state.selectionAnchorId === messageId ? null : state.selectionAnchorId,
        folders: adjustFolderUnread(
          adjustFolderUnread(state.folders, summary.folderId, summary.read ? 0 : -1),
          folderId,
          summary.read ? 0 : 1,
        ),
      })
      try {
        await api.email.moveEmail(accountId, messageId, folderId)
        return true
      } catch (reason) {
        if (get().accountId === accountId && version === emailSequences.structuralMutation) {
          set({ actionError: emailErrorText(reason) })
          await get().refresh()
        }
        return false
      }
    },

    deleteMessage: async (accountId, messageId, permanent = false) => {
      const state = get()
      const summary = findSummary(state, messageId)
      if (!summary) return false
      const version = ++emailSequences.structuralMutation
      const clearsSelection = state.selectedId === messageId
        || state.thread.some((entry) => entry.id === messageId)
      const inTrashList = state.trash.some((entry) => entry.id === messageId)
      const inMessageList = state.messages.some((entry) => entry.id === messageId)
      set({
        messages: state.messages.filter((entry) => entry.id !== messageId),
        total: inMessageList ? Math.max(0, state.total - 1) : state.total,
        trash: state.trash.filter((entry) => entry.id !== messageId),
        trashTotal: inTrashList ? Math.max(0, state.trashTotal - 1) : state.trashTotal,
        selectedId: clearsSelection ? null : state.selectedId,
        selectedMessage: clearsSelection ? null : state.selectedMessage,
        selectedStatus: clearsSelection ? 'idle' : state.selectedStatus,
        selectedError: clearsSelection ? null : state.selectedError,
        thread: clearsSelection ? [] : state.thread,
        threadStatus: clearsSelection ? 'idle' : state.threadStatus,
        threadError: clearsSelection ? null : state.threadError,
        selectedIds: new Set([...state.selectedIds].filter((id) => id !== messageId)),
        selectionAnchorId: state.selectionAnchorId === messageId ? null : state.selectionAnchorId,
        folders: permanent || summary.read
          ? state.folders
          : adjustFolderUnread(state.folders, summary.folderId, -1),
      })
      try {
        await api.email.deleteEmail(accountId, messageId, permanent)
        return true
      } catch (reason) {
        if (get().accountId === accountId && version === emailSequences.structuralMutation) {
          set({ actionError: emailErrorText(reason) })
          await get().refresh()
        }
        return false
      }
    },

    snoozeMessage: async (accountId, messageId, until) => {
      set({ actionError: null })
      try {
        await api.email.snoozeEmail(accountId, messageId, until)
      } catch (reason) {
        set({ actionError: emailErrorText(reason) })
        return false
      }
      await get().refresh()
      return true
    },

    unsnoozeMessage: async (accountId, messageId) => {
      set({ actionError: null })
      try {
        await api.email.unsnoozeEmail(accountId, messageId)
      } catch (reason) {
        set({ actionError: emailErrorText(reason) })
        return false
      }
      await get().refresh()
      return true
    },

    retrySend: async (accountId, messageId) => {
      try {
        const result = await api.email.retrySend(accountId, messageId)
        if (result.status === 'failed') {
          set({ actionError: result.error ?? t('email.errors.send_failed') })
          return false
        }
        set((state) => ({
          messages: updateSummary(state.messages, messageId, { deliveryStatus: result.status }),
          actionError: null,
        }))
        await get().refresh()
        return true
      } catch (reason) {
        set({ actionError: emailErrorText(reason) })
        return false
      }
    },
  }
}