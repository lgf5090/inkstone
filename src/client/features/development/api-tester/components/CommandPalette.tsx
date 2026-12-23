import { useEffect, useId, useMemo, useState } from 'react'
import { Input } from '../../../../components/form'
import { Modal } from '../../../../components/overlay'
import { cn } from '../../../../lib/cn'
import { t } from '../../../../lib/i18n'
import { isImeComposing } from '../../../../lib/ime'

export interface PaletteAction {
  id: string
  label: string
  /** The keys a reader could press instead, shown at the end of the row. */
  hint?: string
  disabled?: boolean
  run: () => void
}

/**
 * The module's actions behind one searchable list.
 *
 * It exists because the shortcuts that matter here do not have free key combinations left: browsers
 * own the ones a reader would expect. Keeping every action in a list that opens the same way means
 * the answer to "how do I…" is one keystroke, and a new action is discovered rather than remembered.
 */
export function CommandPalette({
  open,
  onClose,
  actions,
}: {
  open: boolean
  onClose: () => void
  actions: readonly PaletteAction[]
}) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const listId = useId()
  const optionId = (id: string) => `${listId}-option-${id}`

  useEffect(() => {
    if (!open) return
    setQuery('')
    setActive(0)
  }, [open])

  useEffect(() => {
    setActive(0)
  }, [query])

  const matches = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return needle ? actions.filter((action) => action.label.toLowerCase().includes(needle)) : actions
  }, [actions, query])

  const run = (action: PaletteAction | undefined) => {
    if (!action || action.disabled) return
    onClose()
    action.run()
  }

  const current = matches[active]

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('development.apitester.app.command_palette')}
      width={520}
      ariaLabel={t('development.apitester.app.command_palette')}
    >
      <div className="space-y-2 pb-2 pt-1">
        <Input
          data-autofocus
          value={query}
          role="combobox"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-autocomplete="list"
          aria-controls={listId}
          aria-activedescendant={current ? optionId(current.id) : undefined}
          aria-label={t('development.apitester.app.command_palette_search')}
          placeholder={t('development.apitester.app.command_palette_search')}
          density="sm"
          className="font-mono text-[length:var(--text-12)]"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (isImeComposing(event)) return
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              setActive((current) => Math.min(current + 1, Math.max(matches.length - 1, 0)))
              return
            }
            if (event.key === 'ArrowUp') {
              event.preventDefault()
              setActive((current) => Math.max(current - 1, 0))
              return
            }
            if (event.key === 'Enter') {
              event.preventDefault()
              run(matches[active])
            }
          }}
        />
        <ul id={listId} role="listbox" className="max-h-80 overflow-y-auto overscroll-contain" aria-label={t('development.apitester.app.command_palette')}>
          {matches.map((action, index) => (
            <li key={action.id} role="presentation">
              <button
                type="button"
                id={optionId(action.id)}
                role="option"
                aria-selected={index === active}
                disabled={action.disabled}
                tabIndex={-1}
                data-palette-action={action.id}
                className={cn(
                  'flex w-full items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-left text-[length:var(--text-12)] text-[var(--text-secondary)]',
                  index === active ? 'bg-[var(--bg-hover)] text-[var(--text-primary)]' : 'hover:bg-[var(--bg-hover)]',
                  action.disabled && 'opacity-50',
                )}
                onMouseEnter={() => setActive(index)}
                onClick={() => run(action)}
              >
                <span className="min-w-0 flex-1 truncate">{action.label}</span>
                {action.hint && (
                  <kbd className="shrink-0 rounded-[var(--r-xs)] border border-[var(--border-subtle)] px-1 font-mono text-[length:var(--text-10)] text-[var(--text-tertiary)]">
                    {action.hint}
                  </kbd>
                )}
              </button>
            </li>
          ))}
          {matches.length === 0 && (
            <li role="presentation" className="px-2 py-3 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('development.apitester.app.command_palette_empty')}
            </li>
          )}
        </ul>
      </div>
    </Modal>
  )
}
