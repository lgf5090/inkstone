import { X } from 'lucide-react'
import type { EmailContact } from '@shared/email/contacts'
import { t } from '../../lib/i18n'
import { Avatar, IconButton } from '../../components/primitives'
import { Tooltip } from '../../components/overlay'

export function MailboxContactBanner({ contact, onClear }: { contact: EmailContact; onClear: () => void }) {
  return (
    <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
      <Avatar src={contact.avatar || undefined} name={contact.name || contact.email} size={26} />
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
          {contact.name || contact.email}
        </span>
        <span className="block truncate text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{contact.email}</span>
      </span>
      <span className="shrink-0 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('email.contacts.related_mail')}</span>
      <Tooltip label={t('common.clear')} side="top">
        <IconButton label={t('common.clear')} size="xs" onClick={onClear}>
          <X size={12} />
        </IconButton>
      </Tooltip>
    </div>
  )
}
