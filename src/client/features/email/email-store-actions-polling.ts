
import type { EmailState, EmailStoreGet, EmailStoreSet } from './email-store-support'
import { POLL_INTERVAL_MS, visibilityHandler } from './email-store-support'

let pollTimer: number | null = null
let visibilityBound = false
let pollInFlight = false

export function createEmailPollingActions(_set: EmailStoreSet, get: EmailStoreGet) {
  return {
  refresh: async () => {
    const state = get()
    if (!state.accountId) return
    const tasks: Promise<void>[] = [
      get().loadFolders(state.accountId, { silent: true }),
      get().loadTags(state.accountId, { silent: true }),
      get().loadSearches(state.accountId, { silent: true }),
      get().loadContacts({ silent: true }),
    ]
    if (state.listMode === 'search') {
      tasks.push(get().searchEmails(state.accountId, state.searchQuery, state.page, { silent: true }))
    } else if (state.folderId) {
      tasks.push(get().loadList(state.accountId, state.folderId, state.page, { silent: true }))
    }
    if (state.scheduledAccountId) {
      tasks.push(get().loadScheduledSends(state.scheduledAccountId, { silent: true }))
      tasks.push(get().loadScheduledSends(state.scheduledAccountId, {
        silent: true,
        history: true,
        ...(state.scheduledHistoryRequestCursor ? { cursor: state.scheduledHistoryRequestCursor } : {}),
        append: false,
      }))
    }
    await Promise.allSettled(tasks)
  },
  pollRefresh: async () => {
    if (pollInFlight) return
    const state = get()
    if (!state.accountId) return
    pollInFlight = true
    try {
      const tasks: Promise<void>[] = [get().loadFolders(state.accountId, { silent: true })]
      if (state.listMode === 'search') {
        tasks.push(get().searchEmails(state.accountId, state.searchQuery, state.page, { silent: true }))
      } else if (state.folderId) {
        tasks.push(get().loadList(state.accountId, state.folderId, state.page, { silent: true }))
      }
      if (state.scheduledAccountId) {
        tasks.push(get().loadScheduledSends(state.scheduledAccountId, { silent: true }))
      }
      await Promise.allSettled(tasks)
    } finally {
      pollInFlight = false
    }
  },
  startPolling: () => {
    if (typeof window === 'undefined' || pollTimer !== null) return
    const tick = (): void => {
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
      void get().pollRefresh()
    }
    pollTimer = window.setInterval(tick, POLL_INTERVAL_MS)
    if (typeof document !== 'undefined' && !visibilityBound) {
      document.addEventListener('visibilitychange', visibilityHandler)
      visibilityBound = true
    }
  },
  stopPolling: () => {
    if (pollTimer !== null && typeof window !== 'undefined') window.clearInterval(pollTimer)
    pollTimer = null
    if (typeof document !== 'undefined' && visibilityBound) {
      document.removeEventListener('visibilitychange', visibilityHandler)
      visibilityBound = false
    }
  },
  } satisfies Partial<EmailState>
}

