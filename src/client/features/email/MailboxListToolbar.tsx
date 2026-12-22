import { useEffect, useRef, useState, type FormEvent, type RefObject } from 'react'
import { AlignJustify, Bookmark, CircleHelp, List, PanelLeft, PanelLeftClose, RefreshCw, Search, X } from 'lucide-react'
import { t } from '../../lib/i18n'
import { IconButton } from '../../components/primitives'
import { Input } from '../../components/form'
import { Menu, Tooltip, type MenuItem } from '../../components/overlay'

export function MailboxListToolbar({
  desktop,
  density,
  refreshing,
  searchMode,
  query,
  timeZone,
  searchInputRef,
  onSubmit,
  onClear,
  onOpenFolders,
  onToggleList,
  onToggleDensity,
  onRefresh,
  onSaveSearch,
}: {
  desktop: boolean
  density: 'cozy' | 'compact'
  refreshing: boolean
  searchMode: boolean
  query: string
  timeZone: string
  searchInputRef: RefObject<HTMLInputElement | null>
  onSubmit: (value: string) => void
  onClear: () => void
  onOpenFolders: () => void
  onToggleList: () => void
  onToggleDensity: () => void
  onRefresh: () => void
  onSaveSearch: () => void
}) {
  const [draft, setDraft] = useState(query)
  const [helpOpen, setHelpOpen] = useState(false)
  const helpRef = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    setDraft(query)
  }, [query])

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const trimmed = draft.trim()
    if (!trimmed) return
    onSubmit(trimmed)
  }

  /** Drops an operator into the search field and puts the caret where the value goes. */
  const insertOperator = (snippet: string, caret = snippet.length): void => {
    const separator = draft && !draft.endsWith(' ') ? ' ' : ''
    const next = `${draft}${separator}${snippet}`
    setDraft(next)
    const position = next.length - snippet.length + caret
    requestAnimationFrame(() => {
      const input = searchInputRef.current
      if (!input) return
      input.focus()
      input.setSelectionRange(position, position)
    })
  }

  const helpItems: MenuItem[] = [
    { id: 'from', label: t('email.search.op_from'), combo: 'from:', onSelect: () => insertOperator('from:') },
    { id: 'to', label: t('email.search.op_to'), combo: 'to:', onSelect: () => insertOperator('to:') },
    { id: 'cc', label: t('email.search.op_cc'), combo: 'cc:', onSelect: () => insertOperator('cc:') },
    { id: 'subject', label: t('email.search.op_subject'), combo: 'subject:', onSelect: () => insertOperator('subject:') },
    { id: 'phrase', label: t('email.search.op_phrase'), combo: '""', onSelect: () => insertOperator('""', 1) },
    { id: 'exclude', label: t('email.search.op_exclude'), combo: '-', onSelect: () => insertOperator('-') },
    {
      id: 'unread',
      label: t('email.search.op_unread'),
      combo: 'is:unread',
      separatorBefore: true,
      onSelect: () => insertOperator('is:unread'),
    },
    {
      id: 'attachment',
      label: t('email.search.op_attachment'),
      combo: 'has:attachment',
      onSelect: () => insertOperator('has:attachment'),
    },
  ]

  return (
    <div className="flex h-11 shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2">
      {!desktop && (
        <Tooltip label={t('email.header.folders')} side="bottom">
          <IconButton label={t('email.header.folders')} size="sm" className="size-9" onClick={onOpenFolders}>
            <PanelLeft size={16} />
          </IconButton>
        </Tooltip>
      )}
      <form role="search" onSubmit={submit} className="flex min-w-0 flex-1 items-center">
        <div className="min-w-0 flex-1">
          <Input
            ref={searchInputRef}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            placeholder={t('email.search.placeholder')}
            aria-label={t('email.search.placeholder')}
            leading={<Search size={12} />}
            trailing={draft
              ? (
                  <IconButton label={t('email.search.clear')} size="xs" onClick={() => { setDraft(''); onClear() }}>
                    <X size={12} />
                  </IconButton>
                )
              : (
                  <span ref={helpRef} className="inline-flex">
                    <IconButton
                      label={t('email.search.help')}
                      size="xs"
                      onClick={() => setHelpOpen((open) => !open)}
                    >
                      <CircleHelp size={12} />
                    </IconButton>
                  </span>
                )}
            className="h-9 w-full"
          />
        </div>
        {query.trim() && (
          <span className="ml-1.5 hidden shrink-0 text-[length:var(--text-10-5)] text-[var(--text-tertiary)] sm:inline">
            {t('email.search.scope_all')}
          </span>
        )}
      </form>
      <Menu
        anchor={helpRef}
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        items={helpItems}
        width={244}
        label={t('email.search.help')}
        headerHeight={78}
        header={(
          <div className="flex flex-col gap-1 px-2.5 py-2">
            <p className="m-0 text-[length:var(--text-11)] leading-snug text-[var(--text-tertiary)]">
              {t('email.search.help_hint')}
            </p>
            <p className="m-0 text-[length:var(--text-11)] leading-snug text-[var(--text-tertiary)]">
              {t('email.search.help_timezone', { timeZone })}
            </p>
          </div>
        )}
      />
      <Tooltip label={t('email.saved_search.save_action')} side="bottom">
        <IconButton
          label={t('email.saved_search.save_action')}
          size="sm"
          className="size-9"
          disabled={!searchMode}
          onClick={onSaveSearch}
        >
          <Bookmark size={15} />
        </IconButton>
      </Tooltip>
      <Tooltip label={t('email.header.refresh')} side="bottom">
        <IconButton label={t('email.header.refresh')} size="sm" className="size-9" onClick={onRefresh} disabled={refreshing}>
          <RefreshCw size={15} className={refreshing ? 'animate-[ink-spin_0.7s_linear_infinite]' : undefined} />
        </IconButton>
      </Tooltip>
      <Tooltip label={t(density === 'compact' ? 'email.list.density_cozy' : 'email.list.density_compact')} side="bottom">
        <IconButton
          label={t(density === 'compact' ? 'email.list.density_cozy' : 'email.list.density_compact')}
          size="sm"
          className="size-9"
          onClick={onToggleDensity}
        >
          {density === 'compact' ? <AlignJustify size={15} /> : <List size={15} />}
        </IconButton>
      </Tooltip>
      {desktop && (
        <Tooltip label={t('email.list.hide')} side="bottom">
          <IconButton label={t('email.list.hide')} size="sm" className="size-9" onClick={onToggleList}>
            <PanelLeftClose size={15} />
          </IconButton>
        </Tooltip>
      )}
    </div>
  )
}
