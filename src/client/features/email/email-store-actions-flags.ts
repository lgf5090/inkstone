import type { EmailSummary } from '@shared/email/model'
import { parseEmailSearchQuery } from '@shared/email/search'
import { api } from '../../lib/api'
import { emailErrorText } from './errors'
import { adjustFolderUnread, beginMutation, findSummary, isCurrentMutation, updateSummary, updateThread } from './email-store-support'
import type { EmailState, EmailStoreGet, EmailStoreSet } from './email-store-support'

export function createEmailFlagActions(set: EmailStoreSet, get: EmailStoreGet): Pick<EmailState, 'markThreadRead' | 'setRead' | 'toggleStar' | 'toggleImportant' | 'setFocused' | 'muteThread' | 'setFollowUp'> {
  return {
    markThreadRead: async (accountId, message) => {
      const state = get()
      const threadId = message.threadId
      const ids = new Set(state.thread.map((entry) => entry.id))
      ids.add(message.id)
      const matches = (entry: EmailSummary): boolean => ids.has(entry.id) || (Boolean(threadId) && entry.threadId === threadId)
      const listed = state.messages.filter((entry) => matches(entry) && !entry.read)
      const unread = state.thread.some((entry) => !entry.read) || !message.read
      if (listed.length === 0 && !unread) return true
      const targetId = threadId ?? message.id
      const version = beginMutation(accountId, targetId)
      const previousRead = new Map<string, boolean>()
      for (const entry of [...state.messages, ...state.thread, ...(state.selectedMessage ? [state.selectedMessage] : [])]) {
        if (ids.has(entry.id)) previousRead.set(entry.id, entry.read)
      }
      const delta = Math.max(listed.length, !message.read ? 1 : 0)
      set({
        messages: state.messages.map((entry) => matches(entry) ? { ...entry, read: true } : entry),
        thread: state.thread.map((entry) => ({ ...entry, read: true })),
        selectedMessage: state.selectedMessage ? { ...state.selectedMessage, read: true } : null,
        folders: adjustFolderUnread(state.folders, message.folderId, -delta),
      })
      try {
        if (threadId) await api.email.markThreadRead(accountId, threadId)
        else await api.email.updateEmail(accountId, message.id, { read: true })
        return true
      } catch (reason) {
        if (isCurrentMutation(accountId, targetId, version)) {
          set((current) => ({
            messages: current.messages.map((entry) => previousRead.has(entry.id) ? { ...entry, read: previousRead.get(entry.id)! } : entry),
            thread: current.thread.map((entry) => previousRead.has(entry.id) ? { ...entry, read: previousRead.get(entry.id)! } : entry),
            selectedMessage: current.selectedMessage && previousRead.has(current.selectedMessage.id)
              ? { ...current.selectedMessage, read: previousRead.get(current.selectedMessage.id)! }
              : current.selectedMessage,
            folders: adjustFolderUnread(current.folders, message.folderId, delta),
            actionError: emailErrorText(reason),
          }))
        }
        return false
      }
    },

    setRead: async (accountId, messageId, read) => {
      const state = get()
      const summary = findSummary(state, messageId)
      if (!summary || summary.read === read) return true
      const version = beginMutation(accountId, messageId)
      const delta = read ? -1 : 1
      set({
        messages: updateSummary(state.messages, messageId, { read }),
        trash: updateSummary(state.trash, messageId, { read }),
        thread: updateThread(state.thread, messageId, { read }),
        selectedMessage: state.selectedMessage?.id === messageId
          ? { ...state.selectedMessage, read }
          : state.selectedMessage,
        folders: adjustFolderUnread(state.folders, summary.folderId, delta),
      })
      try {
        const updated = await api.email.updateEmail(accountId, messageId, { read })
        if (isCurrentMutation(accountId, messageId, version)) {
          set({
            messages: updateSummary(get().messages, messageId, { read: updated.read }),
            trash: updateSummary(get().trash, messageId, { read: updated.read }),
            thread: updateThread(get().thread, messageId, { read: updated.read }),
          })
        }
        return true
      } catch (reason) {
        if (isCurrentMutation(accountId, messageId, version)) {
          set((current) => ({
            messages: updateSummary(current.messages, messageId, { read: summary.read }),
            trash: updateSummary(current.trash, messageId, { read: summary.read }),
            thread: updateThread(current.thread, messageId, { read: summary.read }),
            selectedMessage: current.selectedMessage?.id === messageId
              ? { ...current.selectedMessage, read: summary.read }
              : current.selectedMessage,
            folders: adjustFolderUnread(current.folders, summary.folderId, -delta),
            actionError: emailErrorText(reason),
          }))
        }
        return false
      }
    },

    toggleStar: async (accountId, messageId) => {
      const state = get()
      const summary = findSummary(state, messageId)
      if (!summary) return false
      const starred = !summary.starred
      const version = beginMutation(accountId, messageId)
      set({
        messages: updateSummary(state.messages, messageId, { starred }),
        trash: updateSummary(state.trash, messageId, { starred }),
        thread: updateThread(state.thread, messageId, { starred }),
        selectedMessage: state.selectedMessage?.id === messageId
          ? { ...state.selectedMessage, starred }
          : state.selectedMessage,
      })
      try {
        const updated = await api.email.updateEmail(accountId, messageId, { starred })
        if (isCurrentMutation(accountId, messageId, version)) {
          set({
            messages: updateSummary(get().messages, messageId, { starred: updated.starred }),
            trash: updateSummary(get().trash, messageId, { starred: updated.starred }),
            thread: updateThread(get().thread, messageId, { starred: updated.starred }),
          })
        }
        return true
      } catch (reason) {
        if (isCurrentMutation(accountId, messageId, version)) {
          set((current) => ({
            messages: updateSummary(current.messages, messageId, { starred: summary.starred }),
            trash: updateSummary(current.trash, messageId, { starred: summary.starred }),
            thread: updateThread(current.thread, messageId, { starred: summary.starred }),
            selectedMessage: current.selectedMessage?.id === messageId
              ? { ...current.selectedMessage, starred: summary.starred }
              : current.selectedMessage,
            actionError: emailErrorText(reason),
          }))
        }
        return false
      }
    },

    toggleImportant: async (accountId, messageId) => {
      const state = get()
      const summary = findSummary(state, messageId)
      if (!summary) return false
      const important = !summary.important
      const version = beginMutation(accountId, messageId)
      set({
        messages: updateSummary(state.messages, messageId, { important }),
        trash: updateSummary(state.trash, messageId, { important }),
        thread: updateThread(state.thread, messageId, { important }),
        selectedMessage: state.selectedMessage?.id === messageId
          ? { ...state.selectedMessage, important }
          : state.selectedMessage,
      })
      try {
        const updated = await api.email.updateEmail(accountId, messageId, { important })
        if (!isCurrentMutation(accountId, messageId, version)) return true
        set({
          messages: updateSummary(get().messages, messageId, { important: updated.important }),
          trash: updateSummary(get().trash, messageId, { important: updated.important }),
          thread: updateThread(get().thread, messageId, { important: updated.important }),
          actionError: null,
        })
        if (get().listMode === 'search' && parseEmailSearchQuery(get().searchQuery).important === true) {
          await get().refresh()
        }
        return true
      } catch (reason) {
        if (isCurrentMutation(accountId, messageId, version)) {
          set((current) => ({
            messages: updateSummary(current.messages, messageId, { important: summary.important }),
            trash: updateSummary(current.trash, messageId, { important: summary.important }),
            thread: updateThread(current.thread, messageId, { important: summary.important }),
            selectedMessage: current.selectedMessage?.id === messageId
              ? { ...current.selectedMessage, important: summary.important }
              : current.selectedMessage,
            actionError: emailErrorText(reason),
          }))
        }
        return false
      }
    },

    setFocused: async (accountId, messageId, focused) => {
      const state = get()
      const summary = findSummary(state, messageId)
      if (!summary || summary.focused === focused) return true
      const version = beginMutation(accountId, messageId)
      set({
        messages: updateSummary(state.messages, messageId, { focused }),
        trash: updateSummary(state.trash, messageId, { focused }),
        thread: updateThread(state.thread, messageId, { focused }),
        selectedMessage: state.selectedMessage?.id === messageId
          ? { ...state.selectedMessage, focused }
          : state.selectedMessage,
      })
      try {
        const updated = await api.email.updateEmail(accountId, messageId, { focused })
        if (!isCurrentMutation(accountId, messageId, version)) return true
        set({
          messages: updateSummary(get().messages, messageId, { focused: updated.focused }),
          trash: updateSummary(get().trash, messageId, { focused: updated.focused }),
          thread: updateThread(get().thread, messageId, { focused: updated.focused }),
          actionError: null,
        })
        await get().refresh()
        return true
      } catch (reason) {
        if (isCurrentMutation(accountId, messageId, version)) {
          set((current) => ({
            messages: updateSummary(current.messages, messageId, { focused: summary.focused }),
            trash: updateSummary(current.trash, messageId, { focused: summary.focused }),
            thread: updateThread(current.thread, messageId, { focused: summary.focused }),
            selectedMessage: current.selectedMessage?.id === messageId
              ? { ...current.selectedMessage, focused: summary.focused }
              : current.selectedMessage,
            actionError: emailErrorText(reason),
          }))
        }
        return false
      }
    },

    muteThread: async (accountId, threadId, muted) => {
      const state = get()
      const version = beginMutation(accountId, threadId)
      const previousMuted = new Map<string, boolean>()
      for (const entry of [...state.messages, ...state.trash, ...state.thread, ...(state.selectedMessage ? [state.selectedMessage] : [])]) {
        if (entry.threadId === threadId) previousMuted.set(entry.id, Boolean(entry.muted))
      }
      const apply = <T extends EmailSummary>(list: T[]): T[] =>
        list.map((entry) => entry.threadId === threadId ? { ...entry, muted } : entry)
      set({
        messages: apply(state.messages),
        trash: apply(state.trash),
        thread: apply(state.thread),
        selectedMessage: state.selectedMessage?.threadId === threadId
          ? { ...state.selectedMessage, muted }
          : state.selectedMessage,
      })
      try {
        await api.email.muteThread(accountId, threadId, muted)
        if (!isCurrentMutation(accountId, threadId, version)) return true
        await get().refresh()
        return true
      } catch (reason) {
        if (isCurrentMutation(accountId, threadId, version)) {
          const restore = <T extends EmailSummary>(list: T[]): T[] =>
            list.map((entry) => previousMuted.has(entry.id) ? { ...entry, muted: previousMuted.get(entry.id)! } : entry)
          set((current) => ({
            messages: restore(current.messages),
            trash: restore(current.trash),
            thread: restore(current.thread),
            selectedMessage: current.selectedMessage && previousMuted.has(current.selectedMessage.id)
              ? { ...current.selectedMessage, muted: previousMuted.get(current.selectedMessage.id)! }
              : current.selectedMessage,
            actionError: emailErrorText(reason),
          }))
        }
        return false
      }
    },

    setFollowUp: async (accountId, messageId, at) => {
      set({ actionError: null })
      try {
        const updated = await api.email.setFollowUp(accountId, messageId, at)
        const patch = { important: updated.important, followUpAt: updated.followUpAt }
        set((state) => ({
          messages: updateSummary(state.messages, messageId, patch),
          trash: updateSummary(state.trash, messageId, patch),
          thread: updateThread(state.thread, messageId, patch),
          selectedMessage: state.selectedMessage?.id === messageId
            ? { ...state.selectedMessage, ...patch }
            : state.selectedMessage,
        }))
      } catch (reason) {
        set({ actionError: emailErrorText(reason) })
        return false
      }
      await get().refresh()
      return true
    },
  }
}