
import { EMAIL_REMOTE_IMAGE_SENDERS_MAX, normalizeEmailRemoteImages } from '@shared/email/model'
import { api } from '../../lib/api'
import { emailErrorText } from './errors'
import { resetMutationTracking } from './email-store-support'
import type { EmailState, EmailStoreGet, EmailStoreSet } from './email-store-support'
import { emailSequences } from './email-store-sequences'

export function createEmailAccountActions(set: EmailStoreSet, get: EmailStoreGet): Pick<EmailState, 'loadAccounts' | 'createAccount' | 'updateAccount' | 'trustRemoteImages' | 'clearTrustedImageSenders' | 'deleteAccount' | 'loadFolders' | 'createFolder' | 'updateFolder' | 'renameFolder' | 'deleteFolder' | 'loadTags' | 'loadSearches' | 'createSearch' | 'renameSearch' | 'deleteSearch' | 'setReadFilter' | 'loadContacts' | 'loadStats'> {
  return {
loadAccounts: async () => {
    const sequence = ++emailSequences.overview
    const state = get()
    set({
      accountsStatus: state.accounts.length > 0 ? 'ready' : 'loading',
      configStatus: state.config ? 'ready' : 'loading',
      accountsError: null,
    })
    try {
      const config = await api.email.getConfig()
      if (sequence !== emailSequences.overview) return
      let accounts = await api.email.listAccounts()
      if (sequence !== emailSequences.overview) return
      let ensureError: string | null = null
      if (config.addresses.length > 0) {
        try {
          const created = await api.email.ensureAccounts()
          if (sequence !== emailSequences.overview) return
          if (created.length > 0) {
            accounts = await api.email.listAccounts()
            if (sequence !== emailSequences.overview) return
          }
        } catch (reason) {
          ensureError = emailErrorText(reason)
        }
      }
      set({
        config,
        configStatus: 'ready',
        accounts,
        accountsStatus: 'ready',
        accountsError: ensureError,
      })
    } catch (reason) {
      if (sequence !== emailSequences.overview) return
      set({
        accountsStatus: 'error',
        configStatus: get().config ? 'ready' : 'error',
        accountsError: emailErrorText(reason),
      })
    }
  },

  createAccount: async (input) => {
    const account = await api.email.createAccount(input)
    set((state) => ({ accounts: [...state.accounts, account] }))
    return account
  },

  updateAccount: async (accountId, input) => {
    const updated = await api.email.updateAccount(accountId, input)
    set((state) => ({
      accounts: state.accounts.map((account) => account.id === updated.id ? updated : account),
    }))
    return updated
  },

  trustRemoteImages: async (accountId, sender) => {
    const account = get().accounts.find((entry) => entry.id === accountId)
    const address = sender.trim().toLowerCase()
    if (!account || !address) return false
    const current = normalizeEmailRemoteImages(account.settings)
    if (current.senders.includes(address)) return true
    try {
      await get().updateAccount(accountId, {
        settings: {
          ...account.settings,
          remoteImages: { senders: [...current.senders, address].slice(0, EMAIL_REMOTE_IMAGE_SENDERS_MAX) },
        },
        expectedUpdatedAt: Date.parse(account.updatedAt),
      })
      return true
    } catch (reason) {
      set({ actionError: emailErrorText(reason) })
      return false
    }
  },

  clearTrustedImageSenders: async (accountId) => {
    const account = get().accounts.find((entry) => entry.id === accountId)
    if (!account) return false
    try {
      await get().updateAccount(accountId, {
        settings: { ...account.settings, remoteImages: { senders: [] } },
        expectedUpdatedAt: Date.parse(account.updatedAt),
      })
      return true
    } catch (reason) {
      set({ actionError: emailErrorText(reason) })
      return false
    }
  },

  deleteAccount: async (accountId) => {
    await api.email.deleteAccount(accountId)
    if (get().accountId === accountId) {
      get().stopPolling()
      resetMutationTracking()
      set({
        messages: [],
        total: 0,
        listStatus: 'idle',
        listError: null,
        folders: [],
        foldersAccountId: null,
        foldersStatus: 'idle',
        tags: [],
        tagsStatus: 'idle',
        tagsError: null,
        tagsAccountId: null,
        searches: [],
        searchesStatus: 'idle',
        searchesError: null,
        searchesAccountId: null,
        stats: null,
        statsStatus: 'idle',
        statsError: null,
        contacts: [],
        contactsStatus: 'idle',
        contactsError: null,
        groups: [],
        groupsStatus: 'idle',
        groupsError: null,
        selectedId: null,
        selectedMessage: null,
        selectedStatus: 'idle',
        selectedError: null,
        thread: [],
        threadStatus: 'idle',
        threadError: null,
        selectedIds: new Set<string>(),
        selectionAnchorId: null,
        folderId: null,
        accountId: null,
        trash: [],
        trashTotal: 0,
        trashStatus: 'idle',
        trashError: null,
        scheduledAccountId: null,
        scheduledActive: [],
        scheduledHistory: [],
        scheduledActiveStatus: 'idle',
        scheduledHistoryStatus: 'idle',
        scheduledActiveError: null,
        scheduledHistoryError: null,
        scheduledHistoryCursor: null,
        scheduledHistoryRequestCursor: null,
      })
    }
    set((state) => ({ accounts: state.accounts.filter((account) => account.id !== accountId) }))
  },

  loadFolders: async (accountId, options) => {
    const silent = options?.silent === true
    const sequence = ++emailSequences.folders
    set((state) => ({
      folders: state.foldersAccountId === accountId ? state.folders : [],
      foldersAccountId: accountId,
      foldersStatus: silent ? state.foldersStatus : 'loading',
      foldersError: null,
    }))
    try {
      const folders = await api.email.listFolders(accountId)
      if (sequence !== emailSequences.folders || get().foldersAccountId !== accountId) return
      set({ folders, foldersStatus: 'ready', foldersError: null })
    } catch (reason) {
      if (sequence !== emailSequences.folders || get().foldersAccountId !== accountId) return
      set({
        foldersStatus: silent ? get().foldersStatus : 'error',
        foldersError: emailErrorText(reason),
      })
    }
  },

  createFolder: async (accountId, name, parentId = null, color = null) => {
    await api.email.createFolder(accountId, name, parentId, color)
    await get().loadFolders(accountId, { silent: true })
  },

  updateFolder: async (accountId, folderId, patch) => {
    await api.email.updateFolder(accountId, folderId, patch)
    await get().loadFolders(accountId, { silent: true })
  },

  renameFolder: async (accountId, folderId, name) => {
    await get().updateFolder(accountId, folderId, { name })
  },

  deleteFolder: async (accountId, folderId, deleteEmails = false) => {
    await api.email.deleteFolder(accountId, folderId, deleteEmails)
    await get().loadFolders(accountId, { silent: true })
    await get().refresh()
  },

  loadTags: async (accountId, options) => {
    const silent = options?.silent === true
    const sequence = ++emailSequences.tags
    set((state) => ({
      tags: state.tagsAccountId === accountId ? state.tags : [],
      tagsAccountId: accountId,
      tagsStatus: silent ? state.tagsStatus : 'loading',
      tagsError: null,
    }))
    try {
      const tags = await api.email.listTags(accountId)
      if (sequence !== emailSequences.tags || get().tagsAccountId !== accountId) return
      set({ tags, tagsStatus: 'ready', tagsError: null })
    } catch (reason) {
      if (sequence !== emailSequences.tags || get().tagsAccountId !== accountId) return
      set({
        tagsStatus: silent ? get().tagsStatus : 'error',
        tagsError: emailErrorText(reason),
      })
    }
  },

  loadSearches: async (accountId, options) => {
    const silent = options?.silent === true
    const sequence = ++emailSequences.searches
    set((state) => ({
      searches: state.searchesAccountId === accountId ? state.searches : [],
      searchesAccountId: accountId,
      searchesStatus: silent ? state.searchesStatus : 'loading',
      searchesError: null,
    }))
    try {
      const searches = await api.email.listSearches(accountId)
      if (sequence !== emailSequences.searches || get().searchesAccountId !== accountId) return
      set({ searches, searchesStatus: 'ready', searchesError: null })
    } catch (reason) {
      if (sequence !== emailSequences.searches || get().searchesAccountId !== accountId) return
      set({
        searchesStatus: silent ? get().searchesStatus : 'error',
        searchesError: emailErrorText(reason),
      })
    }
  },

  createSearch: async (accountId, name, query) => {
    const created = await api.email.createSearch(accountId, { name, query })
    await get().loadSearches(accountId, { silent: true })
    return created
  },

  renameSearch: async (accountId, searchId, name) => {
    await api.email.updateSearch(accountId, searchId, { name })
    await get().loadSearches(accountId, { silent: true })
  },

  deleteSearch: async (accountId, searchId) => {
    await api.email.deleteSearch(accountId, searchId)
    await get().loadSearches(accountId, { silent: true })
  },

  setReadFilter: (filter) => set((state) => ({
    readFilter: filter,
    ...(filter === state.readFilter ? {} : { selectedIds: new Set<string>(), selectionAnchorId: null }),
  })),

  loadContacts: async (options) => {
    const silent = options?.silent === true
    const sequence = ++emailSequences.contacts
    set((state) => ({
      contactsStatus: silent ? state.contactsStatus : 'loading',
      contactsError: null,
      groupsStatus: silent ? state.groupsStatus : 'loading',
      groupsError: null,
    }))
    try {
      const [contacts, groups] = await Promise.all([
        api.email.listContacts(''),
        api.email.listGroups(),
      ])
      if (sequence !== emailSequences.contacts) return
      set({ contacts, contactsStatus: 'ready', contactsError: null, groups, groupsStatus: 'ready', groupsError: null })
    } catch (reason) {
      if (sequence !== emailSequences.contacts) return
      set({
        contactsStatus: silent ? get().contactsStatus : 'error',
        contactsError: emailErrorText(reason),
        groupsStatus: silent ? get().groupsStatus : 'error',
        groupsError: emailErrorText(reason),
      })
    }
  },

  loadStats: async (accountId) => {
    const sequence = ++emailSequences.stats
    set({ statsStatus: 'loading', statsError: null })
    try {
      const stats = await api.email.getStats(accountId)
      if (sequence !== emailSequences.stats) return
      set({ stats, statsStatus: 'ready', statsError: null })
    } catch (reason) {
      if (sequence !== emailSequences.stats) return
      set({ statsStatus: 'error', statsError: emailErrorText(reason) })
    }
  },
  }
}
