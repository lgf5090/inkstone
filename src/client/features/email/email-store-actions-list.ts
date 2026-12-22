
import { EMAIL_PAGE_SIZE, normalizeEmailInbox } from '@shared/email/model'
import { emailSearchParams, parseEmailSearchQuery } from '@shared/email/search'
import { api } from '../../lib/api'
import { emailErrorText } from './errors'
import { resetMutationTracking } from './email-store-support'
import type { EmailState, EmailStoreGet, EmailStoreSet } from './email-store-support'
import { emailSequences } from './email-store-sequences'

export function createEmailListActions(set: EmailStoreSet, get: EmailStoreGet): Pick<EmailState, 'loadList' | 'searchEmails' | 'loadPage' | 'setFocusFilter'> {
  return {
loadList: async (accountId, folderId, page = 1, options) => {
    const silent = options?.silent === true
    const sequence = ++emailSequences.list
    emailSequences.listAbort?.abort()
    const abort = new AbortController()
    emailSequences.listAbort = abort
    if (get().accountId !== accountId) {
      resetMutationTracking()
    }
    const focusFilter = get().focusFilter
    const readFilter = get().readFilter
    set((state) => ({
      accountId,
      folderId,
      listMode: 'folder',
      searchQuery: '',
      page,
      focusFilter: folderId === 'inbox' ? state.focusFilter : 'all',
      listError: null,
      listRefreshing: silent,
      listStatus: silent ? state.listStatus : 'loading',
      ...(silent ? {} : { messages: [], total: 0, selectedIds: new Set<string>(), selectionAnchorId: null }),
    }))
    try {
      const result = await api.email.listEmails(accountId, {
        folder: folderId,
        focused: folderId === 'inbox' && focusFilter !== 'all'
          ? focusFilter === 'focused' ? '1' : '0'
          : undefined,
        is_read: readFilter === 'all' ? undefined : readFilter === 'read' ? '1' : '0',
        page,
        limit: EMAIL_PAGE_SIZE,
        threaded: normalizeEmailInbox(get().accounts.find((entry) => entry.id === accountId)?.settings).threadView
          ? 'true'
          : 'false',
      }, abort.signal)
      if (sequence !== emailSequences.list) return
      set((state) => ({
        messages: result.emails,
        total: result.totalCount,
        listStatus: 'ready',
        listError: null,
        listRefreshing: false,
        selectedIds: new Set(
          [...state.selectedIds].filter((id) => result.emails.some((entry) => entry.id === id)),
        ),
        selectionAnchorId: state.selectionAnchorId && result.emails.some((entry) => entry.id === state.selectionAnchorId)
          ? state.selectionAnchorId
          : null,
      }))
    } catch (reason) {
      if (abort.signal.aborted || sequence !== emailSequences.list) return
      set({
        listStatus: silent ? get().listStatus : 'error',
        listError: emailErrorText(reason),
        listRefreshing: false,
      })
    }
  },

  searchEmails: async (accountId, query, page = 1, options) => {
    const silent = options?.silent === true
    const sequence = ++emailSequences.list
    emailSequences.listAbort?.abort()
    const abort = new AbortController()
    emailSequences.listAbort = abort
    if (get().accountId !== accountId) {
      resetMutationTracking()
    }
    const trimmed = query.trim()
    set((state) => ({
      accountId,
      folderId: null,
      listMode: 'search',
      searchQuery: query,
      page,
      listError: null,
      listRefreshing: silent,
      listStatus: silent ? state.listStatus : 'loading',
      ...(silent ? {} : { messages: [], total: 0, selectedIds: new Set<string>(), selectionAnchorId: null }),
    }))
    if (!trimmed) {
      set({ messages: [], total: 0, listStatus: 'ready', listRefreshing: false })
      return
    }
    try {
      const result = await api.email.search(accountId, {
        ...emailSearchParams(parseEmailSearchQuery(trimmed, get().config?.timeZone ?? 'UTC')),
        page,
        limit: EMAIL_PAGE_SIZE,
      }, abort.signal)
      if (sequence !== emailSequences.list) return
      set((state) => ({
        messages: result.emails,
        total: result.totalCount,
        listStatus: 'ready',
        listError: null,
        listRefreshing: false,
        selectedIds: new Set(
          [...state.selectedIds].filter((id) => result.emails.some((entry) => entry.id === id)),
        ),
        selectionAnchorId: state.selectionAnchorId && result.emails.some((entry) => entry.id === state.selectionAnchorId)
          ? state.selectionAnchorId
          : null,
      }))
    } catch (reason) {
      if (abort.signal.aborted || sequence !== emailSequences.list) return
      set({
        listStatus: silent ? get().listStatus : 'error',
        listError: emailErrorText(reason),
        listRefreshing: false,
      })
    }
  },

  loadPage: async (page) => {
    const state = get()
    if (!state.accountId) return
    if (state.listMode === 'search') {
      await get().searchEmails(state.accountId, state.searchQuery, page)
      return
    }
    if (state.folderId) await get().loadList(state.accountId, state.folderId, page)
  },

  setFocusFilter: (filter) => set((state) => ({
    focusFilter: filter,
    ...(filter === state.focusFilter ? {} : { selectedIds: new Set<string>(), selectionAnchorId: null }),
  })),
  }
}
