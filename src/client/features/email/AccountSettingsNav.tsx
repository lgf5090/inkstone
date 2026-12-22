import { useMemo } from 'react'
import { Bot, CalendarOff, Download, Inbox, Mail, Pencil, PenLine, Plug, Search, Server, Trash2, UserRound, X } from 'lucide-react'
import type { MessageKey } from '@shared/locales/en-US'
import { IconButton } from '../../components/primitives'
import { Input } from '../../components/form'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { compileQuery, queryKeeps } from '../../lib/query-match'
import { usePinyinVersion } from '../../lib/pinyin'

export type EmailSettingsSection =
  | 'account'
  | 'inbox'
  | 'signatures'
  | 'assistant'
  | 'autoDraft'
  | 'focused'
  | 'vacation'
  | 'delivery'
  | 'mcp'
  | 'export'
  | 'danger'

export const EMAIL_SETTINGS_SECTIONS: { id: EmailSettingsSection, labelKey: MessageKey, icon: React.ReactNode }[] = [
  { id: 'account', labelKey: 'email.settings.account', icon: <UserRound size={14} /> },
  { id: 'inbox', labelKey: 'email.settings.inbox', icon: <Mail size={14} /> },
  { id: 'signatures', labelKey: 'email.settings.signatures', icon: <PenLine size={14} /> },
  { id: 'assistant', labelKey: 'email.settings.agent', icon: <Bot size={14} /> },
  { id: 'autoDraft', labelKey: 'email.settings.auto_draft', icon: <Pencil size={14} /> },
  { id: 'focused', labelKey: 'email.settings.focused_inbox', icon: <Inbox size={14} /> },
  { id: 'vacation', labelKey: 'email.settings.vacation', icon: <CalendarOff size={14} /> },
  { id: 'delivery', labelKey: 'email.settings.delivery', icon: <Server size={14} /> },
  { id: 'mcp', labelKey: 'email.settings.mcp', icon: <Plug size={14} /> },
  { id: 'export', labelKey: 'email.settings.export_title', icon: <Download size={14} /> },
  { id: 'danger', labelKey: 'email.settings.danger', icon: <Trash2 size={14} /> },
]

const EMAIL_SETTINGS_SEARCH: { section: EmailSettingsSection, titleKey: MessageKey }[] = [
  { section: 'account', titleKey: 'email.settings.display_name' },
  { section: 'account', titleKey: 'email.settings.reply_to' },
  { section: 'account', titleKey: 'email.settings.remote_images' },
  { section: 'inbox', titleKey: 'email.settings.thread_view' },
  { section: 'inbox', titleKey: 'email.settings.read_on_open' },
  { section: 'inbox', titleKey: 'email.settings.undo_seconds' },
  { section: 'inbox', titleKey: 'email.settings.trash_retention' },
  { section: 'inbox', titleKey: 'email.settings.shortcuts' },
  { section: 'signatures', titleKey: 'email.settings.signatures' },
  { section: 'assistant', titleKey: 'email.settings.agent' },
  { section: 'autoDraft', titleKey: 'email.settings.auto_draft' },
  { section: 'focused', titleKey: 'email.settings.focused_inbox' },
  { section: 'vacation', titleKey: 'email.settings.vacation' },
  { section: 'vacation', titleKey: 'email.settings.vacation_start' },
  { section: 'vacation', titleKey: 'email.settings.vacation_subject' },
  { section: 'delivery', titleKey: 'email.settings.delivery_domains' },
  { section: 'delivery', titleKey: 'email.settings.delivery_provider' },
  { section: 'delivery', titleKey: 'email.settings.delivery_resend_from' },
  { section: 'delivery', titleKey: 'email.settings.delivery_resend_key' },
  { section: 'mcp', titleKey: 'email.settings.mcp' },
  { section: 'export', titleKey: 'email.settings.export_title' },
  { section: 'danger', titleKey: 'email.settings.delete_account' },
]

export function useAccountSettingsSearch(query: string): { searching: boolean, hits: { section: EmailSettingsSection, titleKey: MessageKey }[] } {
  const pinyinVersion = usePinyinVersion()
  const compiledQuery = useMemo(() => compileQuery(query), [query])
  const searching = query.trim().length > 0
  const hits = useMemo(() => {
    if (!searching) return [] as { section: EmailSettingsSection, titleKey: MessageKey }[]
    const sections: { section: EmailSettingsSection, titleKey: MessageKey }[] = EMAIL_SETTINGS_SECTIONS
      .filter((entry) => queryKeeps(compiledQuery, t(entry.labelKey)))
      .map((entry) => ({ section: entry.id, titleKey: entry.labelKey }))
    const fields: { section: EmailSettingsSection, titleKey: MessageKey }[] = EMAIL_SETTINGS_SEARCH.filter((entry) => queryKeeps(compiledQuery, t(entry.titleKey)))
    const seen = new Set(sections.map((entry) => `${entry.section}:${entry.titleKey}`))
    return [...sections, ...fields.filter((entry) => !seen.has(`${entry.section}:${entry.titleKey}`))]
  }, [compiledQuery, pinyinVersion, searching])
  return { searching, hits }
}

export function AccountSettingsNav({
  section,
  query,
  searching,
  onQueryChange,
  onChooseSection,
}: {
  section: EmailSettingsSection
  query: string
  searching: boolean
  onQueryChange: (value: string) => void
  onChooseSection: (section: EmailSettingsSection) => void
}) {
  return (
    <aside className="flex w-full shrink-0 flex-col border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2 md:w-[224px] md:border-r md:border-b-0">
      <div className="px-2 py-1 text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">
        {t('email.settings.title')}
      </div>
      <div className="relative mb-2">
        <Search size={13} aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2 -translate-y-1/2 text-[var(--text-quaternary)]" />
        <Input
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          placeholder={t('email.settings.search_placeholder')}
          aria-label={t('email.settings.search_placeholder')}
          className="pl-7"
        />
        {query && (
          <IconButton label={t('common.clear')} size="sm" className="absolute top-1/2 right-1 -translate-y-1/2" onClick={() => onQueryChange('')}>
            <X size={12} />
          </IconButton>
        )}
      </div>
      <nav aria-label={t('email.settings.title')} className="flex gap-1 overflow-x-auto md:min-h-0 md:flex-col md:overflow-y-auto md:overflow-x-visible">
        {EMAIL_SETTINGS_SECTIONS.map((entry) => {
          const active = !searching && section === entry.id
          return (
            <button
              key={entry.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => onChooseSection(entry.id)}
              className={cn(
                'flex h-9 shrink-0 items-center gap-2 rounded-[var(--r-md)] px-2.5 text-left text-[length:var(--text-12-5)] md:w-full',
                active
                  ? 'bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)]'
                  : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              <span className={cn('shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}>{entry.icon}</span>
              <span className="min-w-0 flex-1 truncate">{t(entry.labelKey)}</span>
            </button>
          )
        })}
      </nav>
    </aside>
  )
}