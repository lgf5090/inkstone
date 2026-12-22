import { normalizeEmailInbox } from '@shared/email/model'
import { api } from '../../lib/api'
import { emailErrorText } from './errors'
import { sortedThread } from './email-store-support'
import type { EmailState, EmailStoreGet, EmailStoreSet } from './email-store-support'
import { emailSequences } from './email-store-sequences'

export function createEmailSelectionActions(set: EmailStoreSet, get: EmailStoreGet): Pick<EmailState, 'openMessage' | 'clearOpenMessage' | 'toggleSelected' | 'selectRange' | 'selectAll' | 'clearSelection' | 'collectMatchingIds'> {
  return {
    openMessage: async (accountId, messageId) => {
      const sequence = ++emailSequences.message
      emailSequences.messageAbort?.abort()
      const abort = new AbortController()
      emailSequences.messageAbort = abort
      set({
        selectedId: messageId,
        selectedMessage: null,
        selectedStatus: 'loading',
        selectedError: null,
        thread: [],
        threadStatus: 'loading',
        threadError: null,
      })
      try {
        const message = await api.email.getEmail(accountId, messageId, abort.signal)
        if (sequence !== emailSequences.message) return
        let thread = [message]
        let threadError: string | null = null
        if (message.threadId) {
          try {
            const rows = await api.email.getThread(accountId, message.threadId, abort.signal)
            if (sequence !== emailSequences.message) return
            if (rows.length > 0) thread = rows
          } catch (reason) {
            if (abort.signal.aborted || sequence !== emailSequences.message) return
            threadError = emailErrorText(reason)
          }
        }
        const sorted = sortedThread(thread)
        const selected = sorted.find((entry) => entry.id === message.id) ?? message
        set({
          selectedMessage: selected,
          selectedStatus: 'ready',
          selectedError: null,
          thread: sorted,
          threadStatus: threadError ? 'error' : 'ready',
          threadError,
        })
        if (sorted.some((entry) => !entry.read)) {
          const settings = get().accounts.find((entry) => entry.id === accountId)?.settings
          const { readOnOpen } = normalizeEmailInbox(settings)
          if (readOnOpen === 'thread') void get().markThreadRead(accountId, selected)
          else if (readOnOpen === 'message' && !selected.read) void get().setRead(accountId, selected.id, true)
        }
      } catch (reason) {
        if (abort.signal.aborted || sequence !== emailSequences.message) return
        const error = emailErrorText(reason)
        set({
          selectedStatus: 'error',
          selectedError: error,
          threadStatus: 'error',
          threadError: error,
        })
      }
    },

    clearOpenMessage: () => {
      emailSequences.message += 1
      set({
        selectedId: null,
        selectedMessage: null,
        selectedStatus: 'idle',
        selectedError: null,
        thread: [],
        threadStatus: 'idle',
        threadError: null,
      })
    },

    toggleSelected: (id) => set((state) => {
      const selectedIds = new Set(state.selectedIds)
      if (selectedIds.has(id)) selectedIds.delete(id)
      else selectedIds.add(id)
      return { selectedIds, selectionAnchorId: id }
    }),

    selectRange: (id) => set((state) => {
      const ids = state.messages.map((entry) => entry.id)
      const anchorIndex = state.selectionAnchorId ? ids.indexOf(state.selectionAnchorId) : -1
      const targetIndex = ids.indexOf(id)
      if (anchorIndex < 0 || targetIndex < 0) {
        const selectedIds = new Set(state.selectedIds)
        selectedIds.add(id)
        return { selectedIds, selectionAnchorId: id }
      }
      const start = Math.min(anchorIndex, targetIndex)
      const end = Math.max(anchorIndex, targetIndex)
      const selectedIds = new Set(state.selectedIds)
      for (const entry of ids.slice(start, end + 1)) selectedIds.add(entry)
      return { selectedIds, selectionAnchorId: id }
    }),

    selectAll: (ids, selected) => set((state) => {
      const selectedIds = new Set(state.selectedIds)
      for (const id of ids) {
        if (selected) selectedIds.add(id)
        else selectedIds.delete(id)
      }
      return { selectedIds, selectionAnchorId: selected ? ids[0] ?? null : null }
    }),

    clearSelection: () => set({ selectedIds: new Set<string>(), selectionAnchorId: null }),

    collectMatchingIds: async (accountId, limit) => {
      const state = get()
      if (state.accountId !== accountId) {
        throw new Error('The selection changed while resolving matching messages')
      }
      const scope = state.listMode === 'search'
        ? { mode: 'search' as const, query: state.searchQuery }
        : {
            mode: 'folder' as const,
            folderId: state.folderId ?? 'inbox',
            readFilter: state.readFilter,
            focusFilter: state.focusFilter,
            threaded: normalizeEmailInbox(state.accounts.find((entry) => entry.id === accountId)?.settings).threadView,
          }
      return api.email.matchEmails(accountId, { scope, limit })
    },
  }
}