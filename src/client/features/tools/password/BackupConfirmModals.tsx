import { AlertTriangle } from 'lucide-react'
import { FREE_PLAN_CPU_MS, VERIFIER_TIERS, type PasswordBackupSummary } from '@shared/tools/password/types'
import { t } from '../../../lib/i18n'
import { Modal } from '../../../components/overlay'
import { Button } from '../../../components/primitives'

export function RestoreConfirmModal({ target, restoring, onCancel, onConfirm }: {
  target: PasswordBackupSummary | null
  restoring: boolean
  onCancel: () => void
  onConfirm: () => void
}) {
  return (
      <Modal
        open={Boolean(target)}
        onClose={onCancel}
        title={t('tools.password.backup.confirm_restore_title')}
        width={420}
        dismissible={!restoring}
      >
        <div className="flex flex-col gap-4 text-[var(--text-primary)]">
          <div className="flex items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--warning-soft)] text-[var(--warning)]">
              <AlertTriangle size={18} />
            </div>
            <div>
              <p className="text-[length:var(--text-13)] leading-relaxed text-[var(--text-secondary)]">
                {t('tools.password.backup.restore_confirm')}
              </p>
              {target && (
                <p className="mt-2 text-[length:var(--text-11)] text-[var(--text-tertiary)] font-mono">
                  {t('tools.password.backup.restore_target_version', {
                    filename: target.filename,
                    date: new Date(target.createdAt).toLocaleString(),
                  })}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-[var(--border-subtle)]">
            <Button
              type="button"
              variant="ghost"
              onClick={onCancel}
              disabled={restoring}
            >
              {t('common.cancel')}
            </Button>
            <Button
              type="button"
              variant="danger"
              onClick={onConfirm}
              loading={restoring}
            >
              {t('tools.password.backup.restore')}
            </Button>
          </div>
        </div>
      </Modal>
  )
}

export function VerifierWarningModal({ warning, storedCost, onCancel, onConfirm }: {
  warning: { cost: number } | null
  storedCost: number
  onCancel: () => void
  onConfirm: (cost: number) => void
}) {
  const isLowTier = Boolean(warning && warning.cost <= VERIFIER_TIERS.low)
  return (
      <Modal
        open={Boolean(warning)}
        onClose={onCancel}
        title={t('tools.password.settings.warn_title')}
        width={420}
      >
        <div className="flex flex-col gap-4 text-[var(--text-primary)]">
          <div className="flex items-start gap-3">
            <div className="flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--warning-soft)] text-[var(--warning)]">
              <AlertTriangle size={18} />
            </div>
            <div>
              <p className="text-[length:var(--text-13)] leading-relaxed text-[var(--text-secondary)]">
                {isLowTier
                  ? t('tools.password.settings.warn_low_desc', {
                      cost: String(warning?.cost ?? VERIFIER_TIERS.low),
                    })
                  : t('tools.password.settings.warn_desc', {
                      limit: String(FREE_PLAN_CPU_MS),
                    })}
              </p>
              {warning && (
                <p className="mt-2 text-[length:var(--text-11)] font-mono text-[var(--text-tertiary)]">
                  {t('tools.password.settings.effective', {
                    target: String(warning.cost),
                    stored: String(storedCost),
                  })}
                </p>
              )}
            </div>
          </div>

          <div className="flex items-center justify-end gap-2 border-t border-[var(--border-subtle)] pt-2">
            <Button type="button" variant="ghost" onClick={onCancel}>
              {t('common.cancel')}
            </Button>
            <Button
              data-testid="password-verifier-warn-confirm"
              type="button"
              variant="danger"
              onClick={() => { if (warning) onConfirm(warning.cost) }}
            >
              {t('tools.password.settings.warn_confirm')}
            </Button>
          </div>
        </div>
      </Modal>
  )
}
