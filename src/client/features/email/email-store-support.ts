import type { StoreApi } from 'zustand'
import { emailStore } from './email-store-ref'
/** Shared types, initial state, request serialization, polling, and mutation helpers for the email store. */
import type { EmailAccount, EmailAccountSettings, EmailBatchAction, EmailConfig, EmailFolder, EmailMailboxStats, EmailMatchResult, EmailMessage, EmailScheduledSend, EmailSummary, EmailTag } from '@shared/email/model'
import type { EmailSavedSearch } from '@shared/email/searches'
import type { EmailContact, EmailGroupWithMembers } from '@shared/email/contacts'
export type EmailLoadStatus = 'idle' | 'loading' | 'ready' | 'error'

export type EmailListMode = 'folder' | 'search'

export type EmailFocusFilter = 'all' | 'focused' | 'other'

export type EmailReadFilter = 'all' | 'unread' | 'read'

export const POLL_INTERVAL_MS = 30_000

export const SNOOZE_LATER_HOURS = 3

export type EmailSnoozePreset = 'later_today' | 'tomorrow' | 'next_week'

export interface EmailSnoozeOption {
  preset: EmailSnoozePreset
  key: 'email.snooze.later_today' | 'email.snooze.tomorrow' | 'email.snooze.next_week'
  until: string
}

export type EmailFollowUpPreset = 'tomorrow' | 'next_week'

export interface EmailFollowUpOption {
  preset: EmailFollowUpPreset
  key: 'email.followup.tomorrow' | 'email.followup.next_week'
  at: string
}

export function emailSnoozeOptions(now = new Date()): EmailSnoozeOption[] {
  const laterToday = new Date(now.getTime() + SNOOZE_LATER_HOURS * 60 * 60 * 1000)
  const tomorrow = new Date(now)
  tomorrow.setDate(tomorrow.getDate() + 1)
  tomorrow.setHours(8, 0, 0, 0)
  const nextWeek = new Date(now)
  nextWeek.setDate(nextWeek.getDate() + 7)
  nextWeek.setHours(8, 0, 0, 0)
  return [
    { preset: 'later_today', key: 'email.snooze.later_today', until: laterToday.toISOString() },
    { preset: 'tomorrow', key: 'email.snooze.tomorrow', until: tomorrow.toISOString() },
    { preset: 'next_week', key: 'email.snooze.next_week', until: nextWeek.toISOString() },
  ]
}

export function emailFollowUpOptions(now = new Date()): EmailFollowUpOption[] {
  const tomorrow = new Date(now)
  tomorrow.setDate(tomorrow.getDate() + 1)
  tomorrow.setHours(8, 0, 0, 0)
  const nextWeek = new Date(now)
  nextWeek.setDate(nextWeek.getDate() + 7)
  nextWeek.setHours(8, 0, 0, 0)
  return [
    { preset: 'tomorrow', key: 'email.followup.tomorrow', at: tomorrow.toISOString() },
    { preset: 'next_week', key: 'email.followup.next_week', at: nextWeek.toISOString() },
  ]
}

let mutationSequence = 0

const mutationVersions = new Map<string, number>()

export interface EmailState {
  config: EmailConfig | null
  configStatus: EmailLoadStatus
  accounts: EmailAccount[]
  accountsStatus: EmailLoadStatus
  accountsError: string | null

  folders: EmailFolder[]
  foldersStatus: EmailLoadStatus
  foldersError: string | null
  foldersAccountId: string | null

  tags: EmailTag[]
  tagsStatus: EmailLoadStatus
  tagsError: string | null
  tagsAccountId: string | null
  searches: EmailSavedSearch[]
  searchesStatus: EmailLoadStatus
  searchesError: string | null
  searchesAccountId: string | null
  stats: EmailMailboxStats | null
  statsStatus: EmailLoadStatus
  statsError: string | null
  contacts: EmailContact[]
  contactsStatus: EmailLoadStatus
  contactsError: string | null
  groups: EmailGroupWithMembers[]
  groupsStatus: EmailLoadStatus
  groupsError: string | null

  messages: EmailSummary[]
  total: number
  listStatus: EmailLoadStatus
  listError: string | null
  listRefreshing: boolean
  listMode: EmailListMode
  accountId: string | null
  folderId: string | null
  searchQuery: string
  page: number
  focusFilter: EmailFocusFilter
  readFilter: EmailReadFilter

  selectedId: string | null
  selectedMessage: EmailMessage | null
  selectedStatus: EmailLoadStatus
  selectedError: string | null
  thread: EmailMessage[]
  threadStatus: EmailLoadStatus
  threadError: string | null

  selectedIds: Set<string>
  selectionAnchorId: string | null

  trash: EmailSummary[]
  trashTotal: number
  trashStatus: EmailLoadStatus
  trashError: string | null
  trashPage: number

  actionError: string | null

  scheduledAccountId: string | null
  scheduledActive: EmailScheduledSend[]
  scheduledHistory: EmailScheduledSend[]
  scheduledActiveStatus: EmailLoadStatus
  scheduledHistoryStatus: EmailLoadStatus
  scheduledActiveError: string | null
  scheduledHistoryError: string | null
  scheduledHistoryCursor: string | null
  scheduledHistoryRequestCursor: string | null

