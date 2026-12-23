import { useId, useRef, useState } from 'react'
import { Download } from 'lucide-react'
import type { GithubRepo } from '@shared/development/github/types'
import { t } from '../../../../lib/i18n'
import { isImeComposing, isEnterKey } from '../../../../lib/ime'
import { githubApi } from '../api'
import { parseRepoInput } from '../routes'
import { MAX_BACKUP_BYTES, parseLibraryBackup, type LibraryBackup, type LibraryImportMode } from '../lib/library-backup'
import { Button } from '../../../../components/primitives'
import { Input, Segmented, Textarea } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'

function backupErrorKey(error: unknown): Parameters<typeof t>[0] {
  const message = error instanceof Error ? error.message : ''
  if (message === 'backup_too_large') return 'development.github.repos.backup_too_large'
  if (message === 'backup_invalid_json' || message.startsWith('backup_invalid:')) return 'development.github.repos.backup_invalid'
  return 'development.github.repos.backup_failed'
}

export function RepoImportDialog({
  open,
  onClose,
  onImport,
  onImportBackup,
}: {
  open: boolean
  onClose: () => void
  onImport: (repo: GithubRepo) => void | Promise<void | boolean>
  onImportBackup?: (backup: LibraryBackup, mode: LibraryImportMode) => Promise<boolean>
}) {
  const [kind, setKind] = useState<'repo' | 'backup'>('repo')
  const [value, setValue] = useState('')
  const [backupText, setBackupText] = useState('')
  const [strategy, setStrategy] = useState<LibraryImportMode>('merge')
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const errorId = useId()
  const fileRef = useRef<HTMLInputElement>(null)
  const close = () => {
    if (loading) return
    setError(null)
    onClose()
  }
  const importRepo = async () => {
    const fullName = parseRepoInput(value)
    if (!fullName) {
      setError(t('development.github.repos.import_invalid'))
      return
    }
    setLoading(true)
    setError(null)
    try {
      const repo = await githubApi.repoLookup(fullName)
      const outcome = await onImport(repo)
      if (outcome === false) {
        setError(t('development.github.repos.import_failed'))
        return
      }
      setValue('')
      onClose()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('development.github.repos.import_failed'))
    } finally {
      setLoading(false)
    }
  }
  const importBackup = async () => {
    if (!onImportBackup || !backupText.trim()) return
    setLoading(true)
    setError(null)
    try {
      const backup = parseLibraryBackup(backupText)
      const saved = await onImportBackup(backup, strategy)
      if (!saved) {
        setError(t('development.github.repos.backup_failed'))
        return
      }
      setBackupText('')
      onClose()
    } catch (cause) {
      setError(t(backupErrorKey(cause)))
    } finally {
      setLoading(false)
    }
  }
  const chooseFile = async (file: File | null) => {
    if (!file) return
    setError(null)
    if (file.size > MAX_BACKUP_BYTES) {
      setError(t('development.github.repos.backup_too_large'))
      return
    }
    try {
      setBackupText(await file.text())
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : t('development.github.repos.backup_invalid'))
    }
  }
  const submit = () => (kind === 'repo' ? importRepo() : importBackup())
  const canSubmit = kind === 'repo' ? Boolean(value.trim()) : Boolean(onImportBackup && backupText.trim())
  return (
    <Modal
      open={open}
      onClose={close}
      title={<span className="inline-flex items-center gap-2"><Download size={15} />{t('development.github.repos.import_title')}</span>}
      description={kind === 'repo' ? t('development.github.repos.import_desc') : t('development.github.repos.backup_desc')}
      width={520}
      footer={<><Button variant="secondary" onClick={close} disabled={loading}>{t('common.cancel')}</Button><Button onClick={() => void submit()} disabled={loading || !canSubmit} loading={loading}><Download size={13} />{loading ? t('development.github.repos.importing') : t('development.github.repos.import_repo')}</Button></>}
    >
      <div className="space-y-3">
        <Segmented
          value={kind}
          onChange={(next) => { setKind(next); setError(null) }}
          label={t('development.github.repos.import_title')}
          options={[
            { value: 'repo', label: t('development.github.repos.import_mode_repo') },
            { value: 'backup', label: t('development.github.repos.import_mode_backup') },
          ]}
        />
        {kind === 'repo' ? (
          <Input aria-label={t('development.github.repos.import_label')} value={value} onChange={(event) => { setValue(event.target.value); setError(null) }} placeholder={t('development.github.repos.import_placeholder')} aria-invalid={Boolean(error)} aria-describedby={error ? errorId : undefined} onKeyDown={(event) => { if (isImeComposing(event)) return; if (isEnterKey(event) && value.trim() && !loading) { event.preventDefault(); void importRepo() } }} autoFocus />
        ) : (
          <>
            <Segmented
              value={strategy}
              onChange={setStrategy}
              label={t('development.github.repos.backup_strategy')}
              options={[
                { value: 'merge', label: t('development.github.repos.backup_merge') },
                { value: 'only-new', label: t('development.github.repos.backup_only_new') },
                { value: 'replace', label: t('development.github.repos.backup_replace') },
              ]}
            />
            <Textarea
              aria-label={t('development.github.repos.backup_label')}
              value={backupText}
              onChange={(event) => { setBackupText(event.target.value); setError(null) }}
              placeholder={t('development.github.repos.backup_placeholder')}
              aria-invalid={Boolean(error)}
              aria-describedby={error ? errorId : undefined}
              rows={6}
              className="font-mono text-[length:var(--text-11)]"
            />
            <input ref={fileRef} type="file" accept=".json,application/json" className="sr-only" onChange={(event) => { void chooseFile(event.target.files?.[0] ?? null); event.target.value = '' }} />
            <Button variant="secondary" size="sm" disabled={loading} onClick={() => fileRef.current?.click()}>{t('development.github.repos.backup_choose')}</Button>
          </>
        )}
        {error && <p id={errorId} className="text-[length:var(--text-11)] text-[var(--danger)]" role="alert">{error}</p>}
      </div>
    </Modal>
  )
}