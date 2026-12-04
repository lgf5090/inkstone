import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import {
  AlignJustify,
  Bookmark,
  Bot,
  CircleHelp,
  Clock,
  List,
  PanelLeft,
  PanelLeftClose,
  Paperclip,
  RefreshCw,
  Search,
  Send,
  Settings,
  X,
} from 'lucide-react'
import type { EmailAccount, EmailBatchAction, EmailScheduledSend, EmailSummary, EmailTag } from '@shared/email/model'
import { normalizeEmailInbox } from '@shared/email/model'
import { EMAIL_MAX_PAGE_SIZE } from '@shared/email/model'
import type { EmailContact, EmailGroupWithMembers } from '@shared/email/contacts'
import { MAX_EMAIL_CONTEXT_SNIPPET, type EmailAssistantContext } from '@shared/email/assistant-context'
import { emailSearchParams, parseEmailSearchQuery } from '@shared/email/search'
import { Avatar, Button, IconButton } from '../../components/primitives'
import { Field, Input } from '../../components/form'
import { DatePicker } from '../../components/date-picker'
import { Drawer, Menu, Modal, Tooltip, confirm, prompt, type MenuItem } from '../../components/overlay'
import { api } from '../../lib/api'
import { t } from '../../lib/i18n'
import { navigateToAddress, navigateToPath, usePathname } from '../../lib/app-history'
import { useBreakpoint } from '../../lib/hooks'
import { fullTime } from '../../lib/time'
import { DEFAULT_LAYOUT, PANEL_WIDTHS, toastWithUndo, useUi } from '../../store/ui'
import { Resizer } from '../shell/Resizer'
import { useAssistant } from '../chat/assistant-store'
import { AssistantDock } from '../chat/AssistantDock'
import { useAssistantToolRefresh } from '../chat/tool-refresh'
import type { EmailAddress, EmailComposeMode } from './email-address'
import { emailFolderPath, emailSearchPath, emailSettingsPath } from './email-address'
import { attachEmailTagToMessage, emailTagSearchQuery, reportEmailFailure } from './email-org'
import { emailErrorText } from './errors'
import { useEmailShortcuts } from './email-shortcuts'
import { messageSubject } from './format'
import { useEmailStore } from './store'
import { FolderSidebar, FolderSidebarRail } from './FolderSidebar'
import { AccountManagerDialog } from './AccountManagerDialog'
import { AccountSettingsPage } from './AccountSettingsPage'
import { ContactsPage } from './ContactsPage'
import { RulesPage } from './RulesPage'
import { StatsPage } from './StatsPage'
import { TemplatesPage } from './TemplatesPage'
import { ContactEditor } from './ContactEditor'
import { GroupEditor } from './GroupEditor'
import { EmailAccountSwitcher } from './EmailAccountSwitcher'
import { EmailContactsTab, EmailFavoritesTab, EmailGroupsTab } from './EmailContactSidebar'
import { EmailAccountCard } from './AccountCard'
import { MessageBatchBar } from './MessageBatchBar'
import { MessageList } from './MessageList'
import { MessagePane } from './MessagePane'
import { TrashPanel } from './TrashPanel'

type MailboxAddress = Extract<EmailAddress, { kind: 'mailbox' | 'search' }>

export type EmailWorkspacePanel = 'accounts' | 'settings' | 'rules' | 'templates' | 'stats' | 'contacts'

interface ContactEditorState {
  open: boolean
  value: EmailContact | null
}

interface GroupEditorState {
  open: boolean
  value: EmailGroupWithMembers | null
}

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

const NAV_RAIL_WIDTH = 48

/** The reading-and-managing pages open in one panel shape: same width, same capped height. */
const SETTINGS_PANEL_WIDTH = 1120
const SETTINGS_PANEL_CLASS = 'h-[min(88dvh,900px)]'

/** How long the archive/trash/move toast keeps the inverse action available. */
const UNDO_TOAST_MS = 6000

/** The ceiling a cross-page selection may reach, so one "select all" cannot fan out unbounded. */
const CROSS_PAGE_SELECT_MAX = 500
const SCHEDULE_HISTORY_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