  loadScheduledSends: (accountId: string, options?: { silent?: boolean, history?: boolean, cursor?: string, append?: boolean }) => Promise<void>
  cancelScheduledSend: (accountId: string, jobId: string) => Promise<boolean>
  rescheduleScheduledSend: (accountId: string, jobId: string, sendAt: string | number) => Promise<EmailScheduledSend | null>
  cleanupScheduledSends: (accountId: string, olderThan: string | number) => Promise<number | null>

  loadAccounts: () => Promise<void>
  createAccount: (input: { localPart: string; domain: string; displayName?: string }) => Promise<EmailAccount>
  updateAccount: (accountId: string, input: { displayName?: string; settings: EmailAccountSettings; expectedUpdatedAt?: number }) => Promise<EmailAccount>
  trustRemoteImages: (accountId: string, sender: string) => Promise<boolean>
  clearTrustedImageSenders: (accountId: string) => Promise<boolean>
  deleteAccount: (accountId: string) => Promise<void>

  loadFolders: (accountId: string, options?: { silent?: boolean }) => Promise<void>
  createFolder: (accountId: string, name: string, parentId?: string | null, color?: string | null) => Promise<void>
  updateFolder: (accountId: string, folderId: string, patch: { name?: string, parentId?: string | null, color?: string | null, sortOrder?: number }) => Promise<void>
  renameFolder: (accountId: string, folderId: string, name: string) => Promise<void>
  deleteFolder: (accountId: string, folderId: string, deleteEmails?: boolean) => Promise<void>
  loadTags: (accountId: string, options?: { silent?: boolean }) => Promise<void>
  loadSearches: (accountId: string, options?: { silent?: boolean }) => Promise<void>
  createSearch: (accountId: string, name: string, query: string) => Promise<EmailSavedSearch>
  renameSearch: (accountId: string, searchId: string, name: string) => Promise<void>
  deleteSearch: (accountId: string, searchId: string) => Promise<void>
  loadStats: (accountId: string) => Promise<void>

  loadList: (accountId: string, folderId: string, page?: number, options?: { silent?: boolean }) => Promise<void>
  searchEmails: (accountId: string, query: string, page?: number, options?: { silent?: boolean }) => Promise<void>
  setFocusFilter: (filter: EmailFocusFilter) => void
  setReadFilter: (filter: EmailReadFilter) => void
  loadContacts: (options?: { silent?: boolean }) => Promise<void>
  loadPage: (page: number) => Promise<void>
  refresh: () => Promise<void>
  pollRefresh: () => Promise<void>

  openMessage: (accountId: string, messageId: string) => Promise<void>
  clearOpenMessage: () => void
  toggleSelected: (id: string) => void
  selectRange: (id: string) => void
  selectAll: (ids: readonly string[], selected: boolean) => void
  clearSelection: () => void
  batchEmails: (accountId: string, action: EmailBatchAction, folderId?: string, ids?: readonly string[]) => Promise<boolean>
  batchEmailsWithUndo: (accountId: string, action: EmailBatchAction, folderId?: string, ids?: readonly string[]) => Promise<{ updated: number, undoTokens: string[] } | null>
  undoEmails: (accountId: string, tokens: readonly string[]) => Promise<boolean>
  tagEmails: (accountId: string, ids: readonly string[], tagId: string) => Promise<boolean>
  setEmailsImportant: (accountId: string, ids: readonly string[], important: boolean) => Promise<boolean>
  snoozeEmails: (accountId: string, ids: readonly string[], until: string) => Promise<boolean>
  collectMatchingIds: (accountId: string, limit: number) => Promise<EmailMatchResult>
  markThreadRead: (accountId: string, message: EmailMessage) => Promise<boolean>
  setRead: (accountId: string, messageId: string, read: boolean) => Promise<boolean>
  toggleStar: (accountId: string, messageId: string) => Promise<boolean>
  toggleImportant: (accountId: string, messageId: string) => Promise<boolean>
  setFocused: (accountId: string, messageId: string, focused: boolean) => Promise<boolean>
  muteThread: (accountId: string, threadId: string, muted: boolean) => Promise<boolean>
  setFollowUp: (accountId: string, messageId: string, at: string | null) => Promise<boolean>
  moveMessage: (accountId: string, messageId: string, folderId: string) => Promise<boolean>
  deleteMessage: (accountId: string, messageId: string, permanent?: boolean) => Promise<boolean>
  snoozeMessage: (accountId: string, messageId: string, until: string) => Promise<boolean>
  unsnoozeMessage: (accountId: string, messageId: string) => Promise<boolean>
  retrySend: (accountId: string, messageId: string) => Promise<boolean>

  loadTrash: (accountId: string, page?: number) => Promise<void>
  restoreTrash: (accountId: string, messageId: string) => Promise<void>
  purgeTrash: (accountId: string, messageId: string) => Promise<void>
  emptyTrash: (accountId: string) => Promise<void>

