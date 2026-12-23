import { RefreshCw } from 'lucide-react'
import { t, type MessageKey } from '../../../../lib/i18n'
import { Button } from '../../../../components/primitives'
import type { PasswordAuditEntry } from '@shared/tools/password/types'

/** Action names the server writes; anything else is shown verbatim rather than hidden. */
const AUDIT_LABEL_KEYS: Record<string, MessageKey> = {
  unlock_ok: 'tools.password.audit.unlock_ok',
  unlock_failed: 'tools.password.audit.unlock_failed',
  reauth_ok: 'tools.password.audit.reauth_ok',
  reauth_failed: 'tools.password.audit.reauth_failed',
  reset_ok: 'tools.password.audit.reset_ok',
  reset_failed: 'tools.password.audit.reset_failed',
  wipe_ok: 'tools.password.audit.wipe_ok',
  restore_ok: 'tools.password.audit.restore_ok',
  backup_created: 'tools.password.audit.backup_created',
  backup_deleted: 'tools.password.audit.backup_deleted',
  confirm_rejected: 'tools.password.audit.confirm_rejected',
  verifier_target_changed: 'tools.password.audit.verifier_target_changed',
  verifier_retargeted: 'tools.password.audit.verifier_retargeted',
  verifier_retarget_failed: 'tools.password.audit.verifier_retarget_failed',
  verifier_switch_failed: 'tools.password.audit.verifier_switch_failed',
}

export interface AuditSectionProps {
  auditEntries: PasswordAuditEntry[]
  auditError: string | null
  isLoadingAudit: boolean
  hasMore?: boolean
  onRefresh: () => void
  onLoadMore?: () => void
}

/** Security log list with error and empty states. */
export function AuditSection({
  auditEntries,
  auditError,
  isLoadingAudit,
  hasMore = false,
  onRefresh,
  onLoadMore,
}: AuditSectionProps) {
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <span className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
            {t('tools.password.audit.title')}
          </span>
          <p className="mt-0.5 text-[length:var(--text-11)] text-[var(--text-secondary)]">
            {t('tools.password.audit.hint')}
          </p>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          icon={<RefreshCw size={12} />}
          onClick={onRefresh}
          loading={isLoadingAudit}
        >
          {t('tools.password.common.refresh')}
        </Button>
      </div>

      <div
        data-testid="password-audit-list"
        className="max-h-48 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
      >
        {auditEntries.length === 0 ? (
          <div
            role={auditError ? 'alert' : undefined}
            className="flex h-20 items-center justify-center px-4 text-center text-[length:var(--text-12)] text-[var(--text-quaternary)]"
          >
            {auditError
              ? t('tools.password.audit.load_failed_detail', { message: auditError })
              : t('tools.password.audit.empty')}
          </div>
        ) : (
          <div className="divide-y divide-[var(--border-subtle)]">
            {auditEntries.map((entry) => (
              <div
                key={entry.id}
                className="flex items-center justify-between gap-3 px-3 py-2"
                data-testid="password-audit-row"
              >
                <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">
                  {AUDIT_LABEL_KEYS[entry.action]
                    ? t(AUDIT_LABEL_KEYS[entry.action]!)
                    : entry.action}
                </span>
                <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {new Date(entry.createdAt).toLocaleString()}
                </span>
              </div>
            ))}
            {hasMore && onLoadMore && (
              <div className="p-2 text-center">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  loading={isLoadingAudit}
                  onClick={onLoadMore}
                >
                  {t('tools.password.audit.load_more')}
                </Button>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  )
}