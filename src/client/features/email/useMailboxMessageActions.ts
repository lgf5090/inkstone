import type { EmailSummary, EmailTag } from '@shared/email/model'
import { EMAIL_MATCH_MAX_MESSAGES } from '@shared/email/model'
import type { EmailContact } from '@shared/email/contacts'
import { confirm, prompt } from '../../components/overlay'
import { t } from '../../lib/i18n'
import { navigateToAddress, navigateToPath } from '../../lib/app-history'
import { useUi } from '../../store/ui'
import { emailFolderPath } from './email-address'
import { attachEmailTagToMessage, reportEmailFailure } from './email-org'
import { messageSubject } from './format'
import { useEmailStore } from './store'

export interface MailboxMessageActionsOptions {
  accountId: string
  folderId: string | null
  returnFolderId: string | null
  panel: string | null
  searchMode: boolean
  query: string
  selectedId: string | null
  selectedIds: Set<string>
  messages: EmailSummary[]
  trashRetentionDays: number
  setFolderDrawer: (open: boolean) => void
  setContactsOpen: (open: boolean) => void
  setAccountsCreating: (creating: boolean) => void
  setAccountsOpen: (open: boolean) => void
  goList: () => void
  navigateSearch: (query: string) => void
  navigateTag: (name: string) => void
  deleteMessage: (accountId: string, messageId: string, permanent?: boolean) => Promise<boolean>
  retrySend: (accountId: string, messageId: string) => Promise<boolean>
  snoozeMessage: (accountId: string, messageId: string, until: string) => Promise<boolean>
  deleteFolder: (accountId: string, folderId: string) => Promise<unknown>
  createSearch: (accountId: string, name: string, query: string) => Promise<unknown>
  selectRange: (id: string) => void
  toggleSelected: (id: string) => void
  selectAll: (ids: string[], selected: boolean) => void
  tagEmails: (accountId: string, ids: string[], tagId: string) => Promise<boolean>
  snoozeEmails: (accountId: string, ids: string[], until: string) => Promise<boolean>
  setEmailsImportant: (accountId: string, ids: string[], important: boolean) => Promise<boolean>
  collectMatchingIds: (accountId: string, limit: number) => Promise<{ ids: string[]; capped: boolean }>
  moveWithUndo: (action: 'archive' | 'trash' | 'move', ids: string[], targetFolderId?: string) => Promise<boolean>
  clearSelection: () => void
  refresh: () => Promise<void>
}