function localDateTimeValue(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function searchMessageAddress(accountId: string, query: string, messageId: string, contactId?: string | null): { path: string; search: string } {
  return {
    path: `/email/accounts/${encodeURIComponent(accountId)}/search`,
    search: `q=${encodeURIComponent(query)}&message=${encodeURIComponent(messageId)}${contactId ? `&contact=${encodeURIComponent(contactId)}` : ''}`,
  }
}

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
  const batchEmails = useEmailStore((state) => state.batchEmails)
  const setRead = useEmailStore((state) => state.setRead)
  const toggleStar = useEmailStore((state) => state.toggleStar)
  const deleteMessage = useEmailStore((state) => state.deleteMessage)
  const snoozeMessage = useEmailStore((state) => state.snoozeMessage)
  const retrySend = useEmailStore((state) => state.retrySend)
  const scheduledActive = useEmailStore((state) => state.scheduledActive)
  const scheduledHistory = useEmailStore((state) => state.scheduledHistory)
  const scheduledActiveStatus = useEmailStore((state) => state.scheduledActiveStatus)
  const scheduledHistoryStatus = useEmailStore((state) => state.scheduledHistoryStatus)
  const scheduledActiveError = useEmailStore((state) => state.scheduledActiveError)
  const scheduledHistoryError = useEmailStore((state) => state.scheduledHistoryError)
  const scheduledHistoryCursor = useEmailStore((state) => state.scheduledHistoryCursor)
  const loadScheduledSends = useEmailStore((state) => state.loadScheduledSends)
  const cancelScheduledSend = useEmailStore((state) => state.cancelScheduledSend)
  const rescheduleScheduledSend = useEmailStore((state) => state.rescheduleScheduledSend)
  const cleanupScheduledSends = useEmailStore((state) => state.cleanupScheduledSends)
  const startPolling = useEmailStore((state) => state.startPolling)
  const stopPolling = useEmailStore((state) => state.stopPolling)

  const searchMode = address.kind === 'search'
  const folderId = address.kind === 'mailbox' ? address.folderId : null
  const query = address.kind === 'search' ? address.query : ''
  const parsedQuery = searchMode ? parseEmailSearchQuery(query) : null
  const inboxSettings = useMemo(() => normalizeEmailInbox(account.settings), [account.settings])
  const activeTagName = parsedQuery?.tag ?? null
  const activeSystemSearch = parsedQuery?.important === true
    ? 'important' as const
    : parsedQuery?.followUp === true
      ? 'followup' as const
      : parsedQuery?.snoozed === true
        ? 'snoozed' as const
        : null
  const messageId = address.messageId
  const [searchDraft, setSearchDraft] = useState(query)
  const [searchHelpOpen, setSearchHelpOpen] = useState(false)
  const [folderDrawer, setFolderDrawer] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [scheduledOpen, setScheduledOpen] = useState(false)
  const [reschedulingJob, setReschedulingJob] = useState<EmailScheduledSend | null>(null)
  const [rescheduleDate, setRescheduleDate] = useState('')
  const [historyCursors, setHistoryCursors] = useState<Array<string | null>>([null])
  const [historyPageIndex, setHistoryPageIndex] = useState(0)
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
  const searchHelpRef = useRef<HTMLSpanElement>(null)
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
    setSearchDraft(query)
  }, [query])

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
    setReschedulingJob(null)
    setHistoryCursors([null])
    setHistoryPageIndex(0)
  }, [account.id])

  useEffect(() => {
    if (!scheduledOpen) return
    setHistoryCursors([null])
    setHistoryPageIndex(0)
    void loadScheduledSends(account.id)
    void loadScheduledSends(account.id, { history: true })
  }, [account.id, scheduledOpen, loadScheduledSends])

  useEffect(() => {
    setAccountsOpen(panel === 'accounts')
    setContactsOpen(panel === 'contacts')
    if (panel !== 'accounts') setAccountsCreating(false)
  }, [panel, pathname])

  useEffect(() => {
    setFocusFilter('all')
    if (searchMode) void searchEmails(account.id, query)
    else void loadList(account.id, folderId ?? 'inbox')
  }, [account.id, folderId, query, searchMode, loadList, searchEmails, setFocusFilter])

  useEffect(() => {
    if (!messageId) {
      clearOpenMessage()
      return
    }
    void openMessage(account.id, messageId)
  }, [account.id, messageId, openMessage, clearOpenMessage])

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

  const goList = (): void => {
    if (searchMode) {
      navigateToAddress(
        `/email/accounts/${encodeURIComponent(account.id)}/search`,
        `q=${encodeURIComponent(query)}`,
      )
      return
    }
    navigateToPath(emailFolderPath(account.id, folderId ?? 'inbox'))
  }

  const activeContactId = address.kind === 'search' ? address.contactId ?? null : null
  const activeContact = activeContactId ? contacts.find((contact) => contact.id === activeContactId) ?? null : null

  const openSummary = (summary: EmailSummary): void => {
    if (searchMode) {
      const target = searchMessageAddress(account.id, query, summary.id, activeContactId)
      navigateToAddress(target.path, target.search)
      return
    }
    navigateToAddress(
      emailFolderPath(account.id, folderId ?? summary.folderId ?? 'inbox'),
      `message=${encodeURIComponent(summary.id)}`,
    )
  }

  const submitSearch = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const trimmed = searchDraft.trim()
    if (!trimmed) return
    navigateToAddress(
      `/email/accounts/${encodeURIComponent(account.id)}/search`,
      `q=${encodeURIComponent(trimmed)}`,
    )
  }

  const clearSearch = (): void => {
    setSearchDraft('')
    if (searchMode) {
      navigateToPath(emailFolderPath(account.id, 'inbox'))
    }
  }

  /** Drops an operator into the search field and puts the caret where the value goes. */
  const insertSearchOperator = (snippet: string, caret = snippet.length): void => {
    const separator = searchDraft && !searchDraft.endsWith(' ') ? ' ' : ''
    const next = `${searchDraft}${separator}${snippet}`
    setSearchDraft(next)
    const position = next.length - snippet.length + caret
    requestAnimationFrame(() => {
      const input = searchInputRef.current
      if (!input) return
      input.focus()
      input.setSelectionRange(position, position)
    })
  }

  const searchHelpItems: MenuItem[] = [
    { id: 'from', label: t('email.search.op_from'), combo: 'from:', onSelect: () => insertSearchOperator('from:') },
    { id: 'to', label: t('email.search.op_to'), combo: 'to:', onSelect: () => insertSearchOperator('to:') },
    { id: 'cc', label: t('email.search.op_cc'), combo: 'cc:', onSelect: () => insertSearchOperator('cc:') },
    { id: 'subject', label: t('email.search.op_subject'), combo: 'subject:', onSelect: () => insertSearchOperator('subject:') },
    { id: 'phrase', label: t('email.search.op_phrase'), combo: '""', onSelect: () => insertSearchOperator('""', 1) },
    { id: 'exclude', label: t('email.search.op_exclude'), combo: '-', onSelect: () => insertSearchOperator('-') },
    {
      id: 'unread',
      label: t('email.search.op_unread'),
      combo: 'is:unread',
      separatorBefore: true,
      onSelect: () => insertSearchOperator('is:unread'),
    },
    {
      id: 'attachment',
      label: t('email.search.op_attachment'),
      combo: 'has:attachment',
      onSelect: () => insertSearchOperator('has:attachment'),
    },
  ]

  const compose = (mode: EmailComposeMode): void => {
    const base = emailFolderPath(account.id, selectedMessage?.folderId ?? folderId ?? 'inbox')
    const params = new URLSearchParams({ compose: mode })
    if (messageId) params.set('message', messageId)
    navigateToAddress(base, params.toString())
  }

  const editDraft = (draftId: string): void => {
    navigateToAddress(emailFolderPath(account.id, 'draft'), `compose=new&draft=${encodeURIComponent(draftId)}`)
  }

  const cancelCompose = (): void => {
    if (messageId) {
      navigateToAddress(
        emailFolderPath(account.id, selectedMessage?.folderId ?? folderId ?? 'inbox'),
        `message=${encodeURIComponent(messageId)}`,
      )
    } else {
      goList()
    }
  }

  const removeSummary = async (summary: EmailSummary): Promise<void> => {
    const permanent = (folderId ?? summary.folderId) === 'trash'
    const ok = await confirm({
      title: t(permanent ? 'email.detail.delete_forever_title' : 'email.detail.delete_title', { subject: messageSubject(summary) }),
      description: t(permanent ? 'email.detail.delete_forever_hint' : 'email.detail.delete_hint'),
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

  const cancelScheduledJob = async (job: EmailScheduledSend): Promise<void> => {
    const cancelled = await cancelScheduledSend(account.id, job.id)
    useUi.getState().toast({
      title: t(cancelled ? 'email.compose.send_cancelled' : 'email.compose.send_cancel_failed'),
      tone: cancelled ? 'success' : 'danger',
    })
  }

  const beginReschedule = (job: EmailScheduledSend): void => {
    setRescheduleDate(localDateTimeValue(new Date(job.sendAt)))
    setScheduledOpen(false)
    setReschedulingJob(job)
  }

  const saveReschedule = async (): Promise<void> => {
    if (!reschedulingJob || !rescheduleDate) return
    const at = new Date(rescheduleDate)
    if (!Number.isFinite(at.getTime()) || at.getTime() <= Date.now()) return
    const updated = await rescheduleScheduledSend(account.id, reschedulingJob.id, at.toISOString())
    if (!updated) {
      useUi.getState().toast({
        title: useEmailStore.getState().scheduledActiveError ?? t('email.compose.schedule_failed'),
        tone: 'danger',
      })
      return
    }
    setReschedulingJob(null)
    setScheduledOpen(true)
    useUi.getState().toast({ title: t('email.compose.schedule_sent', { time: fullTime(Date.parse(updated.sendAt)) }), tone: 'success' })
  }

  const nextScheduleHistoryPage = (): void => {
    if (!scheduledHistoryCursor) return
    setHistoryCursors((current) => [...current.slice(0, historyPageIndex + 1), scheduledHistoryCursor])
    setHistoryPageIndex((current) => current + 1)
    void loadScheduledSends(account.id, { history: true, cursor: scheduledHistoryCursor })
  }

  const previousScheduleHistoryPage = (): void => {
    if (historyPageIndex === 0) return
    const previous = historyPageIndex - 1
    const cursor = historyCursors[previous]
    setHistoryPageIndex(previous)
    void loadScheduledSends(account.id, { history: true, ...(cursor ? { cursor } : {}), append: false })
  }

  const cleanupScheduleHistory = async (): Promise<void> => {
    const confirmed = await confirm({ title: t('common.delete'), confirmLabel: t('common.delete'), tone: 'danger' })
    if (!confirmed) return
    const deleted = await cleanupScheduledSends(account.id, Date.now() - SCHEDULE_HISTORY_RETENTION_MS)
    if (deleted === null) {
      useUi.getState().toast({ title: useEmailStore.getState().scheduledHistoryError ?? t('common.delete_failed'), tone: 'danger' })
      return
    }
    setHistoryCursors([null])
    setHistoryPageIndex(0)
  }

  const removeFolder = async (id: string): Promise<void> => {
    await deleteFolder(account.id, id)
    if (folderId === id) navigateToPath(emailFolderPath(account.id, 'inbox'))
  }

  const selectFolder = (id: string): void => {
    setFolderDrawer(false)
    if (id === 'trash') {
      setTrashOpen(true)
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
    const target = emailSearchPath(account.id, searchQuery)
    const cut = target.indexOf('?')
    navigateToAddress(cut < 0 ? target : target.slice(0, cut), cut < 0 ? '' : target.slice(cut + 1))
  }

  const selectTag = (name: string): void => {
    openSearch(emailTagSearchQuery(name))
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

  /** Where each message sits right now, so an undo can put it back rather than guess a folder. */
  const foldersById = (ids: readonly string[]): Map<string, string[]> => {
    const sources = new Map<string, string[]>()
    for (const id of ids) {
      const row = messages.find((entry) => entry.id === id)
        ?? thread.find((entry) => entry.id === id)
        ?? (selectedMessage?.id === id ? selectedMessage : null)
      const source = row?.folderId ?? folderId ?? 'inbox'
      const group = sources.get(source) ?? []
      group.push(id)
      sources.set(source, group)
    }
    return sources
  }

  const undoMove = async (
    action: 'archive' | 'trash' | 'move',
    sources: Map<string, string[]>,
  ): Promise<void> => {
    let failed = false
    if (action === 'trash') {
      // The server recorded the folder each message left, so restore is its decision, not ours.
      failed = !(await batchEmails(account.id, 'restore', undefined, [...sources.values()].flat()))
    } else {
      for (const [sourceFolder, group] of sources) {
        const restored = await batchEmails(account.id, 'move', sourceFolder, group)
        if (!restored) failed = true
      }
    }
    useUi.getState().toast({
      title: t(failed ? 'email.undo.failed' : 'email.undo.restored'),
      tone: failed ? 'danger' : 'success',
    })
  }

  /**
   * Moves messages and offers to take the move back. Undo is another batch call with the inverse
   * action, so "restored" means exactly what the server says it means.
   */
  const moveWithUndo = async (
    action: 'archive' | 'trash' | 'move',
    ids: readonly string[],
    targetFolderId?: string,
  ): Promise<boolean> => {
    const unique = [...new Set(ids)]
    if (unique.length === 0) return false
    const sources = foldersById(unique)
    const moved = await batchEmails(account.id, action, action === 'move' ? targetFolderId : undefined, unique)
    if (!moved) return false
    const count = unique.length
    const key = action === 'archive'
      ? count === 1 ? 'email.undo.archived_one' : 'email.undo.archived_other'
      : action === 'trash'
        ? count === 1 ? 'email.undo.trashed_one' : 'email.undo.trashed_other'
        : count === 1 ? 'email.undo.moved_one' : 'email.undo.moved_other'
    toastWithUndo(t(key, { count }), () => { void undoMove(action, sources) }, { duration: UNDO_TOAST_MS })
    return true
  }

  const moveTo = (summary: EmailSummary, folderIdTo: string): void => {
    void moveWithUndo('move', [summary.id], folderIdTo)
  }

  const archive = (summary: EmailSummary): void => {
    void moveWithUndo('archive', [summary.id])
  }

  const selectMessage = (summary: EmailSummary, modifiers: { shiftKey: boolean }): void => {
    if (modifiers.shiftKey) selectRange(summary.id)
    else toggleSelected(summary.id)
  }

  const selectPageMessages = (selected: boolean): void => {
    selectAll(messages.map((message) => message.id), selected)
  }

  const runBatch = (action: EmailBatchAction, folderIdTo?: string): Promise<boolean> => {
    if (action === 'archive' || action === 'trash' || action === 'move') {
      return moveWithUndo(action, [...selectedIds], folderIdTo)
    }
    return batchEmails(account.id, action, folderIdTo)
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
    try {
      for (const id of ids) await api.email.attachTag(account.id, id, { tagId })
      await loadTags(account.id, { silent: true })
      await refresh()
      clearSelection()
      return true
    } catch (error) {
      reportEmailFailure(error)
      return false
    }
  }

  const batchSnooze = async (until: string): Promise<boolean> => {
    const ids = [...selectedIds]
    if (ids.length === 0) return false
    let failed = false
    for (const id of ids) {
      if (!(await snoozeMessage(account.id, id, until))) failed = true
    }
    if (failed) return false
    clearSelection()
    useUi.getState().toast({ title: t('email.snooze.done'), tone: 'success' })
    return true
  }

  const batchImportant = async (important: boolean): Promise<boolean> => {
    const ids = [...selectedIds]
    if (ids.length === 0) return false
    try {
      for (const id of ids) await api.email.updateEmail(account.id, id, { important })
      await refresh()
      clearSelection()
      return true
    } catch (error) {
      reportEmailFailure(error)
      return false
    }
  }

  /**
   * Adds every message the current view matches to the selection. The list only holds one page, so
   * this reads pages until the count is reached, bounded by a ceiling the batch route can serve.
   */
  const selectAllMatching = async (): Promise<void> => {
    const collected: string[] = []
    try {
      for (let current = 1; collected.length < CROSS_PAGE_SELECT_MAX; current += 1) {
        const result = searchMode
          ? await api.email.search(account.id, {
              ...emailSearchParams(parseEmailSearchQuery(query)),
              page: current,
              limit: EMAIL_MAX_PAGE_SIZE,
            })
          : await api.email.listEmails(account.id, {
              folder: folderId ?? 'inbox',
              page: current,
              limit: EMAIL_MAX_PAGE_SIZE,
              threaded: 'false',
            })
        collected.push(...result.emails.map((entry) => entry.id))
        if (result.emails.length < EMAIL_MAX_PAGE_SIZE || collected.length >= result.totalCount) break
      }
    } catch (error) {
      reportEmailFailure(error)
      return
    }
    const ids = [...new Set(collected)].slice(0, CROSS_PAGE_SELECT_MAX)
    selectAll(ids, true)
    if (collected.length > CROSS_PAGE_SELECT_MAX) {
      useUi.getState().toast({
        title: t('email.list.select_all_capped', { count: CROSS_PAGE_SELECT_MAX }),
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
    const results = await Promise.allSettled(ids.map((id) => api.email.attachTag(account.id, id, { tagId: tag.id })))
    await loadTags(account.id, { silent: true })
    await refresh()
    clearSelection()
    const failure = results.find((result): result is PromiseRejectedResult => result.status === 'rejected')
    if (failure) {
      useUi.getState().toast({
        title: t('email.toast.failed'),
        description: emailErrorText(failure.reason),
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
        description: t('email.batch.delete_hint'),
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
    <>
      {desktop && (
        <Tooltip label={t(emailListCollapsed ? 'email.list.show' : 'email.list.hide')} side="bottom">
          <IconButton
            label={t(emailListCollapsed ? 'email.list.show' : 'email.list.hide')}
            size="sm"
            className="size-11 md:size-7"
            onClick={toggleEmailList}
          >
            {emailListCollapsed ? <PanelLeft size={15} /> : <PanelLeftClose size={15} />}
          </IconButton>
        </Tooltip>
      )}
      <Tooltip label={t('attachments.manage')} side="bottom">
        <IconButton label={t('attachments.manage')} size="sm" className="size-11 md:size-7" onClick={() => useUi.getState().setAttachmentHub('email')}>
          <Paperclip size={15} />
        </IconButton>
      </Tooltip>
      <Tooltip label={t('email.header.ai')} side="bottom">
        <IconButton
          label={t('email.header.ai')}
          size="sm"
          className="size-11 md:size-7"
          active={assistantDockOpen}
          onClick={() => useUi.getState().setAssistantDock(!assistantDockOpen)}
        >
          <Bot size={15} />
        </IconButton>
      </Tooltip>
      <Tooltip label={t('email.compose.schedule_send')} side="bottom">
        <IconButton label={t('email.compose.schedule_send')} size="sm" className="size-11 md:size-7" onClick={() => setScheduledOpen(true)}>
          <Clock size={15} />
        </IconButton>
      </Tooltip>
      <Tooltip label={t('email.header.settings')} side="bottom">
        <IconButton label={t('email.header.settings')} size="sm" className="size-11 md:size-7" onClick={() => navigateToPath(emailSettingsPath(account.id))}>
          <Settings size={15} />
        </IconButton>
      </Tooltip>
    </>
  )

  const searchField = (
    <form role="search" onSubmit={submitSearch} className="flex min-w-0 flex-1 items-center">
      <div className="min-w-0 flex-1">
        <Input
          ref={searchInputRef}
          value={searchDraft}
          onChange={(event) => setSearchDraft(event.target.value)}
          placeholder={t('email.search.placeholder')}
          aria-label={t('email.search.placeholder')}
          leading={<Search size={12} />}
          trailing={searchDraft
            ? (
                <IconButton label={t('email.search.clear')} size="xs" onClick={clearSearch}>
                  <X size={12} />
                </IconButton>
              )
            : (
                <span ref={searchHelpRef} className="inline-flex">
                  <IconButton
                    label={t('email.search.help')}
                    size="xs"
                    onClick={() => setSearchHelpOpen((open) => !open)}
                  >
                    <CircleHelp size={12} />
                  </IconButton>
                </span>
              )}
          className="h-9 w-full"
        />
      </div>
      {query.trim() && (
        <span className="ml-1.5 hidden shrink-0 text-[length:var(--text-10-5)] text-[var(--text-tertiary)] sm:inline">
          {t('email.search.scope_all')}
        </span>
      )}
    </form>
  )

  const searchHelpMenu = (
    <Menu
      anchor={searchHelpRef}
      open={searchHelpOpen}
      onClose={() => setSearchHelpOpen(false)}
      items={searchHelpItems}
      width={244}
      label={t('email.search.help')}
      headerHeight={52}
      header={(
        <p className="m-0 px-2.5 py-2 text-[length:var(--text-11)] leading-snug text-[var(--text-tertiary)]">
          {t('email.search.help_hint')}
        </p>
      )}
    />
  )

  const listToolbar = (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2">
      {!desktop && (
        <Tooltip label={t('email.header.folders')} side="bottom">
          <IconButton label={t('email.header.folders')} size="sm" className="size-9" onClick={() => setFolderDrawer(true)}>
            <PanelLeft size={16} />
          </IconButton>
        </Tooltip>
      )}
      {searchField}
      {searchHelpMenu}
      <Tooltip label={t('email.saved_search.save_action')} side="bottom">
        <IconButton
          label={t('email.saved_search.save_action')}
          size="sm"
          className="size-9"
          disabled={!searchMode}
          onClick={() => { void saveCurrentSearch() }}
        >
          <Bookmark size={15} />
        </IconButton>
      </Tooltip>
      <Tooltip label={t('email.header.refresh')} side="bottom">
        <IconButton label={t('email.header.refresh')} size="sm" className="size-9" onClick={refreshNow} disabled={listRefreshing}>
          <RefreshCw size={15} className={listRefreshing ? 'animate-[ink-spin_0.7s_linear_infinite]' : undefined} />
        </IconButton>
      </Tooltip>
      <Tooltip label={t(emailListDensity === 'compact' ? 'email.list.density_cozy' : 'email.list.density_compact')} side="bottom">
        <IconButton
          label={t(emailListDensity === 'compact' ? 'email.list.density_cozy' : 'email.list.density_compact')}
          size="sm"
          className="size-9"
          onClick={() => setLayout({ emailListDensity: emailListDensity === 'compact' ? 'cozy' : 'compact' })}
        >
          {emailListDensity === 'compact' ? <AlignJustify size={15} /> : <List size={15} />}
        </IconButton>
      </Tooltip>
      {desktop && (
        <Tooltip label={t('email.list.hide')} side="bottom">
          <IconButton label={t('email.list.hide')} size="sm" className="size-9" onClick={toggleEmailList}>
            <PanelLeftClose size={15} />
          </IconButton>
        </Tooltip>
      )}
    </div>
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

  const activeContactBanner = activeContact && (
    <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
      <Avatar src={activeContact.avatar || undefined} name={activeContact.name || activeContact.email} size={26} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
          {activeContact.name || activeContact.email}
        </span>
        <span className="block truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{activeContact.email}</span>
      </span>
      <span className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('email.contacts.related_mail')}</span>
      <Tooltip label={t('common.clear')} side="top">
        <IconButton label={t('common.clear')} size="xs" onClick={goList}>
          <X size={12} />
        </IconButton>
      </Tooltip>
    </div>
  )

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
      onManageTrash={() => setTrashOpen(true)}
      onCompose={() => compose('new')}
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
      />
    </div>
  )

  const sendScheduledNow = async (job: EmailScheduledSend): Promise<void> => {
    const updated = await rescheduleScheduledSend(account.id, job.id, new Date(Date.now() + 1000).toISOString())
    useUi.getState().toast({
      title: t(updated ? 'email.schedule.sent_now' : 'email.compose.schedule_failed'),
      tone: updated ? 'success' : 'danger',
    })
  }

  const scheduledJobRow = (job: EmailScheduledSend) => {
    const statusLabel = job.status === 'queued'
      ? t('preview.kanban_status_scheduled')
      : job.status === 'running'
        ? t('email.settings.delivery_status_sending')
        : job.status === 'sent'
          ? t('email.folder.sent')
          : job.status === 'failed'
            ? t('email.list.send_failed')
            : t('email.compose.send_cancelled')
    return (
      <li key={job.id} className="space-y-1 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
        <div className="flex items-center gap-2">
          <span
            className="min-w-0 flex-1 truncate text-[length:var(--text-13)] text-[var(--text-primary)]"
            title={job.subject || t('email.list.no_subject')}
          >
            {job.subject || t('email.list.no_subject')}
          </span>
          <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{statusLabel}</span>
          {job.status === 'queued' && (
            <>
              <IconButton label={t('email.schedule.send_now')} size="xs" onClick={() => { void sendScheduledNow(job) }}>
                <Send size={12} />
              </IconButton>
              <IconButton label={t('common.edit')} size="xs" onClick={() => beginReschedule(job)}>
                <Clock size={12} />
              </IconButton>
              <IconButton label={t('common.delete')} size="xs" onClick={() => { void cancelScheduledJob(job) }}>
                <X size={12} />
              </IconButton>
            </>
          )}
        </div>
        <div className="truncate text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
          {job.recipients || t('email.schedule.no_recipients')}
        </div>
        <div className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{fullTime(Date.parse(job.sendAt))}</div>
        {job.lastError && <div role="alert" className="text-[length:var(--text-11-5)] text-[var(--danger)]">{job.lastError}</div>}
      </li>
    )
  }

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
    />
  )

  const alerts = (
    <>
      {actionError && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--danger)]">
          <span className="min-w-0 flex-1">{actionError}</span>
          <IconButton label={t('common.close')} size="xs" onClick={clearActionError}>
            <X size={12} />
          </IconButton>
        </div>
      )}
      {foldersError && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-raised)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--warning)]">
          <span className="min-w-0 flex-1">{foldersError}</span>
          <Button size="sm" variant="ghost" onClick={() => { void loadFolders(account.id) }}>{t('common.retry')}</Button>
        </div>
      )}
    </>
  )

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-base)]">
      {alerts}
      <div className="flex min-h-0 flex-1">
        {desktop ? (
          <>
            <div
              style={{ width: navCollapsed ? NAV_RAIL_WIDTH : navWidth }}
              className="shrink-0 overflow-hidden border-r border-[var(--border-subtle)] transition-[width] duration-[var(--dur-slow)] ease-[var(--ease-out)]"
            >
              {navCollapsed
                ? (
                    <FolderSidebarRail
                      folders={folders}
                      activeFolderId={folderId}
                      onSelect={selectFolder}
                      onExpand={toggleNav}
                      accountSwitcher={(
                        <EmailAccountSwitcher
                          accounts={accounts}
                          activeAccountId={account.id}
                          onManageAccounts={openAccounts}
                          compact
                        />
                      )}
                      footer={<EmailAccountCard accounts={accounts} activeAccountId={account.id} compact onManageAccounts={() => openAccounts()} />}
                    />
                  )
                : folderSidebar()}
            </div>
            {!navCollapsed && (
              <Resizer
                label={t('shell.resize_navigation_panel')}
                value={navWidth}
                min={PANEL_WIDTHS.emailNav.min}
                max={PANEL_WIDTHS.emailNav.max}
                onChange={(emailNavWidth) => setLayout({ emailNavWidth })}
                onReset={() => setLayout({ emailNavWidth: DEFAULT_LAYOUT.emailNavWidth })}
              />
            )}
            {!emailListCollapsed && (
              <>
                <div style={{ width: emailListWidth }} className="flex shrink-0 flex-col border-r border-[var(--border-subtle)]">
                  {listPane}
                </div>
                <Resizer
                  label={t('shell.resize_email_list')}
                  value={emailListWidth}
                  min={PANEL_WIDTHS.emailList.min}
                  max={PANEL_WIDTHS.emailList.max}
                  onChange={(width) => setLayout({ emailListWidth: width })}
                  onReset={() => setLayout({ emailListWidth: DEFAULT_LAYOUT.emailListWidth })}
                />
              </>
            )}
            <div className="flex min-w-0 flex-1 flex-col overflow-hidden">{pane}</div>
          </>
        ) : (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
            {messageId || (address.kind === 'mailbox' && address.compose) ? pane : listPane}
          </div>
        )}
        {assistantDockOpen && <AssistantDock surface="email" email={emailContext} />}
      </div>
      {!desktop && (
        <Drawer
          open={folderDrawer}
          onClose={() => setFolderDrawer(false)}
          side="left"
          width={280}
          title={t('email.sidebar.tabs_aria')}
          leftOffset={railWidth}
        >
          {folderSidebar()}
        </Drawer>
      )}
      <Modal
        open={scheduledOpen}
        onClose={() => setScheduledOpen(false)}
        width={680}
        title={t('email.compose.schedule_send')}
        footer={(
          <div className="flex w-full items-center justify-between gap-2">
            <Button size="sm" variant="ghost" onClick={() => { void cleanupScheduleHistory() }} disabled={scheduledHistoryStatus === 'loading'}>
              {t('common.delete')}
            </Button>
            <Button size="sm" onClick={() => setScheduledOpen(false)}>{t('common.close')}</Button>
          </div>
        )}
      >
        <div className="space-y-4">
          <section className="space-y-2" aria-label={t('email.compose.schedule_send')}>
            {scheduledActiveStatus === 'loading' && <p className="text-sm text-[var(--text-tertiary)]">{t('common.loading')}</p>}
            {scheduledActiveError && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-sm)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[length:var(--text-12)] text-[var(--danger)]">
                <span>{scheduledActiveError}</span>
                <Button size="sm" variant="ghost" onClick={() => { void loadScheduledSends(account.id) }}>{t('common.retry')}</Button>
              </div>
            )}
            {scheduledActiveStatus === 'ready' && scheduledActive.length === 0 && (
              <p className="text-sm text-[var(--text-tertiary)]">{t('email.list.empty.search')}</p>
            )}
            {scheduledActive.length > 0 && <ul className="space-y-2">{scheduledActive.map(scheduledJobRow)}</ul>}
          </section>
          <div className="space-y-2">
            {scheduledHistoryStatus === 'loading' && <p className="text-sm text-[var(--text-tertiary)]">{t('common.loading')}</p>}
            {scheduledHistoryError && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-sm)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[length:var(--text-12)] text-[var(--danger)]">
                <span>{scheduledHistoryError}</span>
                <Button size="sm" variant="ghost" onClick={() => { void loadScheduledSends(account.id, { history: true }) }}>{t('common.retry')}</Button>
              </div>
            )}
            {scheduledHistoryStatus === 'ready' && scheduledHistory.length === 0 && (
              <p className="text-sm text-[var(--text-tertiary)]">{t('email.list.empty.search')}</p>
            )}
            {scheduledHistory.length > 0 && <ul className="space-y-2">{scheduledHistory.map(scheduledJobRow)}</ul>}
            {scheduledHistoryCursor && (
              <nav className="flex items-center justify-between" aria-label={t('email.list.pagination')}>
                <Button size="sm" variant="ghost" disabled={historyPageIndex === 0 || scheduledHistoryStatus === 'loading'} onClick={previousScheduleHistoryPage}>
                  {t('email.list.page_prev')}
                </Button>
                <Button size="sm" variant="ghost" disabled={scheduledHistoryStatus === 'loading'} onClick={nextScheduleHistoryPage}>
                  {t('email.list.page_next')}
                </Button>
              </nav>
            )}
          </div>
        </div>
      </Modal>
      <Modal
        open={Boolean(reschedulingJob)}
        onClose={() => { setReschedulingJob(null); setScheduledOpen(true) }}
        width={420}
        title={t('email.compose.schedule_send')}
        footer={(
          <div className="flex w-full items-center justify-end gap-2">
            <Button size="sm" variant="ghost" onClick={() => { setReschedulingJob(null); setScheduledOpen(true) }}>
              {t('common.cancel')}
            </Button>
            <Button size="sm" onClick={() => { void saveReschedule() }} disabled={!rescheduleDate || !Number.isFinite(new Date(rescheduleDate).getTime()) || new Date(rescheduleDate).getTime() <= Date.now()}>
              {t('common.save')}
            </Button>
          </div>
        )}
      >
        <Field label={t('preview.kanban_select_date')} required>
          <DatePicker label={t('preview.kanban_select_date')} value={rescheduleDate} onChange={setRescheduleDate} withTime />
        </Field>
      </Modal>
      <TrashPanel open={trashOpen} accountId={account.id} onClose={() => setTrashOpen(false)} />
      <AccountManagerDialog
        open={accountsOpen}
        onClose={closeAccountManager}
        activeAccountId={account.id}
        onOpenSettings={(id) => navigateToPath(emailSettingsPath(id))}
        startCreating={accountsCreating}
      />
      <Modal
        open={panel === 'settings'}
        onClose={() => {
          void (async () => {
            if (!settingsCloseGuard.current || await settingsCloseGuard.current()) goList()
          })()
        }}
        ariaLabel={t('email.settings.title')}
        width={SETTINGS_PANEL_WIDTH}
        className={SETTINGS_PANEL_CLASS}
        bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden p-0 md:p-0"
      >
        <div className="h-full min-h-0"><AccountSettingsPage accountId={account.id} onBack={goList} closeGuardRef={settingsCloseGuard} /></div>
      </Modal>
      <Modal
        open={panel === 'rules'}
        onClose={goList}
        ariaLabel={t('email.rules.title')}
        width={SETTINGS_PANEL_WIDTH}
        className={SETTINGS_PANEL_CLASS}
        bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden p-0 md:p-0"
      >
        <div className="h-full min-h-0"><RulesPage accountId={account.id} onBack={goList} /></div>
      </Modal>
      <Modal
        open={panel === 'templates'}
        onClose={goList}
        ariaLabel={t('email.templates.title')}
        width={SETTINGS_PANEL_WIDTH}
        className={SETTINGS_PANEL_CLASS}
        bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden p-0 md:p-0"
      >
        <div className="h-full min-h-0"><TemplatesPage accountId={account.id} onBack={goList} /></div>
      </Modal>
      <Modal
        open={panel === 'stats'}
        onClose={goList}
        ariaLabel={t('email.stats.title')}
        width={SETTINGS_PANEL_WIDTH}
        className={SETTINGS_PANEL_CLASS}
        bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden p-0 md:p-0"
      >
        <div className="h-full min-h-0"><StatsPage accountId={account.id} onBack={goList} /></div>
      </Modal>
      <Drawer
        open={contactsOpen || panel === 'contacts'}
        onClose={closeContactsDrawer}
        side="right"
        width={460}
        ariaLabel={t('email.contacts.title')}
      >
        <ContactsPage onBack={closeContactsDrawer} onChanged={() => { void loadContacts({ silent: true }) }} />
      </Drawer>
      <ContactEditor
        open={contactEditor.open}
        contact={contactEditor.value}
        onClose={() => setContactEditor({ open: false, value: null })}
        onSaved={() => { void loadContacts({ silent: true }) }}
      />
      <GroupEditor
        open={groupEditor.open}
        group={groupEditor.value}
        onClose={() => setGroupEditor({ open: false, value: null })}
        onSaved={() => { void loadContacts({ silent: true }) }}
      />
    </div>
  )
}
