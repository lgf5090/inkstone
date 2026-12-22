import { useEffect, useMemo, useRef, useState } from 'react'
import type { EmailAccount, EmailSummary, EmailTag } from '@shared/email/model'
import { EMAIL_MATCH_MAX_MESSAGES, normalizeEmailInbox } from '@shared/email/model'
import type { EmailContact } from '@shared/email/contacts'
import { MAX_EMAIL_CONTEXT_SNIPPET, type EmailAssistantContext } from '@shared/email/assistant-context'
import { parseEmailSearchQuery } from '@shared/email/search'
import { confirm, prompt } from '../../components/overlay'
import { t } from '../../lib/i18n'
import { navigateToAddress, navigateToPath, usePathname } from '../../lib/app-history'
import { useBreakpoint } from '../../lib/hooks'
import { useUi } from '../../store/ui'
import { useAssistant } from '../chat/assistant-store'
import { useAssistantToolRefresh } from '../chat/tool-refresh'
import type { EmailAddress } from './email-address'
import { emailFolderPath } from './email-address'
import { attachEmailTagToMessage, reportEmailFailure } from './email-org'
import { useEmailShortcuts } from './email-shortcuts'
import { messageSubject } from './format'
import { useEmailStore } from './store'
import { useEmailMoveActions } from './useEmailMoveActions'
import { useEmailNavigation } from './useEmailNavigation'
import { MailboxOverlays, type ContactEditorState, type GroupEditorState } from './MailboxOverlays'
import { MailboxLayout } from './MailboxLayout'
import { MailboxContactBanner } from './MailboxContactBanner'
import { FolderSidebar } from './FolderSidebar'
import { EmailAccountSwitcher } from './EmailAccountSwitcher'
import { EmailContactsTab, EmailFavoritesTab, EmailGroupsTab } from './EmailContactSidebar'
import { EmailAccountCard } from './AccountCard'
import { MessageBatchBar } from './MessageBatchBar'
import { MessageList } from './MessageList'
import { MailboxListToolbar } from './MailboxListToolbar'
import { MailboxPaneTools } from './MailboxPaneTools'
import { MessagePane } from './MessagePane'

type MailboxAddress = Extract<EmailAddress, { kind: 'mailbox' | 'search' }>

export type EmailWorkspacePanel = 'accounts' | 'settings' | 'rules' | 'templates' | 'stats' | 'contacts'

const EMAIL_WRITE_TOOLS = new Set([
  'email_draft_reply',
  'email_draft',
  'email_mark_read',
  'email_move',
  'email_discard_draft',
  'email_folder',
  'email_tag',
  'email_update_message',
  'email_batch',
  'email_update_draft',
  'email_send',
  'email_schedule_send',
  'email_rule',
  'email_template',
  'email_signature',
  'email_search_recipe',
  'email_contact',
  'email_update_settings',
  'email_delete',
])

