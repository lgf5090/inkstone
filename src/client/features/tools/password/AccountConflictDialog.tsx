import { Modal } from '../../../components/overlay'
import { Button, Spinner } from '../../../components/primitives'
import { t } from '../../../lib/i18n'

export interface AccountConflictDialogProps {
  open: boolean
  saving: boolean
  onReload: () => void
  onOverwrite: () => void
  onCopy: () => void
}

export function AccountConflictDialog({
  open,
  saving,
  onReload,
  onOverwrite,
  onCopy,
}: AccountConflictDialogProps) {
  return (
    <Modal
      open={open}
      onClose={() => undefined}
      dismissible={false}
      title={t('tools.password.account.conflict_title')}
      description={t('tools.password.account.conflict_desc')}
      width={460}
      footer={
        <div className="flex flex-wrap items-center justify-end gap-2">
          <Button variant="ghost" onClick={onCopy} disabled={saving}>
            {t('tools.password.account.conflict_copy')}
          </Button>
          <Button variant="secondary" onClick={onReload} disabled={saving}>
            {t('tools.password.account.conflict_reload')}
          </Button>
          <Button variant="primary" onClick={onOverwrite} disabled={saving}>
            {saving ? <Spinner size={13} className="mr-1.5" /> : null}
            {t('tools.password.account.conflict_overwrite')}
          </Button>
        </div>
      }
    >
      <p className="text-[length:var(--text-12)] text-[var(--text-secondary)]">
        {t('tools.password.account.save_failed_banner')}
      </p>
    </Modal>
  )
}