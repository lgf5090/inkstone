import { Cloud, Download, RefreshCw, RotateCcw, Trash2, Upload } from 'lucide-react'
import { t } from '../../../../lib/i18n'
import { Button } from '../../../../components/primitives'
import type { PasswordBackupSummary } from '@shared/tools/password/types'

export interface BackupSectionProps {
  backups: PasswordBackupSummary[]
  backupsError: string | null
  isLoadingBackups: boolean
  isCreatingBackup: boolean
  isPreparingLocalBackup: boolean
  onRefresh: () => void
  onCreateCloudBackup: () => void
  onDownloadLocalBackup: () => void
  onLocalRestoreFile: (file: File) => void
  onRestore: (record: PasswordBackupSummary) => void
  onDelete: (record: PasswordBackupSummary) => void
}

/** Cloud snapshot actions and the list of stored snapshots. */
export function BackupSection({
  backups,
  backupsError,
  isLoadingBackups,
  isCreatingBackup,
  isPreparingLocalBackup,
  onRefresh,
  onCreateCloudBackup,
  onDownloadLocalBackup,
  onLocalRestoreFile,
  onRestore,
  onDelete,
}: BackupSectionProps) {
  return (
    <>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--r-lg)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-4">
        <div>
          <h4 className="text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
            {t('tools.password.backup.snapshot_ops')}
          </h4>
          <p className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-secondary)]">
            {t('tools.password.backup.snapshot_desc')}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            type="button"
            variant="secondary"
            size="sm"
            icon={<Download size={14} />}
            onClick={onDownloadLocalBackup}
            loading={isPreparingLocalBackup}
          >
            {t('tools.password.backup.download')}
          </Button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-[var(--r-md)] border border-[var(--border-subtle)] px-3 py-1.5 text-[length:var(--text-12)] font-medium text-[var(--text-secondary)] transition-colors hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]">
            <Upload size={14} aria-hidden="true" />
            <span>{t('tools.password.backup.restore_local')}</span>
            <input
              type="file"
              accept=".json,application/json"
              className="sr-only"
              data-testid="backup-local-input"
              onChange={(event) => {
                const file = event.target.files?.[0]
                if (file) onLocalRestoreFile(file)
                event.currentTarget.value = ''
              }}
            />
          </label>
          <Button
            type="button"
            variant="primary"
            size="sm"
            icon={<Cloud size={14} />}
            onClick={onCreateCloudBackup}
            loading={isCreatingBackup}
          >
            {t('tools.password.backup.now')}
          </Button>
        </div>
      </div>

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between">
          <span className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
            {t('tools.password.backup.history')}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            icon={<RefreshCw size={12} />}
            onClick={onRefresh}
            loading={isLoadingBackups}
          >
            {t('tools.password.common.refresh')}
          </Button>
        </div>

        <div className="max-h-56 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
          {backups.length === 0 ? (
            <div
              role={backupsError ? 'alert' : undefined}
              className="flex h-32 items-center justify-center px-4 text-center text-[length:var(--text-12)] text-[var(--text-quaternary)]"
            >
              {isLoadingBackups
                ? t('tools.password.backup.loading_history')
                : backupsError
                  ? t('tools.password.backup.load_failed_detail', { message: backupsError })
                  : t('tools.password.backup.no_history')}
            </div>
          ) : (
            <div className="divide-y divide-[var(--border-subtle)]">
              {backups.map((rec) => (
                <div
                  key={rec.id}
                  className="flex items-center justify-between gap-3 p-3 hover:bg-[var(--bg-hover)]"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="font-mono text-[length:var(--text-12)] font-medium text-[var(--text-primary)] truncate">
                        {rec.filename}
                      </span>
                      <span className="rounded bg-[var(--bg-sunken)] px-1.5 py-0.5 text-[length:var(--text-10)] text-[var(--text-tertiary)] uppercase">
                        {rec.type}
                      </span>
                    </div>
                    <div className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                      {`${new Date(rec.createdAt).toLocaleString()} • ${(rec.size / 1024).toFixed(1)} KB`}
                    </div>
                  </div>

                  <div className="flex items-center gap-1.5 shrink-0">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      icon={<RotateCcw size={13} />}
                      onClick={() => onRestore(rec)}
                    >
                      {t('tools.password.backup.restore')}
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      icon={<Trash2 size={13} className="text-[var(--danger)]" />}
                      onClick={() => onDelete(rec)}
                      aria-label={t('tools.password.backup.delete_snapshot')}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </>
  )
}