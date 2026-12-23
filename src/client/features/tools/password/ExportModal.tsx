import { useEffect, useState } from 'react'
import { Download, Lock, AlertCircle } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { Modal } from '../../../components/overlay'
import { Button } from '../../../components/primitives'
import { Input, Checkbox, Segmented, Select } from '../../../components/form'
import { useUi } from '../../../store/ui'
import { usePasswordVaultStore } from './store'
import { toCSV } from '@shared/tools/password/csv-parser'
import { PasswordApiError, passwordApi } from './api'
import { passwordErrorMessage } from './utils/password-error'
import type { PasswordGroup } from '@shared/tools/password/types'

export type ExportFormat = 'csv' | 'txt'

export interface ExportModalProps {
  open?: boolean
  onClose?: () => void
  group?: PasswordGroup | null
}

function getGroupAndDescendantIds(groupId: string, groups: PasswordGroup[]): Set<string> {
  const result = new Set<string>([groupId])
  let changed = true
  while (changed) {
    changed = false
    for (const g of groups) {
      if (g.parentId && result.has(g.parentId) && !result.has(g.id)) {
        result.add(g.id)
        changed = true
      }
    }
  }
  return result
}

export function ExportModal({ open, onClose, group }: ExportModalProps) {
  const toast = useUi((s) => s.toast)
  const storeIsOpen = usePasswordVaultStore((s) => s.isExportModalOpen)
  const storeClose = usePasswordVaultStore((s) => s.closeExportModal)
  const storeTargetGroup = usePasswordVaultStore((s) => s.targetGroupForExportImport)
  const groups = usePasswordVaultStore((s) => s.groups)
  const ensureAllAccounts = usePasswordVaultStore((s) => s.ensureAllAccounts)

  const isVisible = open !== undefined ? open : storeIsOpen
  const handleClose = () => {
    // Closing without exporting must not leave the master password in a mounted component.
    setPasswordInput('')
    ;(onClose ?? storeClose)()
  }
  const activeGroup = group !== undefined ? group : storeTargetGroup

  const [passwordInput, setPasswordInput] = useState<string>('')
  const [includeSubgroups, setIncludeSubgroups] = useState<boolean>(true)
  const [format, setFormat] = useState<ExportFormat>('csv')
  const [selectedGroupId, setSelectedGroupId] = useState<string>(activeGroup?.id || 'all')

  const [isExporting, setIsExporting] = useState<boolean>(false)
  const [errorMsg, setErrorMsg] = useState<string>('')

  // Export writes every row of the chosen scope, which the paged list may not have fetched yet.
  // The await is repeated inside handleExport; this prefetch only warms the vault when it opens.
  useEffect(() => {
    if (!isVisible) return
    void ensureAllAccounts().catch((err: unknown) => {
      setErrorMsg(passwordErrorMessage(err, 'tools.password.common.load_all_failed'))
    })
  }, [isVisible, ensureAllAccounts])

  // Verify master password against the server, which holds the verifier and the rate limit. The
  // previous check compared the input with a plaintext copy kept in the store — theatre that also
  // meant the password sat in memory.
  const verifyIdentity = async (): Promise<boolean> => {
    if (!passwordInput) {
      setErrorMsg(t('tools.password.export.input_password'))
      return false
    }

    try {
      await passwordApi.unlock(passwordInput)
      return true
    } catch (err) {
      setErrorMsg(
        err instanceof PasswordApiError && err.code === 'wrong_password'
          ? t('tools.password.door.fail')
          : passwordErrorMessage(err, 'tools.password.door.fail'),
      )
      return false
    }
  }

  const handleExport = async () => {
    setErrorMsg('')
    if (!(await verifyIdentity())) {
      return
    }

    setIsExporting(true)
    try {
      // The whole vault must be fetched and decrypted before selecting rows; resolving only means the
      // decryption chunks have all been published to the store.
      await ensureAllAccounts()
      const snapshot = usePasswordVaultStore.getState()
      const currentGroups = snapshot.groups
      const currentAccounts = snapshot.accounts
      const currentDecrypted = snapshot.decryptedAccounts

      // 1. Determine accounts to export
      let targetIds: Set<string> | null = null
      if (selectedGroupId !== 'all') {
        if (includeSubgroups) {
          targetIds = getGroupAndDescendantIds(selectedGroupId, currentGroups)
        } else {
          targetIds = new Set([selectedGroupId])
        }
      }

      const rawAccounts = currentAccounts.filter((a) => !targetIds || targetIds.has(a.groupId))
      if (rawAccounts.length === 0) {
        setErrorMsg(t('tools.password.export.no_accounts'))
        return
      }
      const unreadable = rawAccounts.filter((a) => {
        const dec = currentDecrypted[a.id]
        return !dec || dec.decryptUnreadable
      })
      if (unreadable.length > 0) {
        setErrorMsg(
          t('tools.password.export.unreadable', { count: String(unreadable.length) }),
        )
        return
      }
      const resolvedAccounts = rawAccounts.map((a) => {
        const dec = currentDecrypted[a.id]!
        return {
          title: dec.title,
          username: dec.username,
          password: dec.password,
          link: dec.link,
          remark: dec.remark,
          totp: dec.totpSecret,
        }
      })
      if (resolvedAccounts.length === 0) {
        setErrorMsg(t('tools.password.export.no_accounts'))
        return
      }

      // 2. Format content
      let content = ''
      if (format === 'csv') {
        content = toCSV(resolvedAccounts)
      } else {
        content = resolvedAccounts
          .map((a) => {
            const lines = [
              `${t('tools.password.account.title')}: ${a.title}`,
              `${t('tools.password.account.username')}: ${a.username}`,
              `${t('tools.password.account.password')}: ${a.password}`,
              `${t('tools.password.account.link')}: ${a.link}`,
              `${t('tools.password.account.remark')}: ${a.remark}`,
            ]
            if (a.totp) lines.push(`TOTP: ${a.totp}`)
            return lines.join('\n')
          })
          .join('\n\n--------------------------------------------------\n\n')
      }

      // 3. Trigger browser download. The plaintext never leaves this tab: the server only stores
      // ciphertext, and there is no export object for anyone to retrieve afterwards.
      const mime = format === 'csv' ? 'text/csv;charset=utf-8;' : 'text/plain;charset=utf-8;'
      const blob = new Blob([content], { type: mime })
      const url = URL.createObjectURL(blob)
      const filename = `inkstone_password_export_${Date.now()}.${format}`

      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      document.body.removeChild(a)
      URL.revokeObjectURL(url)

      toast({
        title: t('tools.password.export.success'),
        tone: 'success',
      })
      setPasswordInput('')
      handleClose()
    } catch (err) {
      setErrorMsg(passwordErrorMessage(err, 'tools.password.export.failed'))
    } finally {
      setIsExporting(false)
    }
  }

  return (
    <Modal
      open={isVisible}
      onClose={handleClose}
      title={t('tools.password.export.title')}
      width={520}
      dismissible={!isExporting}
    >
      <div className="flex flex-col gap-4 text-[var(--text-primary)]">
        {/* Verification section */}
        <div className="flex flex-col gap-1.5">
          <label
            htmlFor="export-master-password"
            className="flex items-center gap-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]"
          >
            <Lock size={13} />
            <span>{t('tools.password.export.verify_pass')}</span>
          </label>
          <Input
            id="export-master-password"
            type="password"
            autoComplete="current-password"
            spellCheck={false}
            value={passwordInput}
            onChange={(e) => setPasswordInput(e.target.value)}
            placeholder={t('tools.password.door.placeholder')}
            className="h-9 text-[length:var(--text-13)]"
            autoFocus
          />
        </div>

        {errorMsg && (
          <div className="flex items-center gap-2 rounded-[var(--r-md)] bg-[var(--danger-soft)] p-2.5 text-[length:var(--text-12)] text-[var(--danger)]">
            <AlertCircle size={15} />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Group scope */}
        <div className="flex flex-col gap-1.5">
          <span className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {t('tools.password.export.scope')}
          </span>
          <Select
            value={selectedGroupId}
            onChange={(e) => setSelectedGroupId(e.target.value)}
            className="h-8 text-[length:var(--text-12)]"
          >
            <option value="all">{t('tools.password.export.all_accounts')}</option>
            {groups.map((g) => (
              <option key={g.id} value={g.id}>
                {t('tools.password.export.group_prefix', { name: g.name })}
              </option>
            ))}
          </Select>
        </div>

        {/* Subgroups option */}
        {selectedGroupId !== 'all' && (
          <label className="flex items-center gap-2 text-[length:var(--text-12)] text-[var(--text-secondary)] cursor-pointer">
            <Checkbox checked={includeSubgroups} onChange={setIncludeSubgroups} />
            <span>{t('tools.password.export.include_subgroups')}</span>
          </label>
        )}

        {/* Format Selection */}
        <div className="flex flex-col gap-1.5">
          <span className="text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
            {t('tools.password.export.format')}
          </span>
          <Segmented<ExportFormat>
            value={format}
            onChange={setFormat}
            options={[
              { value: 'csv', label: t('tools.password.export.format_csv') },
              { value: 'txt', label: t('tools.password.export.format_txt') },
            ]}
          />
        </div>

        {/* Actions */}
        <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
          <Button
            type="button"
            variant="ghost"
            onClick={handleClose}
            disabled={isExporting}
          >
            {t('common.cancel')}
          </Button>
          <Button
            type="button"
            variant="primary"
            onClick={handleExport}
            loading={isExporting}
            icon={<Download size={14} />}
          >
            {t('tools.password.export.download')}
          </Button>
        </div>
      </div>
    </Modal>
  )
}
