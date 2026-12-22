import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { Save, X } from 'lucide-react'
import type { EmailAccount, EmailAccountSettings, EmailInboxSettings, EmailSignature } from '@shared/email/model'
import {
  isValidReplyTo,
} from '@shared/email/deployment'
import {
  EMAIL_INBOX_DEFAULTS,
  EMAIL_SIGNATURES_MAX,
  normalizeEmailInbox,
  normalizeEmailRemoteImages,
} from '@shared/email/model'
import { Button, IconButton } from '../../components/primitives'
import { Empty, LoadingBlock } from '../../components/feedback'
import { useRovingRadio } from '../../components/form'
import { confirm } from '../../components/overlay'
import { t } from '../../lib/i18n'
import type { MessageKey } from '@shared/locales/en-US'
import { navigateToPath } from '../../lib/app-history'
import { api, ApiError } from '../../lib/api'
import { useUi } from '../../store/ui'
import { emailErrorText } from './errors'
import { emailFolderPath } from './email-address'
import { EmailInboxSection, EmailSignaturesSection, EmailVacationSection, EmailExportSection } from './EmailSettingsSections'
import { AccountSettingsGeneralSections } from './AccountSettingsGeneralSections'
import { AccountSettingsNav, EMAIL_SETTINGS_SECTIONS, useAccountSettingsSearch, type EmailSettingsSection } from './AccountSettingsNav'
import { mcpEndpoint, readAccountSettingsForm, serializeSettingsDraft, vacationInputTimestamp } from './account-settings-form'
import { useEmailStore } from './store'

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
  const [conflict, setConflict] = useState<{ server: EmailAccount | null } | null>(null)
  const syncedAccountId = useRef<string | null>(null)
  const applyingServerRef = useRef(false)
  const expectedUpdatedAtOverride = useRef<number | null>(null)
  const [section, setSection] = useState<EmailSettingsSection>('account')
  const [query, setQuery] = useState('')
  const { searching, hits: searchHits } = useAccountSettingsSearch(query)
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
  const dirtyRef = useRef(dirty)
  dirtyRef.current = dirty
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

  const applyAccountForm = useCallback((target: EmailAccount): void => {
    const form = readAccountSettingsForm(target)
    setDisplayName(form.displayName)
    setReplyTo(form.replyTo)
    setSignatures(form.signatures)
    setDefaultSignatureId(form.defaultSignatureId)
    setEditingSignatureId(null)
    setAgentPrompt(form.agentPrompt)
    setAutoDraft(form.autoDraft)
    setFocusedInbox(form.focusedInbox)
    setVacationEnabled(form.vacationEnabled)
    setVacationStart(form.vacationStart)
    setVacationEnd(form.vacationEnd)
    setVacationSubject(form.vacationSubject)
    setVacationBody(form.vacationBody)
    setInbox(form.inbox)
    setBaseline(serializeSettingsDraft({
      displayName: form.displayName,
      replyTo: form.replyTo,
      signatures: form.signatures,
      defaultSignatureId: form.defaultSignatureId,
      agentPrompt: form.agentPrompt,
      autoDraft: form.autoDraft,
      focusedInbox: form.focusedInbox,
      vacationEnabled: form.vacationEnabled,
      vacationStart: form.vacationStart,
      vacationEnd: form.vacationEnd,
      vacationSubject: form.vacationSubject,
      vacationBody: form.vacationBody,
      inbox: form.inbox,
    }))
  }, [])

  useEffect(() => {
    if (!account) return
    if (syncedAccountId.current === account.id && dirtyRef.current && !applyingServerRef.current) return
    applyingServerRef.current = false
    syncedAccountId.current = account.id
    applyAccountForm(account)
    expectedUpdatedAtOverride.current = null
    setConflict(null)
    setError(null)
  }, [account?.id, account?.updatedAt, applyAccountForm])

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
    setError(null)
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
        expectedUpdatedAt: expectedUpdatedAtOverride.current ?? Date.parse(account.updatedAt),
      })
      expectedUpdatedAtOverride.current = null
      setConflict(null)
      setBaseline(currentSnapshot)
      useUi.getState().toast({ title: t('email.settings.saved'), tone: 'success' })
    } catch (reason) {
      if (reason instanceof ApiError ? reason.isConflict : Boolean(reason && typeof reason === 'object' && 'status' in reason && reason.status === 409)) {
        const serverFromError = reason instanceof ApiError
          ? (reason.details as { server?: EmailAccount } | undefined)?.server ?? null
          : null
        setError(t('email.settings.conflict'))
        await loadAccounts()
        const latest = serverFromError
          ?? useEmailStore.getState().accounts.find((entry) => entry.id === account.id)
          ?? null
        if (latest) expectedUpdatedAtOverride.current = Date.parse(latest.updatedAt)
        setConflict({ server: latest })
      } else {
        setError(emailErrorText(reason))
      }
    } finally {
      setSaving(false)
    }
  }

  const keepMySettings = async (): Promise<void> => {
    if (saving || !account) return
    setConflict(null)
    setError(null)
    await save()
  }

  const loadServerSettings = (): void => {
    if (!account) return
    const latest = conflict?.server
      ?? useEmailStore.getState().accounts.find((entry) => entry.id === account.id)
      ?? account
    applyingServerRef.current = true
    syncedAccountId.current = latest.id
    expectedUpdatedAtOverride.current = Date.parse(latest.updatedAt)
    applyAccountForm(latest)
    setConflict(null)
    setError(null)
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
      <AccountSettingsNav
        section={section}
        query={query}
        searching={searching}
        onQueryChange={setQuery}
        onChooseSection={chooseSection}
      />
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
            {conflict && (
              <div role="alert" className="mb-3 rounded-[var(--r-sm)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[length:var(--text-11-5)] text-[var(--danger)]">
                <p className="m-0">{t('email.settings.conflict')}</p>
                <div className="mt-2 flex flex-wrap gap-2">
                  <Button size="sm" variant="primary" loading={saving} onClick={() => { void keepMySettings() }}>
                    {t('email.settings.conflict_keep_mine')}
                  </Button>
                  <Button size="sm" variant="secondary" disabled={saving} onClick={loadServerSettings}>
                    {t('email.settings.conflict_load_server')}
                  </Button>
                </div>
              </div>
            )}
            {!conflict && error && (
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
          <EmailInboxSection hidden={section !== 'inbox'} inbox={inbox} onChange={setInbox} />
          <EmailSignaturesSection
            hidden={section !== 'signatures'}
            signatures={signatures}
            defaultSignatureId={defaultSignatureId}
            onDefaultChange={setDefaultSignatureId}
            editingSignatureId={editingSignatureId}
            onEditingChange={setEditingSignatureId}
            roving={signatureRoving}
            onToggle={toggleSignature}
            onRemove={removeSignature}
            onUpdate={updateSignature}
            onAdd={addSignature}
          />
          <EmailVacationSection
            hidden={section !== 'vacation'}
            enabled={vacationEnabled}
            onEnabledChange={setVacationEnabled}
            start={vacationStart}
            onStartChange={setVacationStart}
            end={vacationEnd}
            onEndChange={setVacationEnd}
            subject={vacationSubject}
            onSubjectChange={setVacationSubject}
            body={vacationBody}
            onBodyChange={setVacationBody}
          />
          <EmailExportSection
            hidden={section !== 'export'}
            folders={folders}
            exportScope={exportScope}
            onExportScopeChange={setExportScope}
            exportYear={exportYear}
            onExportYearChange={setExportYear}
            exporting={exporting}
            onExport={() => { void exportMailbox() }}
            importFolder={importFolder}
            onImportFolderChange={setImportFolder}
            importing={importing}
            importInput={importInput}
            onImportFile={(file) => { void importEml(file) }}
          />
          <AccountSettingsGeneralSections
            section={section}
            accountAddress={account.address}
            displayName={displayName}
            onDisplayNameChange={setDisplayName}
            replyTo={replyTo}
            onReplyToChange={setReplyTo}
            trustedImageSenderCount={trustedImageSenders.length}
            onClearTrustedImageSenders={() => { void clearTrustedImageSenders(account.id) }}
            agentPrompt={agentPrompt}
            onAgentPromptChange={setAgentPrompt}
            autoDraftAvailable={autoDraftAvailable}
            autoDraft={autoDraft}
            onAutoDraftChange={setAutoDraft}
            autoDraftStatusText={autoDraftStatusText}
            focusedInbox={focusedInbox}
            onFocusedInboxChange={setFocusedInbox}
            endpoint={endpoint}
            onDelete={() => { void remove() }}
          />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