export function useMailboxMessageActions(options: MailboxMessageActionsOptions) {
  const {
    accountId, folderId, returnFolderId, panel, searchMode, query,
    selectedId, selectedIds, messages, trashRetentionDays,
    setFolderDrawer, setContactsOpen, setAccountsCreating, setAccountsOpen,
    goList, navigateSearch, navigateTag,
    deleteMessage, retrySend, snoozeMessage, deleteFolder, createSearch,
    selectRange, toggleSelected, selectAll, tagEmails, snoozeEmails, setEmailsImportant,
    collectMatchingIds, moveWithUndo, clearSelection, refresh,
  } = options

  const removeSummary = async (summary: EmailSummary): Promise<void> => {
    const permanent = (folderId ?? summary.folderId) === 'trash'
    const ok = await confirm({
      title: t(permanent ? 'email.detail.delete_forever_title' : 'email.detail.delete_title', { subject: messageSubject(summary) }),
      description: t(permanent ? 'email.detail.delete_forever_hint' : 'email.detail.delete_hint', { days: trashRetentionDays }),
      confirmLabel: t(permanent ? 'email.detail.delete_forever' : 'email.detail.delete'),
      tone: 'danger',
    })
    if (!ok) return
    const removed = await deleteMessage(accountId, summary.id, permanent)
    if (removed && selectedId === summary.id) goList()
  }

  const retry = async (summary: EmailSummary): Promise<void> => {
    const sent = await retrySend(accountId, summary.id)
    if (sent) useUi.getState().toast({ title: t('email.list.retry_sent'), tone: 'success' })
  }

  const snooze = async (messageId: string, until: string): Promise<boolean> => {
    const snoozed = await snoozeMessage(accountId, messageId, until)
    if (snoozed) useUi.getState().toast({ title: t('email.snooze.done'), tone: 'success' })
    return snoozed
  }

  const removeFolder = async (id: string): Promise<void> => {
    await deleteFolder(accountId, id)
    if (folderId === id) navigateToPath(emailFolderPath(accountId, 'inbox'))
  }

  const openTrash = (): void => {
    setFolderDrawer(false)
    const from = folderId && folderId !== 'trash' ? folderId : null
    navigateToAddress(
      emailFolderPath(accountId, 'trash'),
      from ? `from=${encodeURIComponent(from)}` : '',
    )
  }

  const closeTrash = (): void => {
    navigateToPath(emailFolderPath(accountId, returnFolderId && returnFolderId !== 'trash' ? returnFolderId : 'inbox'))
  }

  const selectFolder = (id: string): void => {
    setFolderDrawer(false)
    if (id === 'trash') {
      openTrash()
      return
    }
    navigateToPath(emailFolderPath(accountId, id))
  }

  const openContact = (contact: EmailContact): void => {
    setFolderDrawer(false)
    navigateToAddress(
      `/email/accounts/${encodeURIComponent(accountId)}/search`,
      `q=${encodeURIComponent(contact.email)}&contact=${encodeURIComponent(contact.id)}`,
    )
  }

  const closeContactsDrawer = (): void => {
    setContactsOpen(false)
    if (panel === 'contacts') goList()
  }

  const openAccounts = (creating = false): void => {
    setFolderDrawer(false)
    setAccountsCreating(creating)
    setAccountsOpen(true)
  }

  const closeAccountManager = (): void => {
    setAccountsOpen(false)
    setAccountsCreating(false)
    if (panel === 'accounts') goList()
  }

  const openSearch = (searchQuery: string): void => {
    setFolderDrawer(false)
    navigateSearch(searchQuery)
  }

  const selectTag = (name: string): void => {
    setFolderDrawer(false)
    navigateTag(name)
  }

  const saveCurrentSearch = async (): Promise<void> => {
    if (!searchMode) return
    const raw = query.trim()
    if (!raw) return
    const name = await prompt({
      title: t('email.saved_search.save_title'),
      description: t('email.saved_search.save_hint'),
      defaultValue: query,
      placeholder: query,
      confirmLabel: t('email.saved_search.save'),
    })
    if (name === null) return
    const trimmed = name.trim()
    if (!trimmed) return
    try {
      await createSearch(accountId, trimmed, query)
      useUi.getState().toast({ title: t('email.saved_search.saved'), tone: 'success' })
    } catch (reason) {
      reportEmailFailure(reason)
    }
  }

  const selectMessage = (summary: EmailSummary, modifiers: { shiftKey: boolean }): void => {
    if (modifiers.shiftKey) selectRange(summary.id)
    else toggleSelected(summary.id)
  }

  const selectPageMessages = (selected: boolean): void => {
    selectAll(messages.map((message) => message.id), selected)
  }

  const tagMessage = async (summary: EmailSummary, tag: EmailTag): Promise<void> => {
    try {
      await attachEmailTagToMessage(accountId, summary.id, tag.id)
    } catch (error) {
      reportEmailFailure(error)
    }
  }

  const batchTag = async (tagId: string): Promise<boolean> => {
    const ids = [...selectedIds]
    if (ids.length === 0) return false
    return tagEmails(accountId, ids, tagId)
  }

  const batchSnooze = async (until: string): Promise<boolean> => {
    const ids = [...selectedIds]
    if (ids.length === 0) return false
    const ok = await snoozeEmails(accountId, ids, until)
    if (!ok) return false
    useUi.getState().toast({ title: t('email.snooze.done'), tone: 'success' })
    return true
  }

  const batchImportant = async (important: boolean): Promise<boolean> => {
    const ids = [...selectedIds]
    if (ids.length === 0) return false
    return setEmailsImportant(accountId, ids, important)
  }

  const selectAllMatching = async (): Promise<void> => {
    let result: { ids: string[]; capped: boolean }
    try {
      result = await collectMatchingIds(accountId, EMAIL_MATCH_MAX_MESSAGES)
    } catch (error) {
      reportEmailFailure(error)
      return
    }
    selectAll(result.ids, true)
    if (result.capped) {
      useUi.getState().toast({
        title: t('email.list.select_all_capped', { count: EMAIL_MATCH_MAX_MESSAGES }),
        tone: 'danger',
      })
    }
  }

  const dropMessagesOnFolder = async (targetFolderId: string, emailIds: string[]): Promise<void> => {
    const ids = [...new Set(emailIds)]
    if (ids.length === 0) return
    if (targetFolderId === 'draft' || targetFolderId === 'sent') {
      useUi.getState().toast({ title: t('email.drag.reject'), tone: 'danger' })
      return
    }
    const action: 'archive' | 'trash' | 'move' = targetFolderId === 'trash'
      ? 'trash'
      : targetFolderId === 'archive'
        ? 'archive'
        : 'move'
    const moved = await moveWithUndo(action, ids, targetFolderId)
    if (!moved) {
      useUi.getState().toast({
        title: t('email.toast.failed'),
        description: useEmailStore.getState().actionError ?? undefined,
        tone: 'danger',
      })
      return
    }
    clearSelection()
  }

  const dropMessagesOnTag = async (tag: EmailTag, emailIds: string[]): Promise<void> => {
    const ids = [...new Set(emailIds)]
    if (ids.length === 0) return
    const tagged = await tagEmails(accountId, ids, tag.id)
    if (!tagged) {
      useUi.getState().toast({
        title: t('email.toast.failed'),
        description: useEmailStore.getState().actionError ?? undefined,
        tone: 'danger',
      })
    }
  }

  const refreshNow = (): void => {
    void refresh()
  }

  return {
    removeSummary, retry, snooze, removeFolder, openTrash, closeTrash, selectFolder, openContact,
    closeContactsDrawer, openAccounts, closeAccountManager, openSearch, selectTag, saveCurrentSearch,
    selectMessage, selectPageMessages, tagMessage, batchTag, batchSnooze, batchImportant,
    selectAllMatching, dropMessagesOnFolder, dropMessagesOnTag, refreshNow,
  }
}