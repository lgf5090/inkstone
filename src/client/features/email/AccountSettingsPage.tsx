import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import {
  Bot,
  CalendarOff,
  Download,
  Inbox,
  Mail,
  Pencil,
  PenLine,
  Plug,
  Plus,
  Save,
  Search,
  Server,
  Trash2,
  Upload,
  UserRound,
  X,
} from 'lucide-react'
import type { EmailAccountSettings, EmailInboxSettings, EmailSignature } from '@shared/email/model'
import {
  isValidReplyTo,
} from '@shared/email/deployment'
import {
  EMAIL_INBOX_DEFAULTS,
  EMAIL_SIGNATURES_MAX,
  EMAIL_SIGNATURE_NAME_MAX_CHARS,
  EMAIL_SIGNATURE_TEXT_MAX_CHARS,
  EMAIL_TRASH_RETENTION_MAX_DAYS,
  EMAIL_TRASH_RETENTION_MIN_DAYS,
  EMAIL_UNDO_SECONDS_MAX,
  EMAIL_VACATION_BODY_MAX_CHARS,
  EMAIL_VACATION_SUBJECT_MAX_CHARS,
  normalizeEmailInbox,
  normalizeEmailRemoteImages,
  normalizeEmailSignatures,
  normalizeEmailVacation,
} from '@shared/email/model'
import { Button, IconButton } from '../../components/primitives'
import { Empty, LoadingBlock } from '../../components/feedback'
import { Field, Input, Segmented, SettingRow, Switch, Textarea, useRovingRadio } from '../../components/form'
import { SelectMenu } from '../../components/select-menu'
import { confirm } from '../../components/overlay'
import { t } from '../../lib/i18n'
import type { MessageKey } from '@shared/locales/en-US'
import { compileQuery, queryKeeps } from '../../lib/query-match'
import { usePinyinVersion } from '../../lib/pinyin'
import { cn } from '../../lib/cn'
import { navigateToPath } from '../../lib/app-history'
import { api, ApiError } from '../../lib/api'
import { useUi } from '../../store/ui'
import { emailErrorText } from './errors'
import { emailFolderPath } from './email-address'
import { DeploymentSettingsPanel } from './DeploymentSettings'
import { useEmailStore } from './store'

type EmailSettingsSection =
  | 'account'
  | 'inbox'
  | 'signatures'
  | 'assistant'
  | 'autoDraft'
  | 'focused'
  | 'vacation'
  | 'delivery'
  | 'mcp'
  | 'export'
  | 'danger'

const EMAIL_SETTINGS_SECTIONS: { id: EmailSettingsSection, labelKey: MessageKey, icon: React.ReactNode }[] = [
  { id: 'account', labelKey: 'email.settings.account', icon: <UserRound size={14} /> },
  { id: 'inbox', labelKey: 'email.settings.inbox', icon: <Mail size={14} /> },
  { id: 'signatures', labelKey: 'email.settings.signatures', icon: <PenLine size={14} /> },
  { id: 'assistant', labelKey: 'email.settings.agent', icon: <Bot size={14} /> },
  { id: 'autoDraft', labelKey: 'email.settings.auto_draft', icon: <Pencil size={14} /> },
  { id: 'focused', labelKey: 'email.settings.focused_inbox', icon: <Inbox size={14} /> },
  { id: 'vacation', labelKey: 'email.settings.vacation', icon: <CalendarOff size={14} /> },
  { id: 'delivery', labelKey: 'email.settings.delivery', icon: <Server size={14} /> },
  { id: 'mcp', labelKey: 'email.settings.mcp', icon: <Plug size={14} /> },
  { id: 'export', labelKey: 'email.settings.export_title', icon: <Download size={14} /> },
  { id: 'danger', labelKey: 'email.settings.danger', icon: <Trash2 size={14} /> },
]

const EMAIL_SETTINGS_SEARCH: { section: EmailSettingsSection, titleKey: MessageKey }[] = [
  { section: 'account', titleKey: 'email.settings.display_name' },
  { section: 'account', titleKey: 'email.settings.reply_to' },
  { section: 'account', titleKey: 'email.settings.remote_images' },
  { section: 'inbox', titleKey: 'email.settings.thread_view' },
  { section: 'inbox', titleKey: 'email.settings.read_on_open' },
  { section: 'inbox', titleKey: 'email.settings.undo_seconds' },
  { section: 'inbox', titleKey: 'email.settings.trash_retention' },
  { section: 'inbox', titleKey: 'email.settings.shortcuts' },
  { section: 'signatures', titleKey: 'email.settings.signatures' },
  { section: 'assistant', titleKey: 'email.settings.agent' },
  { section: 'autoDraft', titleKey: 'email.settings.auto_draft' },
  { section: 'focused', titleKey: 'email.settings.focused_inbox' },
  { section: 'vacation', titleKey: 'email.settings.vacation' },
  { section: 'vacation', titleKey: 'email.settings.vacation_start' },
  { section: 'vacation', titleKey: 'email.settings.vacation_subject' },
  { section: 'delivery', titleKey: 'email.settings.delivery_domains' },
  { section: 'delivery', titleKey: 'email.settings.delivery_provider' },
  { section: 'delivery', titleKey: 'email.settings.delivery_resend_from' },
  { section: 'delivery', titleKey: 'email.settings.delivery_resend_key' },
  { section: 'mcp', titleKey: 'email.settings.mcp' },
  { section: 'export', titleKey: 'email.settings.export_title' },
  { section: 'danger', titleKey: 'email.settings.delete_account' },
]