  startPolling: () => void
  stopPolling: () => void
  clearActionError: () => void
}

export const INITIAL = {
  config: null as EmailConfig | null,
  configStatus: 'idle' as EmailLoadStatus,
  accounts: [] as EmailAccount[],
  accountsStatus: 'idle' as EmailLoadStatus,
  accountsError: null as string | null,
  folders: [] as EmailFolder[],
  foldersStatus: 'idle' as EmailLoadStatus,
  foldersError: null as string | null,
  foldersAccountId: null as string | null,
  tags: [] as EmailTag[],
  tagsStatus: 'idle' as EmailLoadStatus,
  tagsError: null as string | null,
  tagsAccountId: null as string | null,
  searches: [] as EmailSavedSearch[],
  searchesStatus: 'idle' as EmailLoadStatus,
  searchesError: null as string | null,
  searchesAccountId: null as string | null,
  stats: null as EmailMailboxStats | null,
  statsStatus: 'idle' as EmailLoadStatus,
  statsError: null as string | null,
  contacts: [] as EmailContact[],
  contactsStatus: 'idle' as EmailLoadStatus,
  contactsError: null as string | null,
  groups: [] as EmailGroupWithMembers[],
  groupsStatus: 'idle' as EmailLoadStatus,
  groupsError: null as string | null,
  messages: [] as EmailSummary[],
  total: 0,
  listStatus: 'idle' as EmailLoadStatus,
  listError: null as string | null,
  listRefreshing: false,
  listMode: 'folder' as EmailListMode,
  accountId: null as string | null,
  folderId: null as string | null,
  searchQuery: '',
  page: 1,
  focusFilter: 'all' as EmailFocusFilter,
  readFilter: 'all' as EmailReadFilter,
  selectedId: null as string | null,
  selectedMessage: null as EmailMessage | null,
  selectedStatus: 'idle' as EmailLoadStatus,
  selectedError: null as string | null,
  thread: [] as EmailMessage[],
  threadStatus: 'idle' as EmailLoadStatus,
  threadError: null as string | null,
  selectedIds: new Set<string>(),
  selectionAnchorId: null as string | null,
  trash: [] as EmailSummary[],
  trashTotal: 0,
  trashStatus: 'idle' as EmailLoadStatus,
  trashError: null as string | null,
  trashPage: 1,
  actionError: null as string | null,
  scheduledAccountId: null as string | null,
  scheduledActive: [] as EmailScheduledSend[],
  scheduledHistory: [] as EmailScheduledSend[],
  scheduledActiveStatus: 'idle' as EmailLoadStatus,
  scheduledHistoryStatus: 'idle' as EmailLoadStatus,
  scheduledActiveError: null as string | null,
  scheduledHistoryError: null as string | null,
  scheduledHistoryCursor: null as string | null,
  scheduledHistoryRequestCursor: null as string | null,
}

export const visibilityHandler = (): void => {
  if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
    void emailStore().getState().pollRefresh()
  }
}

export function sortedThread(messages: EmailMessage[]): EmailMessage[] {
  const unique = new Map<string, EmailMessage>()
  for (const message of messages) unique.set(message.id, message)
  return [...unique.values()].sort((a, b) => new Date(b.date).getTime() - new Date(a.date).getTime())
}

export function adjustFolderUnread(folders: EmailFolder[], folderId: string | null, delta: number): EmailFolder[] {
  if (!folderId) return folders
  return folders.map((folder) => folder.id === folderId
    ? { ...folder, unreadCount: Math.max(0, folder.unreadCount + delta) }
    : folder)
}

export function updateSummary(list: EmailSummary[], id: string, patch: Partial<EmailSummary>): EmailSummary[] {
  return list.map((entry) => entry.id === id ? { ...entry, ...patch } : entry)
}

export function updateThread(list: EmailMessage[], id: string, patch: Partial<EmailMessage>): EmailMessage[] {
  return list.map((entry) => entry.id === id ? { ...entry, ...patch } : entry)
}

export function findSummary(state: EmailState, id: string): EmailSummary | null {
  return state.messages.find((entry) => entry.id === id)
    ?? state.trash.find((entry) => entry.id === id)
    ?? (state.selectedMessage?.id === id ? state.selectedMessage : null)
    ?? state.thread.find((entry) => entry.id === id)
    ?? null
}

export function resetMutationTracking(): void {
  mutationSequence += 1
  mutationVersions.clear()
}

export function mutationKey(accountId: string, targetId: string): string {
  return `${mutationSequence}:${accountId}:${targetId}`
}

export function beginMutation(accountId: string, targetId: string): number {
  const key = mutationKey(accountId, targetId)
  const version = (mutationVersions.get(key) ?? 0) + 1
  mutationVersions.set(key, version)
  return version
}

export function isCurrentMutation(accountId: string, targetId: string, version: number): boolean {
  const state = emailStore().getState()
  return state.accountId === accountId && mutationVersions.get(mutationKey(accountId, targetId)) === version
}

export type EmailStoreSet = StoreApi<EmailState>['setState']
export type EmailStoreGet = StoreApi<EmailState>['getState']

