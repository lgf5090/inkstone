import { useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { Bookmark, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'
import type { EmailSavedSearch } from '@shared/email/searches'
import { emailSearchQueriesEqual } from '@shared/email/searches'
import { cn } from '../../lib/cn'
import { t } from '../../lib/i18n'
import { Button, IconButton, Spinner } from '../../components/primitives'
import { FilterInput } from '../../components/FilterInput'
import { Menu, Tooltip, confirm, prompt, useContextMenu, type MenuItem } from '../../components/overlay'
import { compileQuery, queryKeeps } from '../../lib/query-match'
import { usePinyinVersion } from '../../lib/pinyin'
import { reportEmailFailure } from './email-org'
import type { EmailLoadStatus } from './store'

const SAVED_SEARCH_MENU_WIDTH = 184

export function SavedSearchList({
  searches,
  status,
  error,
  activeSearchQuery,
  onSelect,
  onSaveCurrent,
  onRename,
  onDelete,
  onReload,
}: {
  searches: readonly EmailSavedSearch[]
  status: EmailLoadStatus
  error: string | null
  activeSearchQuery: string | null
  onSelect: (query: string) => void
  onSaveCurrent: () => void
  onRename: (searchId: string, name: string) => Promise<void>
  onDelete: (searchId: string) => Promise<void>
  onReload: () => Promise<void>
}) {
  const rename = async (search: EmailSavedSearch): Promise<void> => {
    const name = await prompt({
      title: t('email.saved_search.rename_title', { name: search.name }),
      defaultValue: search.name,
      confirmLabel: t('email.saved_search.rename'),
    })
    if (name === null) return
    const trimmed = name.trim()
    if (!trimmed || trimmed === search.name) return
    try {
      await onRename(search.id, trimmed)
    } catch (failure) {
      reportEmailFailure(failure)
    }
  }

  const remove = async (search: EmailSavedSearch): Promise<void> => {
    const ok = await confirm({
      title: t('email.saved_search.delete_title', { name: search.name }),
      description: t('email.saved_search.delete_hint'),
      confirmLabel: t('email.saved_search.delete'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      await onDelete(search.id)
    } catch (failure) {
      reportEmailFailure(failure)
    }
  }

  const [query, setQuery] = useState('')
  const pinyinVersion = usePinyinVersion()
  const compiled = useMemo(() => compileQuery(query), [query])
  const visible = useMemo(
    () => searches.filter((search) => queryKeeps(compiled, search.name) || queryKeeps(compiled, search.query)),
    [compiled, pinyinVersion, searches],
  )

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-8 shrink-0 items-center justify-end gap-1 px-2">
        <Tooltip label={t('email.saved_search.new')} side="bottom">
          <IconButton
            label={t('email.saved_search.new')}
            size="xs"
            disabled={!activeSearchQuery}
            onClick={onSaveCurrent}
          >
            <Plus size={13} />
          </IconButton>
        </Tooltip>
      </div>
      <div className="shrink-0 px-2 pb-1">
        <FilterInput
          value={query}
          onChange={setQuery}
          query={compiled}
          label={t('email.saved_search.section')}
          placeholder={t('email.sidebar.filter_searches')}
          className="mt-0"
        />
      </div>
      <nav aria-label={t('email.saved_search.section')} className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 pb-3">
        {status === 'loading' && searches.length === 0 && (
          <p role="status" className="flex items-center gap-1.5 px-2 py-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
            <Spinner size={11} />
            {t('email.saved_search.loading')}
          </p>
        )}
        {status === 'error' && (
          <div role="alert" className="flex flex-col gap-1 rounded-[var(--r-md)] px-2 py-1">
            <span className="min-w-0 break-words text-[length:var(--text-11)] text-[var(--danger)]">
              {error ?? t('email.saved_search.error')}
            </span>
            <Button size="sm" variant="ghost" className="self-start" onClick={() => { void onReload() }}>
              {t('common.retry')}
            </Button>
          </div>
        )}
        {status === 'ready' && searches.length === 0 && (
          <p className="px-2 py-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('email.saved_search.empty')}</p>
        )}
        {searches.length > 0 && visible.length === 0 && (
          <p className="px-2 py-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('email.sidebar.no_matches')}</p>
        )}
        {visible.length > 0 && (
          <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
            {visible.map((search) => (
              <SavedSearchRow
                key={search.id}
                search={search}
                active={emailSearchQueriesEqual(search.query, activeSearchQuery)}
                onSelect={onSelect}
                onRename={(target) => { void rename(target) }}
                onDelete={(target) => { void remove(target) }}
              />
            ))}
          </ul>
        )}
      </nav>
    </div>
  )
}

function SavedSearchRow({
  search,
  active,
  onSelect,
  onRename,
  onDelete,
}: {
  search: EmailSavedSearch
  active: boolean
  onSelect: (query: string) => void
  onRename: (search: EmailSavedSearch) => void
  onDelete: (search: EmailSavedSearch) => void
}) {
  const menu = useContextMenu()
  const moreRef = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const openMenuFromKeyboard = (event: ReactKeyboardEvent<HTMLButtonElement>): void => {
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
    event.preventDefault()
    setMenuOpen(false)
    const rect = event.currentTarget.getBoundingClientRect()
    menu.openAt({ x: rect.left + 12, y: rect.top + Math.min(rect.height / 2, 16) })
  }
  const openContextMenu = (event: ReactMouseEvent): void => {
    setMenuOpen(false)
    menu.onContextMenu(event)
  }
  const items: MenuItem[] = [
    { id: 'rename', label: t('email.saved_search.rename'), icon: <Pencil size={13} />, onSelect: () => onRename(search) },
    { id: 'delete', label: t('email.saved_search.delete'), icon: <Trash2 size={13} />, tone: 'danger', separatorBefore: true, onSelect: () => onDelete(search) },
  ]
  return (
    <li className="flex min-h-8 items-center gap-0.5 pr-0.5">
      <button
        type="button"
        data-email-search-row={search.id}
        aria-current={active ? 'page' : undefined}
        onContextMenu={openContextMenu}
        onKeyDown={openMenuFromKeyboard}
        onClick={() => onSelect(search.query)}
        className={cn(
          'flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-[var(--r-md)] px-2 text-left text-[length:var(--text-12-5)]',
          active
            ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
            : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
        )}
      >
        <span className="flex size-4 shrink-0 items-center justify-center">
          <Bookmark size={13} aria-hidden="true" />
        </span>
        <span className="min-w-0 flex-1 truncate">{search.name}</span>
      </button>
      <IconButton
        label={t('email.saved_search.more', { name: search.name })}
        size="xs"
        active={menuOpen}
        aria-haspopup="menu"
        aria-expanded={menuOpen}
        onClick={(event) => {
          menu.close()
          moreRef.current = event.currentTarget
          setMenuOpen(!menuOpen)
        }}
      >
        <MoreHorizontal size={12} />
      </IconButton>
      <Menu anchor={moreRef} open={menuOpen} onClose={() => setMenuOpen(false)} items={items} width={SAVED_SEARCH_MENU_WIDTH} label={t('email.saved_search.more_actions')} />
      {menu.point && <Menu anchor={menu.point} open onClose={menu.close} items={items} width={SAVED_SEARCH_MENU_WIDTH} label={t('email.saved_search.more_actions')} />}
    </li>
  )
}