function mcpEndpoint(): string {
  if (typeof window === 'undefined') return '/mcp'
  return new URL('/mcp', window.location.origin).toString()
}

const VACATION_INPUT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/

function vacationInputValue(value: number | null): string {
  if (value === null || !Number.isFinite(value)) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (part: number): string => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function vacationInputTimestamp(value: string): number | null {
  const text = value.trim()
  if (!VACATION_INPUT_RE.test(text)) return null
  const time = Date.parse(text)
  return Number.isFinite(time) ? time : null
}

function serializeSettingsDraft(value: {
  displayName: string
  replyTo: string
  signatures: EmailSignature[]
  defaultSignatureId: string | null
  agentPrompt: string
  autoDraft: boolean
  focusedInbox: boolean
  vacationEnabled: boolean
  vacationStart: string
  vacationEnd: string
  vacationSubject: string
  vacationBody: string
  inbox: EmailInboxSettings
}): string {
  return JSON.stringify(value)
}

export function AccountSettingsPage({ accountId, onBack, closeGuardRef }: {
  accountId: string
  onBack?: () => void
  closeGuardRef?: { current: (() => Promise<boolean>) | null }
}) {
  const account = useEmailStore((state) => state.accounts.find((entry) => entry.id === accountId) ?? null)
  const accountsStatus = useEmailStore((state) => state.accountsStatus)
  const accountsError = useEmailStore((state) => state.accountsError)
  const config = useEmailStore((state) => state.config)
  const configStatus = useEmailStore((state) => state.configStatus)
  const loadAccounts = useEmailStore((state) => state.loadAccounts)
  const updateAccount = useEmailStore((state) => state.updateAccount)
  const clearTrustedImageSenders = useEmailStore((state) => state.clearTrustedImageSenders)
  const deleteAccount = useEmailStore((state) => state.deleteAccount)

  const [displayName, setDisplayName] = useState('')
  const trustedImageSenders = useMemo(
    () => normalizeEmailRemoteImages(account?.settings).senders,
    [account?.settings],
  )
  const [replyTo, setReplyTo] = useState('')
  const [signatures, setSignatures] = useState<EmailSignature[]>([])
  const [defaultSignatureId, setDefaultSignatureId] = useState<string | null>(null)
  const [editingSignatureId, setEditingSignatureId] = useState<string | null>(null)
  const [agentPrompt, setAgentPrompt] = useState('')
  const [autoDraft, setAutoDraft] = useState(true)
  const [focusedInbox, setFocusedInbox] = useState(true)
  const [inbox, setInbox] = useState<EmailInboxSettings>(EMAIL_INBOX_DEFAULTS)
  const [vacationEnabled, setVacationEnabled] = useState(false)
  const [vacationStart, setVacationStart] = useState('')
  const [vacationEnd, setVacationEnd] = useState('')
  const [vacationSubject, setVacationSubject] = useState('')
  const [vacationBody, setVacationBody] = useState('')
  const [autoDraftStatus, setAutoDraftStatus] = useState<{ status: string | null, reason: string | null } | null>(null)
  const [autoDraftStatusError, setAutoDraftStatusError] = useState(false)
  const [saving, setSaving] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [importing, setImporting] = useState(false)
  const [exportScope, setExportScope] = useState<'all' | 'year'>('all')
  const [exportYear, setExportYear] = useState(String(new Date().getFullYear()))
  const [importFolder, setImportFolder] = useState('inbox')
  const importInput = useRef<HTMLInputElement>(null)
  const folders = useEmailStore((state) => state.folders)
  const loadFolders = useEmailStore((state) => state.loadFolders)
  const [error, setError] = useState<string | null>(null)
  const [baseline, setBaseline] = useState('')
  const conflictRef = useRef(false)
  const [section, setSection] = useState<EmailSettingsSection>('account')
  const [query, setQuery] = useState('')
  const pinyinVersion = usePinyinVersion()
  const compiledQuery = useMemo(() => compileQuery(query), [query])
  const searching = query.trim().length > 0
  const searchHits = useMemo(() => {
    if (!searching) return []
    const sections = EMAIL_SETTINGS_SECTIONS
      .filter((entry) => queryKeeps(compiledQuery, t(entry.labelKey)))
      .map((entry) => ({ section: entry.id, titleKey: entry.labelKey }))
    const fields = EMAIL_SETTINGS_SEARCH.filter((entry) => queryKeeps(compiledQuery, t(entry.titleKey)))
    const seen = new Set(sections.map((entry) => `${entry.section}:${entry.titleKey}`))
    return [...sections, ...fields.filter((entry) => !seen.has(`${entry.section}:${entry.titleKey}`))]
  }, [compiledQuery, pinyinVersion, searching])
  const endpoint = useMemo(mcpEndpoint, [])
  const currentSnapshot = serializeSettingsDraft({
    displayName,
    replyTo,
    signatures,
    defaultSignatureId,
    agentPrompt,
    autoDraft,
    focusedInbox,
    vacationEnabled,
    vacationStart,
    vacationEnd,
    vacationSubject,
    vacationBody,
    inbox,
  })
  const dirty = currentSnapshot !== baseline
  const confirmClose = useCallback(async (): Promise<boolean> => {
    if (saving) return false
    if (!dirty) return true
    return confirm({
      title: t('common.unsaved_title'),
      description: t('common.unsaved_hint'),
      confirmLabel: t('common.discard_changes'),
      tone: 'danger',
    })
  }, [dirty, saving])

  useEffect(() => {
    if (!closeGuardRef) return
    closeGuardRef.current = confirmClose
    return () => { closeGuardRef.current = null }
  }, [closeGuardRef, confirmClose])

  const signatureRoving = useRovingRadio(
    signatures.map((signature) => signature.id),
    defaultSignatureId ?? '',
    setDefaultSignatureId,
  )

  useEffect(() => {
    if (accountsStatus === 'idle') void loadAccounts()
  }, [accountsStatus, loadAccounts])

  useEffect(() => {
    if (!account || folders.length > 0) return
    void loadFolders(account.id, { silent: true })
  }, [account, folders.length, loadFolders])

  useEffect(() => {
    if (!account) return
    let cancelled = false
    setAutoDraftStatusError(false)
    void api.email.getAutoDraftStatus(account.id)
      .then((value) => { if (!cancelled) setAutoDraftStatus(value) })
      .catch(() => { if (!cancelled) setAutoDraftStatusError(true) })
    return () => { cancelled = true }
  }, [account?.id])

  useEffect(() => {
    if (!account) return
    const normalized = normalizeEmailSignatures(account.settings)
    const vacation = normalizeEmailVacation(account.settings)
    setDisplayName(account.displayName)
    setReplyTo(account.settings.replyTo ?? '')
    setSignatures(normalized.signatures.map((signature) => ({
      ...signature,
      name: signature.name || t('email.signatures.untitled'),
    })))
    setDefaultSignatureId(normalized.defaultId)
    setEditingSignatureId(null)
    setAgentPrompt(account.settings.agentSystemPrompt ?? '')
    setAutoDraft(account.settings.autoDraft ?? true)
    setFocusedInbox(account.settings.focusedInbox !== false)
    setVacationEnabled(vacation.enabled)
    setVacationStart(vacationInputValue(vacation.start))
    setVacationEnd(vacationInputValue(vacation.end))
    setVacationSubject(vacation.subject)
    setVacationBody(vacation.body)
    const storedInbox = normalizeEmailInbox(account.settings)
    setInbox(storedInbox)
    setBaseline(serializeSettingsDraft({
      displayName: account.displayName,
      replyTo: account.settings.replyTo ?? '',
      signatures: normalized.signatures.map((signature) => ({
        ...signature,
        name: signature.name || t('email.signatures.untitled'),
      })),
      defaultSignatureId: normalized.defaultId,
      agentPrompt: account.settings.agentSystemPrompt ?? '',
      autoDraft: account.settings.autoDraft ?? true,
      focusedInbox: account.settings.focusedInbox !== false,
      vacationEnabled: vacation.enabled,
      vacationStart: vacationInputValue(vacation.start),
      vacationEnd: vacationInputValue(vacation.end),
      vacationSubject: vacation.subject,
      vacationBody: vacation.body,
      inbox: storedInbox,
    }))
    if (conflictRef.current) conflictRef.current = false
    else setError(null)
  }, [account?.id, account?.updatedAt])

  const updateSignature = (id: string, patch: Partial<EmailSignature>): void => {
    setSignatures((current) => current.map((signature) => signature.id === id ? { ...signature, ...patch } : signature))
  }

  const toggleSignature = (id: string, enabled: boolean): void => {
    setSignatures((current) => current.map((signature) => signature.id === id ? { ...signature, enabled } : signature))
    if (enabled || id !== defaultSignatureId) return
    const replacement = signatures.find((signature) => signature.id !== id && signature.enabled !== false)
    if (replacement) setDefaultSignatureId(replacement.id)
  }

  const addSignature = (): void => {
    if (signatures.length >= EMAIL_SIGNATURES_MAX) return
    const id = crypto.randomUUID()
    setSignatures((current) => [
      ...current,
      { id, name: t('email.signatures.untitled'), text: '', enabled: true },
    ])
    setDefaultSignatureId((current) => current ?? id)
    setEditingSignatureId(id)
  }

  const removeSignature = async (signature: EmailSignature): Promise<void> => {
    if (signature.id === defaultSignatureId && signatures.length > 1) {
      useUi.getState().toast({ title: t('email.settings.signatures_default_required'), tone: 'danger' })
      return
    }
    const name = signature.name.trim() || t('email.signatures.untitled')
    const ok = await confirm({
      title: t('email.settings.signatures_delete_title'),
      description: t('email.settings.signatures_delete_warning', { name }),
      confirmLabel: t('common.delete'),
      tone: 'danger',
    })
    if (!ok) return
    setSignatures((current) => current.filter((entry) => entry.id !== signature.id))
    if (signature.id === defaultSignatureId) setDefaultSignatureId(null)
    if (editingSignatureId === signature.id) setEditingSignatureId(null)
  }

  const save = async (): Promise<void> => {
    if (!account) return
    const cleaned = signatures.map((signature) => ({
      ...signature,
      name: signature.name.trim(),
      text: signature.text.trim(),
    }))
    if (cleaned.some((signature) => !signature.name || !signature.text)) {
      setError(t('email.settings.signatures_incomplete'))
      return
    }
    const startText = vacationStart.trim()
    const endText = vacationEnd.trim()
    const vacationStartValue = startText ? vacationInputTimestamp(startText) : null
    const vacationEndValue = endText ? vacationInputTimestamp(endText) : null
    if ((startText && vacationStartValue === null) || (endText && vacationEndValue === null)) {
      setError(t('email.settings.vacation_invalid'))
      return
    }
    if (vacationStartValue !== null && vacationEndValue !== null && vacationStartValue > vacationEndValue) {
      setError(t('email.settings.vacation_order'))
      return
    }
    if (!isValidReplyTo(replyTo)) {
      setError(t('email.settings.reply_to_invalid'))
      return
    }
    const selectedDefault = cleaned.some((signature) => signature.id === defaultSignatureId) ? defaultSignatureId : null
    const settings: EmailAccountSettings = {
      signatures: cleaned,
      ...(selectedDefault ? { defaultSignatureId: selectedDefault } : {}),
      autoDraft,
      focusedInbox,
      agentSystemPrompt: agentPrompt.trim(),
      replyTo: replyTo.trim(),
      inbox: normalizeEmailInbox({ inbox }),
      vacation: {
        enabled: vacationEnabled,
        start: vacationStartValue,
        end: vacationEndValue,
        subject: vacationSubject.trim(),
        body: vacationBody,
      },
    }
    setSaving(true)
    setError(null)
    try {
      await updateAccount(account.id, {
        ...(displayName.trim() ? { displayName: displayName.trim() } : {}),
        settings,
        expectedUpdatedAt: Date.parse(account.updatedAt),
      })
      setBaseline(currentSnapshot)
      useUi.getState().toast({ title: t('email.settings.saved'), tone: 'success' })
    } catch (reason) {
      if (reason instanceof ApiError ? reason.isConflict : Boolean(reason && typeof reason === 'object' && 'status' in reason && reason.status === 409)) {
        conflictRef.current = true
        setError(t('email.settings.conflict'))
        await loadAccounts()
      } else {
        setError(emailErrorText(reason))
      }
    } finally {
      setSaving(false)
    }
  }

  const exportMailbox = async (): Promise<void> => {
    if (!account) return
    const year = exportScope === 'year' ? Number.parseInt(exportYear, 10) : undefined
    if (exportScope === 'year' && (!Number.isInteger(year) || (year as number) < 1970 || (year as number) > 2100)) {
      setError(t('email.settings.export_year_invalid'))
      return
    }
    setExporting(true)
    setError(null)
    try {
      await api.email.exportAccount(account.id, year === undefined ? {} : { year })
    } catch (reason) {
      setError(emailErrorText(reason))
    } finally {
      setExporting(false)
    }
  }

  const importEml = async (file: File | null | undefined): Promise<void> => {
    if (!account || !file) return
    setImporting(true)
    setError(null)
    try {
      const result = await api.email.importEml(account.id, file, importFolder)
      useUi.getState().toast({
        title: result.attachmentsSkipped > 0
          ? t('email.settings.import_done_attachments', { count: result.attachmentsSkipped })
          : t('email.settings.import_done'),
        tone: 'success',
      })
      await useEmailStore.getState().refresh()
    } catch (reason) {
      setError(emailErrorText(reason))
    } finally {
      setImporting(false)
    }
  }

  const remove = async (): Promise<void> => {
    if (!account) return
    const ok = await confirm({
      title: t('email.accounts.delete_title'),
      description: t('email.accounts.delete_warning', { address: account.address }),
      confirmLabel: t('email.accounts.delete'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      await deleteAccount(account.id)
      useUi.getState().toast({ title: t('email.accounts.deleted'), tone: 'success' })
      navigateToPath('/email')
    } catch (reason) {
      setError(emailErrorText(reason))
    }
  }

  if (!account) {
    if (accountsStatus === 'loading' || accountsStatus === 'idle' || configStatus === 'loading') {
      return <LoadingBlock label={t('email.settings.loading')} />
    }
    if (accountsStatus === 'error') {
      return (
        <Empty
          art="folder"
          title={t('email.error_load')}
          description={accountsError}
          action={<Button size="sm" onClick={() => { void loadAccounts() }}>{t('common.retry')}</Button>}
        />
      )
    }
    return (
      <Empty
        art="folder"
        title={t('email.settings.not_found')}
        action={<Button size="sm" onClick={() => { if (onBack) onBack(); else navigateToPath('/email') }}>{t('email.back')}</Button>}
      />
    )
  }

  const autoDraftAvailable = config?.autoDraftAvailable === true
  const autoDraftStatusText = (() => {
    if (autoDraftStatusError) return t('email.settings.auto_draft_status_unavailable')
    if (!autoDraftStatus?.status) return t('email.settings.auto_draft_status_none')
    if (autoDraftStatus.status === 'queued') return t('email.settings.auto_draft_queued')
    if (autoDraftStatus.status === 'running') return t('email.settings.auto_draft_running')
    if (autoDraftStatus.status === 'done') return t('email.settings.auto_draft_done')
    if (autoDraftStatus.status === 'failed') return t('email.settings.auto_draft_failed')
    if (autoDraftStatus.reason === 'injection') return t('email.settings.auto_draft_skipped_injection')
    if (autoDraftStatus.reason === 'no_model') return t('email.settings.auto_draft_skipped_no_model')
    if (autoDraftStatus.reason === 'rate_limited') return t('email.settings.auto_draft_skipped_rate_limited')
    return t('email.settings.auto_draft_skipped_other')
  })()
  const activeSection = EMAIL_SETTINGS_SECTIONS.find((entry) => entry.id === section) ?? EMAIL_SETTINGS_SECTIONS[0]!
  const closeSettings = async (): Promise<void> => {
    if (!(await confirmClose())) return
    if (onBack) onBack()
    else navigateToPath(emailFolderPath(account.id, 'inbox'))
  }
  const chooseSection = (next: EmailSettingsSection): void => {
    setSection(next)
    setQuery('')
  }
  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-base)] md:flex-row">
      <aside className="flex w-full shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2 md:w-[224px] md:border-r md:border-b-0">
        <div className="px-2 py-1 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
          {t('email.settings.title')}
        </div>
        <div className="relative mb-2">
          <Search size={13} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-[var(--text-quaternary)]" />
          <Input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t('email.settings.search_placeholder')}
            aria-label={t('email.settings.search_placeholder')}
            className="pl-7"
          />
          {query && (
            <IconButton label={t('common.clear')} size="sm" className="absolute top-1/2 right-1 -translate-y-1/2" onClick={() => setQuery('')}>
              <X size={12} />
            </IconButton>
          )}
        </div>
        <nav aria-label={t('email.settings.title')} className="flex gap-1 overflow-x-auto md:min-h-0 md:flex-col md:overflow-y-auto md:overflow-x-visible">
          {EMAIL_SETTINGS_SECTIONS.map((entry) => {
            const active = !searching && section === entry.id
            return (
              <button
                key={entry.id}
                type="button"
                aria-current={active ? 'page' : undefined}
                onClick={() => chooseSection(entry.id)}
                className={cn(
                  'flex h-9 shrink-0 items-center gap-2 rounded-[var(--r-md)] px-2.5 text-left text-[length:var(--text-12-5)] md:w-full',
                  active
                    ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]'
                    : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <span className={cn('shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}>{entry.icon}</span>
                <span className="min-w-0 flex-1 truncate">{t(entry.labelKey)}</span>
              </button>
            )
          })}
        </nav>
      </aside>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex h-12 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-4">
          <div className="min-w-0 flex-1">
            <h2 className="m-0 truncate text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
              {searching ? t('email.settings.search_results') : t(activeSection.labelKey)}
            </h2>
            <p className="m-0 truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{account.address}</p>
          </div>
          <Button size="sm" icon={<Save size={14} />} loading={saving} onClick={() => { void save() }}>
            {t('email.settings.save')}
          </Button>
          <IconButton label={t('common.close')} size="sm" onClick={() => { void closeSettings() }} disabled={saving}>
            <X size={15} />
          </IconButton>
        </header>
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="mx-auto w-full max-w-2xl px-4 py-4">
            {error && (
              <p role="alert" className="mb-3 rounded-[var(--r-sm)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[length:var(--text-11-5)] text-[var(--danger)]">
                {error}
              </p>
            )}
            {searching && (
              <div aria-label={t('email.settings.search_results')} className="rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2">
                {searchHits.length === 0 && (
                  <p className="px-2 py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('email.settings.search_empty')}</p>
                )}
                {searchHits.map((hit) => {
                  const owner = EMAIL_SETTINGS_SECTIONS.find((entry) => entry.id === hit.section)
                  return (
                    <button
                      key={`${hit.section}:${hit.titleKey}`}
                      type="button"
                      onClick={() => chooseSection(hit.section)}
                      className="flex w-full items-center gap-2 rounded-[var(--r-md)] px-2.5 py-2 text-left hover:bg-[var(--bg-hover)]"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block text-[length:var(--text-12-5)] text-[var(--text-primary)]">{t(hit.titleKey as MessageKey)}</span>
                        <span className="block text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{owner ? t(owner.labelKey) : ''}</span>
                      </span>
                    </button>
                  )
                })}
              </div>
            )}
            <div hidden={searching} className="space-y-3">
          <section hidden={section !== 'account'} aria-label={t('email.settings.account')} className="space-y-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <h2 className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('email.settings.account')}</h2>
            <div className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{account.address}</div>
            <Field label={t('email.settings.display_name')} hint={t('email.settings.display_name_hint')}>
              <Input value={displayName} onChange={(event) => setDisplayName(event.target.value)} autoComplete="off" />
            </Field>
            <Field label={t('email.settings.reply_to')} hint={t('email.settings.reply_to_hint')}>
              <Input value={replyTo} onChange={(event) => setReplyTo(event.target.value)} autoComplete="off" placeholder={account.address} />
            </Field>
            <SettingRow title={t('email.settings.remote_images')} description={t('email.settings.remote_images_hint')}>
              <div className="flex items-center gap-2">
                <span className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                  {t('email.settings.remote_images_count', { count: trustedImageSenders.length })}
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={trustedImageSenders.length === 0}
                  onClick={() => { void clearTrustedImageSenders(account.id) }}
                >
                  {t('common.clear')}
                </Button>
              </div>
            </SettingRow>
          </section>

          <section hidden={section !== 'inbox'} aria-label={t('email.settings.inbox')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
            <SettingRow title={t('email.settings.thread_view')} description={t('email.settings.thread_view_hint')}>
              <Switch
                checked={inbox.threadView}
                onChange={(threadView) => setInbox((current) => ({ ...current, threadView }))}
                label={t('email.settings.thread_view')}
              />
            </SettingRow>
            <SettingRow title={t('email.settings.read_on_open')} description={t('email.settings.read_on_open_hint')}>
              <Segmented
                size="sm"
                value={inbox.readOnOpen}
                onChange={(readOnOpen) => setInbox((current) => ({ ...current, readOnOpen }))}
                label={t('email.settings.read_on_open')}
                options={[
                  { value: 'never', label: t('email.settings.read_on_open_never') },
                  { value: 'message', label: t('email.settings.read_on_open_message') },
                  { value: 'thread', label: t('email.settings.read_on_open_thread') },
                ]}
              />
            </SettingRow>
            <SettingRow title={t('email.settings.undo_seconds')} description={t('email.settings.undo_seconds_hint')}>
              <Input
                type="number"
                min={0}
                max={EMAIL_UNDO_SECONDS_MAX}
                step={1}
                value={String(inbox.undoSeconds)}
                aria-label={t('email.settings.undo_seconds')}
                className="w-20"
                onChange={(event) => {
                  const next = Number.parseInt(event.target.value, 10)
                  setInbox((current) => ({ ...current, undoSeconds: Number.isFinite(next) ? next : 0 }))
                }}
              />
            </SettingRow>
            <SettingRow title={t('email.settings.trash_retention')} description={t('email.settings.trash_retention_hint')}>
              <Input
                type="number"
                min={EMAIL_TRASH_RETENTION_MIN_DAYS}
                max={EMAIL_TRASH_RETENTION_MAX_DAYS}
                step={1}
                value={String(inbox.trashRetentionDays)}
                aria-label={t('email.settings.trash_retention')}
                className="w-20"
                onChange={(event) => {
                  const next = Number.parseInt(event.target.value, 10)
                  setInbox((current) => ({ ...current, trashRetentionDays: Number.isFinite(next) ? next : EMAIL_INBOX_DEFAULTS.trashRetentionDays }))
                }}
              />
            </SettingRow>
            <SettingRow title={t('email.settings.shortcuts')} description={t('email.settings.shortcuts_hint')}>
              <Switch
                checked={inbox.shortcuts}
                onChange={(shortcuts) => setInbox((current) => ({ ...current, shortcuts }))}
                label={t('email.settings.shortcuts')}
              />
            </SettingRow>
          </section>

          <section hidden={section !== 'signatures'} aria-label={t('email.settings.signatures')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4 py-3">
            <h2 className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('email.settings.signatures')}</h2>
            <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{t('email.settings.signature_hint')}</p>
            {signatures.length > 0 ? (
              <div role="radiogroup" aria-label={t('email.settings.signatures_default')} className="mt-3 space-y-2">
                {signatures.map((signature, index) => {
                  const name = signature.name.trim() || t('email.signatures.untitled')
                  const active = signature.id === defaultSignatureId
                  const editing = signature.id === editingSignatureId
                  return (
                    <div
                      key={signature.id}
                      className={cn(
                        'rounded-[var(--r-md)] border px-3 py-2.5 transition-colors duration-[var(--dur-fast)]',
                        active ? 'border-[var(--accent)] bg-[var(--accent-softer)]' : 'border-[var(--border-subtle)]',
                      )}
                    >
                      <div className="flex items-start gap-2.5">
                        <button
                          ref={signatureRoving.setItemRef(index)}
                          type="button"
                          role="radio"
                          aria-checked={active}
                          aria-label={t('email.settings.signatures_make_default', { name })}
                          tabIndex={signatureRoving.tabIndexFor(index)}
                          onKeyDown={signatureRoving.keyHandlerFor(index)}
                          onClick={() => setDefaultSignatureId(signature.id)}
                          className="mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full border border-[var(--border-strong)]"
                        >
                          {active && <span aria-hidden="true" className="size-2.5 rounded-full bg-[var(--accent)]" />}
                        </button>
                        <div className="min-w-0 flex-1">
                          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
                            <span className="min-w-0 break-words text-[length:var(--text-12-5)] font-medium text-[var(--text-primary)]">{name}</span>
                            {active && (
                              <span className="rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-[length:var(--text-10)] font-medium text-[var(--accent-contrast)]">
                                {t('email.settings.signatures_default_badge')}
                              </span>
                            )}
                            <div className="ml-auto flex items-center gap-1">
                              <Switch
                                checked={signature.enabled !== false}
                                onChange={(next) => toggleSignature(signature.id, next)}
                                label={t('email.settings.signatures_toggle', { name })}
                              />
                              <IconButton
                                label={t('email.settings.signatures_edit', { name })}
                                size="sm"
                                onClick={() => setEditingSignatureId(editing ? null : signature.id)}
                              >
                                <Pencil size={13} />
                              </IconButton>
                              <IconButton
                                label={t('email.settings.signatures_delete', { name })}
                                size="sm"
                                onClick={() => { void removeSignature(signature) }}
                              >
                                <Trash2 size={13} />
                              </IconButton>
                            </div>
                          </div>
                          {editing ? (
                            <div className="mt-2 space-y-2">
                              <Field label={t('email.settings.signature_name')}>
                                <Input
                                  value={signature.name}
                                  maxLength={EMAIL_SIGNATURE_NAME_MAX_CHARS}
                                  autoComplete="off"
                                  onChange={(event) => updateSignature(signature.id, { name: event.target.value })}
                                />
                              </Field>
                              <Field label={t('email.settings.signature_text')}>
                                <Textarea
                                  value={signature.text}
                                  maxLength={EMAIL_SIGNATURE_TEXT_MAX_CHARS}
                                  rows={4}
                                  placeholder={t('email.settings.signature_placeholder')}
                                  onChange={(event) => updateSignature(signature.id, { text: event.target.value })}
                                />
                              </Field>
                              <div className="flex justify-end">
                                <Button size="sm" variant="ghost" onClick={() => setEditingSignatureId(null)}>
                                  {t('email.settings.signatures_done')}
                                </Button>
                              </div>
                            </div>
                          ) : (
                            <p className="mt-1 line-clamp-2 whitespace-pre-line break-words text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">
                              {signature.text.trim() || t('email.settings.signatures_no_text')}
                            </p>
                          )}
                        </div>
                      </div>
                    </div>
                  )
                })}
              </div>
            ) : (
              <p className="mt-2 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('email.settings.signatures_empty')}</p>
            )}
            <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
              <span className="text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
                {t('email.settings.signatures_count', { count: signatures.length, max: EMAIL_SIGNATURES_MAX })}
              </span>
              <Button
                size="sm"
                variant="secondary"
                icon={<Plus size={14} />}
                disabled={signatures.length >= EMAIL_SIGNATURES_MAX}
                onClick={addSignature}
              >
                {t('email.settings.signatures_add')}
              </Button>
            </div>
          </section>

          <section hidden={section !== 'assistant'} aria-label={t('email.settings.agent')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <div className="mb-2 flex items-center justify-between gap-2">
              <h2 className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('email.settings.agent')}</h2>
              <Button size="sm" variant="ghost" onClick={() => setAgentPrompt('')}>{t('email.settings.agent_reset')}</Button>
            </div>
            <Field label={t('email.settings.agent')} hint={t('email.settings.agent_hint')}>
              <Textarea
                value={agentPrompt}
                onChange={(event) => setAgentPrompt(event.target.value)}
                rows={5}
                placeholder={t('email.settings.agent_placeholder')}
              />
            </Field>
          </section>

          <section hidden={section !== 'autoDraft'} aria-label={t('email.settings.auto_draft')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
            <SettingRow
              title={t('email.settings.auto_draft')}
              description={autoDraftAvailable ? t('email.settings.auto_draft_hint') : t('email.settings.auto_draft_unavailable')}
            >
              <Switch
                checked={autoDraft}
                onChange={setAutoDraft}
                disabled={!autoDraftAvailable}
                label={t('email.settings.auto_draft')}
              />
            </SettingRow>
            <p role="status" className="pb-3 text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">
              {t('email.settings.auto_draft_status')} {autoDraftStatusText}
            </p>
          </section>

          <section hidden={section !== 'focused'} aria-label={t('email.settings.focused_inbox')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
            <SettingRow title={t('email.settings.focused_inbox')} description={t('email.settings.focused_inbox_hint')}>
              <Switch
                checked={focusedInbox}
                onChange={setFocusedInbox}
                label={t('email.settings.focused_inbox')}
              />
            </SettingRow>
          </section>

          <section hidden={section !== 'vacation'} aria-label={t('email.settings.vacation')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-4">
            <SettingRow title={t('email.settings.vacation')} description={t('email.settings.vacation_hint')}>
              <Switch
                checked={vacationEnabled}
                onChange={setVacationEnabled}
                label={t('email.settings.vacation')}
              />
            </SettingRow>
            <div className="space-y-3 pb-4">
              <div className="grid gap-3 md:grid-cols-2">
                <Field label={t('email.settings.vacation_start')} hint={t('email.settings.vacation_time_hint')}>
                  <Input
                    value={vacationStart}
                    maxLength={16}
                    autoComplete="off"
                    placeholder={t('email.settings.vacation_time_placeholder')}
                    onChange={(event) => setVacationStart(event.target.value)}
                  />
                </Field>
                <Field label={t('email.settings.vacation_end')} hint={t('email.settings.vacation_time_hint')}>
                  <Input
                    value={vacationEnd}
                    maxLength={16}
                    autoComplete="off"
                    placeholder={t('email.settings.vacation_time_placeholder')}
                    onChange={(event) => setVacationEnd(event.target.value)}
                  />
                </Field>
              </div>
              <Field label={t('email.settings.vacation_subject')} hint={t('email.settings.vacation_subject_hint')}>
                <Input
                  value={vacationSubject}
                  maxLength={EMAIL_VACATION_SUBJECT_MAX_CHARS}
                  autoComplete="off"
                  placeholder={t('email.settings.vacation_subject_placeholder')}
                  onChange={(event) => setVacationSubject(event.target.value)}
                />
              </Field>
              <Field label={t('email.settings.vacation_body')}>
                <Textarea
                  value={vacationBody}
                  maxLength={EMAIL_VACATION_BODY_MAX_CHARS}
                  rows={4}
                  placeholder={t('email.settings.vacation_body_placeholder')}
                  onChange={(event) => setVacationBody(event.target.value)}
                />
              </Field>
            </div>
          </section>

          <section hidden={section !== 'delivery'} aria-label={t('email.settings.delivery')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <DeploymentSettingsPanel />
          </section>

          <section hidden={section !== 'mcp'} aria-label={t('email.settings.mcp')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <div className="flex items-center gap-2">
              <Plug size={14} aria-hidden="true" className="text-[var(--text-tertiary)]" />
              <h2 className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('email.settings.mcp')}</h2>
            </div>
            <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{t('email.settings.mcp_hint')}</p>
            <div className="mt-2 rounded-[var(--r-sm)] bg-[var(--bg-inset)] px-2.5 py-1.5">
              <div className="text-[length:var(--text-10-5)] font-medium uppercase tracking-[var(--tracking-label)] text-[var(--text-quaternary)]">
                {t('email.settings.mcp_endpoint')}
              </div>
              <code className="break-all text-[length:var(--text-11-5)] text-[var(--text-secondary)]">{endpoint}</code>
            </div>
            <Button
              size="sm"
              variant="secondary"
              className="mt-2"
              onClick={() => useUi.getState().openPanel('settings')}
            >
              {t('email.settings.mcp_open')}
            </Button>
          </section>

          <section hidden={section !== 'export'} aria-label={t('email.settings.export_title')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-4">
            <h2 className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">{t('email.settings.export_title')}</h2>
            <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{t('email.settings.export_hint')}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <Segmented
                size="sm"
                value={exportScope}
                onChange={setExportScope}
                label={t('email.settings.export_scope')}
                options={[
                  { value: 'all', label: t('email.settings.export_scope_all') },
                  { value: 'year', label: t('email.settings.export_scope_year') },
                ]}
              />
              {exportScope === 'year' && (
                <Input
                  type="number"
                  min={1970}
                  max={2100}
                  step={1}
                  value={exportYear}
                  aria-label={t('email.settings.export_year')}
                  className="w-24"
                  onChange={(event) => setExportYear(event.target.value)}
                />
              )}
              <Button
                size="sm"
                variant="secondary"
                icon={<Download size={14} />}
                loading={exporting}
                onClick={() => { void exportMailbox() }}
              >
                {t('email.settings.export_button')}
              </Button>
            </div>
            <p className="mt-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('email.settings.export_volume_hint')}</p>
            <div className="mt-3 border-t border-[var(--border-subtle)] pt-3">
              <h3 className="m-0 text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">{t('email.settings.import_title')}</h3>
              <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{t('email.settings.import_hint')}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  ref={importInput}
                  type="file"
                  accept=".eml,message/rfc822"
                  className="hidden"
                  aria-label={t('email.settings.import_button')}
                  onChange={(event) => {
                    const file = event.target.files?.[0]
                    event.target.value = ''
                    void importEml(file)
                  }}
                />
                <SelectMenu
                  label={t('email.settings.import_folder')}
                  value={importFolder}
                  width={220}
                  options={folders.map((folder) => ({ value: folder.id, label: folder.name }))}
                  onChange={setImportFolder}
                />
                <Button
                  size="sm"
                  variant="secondary"
                  icon={<Upload size={14} />}
                  loading={importing}
                  onClick={() => importInput.current?.click()}
                >
                  {t('email.settings.import_button')}
                </Button>
              </div>
            </div>
          </section>

          <section hidden={section !== 'danger'} aria-label={t('email.settings.danger')} className="mt-3 rounded-[var(--r-lg)] border border-[var(--danger-soft)] bg-[var(--bg-surface)] p-4">
            <h2 className="m-0 text-[length:var(--text-13)] font-semibold text-[var(--danger)]">{t('email.settings.danger')}</h2>
            <p className="mt-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-tertiary)]">{t('email.settings.delete_hint')}</p>
            <Button size="sm" variant="danger" className="mt-2" icon={<Trash2 size={14} />} onClick={() => { void remove() }}>
              {t('email.settings.delete_account')}
            </Button>
          </section>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
