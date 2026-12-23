import { useEffect, useRef, useState, type FormEvent } from 'react'
import { t } from '../../../lib/i18n'
import { Modal, confirm } from '../../../components/overlay'
import { Button } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { useUi } from '../../../store/ui'
import { usePasswordVaultStore } from './store'
import { passwordApi, PasswordApiError } from './api'
import { passwordErrorMessage } from './utils/password-error'
import type {
  PasswordBackupSummary,
  PasswordAuditEntry,
  PasswordSettings,
  VerifierTier,
} from '@shared/tools/password/types'
import {
  FREE_PLAN_CPU_MS,
  VERIFIER_TIERS,
  isVerifierTierCost,
} from '@shared/tools/password/types'
import { ReauthDialog } from './ReauthDialog'
import { RestoreConfirmModal, VerifierWarningModal } from './BackupConfirmModals'
import { AuditSection } from './backup/AuditSection'
import { BackupSection } from './backup/BackupSection'
import { SecuritySection } from './backup/SecuritySection'

export interface BackupSettingsModalProps {
  open?: boolean
  onClose?: () => void
}

export function BackupSettingsModal({ open, onClose }: BackupSettingsModalProps) {
  const toast = useUi((s) => s.toast)
  const storeIsOpen = usePasswordVaultStore((s) => s.isBackupSettingsOpen)
  const storeClose = usePasswordVaultStore((s) => s.closeBackupSettings)
  const refreshData = usePasswordVaultStore((s) => s.refreshData)
  const vaultState = usePasswordVaultStore((s) => s.vaultState)

  const isVisible = open !== undefined ? open : storeIsOpen
  const handleClose = onClose || storeClose

  // Backups state
  const [backups, setBackups] = useState<PasswordBackupSummary[]>([])
  const [isLoadingBackups, setIsLoadingBackups] = useState<boolean>(false)
  const [isCreatingBackup, setIsCreatingBackup] = useState<boolean>(false)
  const [isPreparingLocalBackup, setIsPreparingLocalBackup] = useState<boolean>(false)

  // Restore confirmation modal state
  const [restoreTarget, setRestoreTarget] = useState<PasswordBackupSummary | null>(null)
  const [isRestoring, setIsRestoring] = useState<boolean>(false)
  const [authorizing, setAuthorizing] = useState<{
    kind: 'restore' | 'delete' | 'restore-local'
    id?: string
    filename: string
    payload?: unknown
  } | null>(null)

  const [autoLockMinutes, setAutoLockMinutes] = useState<number>(5)
  const autoLockTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [settings, setSettings] = useState<PasswordSettings | null>(null)
  const [verifierWarning, setVerifierWarning] = useState<{ cost: number } | null>(null)
  const [verifierPrompt, setVerifierPrompt] = useState<{ cost: number } | null>(null)
  const [verifierPassword, setVerifierPassword] = useState('')
  const [verifierError, setVerifierError] = useState<string | null>(null)
  const [isSwitchingVerifier, setIsSwitchingVerifier] = useState(false)
  const verifierPollRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [auditEntries, setAuditEntries] = useState<PasswordAuditEntry[]>([])
  const [isLoadingAudit, setIsLoadingAudit] = useState(false)
  const [auditHasMore, setAuditHasMore] = useState(false)
  const [backupsError, setBackupsError] = useState<string | null>(null)
  const [settingsError, setSettingsError] = useState<string | null>(null)
  const [auditError, setAuditError] = useState<string | null>(null)

  const fetchBackups = async () => {
    setIsLoadingBackups(true)
    setBackupsError(null)
    try {
      const records = await passwordApi.getBackups()
      setBackups(records || [])
    } catch (err) {
      setBackupsError(passwordErrorMessage(err, 'tools.password.backup.load_failed'))
    } finally {
      setIsLoadingBackups(false)
    }
  }

  const fetchSettings = async () => {
    setSettingsError(null)
    try {
      const next = await passwordApi.getSettings()
      setSettings(next)
      if (next?.autoLockMinutes) {
        setAutoLockMinutes(next.autoLockMinutes)
      }
    } catch (err) {
      setSettingsError(passwordErrorMessage(err, 'tools.password.settings.load_failed'))
    }
  }

  const AUDIT_PAGE_SIZE = 20

  const fetchAudit = async (append = false) => {
    setIsLoadingAudit(true)
    setAuditError(null)
    try {
      const offset = append ? auditEntries.length : 0
      const entries = await passwordApi.getAudit(AUDIT_PAGE_SIZE + 1, offset)
      setAuditHasMore(entries.length > AUDIT_PAGE_SIZE)
      const page = entries.slice(0, AUDIT_PAGE_SIZE)
      setAuditEntries(append ? [...auditEntries, ...page] : page)
    } catch (err) {
      setAuditError(passwordErrorMessage(err, 'tools.password.audit.load_failed'))
    } finally {
      setIsLoadingAudit(false)
    }
  }

  useEffect(() => {
    if (isVisible) {
      void fetchBackups()
      void fetchSettings()
      void fetchAudit()
    }
  }, [isVisible])

  // Dragging a slider fires on every step; the write is debounced and the store is refreshed so the
  // auto-lock timer picks the new value up immediately.
  const handleAutoLockChange = (minutes: number) => {
    setAutoLockMinutes(minutes)
    if (autoLockTimerRef.current) clearTimeout(autoLockTimerRef.current)
    autoLockTimerRef.current = setTimeout(() => {
      void passwordApi
        .saveSettings({ autoLockMinutes: minutes })
        .then(() => usePasswordVaultStore.getState().loadSettings())
        .catch((err: unknown) => {
          toast({
            title: passwordErrorMessage(err, 'tools.password.backup.save_failed'),
            tone: 'danger',
          })
        })
    }, 400)
  }

  useEffect(() => {
    return () => {
      if (autoLockTimerRef.current) clearTimeout(autoLockTimerRef.current)
      if (verifierPollRef.current) clearTimeout(verifierPollRef.current)
    }
  }, [])

  const measuredFor = (cost: number): number | null => {
    const value = settings?.verifierSamples[String(cost)]
    return typeof value === 'number' && value > 0 ? value : null
  }

  /**
   * A tier whose measured verify time exceeds the Free plan's 10 ms CPU budget would make every
   * unlock fail there, so the reader is made to say so out loud before the request is sent. A tier
   * that has never been measured on this deployment is treated the same way for the two expensive
   * ones: the screen would otherwise promise a number it does not have.
   */
  const tierNeedsWarning = (cost: number): boolean => {
    // The low tier is milliseconds to verify, but it also lowers the offline guessing cost of the
    // verifier by orders of magnitude, so it never switches silently.
    if (cost <= VERIFIER_TIERS.low) return true
    const measured = measuredFor(cost)
    if (measured !== null) return measured > FREE_PLAN_CPU_MS
    return cost > VERIFIER_TIERS.low
  }

  const handleSelectVerifierTier = (tier: VerifierTier) => {
    const cost = VERIFIER_TIERS[tier]
    if (!isVerifierTierCost(cost)) return
    if (settings && cost === settings.verifierCost) return

    if (tierNeedsWarning(cost)) {
      setVerifierWarning({ cost })
      return
    }

    setVerifierError(null)
    setVerifierPassword('')
    setVerifierPrompt({ cost })
  }

  const submitVerifierSwitch = async (event?: FormEvent) => {
    event?.preventDefault()
    if (isSwitchingVerifier || !verifierPrompt) return
    if (!verifierPassword) {
      setVerifierError(t('tools.password.door.placeholder'))
      return
    }

    setIsSwitchingVerifier(true)
    setVerifierError(null)
    try {
      const result = await passwordApi.setVerifierCost(verifierPrompt.cost, verifierPassword)
      setVerifierPassword('')
      setVerifierPrompt(null)
      toast({
        title:
          result.applied === 'deferred'
            ? t('tools.password.settings.switch_deferred')
            : t('tools.password.settings.switch_done', { cost: String(result.storedCost) }),
        tone: 'success',
      })
      await fetchSettings()
      // The stronger tier finishes after the response; one re-read is enough to show its measurement.
      if (result.applied === 'deferred') {
        if (verifierPollRef.current) clearTimeout(verifierPollRef.current)
        verifierPollRef.current = setTimeout(() => void fetchSettings(), 4000)
      }
      void fetchAudit()
    } catch (err) {
      setVerifierError(
        err instanceof PasswordApiError && err.code === 'wrong_password'
          ? t('tools.password.door.fail')
          : passwordErrorMessage(err, 'tools.password.settings.switch_failed'),
      )
    } finally {
      setIsSwitchingVerifier(false)
    }
  }

  // Handle create cloud backup
  const handleCreateCloudBackup = async () => {
    setIsCreatingBackup(true)
    try {
      await passwordApi.createBackup()
      toast({
        title: t('tools.password.backup.created'),
        tone: 'success',
      })
      await fetchBackups()
    } catch (err) {
      toast({
        title: passwordErrorMessage(err, 'tools.password.backup.create_failed'),
        tone: 'danger',
      })
    } finally {
      setIsCreatingBackup(false)
    }
  }

  // Handle local JSON download. The snapshot is assembled on the server from the whole vault, so it
// can never be truncated by the paged list the browser happens to hold.
  const handleDownloadLocalBackup = async () => {
    if (isPreparingLocalBackup) return
    setIsPreparingLocalBackup(true)
    try {
      const backupData = await passwordApi.exportLocalBackup()
      const jsonStr = JSON.stringify(backupData, null, 2)
      const blob = new Blob([jsonStr], { type: 'application/json' })
      const url = URL.createObjectURL(blob)
      const filename = `inkstone_password_backup_${Date.now()}.json`

      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)

      toast({
        title: t('tools.password.backup.download_local_ok'),
        tone: 'success',
      })
    } catch (err) {
      toast({
        title: passwordErrorMessage(err, 'tools.password.backup.download_local_failed'),
        tone: 'danger',
      })
    } finally {
      setIsPreparingLocalBackup(false)
    }
  }

  // Handle confirm restore
  const handleExecuteRestore = () => {
    if (!restoreTarget) return
    const target = restoreTarget
    setRestoreTarget(null)
    // The restore itself waits for the master password; the token is what the route checks.
    setAuthorizing({ kind: 'restore', id: target.id, filename: target.filename })
  }

  // Handle delete backup
  const handleDeleteBackup = (record: PasswordBackupSummary) => {
    setAuthorizing({ kind: 'delete', id: record.id, filename: record.filename })
  }

  const handleAuthorized = async (confirmToken: string) => {
    const action = authorizing
    if (!action) return

    if (action.kind === 'restore-local') {
      setIsRestoring(true)
      try {
        await passwordApi.restoreLocalBackup(action.payload, confirmToken, vaultState?.updatedAt)
        await refreshData()
        toast({ title: t('tools.password.backup.restore_local_done'), tone: 'success' })
        setAuthorizing(null)
        handleClose()
      } catch (err) {
        toast({
          title: passwordErrorMessage(err, 'tools.password.backup.restore_failed'),
          tone: 'danger',
        })
      } finally {
        setIsRestoring(false)
      }
      return
    }

    if (action.kind === 'restore' && action.id) {
      setIsRestoring(true)
      try {
        await passwordApi.restoreBackup(action.id, confirmToken, vaultState?.updatedAt)
        await refreshData()
        toast({
          title: t('tools.password.backup.restored'),
          tone: 'success',
        })
        setAuthorizing(null)
        handleClose()
      } catch (err) {
        toast({
          title: passwordErrorMessage(err, 'tools.password.backup.restore_failed'),
          tone: 'danger',
        })
      } finally {
        setIsRestoring(false)
      }
      return
    }

    if (!action.id) return
    try {
      await passwordApi.deleteBackup(action.id, confirmToken)
      setBackups((prev) => prev.filter((backup) => backup.id !== action.id))
      toast({
        title: t('tools.password.backup.deleted'),
        tone: 'success',
      })
    } catch (err) {
      toast({
        title: passwordErrorMessage(err, 'tools.password.backup.delete_failed'),
        tone: 'danger',
      })
    } finally {
      setAuthorizing(null)
    }
  }

  const handleLocalRestoreFile = async (file: File) => {
    try {
      const parsed = JSON.parse(await file.text()) as {
        _backup_info?: unknown
        data?: { groups?: unknown; accounts?: unknown }
      }
      if (
        !parsed ||
        typeof parsed !== 'object' ||
        !parsed.data ||
        !Array.isArray(parsed.data.groups) ||
        !Array.isArray(parsed.data.accounts)
      ) {
        throw new Error(t('tools.password.backup.restore_local_invalid'))
      }
      const ok = await confirm({
        title: t('tools.password.backup.restore_local'),
        description: t('tools.password.backup.restore_local_confirm_counts', {
          groups: String(parsed.data.groups.length),
          accounts: String(parsed.data.accounts.length),
        }),
        tone: 'danger',
        confirmLabel: t('tools.password.backup.restore'),
        cancelLabel: t('common.cancel'),
      })
      if (!ok) return
      setAuthorizing({ kind: 'restore-local', filename: file.name, payload: parsed })
    } catch (err) {
      const invalidMessage = t('tools.password.backup.restore_local_invalid')
      toast({
        title:
          err instanceof PasswordApiError
            ? passwordErrorMessage(err, 'tools.password.backup.restore_local_invalid')
            : err instanceof Error
              ? err.message
              : invalidMessage,
        tone: 'danger',
      })
    }
  }

  return (
    <>
      <Modal
        open={isVisible}
        onClose={handleClose}
        title={t('tools.password.backup.title')}
        width={680}
      >
        <div className="flex flex-col gap-5 text-[var(--text-primary)]">
          <BackupSection
            backups={backups}
            backupsError={backupsError}
            isLoadingBackups={isLoadingBackups}
            isCreatingBackup={isCreatingBackup}
            isPreparingLocalBackup={isPreparingLocalBackup}
            onRefresh={() => void fetchBackups()}
            onCreateCloudBackup={() => void handleCreateCloudBackup()}
            onDownloadLocalBackup={() => void handleDownloadLocalBackup()}
            onLocalRestoreFile={(file) => void handleLocalRestoreFile(file)}
            onRestore={setRestoreTarget}
            onDelete={handleDeleteBackup}
          />
          <SecuritySection
            autoLockMinutes={autoLockMinutes}
            settings={settings}
            settingsError={settingsError}
            isSwitchingVerifier={isSwitchingVerifier}
            onAutoLockChange={handleAutoLockChange}
            onSelectVerifierTier={(tier) => handleSelectVerifierTier(tier)}
          />
          <AuditSection
            auditEntries={auditEntries}
            auditError={auditError}
            isLoadingAudit={isLoadingAudit}
            hasMore={auditHasMore}
            onRefresh={() => void fetchAudit()}
            onLoadMore={() => void fetchAudit(true)}
          />
        </div>
      </Modal>

      {/* Restore Confirmation Modal */}
      <RestoreConfirmModal
        target={restoreTarget}
        restoring={isRestoring}
        onCancel={() => setRestoreTarget(null)}
        onConfirm={handleExecuteRestore}
      />

      <ReauthDialog
        open={Boolean(authorizing)}
        onClose={() => setAuthorizing(null)}
        onAuthorized={(token) => void handleAuthorized(token)}
        action={
          authorizing?.kind === 'delete'
            ? 'backup-delete'
            : authorizing?.kind === 'restore'
              ? 'backup-restore'
              : 'restore-local'
        }
        targetId={authorizing?.kind === 'restore' || authorizing?.kind === 'delete' ? authorizing.id : undefined}
        description={
          authorizing
            ? t(
                authorizing.kind === 'delete'
                  ? 'tools.password.backup.delete_confirm'
                  : 'tools.password.backup.restore_confirm',
                { filename: authorizing.filename },
              )
            : undefined
        }
      />

      <VerifierWarningModal
        warning={verifierWarning}
        storedCost={settings?.verifierStoredCost ?? VERIFIER_TIERS.standard}
        onCancel={() => setVerifierWarning(null)}
        onConfirm={(cost) => {
          setVerifierError(null)
          setVerifierPassword('')
          setVerifierPrompt({ cost })
        }}
      />


      {/* The verifier switch needs the password itself, not a confirmation token: the server rehashes
          from the password it has just verified, so the stored digest can never describe another one. */}
      <Modal
        open={Boolean(verifierPrompt)}
        onClose={() => {
          setVerifierPassword('')
          setVerifierError(null)
          setVerifierPrompt(null)
        }}
        title={t('tools.password.settings.switch_title')}
        width={420}
        dismissible={!isSwitchingVerifier}
      >
        <form onSubmit={(event) => void submitVerifierSwitch(event)} className="space-y-4 pt-1">
          <p className="text-[length:var(--text-13)] leading-relaxed text-[var(--text-secondary)]">
            {t('tools.password.settings.switch_prompt', {
              from: String(settings?.verifierCost ?? VERIFIER_TIERS.standard),
              to: String(verifierPrompt?.cost ?? 0),
            })}
          </p>

          <Input
            data-testid="password-verifier-password"
            type="password"
            autoComplete="current-password"
            spellCheck={false}
            autoFocus
            value={verifierPassword}
            onChange={(event) => {
              setVerifierPassword(event.target.value)
              if (verifierError) setVerifierError(null)
            }}
            placeholder={t('tools.password.door.placeholder')}
            aria-label={t('tools.password.settings.switch_title')}
            aria-invalid={Boolean(verifierError)}
          />

          {verifierError && (
            <div
              data-testid="password-verifier-error"
              role="alert"
              className="rounded-[var(--r-sm)] bg-[var(--danger-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]"
            >
              {verifierError}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2">
            <Button
              type="button"
              variant="ghost"
              onClick={() => {
                setVerifierPassword('')
                setVerifierError(null)
                setVerifierPrompt(null)
              }}
              disabled={isSwitchingVerifier}
            >
              {t('common.cancel')}
            </Button>
            <Button
              data-testid="password-verifier-submit"
              type="submit"
              variant="primary"
              loading={isSwitchingVerifier}
            >
              {t('tools.password.settings.switch_submit')}
            </Button>
          </div>
        </form>
      </Modal>
    </>
  )
}