export function MailboxPage({ address, account, panel = null }: { address: MailboxAddress; account: EmailAccount; panel?: EmailWorkspacePanel | null }) {
  const breakpoint = useBreakpoint()
  const pathname = usePathname()
  const desktop = breakpoint === 'desktop'
  const folders = useEmailStore((state) => state.folders)
  const foldersError = useEmailStore((state) => state.foldersError)
  const tags = useEmailStore((state) => state.tags)
  const tagsStatus = useEmailStore((state) => state.tagsStatus)
  const tagsError = useEmailStore((state) => state.tagsError)
  const searches = useEmailStore((state) => state.searches)
  const searchesStatus = useEmailStore((state) => state.searchesStatus)
  const searchesError = useEmailStore((state) => state.searchesError)
  const accounts = useEmailStore((state) => state.accounts)
  const messages = useEmailStore((state) => state.messages)
  const total = useEmailStore((state) => state.total)
  const listStatus = useEmailStore((state) => state.listStatus)
  const listError = useEmailStore((state) => state.listError)
  const listRefreshing = useEmailStore((state) => state.listRefreshing)
  const page = useEmailStore((state) => state.page)
  const focusFilter = useEmailStore((state) => state.focusFilter)
  const setFocusFilter = useEmailStore((state) => state.setFocusFilter)
  const readFilter = useEmailStore((state) => state.readFilter)
  const setReadFilter = useEmailStore((state) => state.setReadFilter)
  const selectedId = useEmailStore((state) => state.selectedId)
  const selectedMessage = useEmailStore((state) => state.selectedMessage)
  const selectedStatus = useEmailStore((state) => state.selectedStatus)
  const selectedError = useEmailStore((state) => state.selectedError)
  const thread = useEmailStore((state) => state.thread)
  const threadStatus = useEmailStore((state) => state.threadStatus)
  const threadError = useEmailStore((state) => state.threadError)
  const selectedIds = useEmailStore((state) => state.selectedIds)
  const actionError = useEmailStore((state) => state.actionError)
  const emailConfig = useEmailStore((state) => state.config)
  const clearActionError = useEmailStore((state) => state.clearActionError)
  const loadFolders = useEmailStore((state) => state.loadFolders)
  const loadTags = useEmailStore((state) => state.loadTags)
  const loadSearches = useEmailStore((state) => state.loadSearches)
  const createSearch = useEmailStore((state) => state.createSearch)
  const renameSearch = useEmailStore((state) => state.renameSearch)
  const deleteSearch = useEmailStore((state) => state.deleteSearch)
  const createFolder = useEmailStore((state) => state.createFolder)
  const renameFolder = useEmailStore((state) => state.renameFolder)
  const updateFolder = useEmailStore((state) => state.updateFolder)
  const deleteFolder = useEmailStore((state) => state.deleteFolder)
  const loadList = useEmailStore((state) => state.loadList)
  const searchEmails = useEmailStore((state) => state.searchEmails)
  const loadPage = useEmailStore((state) => state.loadPage)
  const refresh = useEmailStore((state) => state.refresh)
  const openMessage = useEmailStore((state) => state.openMessage)
  const clearOpenMessage = useEmailStore((state) => state.clearOpenMessage)
  const toggleSelected = useEmailStore((state) => state.toggleSelected)
  const selectRange = useEmailStore((state) => state.selectRange)
  const selectAll = useEmailStore((state) => state.selectAll)
  const clearSelection = useEmailStore((state) => state.clearSelection)
  const tagEmails = useEmailStore((state) => state.tagEmails)
  const setEmailsImportant = useEmailStore((state) => state.setEmailsImportant)
  const snoozeEmails = useEmailStore((state) => state.snoozeEmails)
  const collectMatchingIds = useEmailStore((state) => state.collectMatchingIds)
  const setRead = useEmailStore((state) => state.setRead)
  const toggleStar = useEmailStore((state) => state.toggleStar)
  const deleteMessage = useEmailStore((state) => state.deleteMessage)
  const snoozeMessage = useEmailStore((state) => state.snoozeMessage)
  const retrySend = useEmailStore((state) => state.retrySend)
  const startPolling = useEmailStore((state) => state.startPolling)
  const stopPolling = useEmailStore((state) => state.stopPolling)

  const searchMode = address.kind === 'search'
  const folderId = address.kind === 'mailbox' ? address.folderId : null
  const trashOpen = folderId === 'trash'
  const query = address.kind === 'search' ? address.query : ''
  const parsedQuery = searchMode ? parseEmailSearchQuery(query, emailConfig?.timeZone ?? 'UTC') : null
  const inboxSettings = useMemo(() => normalizeEmailInbox(account.settings), [account.settings])
  const trashRetentionDays = inboxSettings.trashRetentionDays
  const activeTagName = parsedQuery?.tag ?? null
  const activeSystemSearch = parsedQuery?.important === true
    ? 'important' as const
    : parsedQuery?.followUp === true
      ? 'followup' as const
      : parsedQuery?.snoozed === true
        ? 'snoozed' as const
        : null
  const messageId = address.messageId
  const [folderDrawer, setFolderDrawer] = useState(false)
  const [scheduledOpen, setScheduledOpen] = useState(false)
  const railWidth = breakpoint === 'mobile' ? 48 : 56
  const assistantDockOpen = useUi((state) => state.assistantDockOpen)
  const navCollapsed = useUi((state) => state.emailNavCollapsed)
  const emailListCollapsed = useUi((state) => state.emailListCollapsed)
  const navWidth = useUi((state) => state.emailNavWidth)
  const emailListWidth = useUi((state) => state.emailListWidth)
  const emailListDensity = useUi((state) => state.emailListDensity)
  const toggleNav = useUi((state) => state.toggleEmailNav)
  const toggleEmailList = useUi((state) => state.toggleEmailList)
  const setLayout = useUi((state) => state.setLayout)
  const [accountsOpen, setAccountsOpen] = useState(panel === 'accounts')
  const [accountsCreating, setAccountsCreating] = useState(false)
  const [contactsOpen, setContactsOpen] = useState(panel === 'contacts')
  const [activeGroupId, setActiveGroupId] = useState<string | null>(null)
  const [contactEditor, setContactEditor] = useState<ContactEditorState>({ open: false, value: null })
  const [groupEditor, setGroupEditor] = useState<GroupEditorState>({ open: false, value: null })
  const contacts = useEmailStore((state) => state.contacts)
  const contactsStatus = useEmailStore((state) => state.contactsStatus)
  const contactsError = useEmailStore((state) => state.contactsError)
  const groups = useEmailStore((state) => state.groups)
  const groupsStatus = useEmailStore((state) => state.groupsStatus)
  const groupsError = useEmailStore((state) => state.groupsError)
  const loadContacts = useEmailStore((state) => state.loadContacts)
  const lastAssistantEmail = useRef<string | null>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const settingsCloseGuard = useRef<(() => Promise<boolean>) | null>(null)

  const emailContext = useMemo<EmailAssistantContext>(() => ({
    accountId: account.id,
    address: account.address,
    folderId,
    messageId: selectedMessage?.id ?? null,
    threadId: selectedMessage?.threadId ?? null,
    subject: selectedMessage?.subject ?? null,
    sender: selectedMessage?.sender ?? null,
    recipient: selectedMessage?.recipient ?? null,
    date: selectedMessage?.date ?? null,
    snippet: selectedMessage?.snippet?.slice(0, MAX_EMAIL_CONTEXT_SNIPPET) ?? null,
    threadCount: selectedMessage?.threadCount ?? (thread.length || null),
  }), [account.address, account.id, folderId, selectedMessage, thread.length])

  useEffect(() => {
    if (desktop) setFolderDrawer(false)
  }, [desktop])

  useEffect(() => {
    void loadFolders(account.id)
  }, [account.id, loadFolders])

  useEffect(() => {
    void loadTags(account.id)
  }, [account.id, loadTags])

  useEffect(() => {
    void loadSearches(account.id)
  }, [account.id, loadSearches])

  useEffect(() => {
    void loadContacts()
  }, [loadContacts])

  useEffect(() => {
    setAccountsOpen(panel === 'accounts')
    setContactsOpen(panel === 'contacts')
    if (panel !== 'accounts') setAccountsCreating(false)
  }, [panel, pathname])

  useEffect(() => {
    setFocusFilter('all')
    if (searchMode) void searchEmails(account.id, query)
    else if (folderId !== 'trash') void loadList(account.id, folderId ?? 'inbox')
  }, [account.id, folderId, query, searchMode, loadList, searchEmails, setFocusFilter])

  useEffect(() => {
    if (!messageId || trashOpen) {
      clearOpenMessage()
      return
    }
    void openMessage(account.id, messageId)
  }, [account.id, messageId, trashOpen, openMessage, clearOpenMessage])

  useEffect(() => {
    clearSelection()
  }, [account.id, folderId, query, clearSelection])

  useEffect(() => {
    startPolling()
    return () => stopPolling()
  }, [startPolling, stopPolling])

  useEffect(() => {
    const key = `${account.id}|${folderId ?? ''}|${selectedMessage?.id ?? ''}`
    if (lastAssistantEmail.current === key) return
    lastAssistantEmail.current = key
    useAssistant.getState().setEmailContextOn(true)
  }, [account.id, folderId, selectedMessage?.id])

  useAssistantToolRefresh(EMAIL_WRITE_TOOLS, refresh)

  const activeContactId = address.kind === 'search' ? address.contactId ?? null : null
  const activeContact = activeContactId ? contacts.find((contact) => contact.id === activeContactId) ?? null : null
  const { goList, openSummary, compose, editDraft, cancelCompose, openSearch: navigateSearch, selectTag: navigateTag } = useEmailNavigation({
    account,
    folderId,
    query,
    searchMode,
    messageId: messageId ?? null,
    selectedMessage,
    activeContactId,
  })

  const removeSummary = async (summary: EmailSummary): Promise<void> => {
    const permanent = (folderId ?? summary.folderId) === 'trash'
    const ok = await confirm({
      title: t(permanent ? 'email.detail.delete_forever_title' : 'email.detail.delete_title', { subject: messageSubject(summary) }),
      description: t(permanent ? 'email.detail.delete_forever_hint' : 'email.detail.delete_hint', { days: trashRetentionDays }),
      confirmLabel: t(permanent ? 'email.detail.delete_forever' : 'email.detail.delete'),
      tone: 'danger',
    })
    if (!ok) return
    const removed = await deleteMessage(account.id, summary.id, permanent)
    if (removed && selectedId === summary.id) goList()
  }

  const retry = async (summary: EmailSummary): Promise<void> => {
    const sent = await retrySend(account.id, summary.id)
    if (sent) useUi.getState().toast({ title: t('email.list.retry_sent'), tone: 'success' })
  }

  const snooze = async (messageId: string, until: string): Promise<boolean> => {
    const snoozed = await snoozeMessage(account.id, messageId, until)
    if (snoozed) useUi.getState().toast({ title: t('email.snooze.done'), tone: 'success' })
    return snoozed
  }

  const removeFolder = async (id: string): Promise<void> => {
    await deleteFolder(account.id, id)
    if (folderId === id) navigateToPath(emailFolderPath(account.id, 'inbox'))
  }

  const openTrash = (): void => {
    setFolderDrawer(false)
    const from = folderId && folderId !== 'trash' ? folderId : null
    navigateToAddress(
      emailFolderPath(account.id, 'trash'),
      from ? `from=${encodeURIComponent(from)}` : '',
    )
  }

  const closeTrash = (): void => {
    const from = address.kind === 'mailbox' ? address.returnFolderId : null
    navigateToPath(emailFolderPath(account.id, from && from !== 'trash' ? from : 'inbox'))
  }

  const selectFolder = (id: string): void => {
    setFolderDrawer(false)
    if (id === 'trash') {
      openTrash()
      return
    }
    navigateToPath(emailFolderPath(account.id, id))
  }

  const openContact = (contact: EmailContact): void => {
    setFolderDrawer(false)
    navigateToAddress(
      `/email/accounts/${encodeURIComponent(account.id)}/search`,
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
      await createSearch(account.id, trimmed, query)
      useUi.getState().toast({ title: t('email.saved_search.saved'), tone: 'success' })
    } catch (reason) {
      reportEmailFailure(reason)
    }
  }

  const { moveTo, archive, moveWithUndo, runBatch } = useEmailMoveActions(account.id, folderId)

  const selectMessage = (summary: EmailSummary, modifiers: { shiftKey: boolean }): void => {
    if (modifiers.shiftKey) selectRange(summary.id)
    else toggleSelected(summary.id)
  }

  const selectPageMessages = (selected: boolean): void => {
    selectAll(messages.map((message) => message.id), selected)
  }


  const tagMessage = async (summary: EmailSummary, tag: EmailTag): Promise<void> => {
    try {
      await attachEmailTagToMessage(account.id, summary.id, tag.id)
    } catch (error) {
      reportEmailFailure(error)
    }
  }

  const batchTag = async (tagId: string): Promise<boolean> => {
    const ids = [...selectedIds]
    if (ids.length === 0) return false
    return tagEmails(account.id, ids, tagId)
  }

  const batchSnooze = async (until: string): Promise<boolean> => {
    const ids = [...selectedIds]
    if (ids.length === 0) return false
    const ok = await snoozeEmails(account.id, ids, until)
    if (!ok) return false
    useUi.getState().toast({ title: t('email.snooze.done'), tone: 'success' })
    return true
  }

  const batchImportant = async (important: boolean): Promise<boolean> => {
    const ids = [...selectedIds]
    if (ids.length === 0) return false
    return setEmailsImportant(account.id, ids, important)
  }

  const selectAllMatching = async (): Promise<void> => {
    let result: { ids: string[]; capped: boolean }
    try {
      result = await collectMatchingIds(account.id, EMAIL_MATCH_MAX_MESSAGES)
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
    const tagged = await tagEmails(account.id, ids, tag.id)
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

  const composing = address.kind === 'mailbox' && address.compose !== null
  const selectedSummaries = messages.filter((summary) => selectedIds.has(summary.id))

  const archiveShortcut = (): void => {
    if (selectedIds.size > 0) {
      void runBatch('archive')
      return
    }
    if (selectedMessage) archive(selectedMessage)
  }

  const trashShortcut = async (): Promise<void> => {
    if (selectedIds.size > 0) {
      const ok = await confirm({
        title: t('email.batch.delete_title'),
        description: t('email.batch.delete_hint', { days: trashRetentionDays }),
        confirmLabel: t('email.detail.delete'),
        tone: 'danger',
      })
      if (ok) await runBatch('trash')
      return
    }
    if (selectedMessage) await removeSummary(selectedMessage)
  }

  const toggleReadShortcut = (): void => {
    if (selectedIds.size > 0) {
      const allRead = selectedSummaries.length > 0 && selectedSummaries.every((summary) => summary.read)
      void runBatch(allRead ? 'unread' : 'read')
      return
    }
    if (selectedMessage) void setRead(account.id, selectedMessage.id, !selectedMessage.read)
  }

  const toggleStarShortcut = (): void => {
    if (selectedIds.size > 0) {
      const allStarred = selectedSummaries.length > 0 && selectedSummaries.every((summary) => summary.starred)
      void runBatch(allStarred ? 'unstar' : 'star')
      return
    }
    if (selectedMessage) void toggleStar(account.id, selectedMessage.id)
  }

  const focusSearch = (): void => {
    searchInputRef.current?.focus()
    searchInputRef.current?.select()
  }

  useEmailShortcuts({
    composeNew: () => compose('new'),
    reply: (mode) => compose(mode),
    canCompose: () => !composing,
    canReply: () => !composing && messageId !== null && selectedMessage !== null,
    canUseShortcuts: () => inboxSettings.shortcuts,
    archive: archiveShortcut,
    trash: () => { void trashShortcut() },
    toggleRead: toggleReadShortcut,
    toggleStar: toggleStarShortcut,
    focusSearch,
    goInbox: () => navigateToPath(emailFolderPath(account.id, 'inbox')),
  })

  const paneTools = (
    <MailboxPaneTools
      accountId={account.id}
      desktop={desktop}
      listCollapsed={emailListCollapsed}
      assistantDockOpen={assistantDockOpen}
      onToggleList={toggleEmailList}
      onOpenScheduled={() => setScheduledOpen(true)}
    />
  )

  const folderSidebar = (compactCard = false) => (
    <FolderSidebar
      accountId={account.id}
      folders={folders}
      activeFolderId={folderId}
      activeSystemSearch={activeSystemSearch}
      onSelectSystemSearch={openSearch}
      onSelect={selectFolder}
      onCreate={(name, parentId) => createFolder(account.id, name, parentId)}
      onRename={(id, name) => renameFolder(account.id, id, name)}
      onColor={(id, color) => updateFolder(account.id, id, { color })}
      onMove={(id, parentId) => updateFolder(account.id, id, { parentId })}
      onDelete={removeFolder}
      onDropMessages={(targetFolderId, emailIds) => { void dropMessagesOnFolder(targetFolderId, emailIds) }}
      onDropTagMessages={(tag, emailIds) => { void dropMessagesOnTag(tag, emailIds) }}
      tags={tags}
      tagsStatus={tagsStatus}
      tagsError={tagsError}
      activeTagName={activeTagName}
      onSelectTag={selectTag}
      onReloadTags={() => loadTags(account.id)}
      searches={searches}
      searchesStatus={searchesStatus}
      searchesError={searchesError}
      activeSearchQuery={searchMode ? query : null}
      onSelectSearch={openSearch}
      onSaveCurrentSearch={() => { void saveCurrentSearch() }}
      onRenameSearch={(searchId, name) => renameSearch(account.id, searchId, name)}
      onDeleteSearch={(searchId) => deleteSearch(account.id, searchId)}
      onReloadSearches={() => loadSearches(account.id)}
      onCompose={() => compose('new')}
      onClose={() => setFolderDrawer(false)}
      onCollapse={desktop ? toggleNav : undefined}
      accountSwitcher={(
        <EmailAccountSwitcher
          accounts={accounts}
          activeAccountId={account.id}
          onNavigate={() => setFolderDrawer(false)}
          onManageAccounts={openAccounts}
        />
      )}
      favoritesTab={(
        <EmailFavoritesTab
          contacts={contacts}
          groups={groups}
          activeContactId={activeContactId}
          activeGroupId={activeGroupId}
          onSelectContact={openContact}
          onSelectGroup={(group) => { setActiveGroupId(group.id); setContactsOpen(true) }}
          onSelectStarredMessages={() => openSearch('is:starred')}
          onEditContact={(contact) => setContactEditor({ open: true, value: contact })}
          onEditGroup={(group) => setGroupEditor({ open: true, value: group })}
          onManage={() => setContactsOpen(true)}
          onChanged={() => { void loadContacts({ silent: true }) }}
          onReload={() => { void loadContacts() }}
          onClose={() => setFolderDrawer(false)}
        />
      )}
      contactsTab={(
        <EmailContactsTab
          contacts={contacts}
          contactsStatus={contactsStatus}
          contactsError={contactsError}
          activeContactId={activeContactId}
          onSelectContact={openContact}
          onNewContact={() => setContactEditor({ open: true, value: null })}
          onEditContact={(contact) => setContactEditor({ open: true, value: contact })}
          onManage={() => setContactsOpen(true)}
          onChanged={() => { void loadContacts({ silent: true }) }}
          onReload={() => { void loadContacts() }}
          onClose={() => setFolderDrawer(false)}
        />
      )}
      groupsTab={(
        <EmailGroupsTab
          groups={groups}
          groupsStatus={groupsStatus}
          groupsError={groupsError}
          activeGroupId={activeGroupId}
          onSelectGroup={(group) => { setActiveGroupId(group.id); setContactsOpen(true) }}
          onSelectContact={openContact}
          onNewGroup={() => setGroupEditor({ open: true, value: null })}
          onEditGroup={(group) => setGroupEditor({ open: true, value: group })}
          onEditContact={(contact) => setContactEditor({ open: true, value: contact })}
          onManage={() => setContactsOpen(true)}
          onChanged={() => { void loadContacts({ silent: true }) }}
          onReload={() => { void loadContacts() }}
          onClose={() => setFolderDrawer(false)}
        />
      )}
      footer={<EmailAccountCard accounts={accounts} activeAccountId={account.id} compact={compactCard} onNavigate={() => setFolderDrawer(false)} onManageAccounts={() => { setFolderDrawer(false); openAccounts() }} />}
    />
  )

  const listToolbar = (
    <MailboxListToolbar
      desktop={desktop}
      density={emailListDensity}
      refreshing={listRefreshing}
      searchMode={searchMode}
      query={query}
      timeZone={emailConfig?.timeZone ?? 'UTC'}
      searchInputRef={searchInputRef}
      onSubmit={(value) => navigateToAddress(
        `/email/accounts/${encodeURIComponent(account.id)}/search`,
        `q=${encodeURIComponent(value)}`,
      )}
      onClear={() => { if (searchMode) navigateToPath(emailFolderPath(account.id, 'inbox')) }}
      onOpenFolders={() => setFolderDrawer(true)}
      onToggleList={toggleEmailList}
      onToggleDensity={() => setLayout({ emailListDensity: emailListDensity === 'compact' ? 'cozy' : 'compact' })}
      onRefresh={refreshNow}
      onSaveSearch={() => { void saveCurrentSearch() }}
    />
  )

  const activeContactBanner = activeContact && <MailboxContactBanner contact={activeContact} onClear={goList} />

  const listPane = (
    <div className="relative flex h-full min-h-0 flex-col">
      {listToolbar}
      {activeContactBanner}
      <MessageList
      messages={messages}
      total={total}
      status={listStatus}
      error={listError}
      page={page}
      refreshing={listRefreshing}
      searchMode={searchMode}
      query={query}
      folderId={folderId}
      folders={folders}
      tags={tags}
      selectedId={selectedId}
      selectedIds={selectedIds}
      dragEnabled={!composing}
      density={emailListDensity}
      focusFilter={focusFilter}
      focusedInboxEnabled={account.settings.focusedInbox !== false}
      readFilter={readFilter}
      onReadFilterChange={(filter) => {
        setReadFilter(filter)
        void loadList(account.id, folderId ?? 'inbox')
      }}
      onFocusFilterChange={(filter) => {
        setFocusFilter(filter)
        void loadList(account.id, folderId ?? 'inbox')
      }}
      onOpen={openSummary}
      onToggleSelect={selectMessage}
      onSelectAll={selectPageMessages}
      onSelectAllMatching={() => { void selectAllMatching() }}
      onToggleStar={(summary) => { void toggleStar(account.id, summary.id) }}
      onToggleRead={(summary) => { void setRead(account.id, summary.id, !summary.read) }}
      onMove={moveTo}
      onArchive={archive}
      onTag={(summary, tag) => { void tagMessage(summary, tag) }}
      onDelete={(summary) => { void removeSummary(summary) }}
      onRetry={(summary) => { void retry(summary) }}
      onPage={(next) => { void loadPage(next) }}
      onReload={() => {
        if (searchMode) void searchEmails(account.id, query, page)
        else void loadList(account.id, folderId ?? 'inbox', page)
      }}
      onManageTrash={openTrash}
      onCompose={() => compose('new')}
      restoreFocusOnMount={!desktop}
      />
      <MessageBatchBar
        selectedCount={selectedIds.size}
        allImportant={selectedSummaries.length > 0 && selectedSummaries.every((summary) => summary.important === true)}
        folderId={folderId}
        folders={folders}
        tags={tags}
        onClear={clearSelection}
        onAction={runBatch}
        onTag={batchTag}
        onSnooze={batchSnooze}
        onImportant={batchImportant}
        trashRetentionDays={trashRetentionDays}
      />
    </div>
  )

  const pane = (
    <MessagePane
      account={account}
      folderId={folderId}
      summary={selectedMessage}
      thread={thread}
      threadStatus={threadStatus}
      threadError={threadError}
      selectedStatus={selectedStatus}
      selectedError={selectedError}
      folders={folders}
      compose={address.kind === 'mailbox' ? address.compose : null}
      draftId={address.kind === 'mailbox' ? address.draftId : null}
      onCompose={compose}
      onEditDraft={editDraft}
      onCancelCompose={cancelCompose}
      onClosed={goList}
      onReload={() => { if (messageId) void openMessage(account.id, messageId) }}
      onSnooze={snooze}
      onBack={desktop ? undefined : goList}
      tools={paneTools}
      trashRetentionDays={trashRetentionDays}
    />
  )

  return (
    <MailboxLayout
      actionError={actionError}
      foldersError={foldersError}
      onClearActionError={clearActionError}
      onRetryFolders={() => { void loadFolders(account.id) }}
      desktop={desktop}
      navCollapsed={navCollapsed}
      navWidth={navWidth}
      onNavWidthChange={(emailNavWidth) => setLayout({ emailNavWidth })}
      listCollapsed={emailListCollapsed}
      listWidth={emailListWidth}
      onListWidthChange={(emailListWidth) => setLayout({ emailListWidth })}
      accounts={accounts}
      account={account}
      folders={folders}
      folderId={folderId}
      onSelectFolder={selectFolder}
      onExpandNav={toggleNav}
      onManageAccounts={() => openAccounts()}
      sidebar={folderSidebar}
      listPane={listPane}
      pane={pane}
      showPane={!trashOpen && (Boolean(messageId) || (address.kind === 'mailbox' && address.compose !== null))}
      assistantDockOpen={assistantDockOpen}
      assistantContext={emailContext}
      overlays={(
        <MailboxOverlays
          accountId={account.id}
          panel={panel}
          goList={goList}
          settingsCloseGuard={settingsCloseGuard}
          desktop={desktop}
          railWidth={railWidth}
          folderDrawerOpen={folderDrawer}
          onCloseFolderDrawer={() => setFolderDrawer(false)}
          sidebar={folderSidebar()}
          scheduledOpen={scheduledOpen}
          onCloseScheduled={() => setScheduledOpen(false)}
          trashOpen={trashOpen}
          trashRetentionDays={trashRetentionDays}
          onCloseTrash={closeTrash}
          accountsOpen={accountsOpen}
          onCloseAccounts={closeAccountManager}
          accountsCreating={accountsCreating}
          contactsOpen={contactsOpen}
          onCloseContacts={closeContactsDrawer}
          contactEditor={contactEditor}
          onChangeContactEditor={setContactEditor}
          groupEditor={groupEditor}
          onChangeGroupEditor={setGroupEditor}
          onContactsChanged={() => { void loadContacts({ silent: true }) }}
        />
      )}
    />
  )
}
