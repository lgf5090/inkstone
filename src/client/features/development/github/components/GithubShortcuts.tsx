import { useMemo, useState } from 'react'
import { Keyboard, Search } from 'lucide-react'
import { t, type MessageKey } from '../../../../lib/i18n'
import { isImeComposing } from '../../../../lib/ime'
import { Input } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'

export type GithubCommandId =
  | 'tab-repos'
  | 'tab-gists'
  | 'tab-store'
  | 'focus-search'
  | 'open-accounts'
  | 'open-mirrors'
  | 'open-help'

const COMMANDS: { id: GithubCommandId; labelKey: MessageKey }[] = [
  { id: 'tab-repos', labelKey: 'development.github.shortcuts.command_repos' },
  { id: 'tab-gists', labelKey: 'development.github.shortcuts.command_gists' },
  { id: 'tab-store', labelKey: 'development.github.shortcuts.command_store' },
  { id: 'focus-search', labelKey: 'development.github.shortcuts.command_search' },
  { id: 'open-accounts', labelKey: 'development.github.shortcuts.command_accounts' },
  { id: 'open-mirrors', labelKey: 'development.github.shortcuts.command_mirrors' },
  { id: 'open-help', labelKey: 'development.github.shortcuts.command_help' },
]

const HELP_ITEMS: { keys: string; labelKey: MessageKey }[] = [
  { keys: '/', labelKey: 'development.github.shortcuts.help_search' },
  { keys: 'j / k', labelKey: 'development.github.shortcuts.help_rows' },
  { keys: 'g r / g g / g s', labelKey: 'development.github.shortcuts.help_tabs' },
  { keys: '⌘/Ctrl + K', labelKey: 'development.github.shortcuts.help_palette' },
  { keys: '?', labelKey: 'development.github.shortcuts.help_help' },
]

export function GithubCommandPalette({
  open,
  onClose,
  onRun,
}: {
  open: boolean
  onClose: () => void
  onRun: (id: GithubCommandId) => void
}) {
  const [query, setQuery] = useState('')
  const commands = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return COMMANDS.filter((command) => !needle || t(command.labelKey).toLowerCase().includes(needle))
  }, [query])
  const run = (id: GithubCommandId) => {
    onClose()
    setQuery('')
    onRun(id)
  }
  return (
    <Modal open={open} onClose={() => { onClose(); setQuery('') }} title={t('development.github.shortcuts.palette_title')} width={480}>
      <div className="space-y-2">
        <Input
          autoFocus
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (isImeComposing(event)) return
            if (event.key === 'Enter' && commands[0]) {
              event.preventDefault()
              run(commands[0].id)
            }
          }}
          placeholder={t('development.github.shortcuts.palette_placeholder')}
          aria-label={t('development.github.shortcuts.palette_placeholder')}
          className="h-9"
          leading={<Search size={13} />}
        />
        {commands.length === 0 ? (
          <p className="py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.github.shortcuts.palette_empty')}</p>
        ) : (
          <ul className="space-y-1" role="listbox" aria-label={t('development.github.shortcuts.palette_title')}>
            {commands.map((command) => (
              <li key={command.id}>
                <button
                  type="button"
                  role="option"
                  aria-selected={false}
                  onClick={() => run(command.id)}
                  className="flex w-full items-center rounded-[var(--r-md)] px-2.5 py-2 text-left text-[length:var(--text-12)] hover:bg-[var(--bg-hover)] focus-visible:bg-[var(--bg-hover)] focus-visible:outline-none"
                >
                  {t(command.labelKey)}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Modal>
  )
}

export function GithubShortcutsHelp({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Modal open={open} onClose={onClose} title={<span className="inline-flex items-center gap-2"><Keyboard className="size-4" /> {t('development.github.shortcuts.help_title')}</span>} width={480}>
      <ul className="divide-y divide-[var(--border-subtle)]">
        {HELP_ITEMS.map((item) => (
          <li key={item.keys} className="flex items-center justify-between gap-4 py-2 text-[length:var(--text-12)]">
            <span className="text-[var(--text-secondary)]">{t(item.labelKey)}</span>
            <kbd className="shrink-0 rounded border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-1.5 py-0.5 font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">{item.keys}</kbd>
          </li>
        ))}
      </ul>
    </Modal>
  )
}