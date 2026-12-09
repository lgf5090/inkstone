import { t } from '../../../lib/i18n'
import { Kbd } from '../../../components/primitives'
import { Modal } from '../../../components/overlay'
import { STUDIO_SHORTCUT_GROUPS } from './shortcuts'

export interface ShortcutHelpDialogProps {
  open: boolean
  onClose: () => void
}

export function ShortcutHelpDialog({ open, onClose }: ShortcutHelpDialogProps) {
  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('development.database.shortcuts.title')}
      description={t('development.database.shortcuts.description')}
      width={560}
    >
      <div className="grid grid-cols-1 gap-x-8 gap-y-4 sm:grid-cols-2">
        {STUDIO_SHORTCUT_GROUPS.map((group) => (
          <section key={group.id}>
            <h3 className="mb-1.5 text-[length:var(--text-11)] font-semibold text-[var(--text-quaternary)]">{t(group.labelKey)}</h3>
            <ul className="space-y-0.5">
              {group.items.map((item) => (
                <li key={item.labelKey} className="flex min-h-9 items-center justify-between gap-3 rounded-[var(--r-sm)] px-1.5 py-1 sm:min-h-0">
                  <span className="min-w-0 text-[length:var(--text-12)] leading-snug text-[var(--text-secondary)]">{t(item.labelKey)}</span>
                  <Kbd {...(item.combo ? { combo: item.combo } : { keys: item.keys ?? [] })} />
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </Modal>
  )
}
