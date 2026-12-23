import { useEffect, useMemo, useRef, useState, type ChangeEvent } from 'react'
import {
  ArrowLeft,
  Check,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  Lock,
  Pencil,
  Share2,
  Sparkles,
  Star,
  Trash2,
} from 'lucide-react'
import type { DecryptedAccount } from '@shared/tools/password/types'
import { cn } from '../../../lib/cn'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { Empty } from '../../../components/feedback'
import { Button, IconButton, Spinner } from '../../../components/primitives'
import { Input, Select, Textarea } from '../../../components/form'
import { Tooltip, confirm } from '../../../components/overlay'
import { PasswordStrengthIndicator } from '../../../components/password-strength'
import { TotpCodeLine } from './TotpCodeLine'
import { usePasswordVaultStore } from './store'
import { PasswordApiError } from './api'
import { copySecret } from './utils/clipboard'
import { FaviconAvatar } from './FaviconAvatar'
import { AccountConflictDialog } from './AccountConflictDialog'
import { passwordErrorMessage } from './utils/password-error'
import { registerPendingSaveFlusher } from './utils/pending-save'
import { flattenGroupOptions } from '@shared/tools/password/group-tree'

export interface AccountFormProps {
  onBack?: () => void
  className?: string
}

export function AccountForm({ onBack, className }: AccountFormProps) {
  const selectedAccountId = usePasswordVaultStore((s) => s.selectedAccountId)
  // Subscribe to the active row only: saving or decrypting another account must not re-render this form.
  const activeAccount: DecryptedAccount | undefined = usePasswordVaultStore((s) =>
    s.selectedAccountId ? s.decryptedAccounts[s.selectedAccountId] : undefined,
  )
  const updateAccount = usePasswordVaultStore((s) => s.updateAccount)
  const deleteAccount = usePasswordVaultStore((s) => s.deleteAccount)
  const toggleFavorite = usePasswordVaultStore((s) => s.toggleFavorite)
  const createAccount = usePasswordVaultStore((s) => s.createAccount)
  const selectedGroupId = usePasswordVaultStore((s) => s.selectedGroupId)
  const groups = usePasswordVaultStore((s) => s.groups)
  const reloadAccount = usePasswordVaultStore((s) => s.reloadAccount)
  const openGeneratorModal = usePasswordVaultStore((s) => s.openGeneratorModal)

  const [formData, setFormData] = useState<DecryptedAccount | null>(null)
  const [saveStatus, setSaveStatus] = useState<
    'idle' | 'saving' | 'saved' | 'conflict' | 'error'
  >('idle')
  const [showPassword, setShowPassword] = useState(false)
  // Existing rows open in edit mode: an "anti-touch" lock that hid every field by default looked
  // like a broken read-only form. The lock button is now an explicit read-only switch.
  const [isEditing, setIsEditing] = useState(true)
  const [conflictOpen, setConflictOpen] = useState(false)
  const [conflictSaving, setConflictSaving] = useState(false)

  const saveTimerRef = useRef<number | null>(null)
  const latestDataRef = useRef<DecryptedAccount | null>(null)
  const flushRef = useRef<() => Promise<void>>(async () => undefined)
  const conflictRef = useRef(false)

  const groupOptions = useMemo(() => flattenGroupOptions(groups), [groups])

  const buildPayload = (data: DecryptedAccount) => ({
    groupId: data.groupId,
    title: data.title,
    username: data.username,
    password: data.password,
    link: data.link,
    remark: data.remark,
    totpSecret: data.totpSecret,
  })

  const accountText = (data: DecryptedAccount) =>
    [
      `[${data.title || t('tools.password.account.title')}]`,
      data.username ? `${t('tools.password.account.username')}: ${data.username}` : '',
      data.password ? `${t('tools.password.account.password')}: ${data.password}` : '',
      data.totpSecret ? `${t('tools.password.account.totp')}: ${data.totpSecret}` : '',
      data.link ? `${t('tools.password.account.link')}: ${data.link}` : '',
      data.remark ? `${t('tools.password.account.remark')}:\n${data.remark}` : '',
    ]
      .filter(Boolean)
      .join('\n')

  const handleConflict = () => {
    conflictRef.current = true
    setSaveStatus('conflict')
    setConflictOpen(true)
  }

  const runSave = async (data: DecryptedAccount, force = false): Promise<boolean> => {
    setSaveStatus('saving')
    try {
      await updateAccount(data.id, buildPayload(data), force ? { force: true } : undefined)
      conflictRef.current = false
      setConflictOpen(false)
      setSaveStatus('saved')
      return true
    } catch (err) {
      if (err instanceof PasswordApiError && (err.status === 409 || err.code === 'conflict')) {
        handleConflict()
        return false
      }
      setSaveStatus('error')
      useUi.getState().toast({
        title: passwordErrorMessage(err, 'common.save_failed'),
        tone: 'danger',
      })
      return false
    }
  }

  // The debounce is the only copy of the last few keystrokes: unmounting, switching accounts,
  // hiding the page or an auto-lock inside the 300 ms window all write them out first.
  const flushPendingSave = async (): Promise<void> => {
    if (!saveTimerRef.current) return
    window.clearTimeout(saveTimerRef.current)
    saveTimerRef.current = null

    const pending = latestDataRef.current
    // A conflicted editor stays paused until the reader explicitly picks a resolution.
    if (!pending || conflictRef.current) return
    await runSave(pending)
  }
  flushRef.current = flushPendingSave

  // Sync state when selected account changes
  useEffect(() => {
    void flushRef.current()
    conflictRef.current = false
    setConflictOpen(false)
    setConflictSaving(false)

    if (!activeAccount) {
      setFormData(null)
      latestDataRef.current = null
      return
    }

    setFormData(activeAccount)
    latestDataRef.current = activeAccount
    setSaveStatus('idle')
    setShowPassword(false)
    setIsEditing(true)
  }, [activeAccount?.id])

  useEffect(() => {
    const unregister = registerPendingSaveFlusher(() => flushRef.current())
    const flushOnHide = () => {
      void flushRef.current()
    }
    const flushOnVisibility = () => {
      if (document.visibilityState === 'hidden') void flushRef.current()
    }
    window.addEventListener('pagehide', flushOnHide)
    document.addEventListener('visibilitychange', flushOnVisibility)
    return () => {
      unregister()
      window.removeEventListener('pagehide', flushOnHide)
      document.removeEventListener('visibilitychange', flushOnVisibility)
      void flushRef.current()
    }
  }, [])

  const triggerSave = (dataToSave: DecryptedAccount) => {
    latestDataRef.current = dataToSave
    if (saveTimerRef.current) {
      window.clearTimeout(saveTimerRef.current)
      saveTimerRef.current = null
    }
    if (conflictRef.current) {
      // Keep editing locally while paused: the next resolution saves the latest form contents.
      setSaveStatus('conflict')
      return
    }

    setSaveStatus('saving')
    saveTimerRef.current = window.setTimeout(() => {
      saveTimerRef.current = null
      const pending = latestDataRef.current
      if (pending) void runSave(pending)
    }, 300)
  }

  const handleFieldChange = (field: keyof DecryptedAccount, value: string) => {
    if (!isEditing || !formData) return
    const next = {
      ...formData,
      [field]: value,
      // Typing a replacement secret resolves the unreadable state for this row.
      ...(field === 'totpSecret' ? { totpUnreadable: false } : {}),
    }
    setFormData(next)
    triggerSave(next)
  }

  const copyUsername = async () => {
    if (!formData?.username) return
    try {
      await copySecret(formData.username)
      useUi.getState().toast({
        title: t('tools.password.account.copied'),
        description: t('tools.password.account.username'),
        tone: 'success',
      })
    } catch {
      useUi.getState().toast({ title: t('tools.password.common.copy_failed'), tone: 'danger' })
    }
  }

  const copyPassword = async () => {
    if (!formData?.password) return
    try {
      await copySecret(formData.password)
      useUi.getState().toast({
        title: t('tools.password.account.copied'),
        description: t('tools.password.account.password'),
        tone: 'success',
      })
    } catch {
      useUi.getState().toast({ title: t('tools.password.common.copy_failed'), tone: 'danger' })
    }
  }

  const openLinkInNewTab = () => {
    if (!formData?.link) return
    let url = formData.link.trim()
    if (!/^https?:\/\//i.test(url)) {
      url = `https://${url}`
    }
    window.open(url, '_blank', 'noopener,noreferrer')
  }

  /** Opens the site and copies the password only when the reader explicitly asks for both. */
  const handleOpenLinkAndCopy = async () => {
    if (!formData?.link) return
    openLinkInNewTab()
    if (!formData.password) return
    try {
      await copySecret(formData.password)
      useUi.getState().toast({
        title: t('tools.password.account.copied'),
        description: t('tools.password.account.password'),
        tone: 'success',
      })
    } catch {
      useUi.getState().toast({ title: t('tools.password.common.copy_failed'), tone: 'danger' })
    }
  }

  const handleShare = async () => {
    if (!formData) return
    try {
      await copySecret(accountText(formData))
      useUi.getState().toast({
        title: t('tools.password.account.copied'),
        description: t('tools.password.account.share'),
        tone: 'success',
      })
    } catch {
      useUi.getState().toast({ title: t('tools.password.common.copy_failed'), tone: 'danger' })
    }
  }

  const handleDelete = async () => {
    if (!formData) return
    const title = formData.title || t('tools.password.account.title')
    const ok = await confirm({
      title: t('tools.password.account.delete'),
      description: t('tools.password.account.delete_confirm', { title }),
      tone: 'danger',
    })

    if (ok) {
      // A pending save would otherwise fire at the row 300 ms after it was deleted.
      if (saveTimerRef.current) {
        window.clearTimeout(saveTimerRef.current)
        saveTimerRef.current = null
      }
      latestDataRef.current = null
      try {
        await deleteAccount(formData.id)
        useUi.getState().toast({
          title: t('tools.password.account.deleted'),
          tone: 'success',
        })
      } catch (err) {
        useUi.getState().toast({
          title: passwordErrorMessage(err, 'common.save_failed'),
          tone: 'danger',
        })
      }
    }
  }

  const handleConflictReload = async () => {
    if (!formData) return
    setConflictSaving(true)
    try {
      const latest = await reloadAccount(formData.id)
      if (!latest) {
        useUi.getState().toast({ title: t('tools.password.error.not_found'), tone: 'danger' })
        return
      }
      conflictRef.current = false
      setConflictOpen(false)
      setFormData(latest)
      latestDataRef.current = latest
      setSaveStatus('idle')
    } catch (err) {
      useUi.getState().toast({
        title: passwordErrorMessage(err, 'common.save_failed'),
        tone: 'danger',
      })
    } finally {
      setConflictSaving(false)
    }
  }

  const handleConflictOverwrite = async () => {
    const current = latestDataRef.current ?? formData
    if (!current) return
    setConflictSaving(true)
    await runSave(current, true)
    setConflictSaving(false)
  }

  const handleConflictCopy = async () => {
    const current = latestDataRef.current ?? formData
    if (!current) return
    try {
      await copySecret(accountText(current))
      useUi.getState().toast({ title: t('tools.password.account.copied'), tone: 'success' })
    } catch {
      useUi.getState().toast({ title: t('tools.password.common.copy_failed'), tone: 'danger' })
    }
  }

  const handleRetrySave = () => {
    if (!formData) return
    latestDataRef.current = formData
    void runSave(formData)
  }

  // Keyboard shortcuts (Ctrl/Cmd + U, Ctrl/Cmd + P, Ctrl/Cmd + N)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const isMod = e.metaKey || e.ctrlKey
      if (!isMod || e.shiftKey || e.altKey || e.isComposing) return

      const target = e.target as HTMLElement | null
      const editable =
        target !== null &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      const state = usePasswordVaultStore.getState()
      const modalOpen =
        state.isSettingOpen ||
        state.isResetOpen ||
        state.isRecoverOpen ||
        state.isGeneratorModalOpen ||
        state.isBatchOperationsOpen ||
        state.isExportModalOpen ||
        state.isImportModalOpen ||
        state.isBackupSettingsOpen ||
        document.querySelector('[role="dialog"][aria-modal="true"]') !== null
      if (editable || modalOpen) return

      const key = e.key.toLowerCase()
      if (key === 'u') {
        e.preventDefault()
        void copyUsername()
      } else if (key === 'p') {
        e.preventDefault()
        void copyPassword()
      } else if (key === 'n') {
        e.preventDefault()
        const targetGroupId = selectedGroupId || groups[0]?.id
        if (!targetGroupId) {
          useUi.getState().toast({
            title: t('tools.password.account.no_group'),
            tone: 'danger',
          })
          return
        }
        void createAccount({
          groupId: targetGroupId,
          title: '',
          username: '',
          password: '',
          link: '',
          remark: '',
        }).catch((err: unknown) => {
          useUi.getState().toast({
            title: passwordErrorMessage(err, 'common.save_failed'),
            tone: 'danger',
          })
        })
      }
    }

    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [formData?.username, formData?.password, selectedGroupId, groups])

  if (!formData) {
    return (
      <div
        data-testid="account-form-empty"
        className={cn(
          'flex h-full min-h-0 flex-1 items-center justify-center p-8 text-center bg-[var(--bg-base)]',
          className,
        )}
      >
        <Empty
          art="select"
          title={t('tools.password.account.no_selection')}
        />
      </div>
    )
  }

  return (
    <div
      data-testid="account-form"
      className={cn(
        'flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--bg-base)]',
        className,
      )}
    >
      {/* Top Toolbar */}
      <div className="flex h-12 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-4">
        <div className="flex items-center gap-2">
          {onBack && (
            <Tooltip label={t('email.header.back')}>
              <IconButton
                label={t('email.header.back')}
                size="sm"
                onClick={onBack}
                className="md:hidden"
              >
                <ArrowLeft size={16} />
              </IconButton>
            </Tooltip>
          )}

          {/* Read-only / editing switch */}
          <Tooltip
            label={
              isEditing
                ? t('tools.password.account.lock_editing')
                : t('tools.password.account.edit')
            }
          >
            <IconButton
              label={
                isEditing
                  ? t('tools.password.account.lock_editing')
                  : t('tools.password.account.edit')
              }
              size="sm"
              variant={isEditing ? 'secondary' : 'primary'}
              active={!isEditing}
              onClick={() => setIsEditing((editing) => !editing)}
              data-testid="form-lock-btn"
            >
              {isEditing ? <Lock size={15} /> : <Pencil size={15} />}
            </IconButton>
          </Tooltip>

          {/* Auto-save status feedback */}
          <div className="flex items-center gap-1.5 text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
            {saveStatus === 'saving' && (
              <>
                <Spinner size={12} />
                <span>{t('tools.password.common.saving')}</span>
              </>
            )}
            {saveStatus === 'saved' && (
              <>
                <Check size={12} className="text-[var(--success)]" />
                <span>{t('tools.password.common.saved')}</span>
              </>
            )}
            {saveStatus === 'conflict' && (
              <span className="text-[var(--warning)]">
                {t('tools.password.account.save_status_conflict')}
              </span>
            )}
            {saveStatus === 'error' && (
              <span className="text-[var(--danger)]">
                {t('tools.password.account.save_status_error')}
              </span>
            )}
          </div>
        </div>

        <div className="flex items-center gap-1.5">
          {/* Favorite Toggle */}
          <Tooltip
            label={
              formData.isFavorite
                ? t('tools.password.account.unfavorite')
                : t('tools.password.account.favorite')
            }
          >
            <IconButton
              label={
                formData.isFavorite
                  ? t('tools.password.account.unfavorite')
                  : t('tools.password.account.favorite')
              }
              size="sm"
              variant="ghost"
              onClick={async () => {
                try {
                  await toggleFavorite(formData.id)
                  setFormData((prev) => (prev ? { ...prev, isFavorite: !prev.isFavorite } : null))
                } catch (err) {
                  useUi.getState().toast({
                    title: passwordErrorMessage(err, 'common.save_failed'),
                    tone: 'danger',
                  })
                }
              }}
              data-testid="form-favorite-btn"
            >
              <Star
                size={16}
                className={formData.isFavorite ? 'fill-[var(--warning)] text-[var(--warning)]' : ''}
              />
            </IconButton>
          </Tooltip>

          {/* Share Credentials */}
          <Tooltip label={t('tools.password.account.share')}>
            <IconButton
              label={t('tools.password.account.share')}
              size="sm"
              variant="ghost"
              onClick={handleShare}
              data-testid="form-share-btn"
            >
              <Share2 size={16} />
            </IconButton>
          </Tooltip>

          {/* Delete Account */}
          <Tooltip label={t('tools.password.account.delete')}>
            <IconButton
              label={t('tools.password.account.delete')}
              size="sm"
              variant="ghost"
              className="text-[var(--danger)] hover:bg-[var(--danger-soft)]"
              onClick={handleDelete}
              data-testid="form-delete-btn"
            >
              <Trash2 size={16} />
            </IconButton>
          </Tooltip>
        </div>
      </div>

      {/* Form Content Area */}
      <div className="flex-1 min-h-0 overflow-y-auto p-4 md:p-6">
        <div className="mx-auto max-w-2xl space-y-5">
          {formData.decryptUnreadable && (
            <p
              data-testid="decrypt-unreadable-warning"
              role="alert"
              className="rounded-[var(--r-sm)] bg-[var(--danger-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]"
            >
              {t('tools.password.account.decrypt_unreadable')}
            </p>
          )}
          {formData.legacyFormat && (
            <p
              data-testid="legacy-format-warning"
              role="status"
              className="rounded-[var(--r-sm)] bg-[var(--warning-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--text-primary)]"
            >
              {t('tools.password.account.legacy_format_warning')}
            </p>
          )}
          {saveStatus === 'error' && (
            <div
              data-testid="account-save-error"
              role="alert"
              className="flex items-center justify-between gap-2 rounded-[var(--r-sm)] bg-[var(--danger-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]"
            >
              <span>{t('tools.password.account.save_failed_banner')}</span>
              <Button size="sm" variant="secondary" onClick={handleRetrySave}>
                {t('tools.password.account.retry_save')}
              </Button>
            </div>
          )}
          {/* Title Header with Favicon */}
          <div className="flex items-center gap-3">
            <FaviconAvatar
              url={formData.link}
              title={formData.title}
              size={44}
            />
            <div className="flex-1 min-w-0">
              <label
                htmlFor="account-title-input"
                className="block text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)] mb-1"
              >
                {t('tools.password.account.title')}
              </label>
              <Input
                id="account-title-input"
                value={formData.title}
                disabled={!isEditing}
                onChange={(e: ChangeEvent<HTMLInputElement>) =>
                  handleFieldChange('title', e.target.value)
                }
                placeholder={t('tools.password.account.title')}
                className="text-[length:var(--text-14)] font-medium"
                data-testid="input-title"
              />
            </div>
          </div>

          {/* Group selector: the mobile sidebar hides the drag-and-drop target */}
          <div>
            <label
              htmlFor="account-group-select"
              className="block text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)] mb-1"
            >
              {t('tools.password.account.group')}
            </label>
            <Select
              id="account-group-select"
              value={formData.groupId}
              disabled={!isEditing || groupOptions.length === 0}
              onChange={(e) => handleFieldChange('groupId', e.target.value)}
              wrapperClassName="w-full"
              data-testid="input-group"
            >
              {groupOptions.map((option) => (
                <option key={option.id} value={option.id}>
                  {'\u3000'.repeat(option.depth - 1)}
                  {option.name}
                </option>
              ))}
            </Select>
          </div>

          {/* Username */}
          <div>
            <label
              htmlFor="account-username-input"
              className="block text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)] mb-1"
            >
              {t('tools.password.account.username')}
            </label>
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0">
                <Input
                  id="account-username-input"
                  value={formData.username}
                  disabled={!isEditing}
                  onChange={(e: ChangeEvent<HTMLInputElement>) =>
                    handleFieldChange('username', e.target.value)
                  }
                  placeholder={t('tools.password.account.username')}
                  data-testid="input-username"
                />
              </div>
              <Tooltip label={t('tools.password.account.copy_username')} side="left">
                <IconButton
                  label={t('tools.password.account.copy_username')}
                  size="md"
                  variant="secondary"
                  onClick={copyUsername}
                  data-testid="copy-username-btn"
                >
                  <Copy size={15} />
                </IconButton>
              </Tooltip>
            </div>
          </div>

          {/* Password */}
          <div>
            <label
              htmlFor="account-password-input"
              className="block text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)] mb-1"
            >
              {t('tools.password.account.password')}
            </label>
            <div className="flex items-center gap-2">
              <div className="relative flex-1 min-w-0">
                <Input
                  id="account-password-input"
                  type={showPassword ? 'text' : 'password'}
                  autoComplete="off"
                  spellCheck={false}
                  aria-label={t('tools.password.account.password')}
                  value={formData.password}
                  disabled={!isEditing}
                  onChange={(e: ChangeEvent<HTMLInputElement>) =>
                    handleFieldChange('password', e.target.value)
                  }
                  placeholder={t('tools.password.account.password')}
                  trailing={
                    <button
                      type="button"
                      aria-label={showPassword ? t('tools.password.account.hide_password') : t('tools.password.account.show_password')}
                      onClick={() => setShowPassword(!showPassword)}
                      className="rounded p-1 text-[var(--text-quaternary)] hover:text-[var(--text-secondary)]"
                      data-testid="toggle-password-btn"
                    >
                      {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  }
                  data-testid="input-password"
                />
              </div>

              <Tooltip label={t('tools.password.account.copy_password')} side="top">
                <IconButton
                  label={t('tools.password.account.copy_password')}
                  size="md"
                  variant="secondary"
                  onClick={copyPassword}
                  data-testid="copy-password-btn"
                >
                  <Copy size={15} />
                </IconButton>
              </Tooltip>

              <Tooltip label={t('tools.password.generator.title')} side="top">
                <IconButton
                  label={t('tools.password.generator.title')}
                  size="md"
                  variant="secondary"
                  disabled={!isEditing}
                  onClick={() => openGeneratorModal()}
                  data-testid="form-generator-btn"
                >
                  <Sparkles size={15} />
                </IconButton>
              </Tooltip>
            </div>

            {/* Password Strength Indicator */}
            <PasswordStrengthIndicator password={formData.password} />
          </div>

          {/* TOTP secret and its live code */}
          <div>
            <label
              htmlFor="account-totp-input"
              className="block text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)] mb-1"
            >
              {t('tools.password.account.totp')}
            </label>
            <Input
              id="account-totp-input"
              value={formData.totpSecret ?? ''}
              disabled={!isEditing}
              onChange={(e: ChangeEvent<HTMLInputElement>) =>
                handleFieldChange('totpSecret', e.target.value)
              }
              placeholder={t('tools.password.account.totp_placeholder')}
              autoComplete="off"
              spellCheck={false}
              aria-label={t('tools.password.account.totp')}
              data-testid="input-totp"
            />
            <TotpCodeLine
              secret={formData.totpSecret ?? ''}
              onAdvanceHotp={(nextSecret) => handleFieldChange('totpSecret', nextSecret)}
            />
            {formData.totpUnreadable && !formData.totpSecret && (
              <p
                data-testid="totp-unreadable-warning"
                role="alert"
                className="mt-1.5 rounded-[var(--r-sm)] bg-[var(--danger-soft)] px-2.5 py-1.5 text-[length:var(--text-11)] text-[var(--danger)]"
              >
                {t('tools.password.account.totp_unreadable')}
              </p>
            )}
          </div>

          {/* Website Link */}
          <div>
            <label
              htmlFor="account-link-input"
              className="block text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)] mb-1"
            >
              {t('tools.password.account.link')}
            </label>
            <div className="flex items-center gap-2">
              <div className="flex-1 min-w-0">
                <Input
                  id="account-link-input"
                  value={formData.link}
                  disabled={!isEditing}
                  onChange={(e: ChangeEvent<HTMLInputElement>) =>
                    handleFieldChange('link', e.target.value)
                  }
                  placeholder="https://..."
                  data-testid="input-link"
                />
              </div>
              <Tooltip label={t('tools.password.account.open_link')} side="left">
                <IconButton
                  label={t('tools.password.account.open_link')}
                  size="md"
                  variant="secondary"
                  onClick={openLinkInNewTab}
                  disabled={!formData.link}
                  data-testid="open-link-btn"
                >
                  <ExternalLink size={15} />
                </IconButton>
              </Tooltip>
              <Tooltip label={t('tools.password.account.open_link_copy')} side="left">
                <IconButton
                  label={t('tools.password.account.open_link_copy')}
                  size="md"
                  variant="secondary"
                  onClick={() => void handleOpenLinkAndCopy()}
                  disabled={!formData.link}
                  data-testid="open-copy-link-btn"
                >
                  <Copy size={15} />
                </IconButton>
              </Tooltip>
            </div>
          </div>

          {/* Remark / Notes */}
          <div>
            <label
              htmlFor="account-remark-input"
              className="block text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)] mb-1"
            >
              {t('tools.password.account.remark')}
            </label>
            <Textarea
              id="account-remark-input"
              rows={4}
              value={formData.remark}
              disabled={!isEditing}
              onChange={(e: ChangeEvent<HTMLTextAreaElement>) =>
                handleFieldChange('remark', e.target.value)
              }
              placeholder={t('tools.password.account.remark')}
              data-testid="input-remark"
            />
          </div>
        </div>
      </div>
      <AccountConflictDialog
        open={conflictOpen}
        saving={conflictSaving}
        onReload={() => void handleConflictReload()}
        onOverwrite={() => void handleConflictOverwrite()}
        onCopy={() => void handleConflictCopy()}
      />
    </div>
  )
}
