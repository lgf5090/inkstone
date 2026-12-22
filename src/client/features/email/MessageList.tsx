import { PenLine, Trash2 } from 'lucide-react'
import type { EmailFolder, EmailSummary, EmailTag } from '@shared/email/model'
import { EMAIL_PAGE_SIZE } from '@shared/email/model'
import { useEffect, useId, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Button, IconButton, Spinner } from '../../components/primitives'
import { Tooltip } from '../../components/overlay'
import { Segmented } from '../../components/form'
import { Empty } from '../../components/feedback'
import { t } from '../../lib/i18n'
import { isImeComposing } from '../../lib/ime'
import { folderLabel, listEmptyText } from './format'
import { MessageRow, SelectionBox } from './MessageRow'
import { Pager } from './Pager'
import type { EmailFocusFilter, EmailLoadStatus, EmailReadFilter } from './store'

/** Where the reader had scrolled to, per folder/search page, across pane remounts. */
const listScrollPositions = new Map<string, number>()
/** The last focused message per list key, so single-column view switches return to the same row. */
const listFocusTargets = new Map<string, string>()
const SKELETON_ROWS = 7

function MessageListSkeleton({ compact }: { compact: boolean }) {
  return (
    <div role="status" aria-busy="true" className="flex min-h-0 flex-1 flex-col">
      <span className="sr-only">{t('email.list.loading')}</span>
      <ul aria-hidden="true" className="m-0 min-h-0 list-none overflow-hidden p-0">
        {Array.from({ length: SKELETON_ROWS }, (_, index) => (
          <li key={index} className={`border-b border-[var(--border-subtle)] px-3 ${compact ? 'py-1.5' : 'py-2'}`}>
            <div className="flex items-center gap-2">
              <span className="size-2 shrink-0 rounded-full skeleton" />
              <span className="skeleton h-2.5 w-24" />
              <span className="skeleton ml-auto h-2 w-10" />
            </div>
            <div className="skeleton mt-1.5 h-2.5 w-3/4" />
            <div className="skeleton mt-1.5 h-2 w-1/2" />
          </li>
        ))}
      </ul>
    </div>
  )
}

export function MessageList({
  messages,
  total,
  status,
  error,
  page,
  refreshing,
  searchMode,
  query,
  folderId,
  folders,
  tags,
  selectedId,
  selectedIds,
  dragEnabled,
  density,
  focusFilter,
  focusedInboxEnabled,
  readFilter,
  onFocusFilterChange,
  onReadFilterChange,
  onOpen,
  onToggleSelect,
  onSelectAll,
  onSelectAllMatching,
  onToggleStar,
  onToggleRead,
  onMove,
  onArchive,
  onTag,
  onDelete,
  onRetry,
  onPage,
  onReload,
  onManageTrash,
  onCompose,
  restoreFocusOnMount = false,
}: {
  messages: EmailSummary[]
  total: number
  status: EmailLoadStatus
  error: string | null
  page: number
  refreshing: boolean
  searchMode: boolean
  query: string
  folderId: string | null
  folders: readonly EmailFolder[]
  tags: readonly EmailTag[]
  selectedId: string | null
  selectedIds: ReadonlySet<string>
  dragEnabled: boolean
  density: 'cozy' | 'compact'
  focusFilter: EmailFocusFilter
  focusedInboxEnabled: boolean
  readFilter: EmailReadFilter
  onFocusFilterChange: (filter: EmailFocusFilter) => void
  onReadFilterChange: (filter: EmailReadFilter) => void
  onOpen: (message: EmailSummary) => void
  onToggleSelect: (message: EmailSummary, modifiers: { shiftKey: boolean }) => void
  onSelectAll: (selected: boolean) => void
  /** Wired only where a cross-page selection can be fetched; the banner follows the handler. */
  onSelectAllMatching?: () => void
  onToggleStar: (message: EmailSummary) => void
  onToggleRead: (message: EmailSummary) => void
  onMove: (message: EmailSummary, folderId: string) => void
  onArchive: (message: EmailSummary) => void
  onTag: (message: EmailSummary, tag: EmailTag) => void
  onDelete: (message: EmailSummary) => void
  onRetry: (message: EmailSummary) => void
  onPage: (page: number) => void
  onReload: () => void
  onManageTrash: () => void
  onCompose: () => void
  restoreFocusOnMount?: boolean
}) {
  const pageCount = Math.max(1, Math.ceil(total / EMAIL_PAGE_SIZE))
  const title = searchMode ? t('email.search.title') : folderLabel(folderId, folders)
  const showFocusFilter = !searchMode && folderId === 'inbox' && focusedInboxEnabled
  const filteredView = !searchMode && (readFilter !== 'all' || (showFocusFilter && focusFilter !== 'all'))
  const allSelected = messages.length > 0 && messages.every((message) => selectedIds.has(message.id))
  const someSelected = messages.some((message) => selectedIds.has(message.id))
  const emptyTitle = searchMode
    ? t('email.search.empty')
    : showFocusFilter && focusFilter !== 'all'
      ? t(focusFilter === 'focused' ? 'email.list.empty.focused' : 'email.list.empty.other')
      : listEmptyText(folderId ?? 'inbox', false)
  const listRef = useRef<HTMLUListElement>(null)
  const lastFocusedIndex = useRef<number | null>(null)
  const readFilterLabelId = useId()
  const focusFilterLabelId = useId()

  const listKey = `${searchMode ? `search:${query}` : `folder:${folderId ?? ''}`}:${page}`
  const restoredKeyRef = useRef<string | null>(null)
  const restoredFocusKeyRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || status !== 'ready' || messages.length === 0) return
    if (restoredKeyRef.current === listKey) return
    restoredKeyRef.current = listKey
    list.scrollTop = listScrollPositions.get(listKey) ?? 0
  }, [listKey, messages.length, status])

  useEffect(() => {
    if (!restoreFocusOnMount || status !== 'ready' || messages.length === 0) return
    if (restoredFocusKeyRef.current === listKey) return
    const targetId = listFocusTargets.get(listKey)
    if (!targetId) return
    const active = document.activeElement
    if (active && active !== document.body && !active.closest('[data-email-list-region]')) return
    const buttons = [...listRef.current?.querySelectorAll<HTMLButtonElement>('[data-email-open]') ?? []]
    const index = buttons.findIndex((button) => button.dataset.emailId === targetId)
    const target = index >= 0 ? buttons[index] : undefined
    restoredFocusKeyRef.current = listKey
    if (!target) return
    lastFocusedIndex.current = index
    target.focus({ preventScroll: true })
  }, [listKey, messages, restoreFocusOnMount, status])

  useEffect(() => {
    const index = lastFocusedIndex.current
    if (index === null || messages.length === 0) return
    if (document.activeElement !== document.body) return
    const target = listRef.current?.querySelectorAll<HTMLButtonElement>('[data-email-open]')[Math.min(index, messages.length - 1)]
    target?.focus({ preventScroll: true })
  }, [messages])

  const focusRow = (index: number): void => {
    const buttons = listRef.current?.querySelectorAll<HTMLButtonElement>('[data-email-open]')
    if (!buttons?.length) return
    const clamped = Math.max(0, Math.min(buttons.length - 1, index))
    const target = buttons[clamped]
    lastFocusedIndex.current = clamped
    const targetId = target?.dataset.emailId
    if (targetId) listFocusTargets.set(listKey, targetId)
    target?.focus()
    target?.scrollIntoView({ block: 'nearest' })
  }

  const onListKeyDown = (event: ReactKeyboardEvent<HTMLUListElement>): void => {
    if (isImeComposing(event)) return
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[data-email-open]') ?? [])]
    if (buttons.length === 0) return
    const index = buttons.findIndex((button) => button === document.activeElement)
    if (event.key === 'j' || event.key === 'ArrowDown') {
      event.preventDefault()
      focusRow(index < 0 ? 0 : index + 1)
      return
    }
    if (event.key === 'k' || event.key === 'ArrowUp') {
      event.preventDefault()
      focusRow(index < 0 ? 0 : index - 1)
      return
    }
    if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault()
      focusRow(event.key === 'Home' ? 0 : buttons.length - 1)
      return
    }
    if (event.key === 'x' && index >= 0) {
      const target = messages[Math.min(index, messages.length - 1)]
      if (!target) return
      event.preventDefault()
      onToggleSelect(target, { shiftKey: event.shiftKey })
    }
  }
  return (
    <section aria-label={t('email.a11y.message_list')} className="flex min-h-0 flex-1 flex-col bg-[var(--bg-base)]">
      <div className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] px-3">
        {messages.length > 0 && (
          <SelectionBox
            checked={allSelected}
            mixed={!allSelected && someSelected}
            label={t('email.list.select_all')}
            onToggle={() => onSelectAll(!allSelected)}
          />
        )}
        <h2 className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">
          {title}
        </h2>
        {refreshing && <Spinner size={12} />}
        <span
          aria-live={searchMode ? 'polite' : undefined}
          className="hidden shrink-0 text-[length:var(--text-12)] tabular-nums text-[var(--text-tertiary)] sm:inline"
        >
          {searchMode
            ? t(total === 1 ? 'email.search.results_one' : 'email.search.results_other', { count: total })
            : t(total === 1 ? 'email.list.count_one' : 'email.list.count_other', { count: total })}
        </span>
        {folderId === 'trash' && (
          <Tooltip label={t('email.trash.manage')} side="top">
            <IconButton label={t('email.trash.manage')} size="xs" onClick={onManageTrash}>
              <Trash2 size={13} />
            </IconButton>
          </Tooltip>
        )}
        <Tooltip label={t('email.compose.title_new')} side="top">
          <IconButton label={t('email.compose.title_new')} size="xs" onClick={onCompose}>
            <PenLine size={13} />
          </IconButton>
        </Tooltip>
      </div>
      {(!searchMode || showFocusFilter) && (
      <div className="flex h-auto min-h-9 shrink-0 flex-wrap items-center gap-x-1 gap-y-1 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 pb-1.5 no-scrollbar">
        {!searchMode && (
          <div className="flex shrink-0 items-center gap-1.5">
            <span id={readFilterLabelId} className="whitespace-nowrap text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {t('email.filter.read_state')}
            </span>
            <Segmented
              size="sm"
              value={readFilter}
              onChange={onReadFilterChange}
              aria-labelledby={readFilterLabelId}
              options={[
                { value: 'all', label: t('email.filter.all') },
                { value: 'unread', label: t('email.filter.unread') },
                { value: 'read', label: t('email.filter.read') },
              ]}
            />
          </div>
        )}
        {showFocusFilter && (
          <div className="flex shrink-0 items-center gap-1.5">
            <span id={focusFilterLabelId} className="whitespace-nowrap text-[length:var(--text-12)] font-medium text-[var(--text-secondary)]">
              {t('email.focus.filter')}
            </span>
            <Segmented
              size="sm"
              value={focusFilter}
              onChange={onFocusFilterChange}
              aria-labelledby={focusFilterLabelId}
              options={[
                { value: 'all', label: t('email.focus.all') },
                { value: 'focused', label: t('email.focus.focused') },
                { value: 'other', label: t('email.focus.other') },
              ]}
            />
          </div>
        )}
      </div>
      )}
      {filteredView && (
        <p role="note" className="m-0 shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1 text-[length:var(--text-12)] text-[var(--text-secondary)]">
          {t('email.list.filter_ungrouped')}
        </p>
      )}
      {allSelected && total > messages.length && onSelectAllMatching && (
        <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--accent-softer)] px-3 py-1">
          <Button size="sm" variant="ghost" onClick={onSelectAllMatching}>
            {t('email.list.select_all_matching', { count: total })}
          </Button>
        </div>
      )}
      {status === 'loading' && messages.length === 0 ? (
        <MessageListSkeleton compact={density === 'compact'} />
      ) : status === 'error' && messages.length === 0 ? (
        <Empty
          art="folder"
          compact
          title={t('email.list.error')}
          description={error}
          action={<Button size="sm" onClick={onReload}>{t('common.retry')}</Button>}
        />
      ) : messages.length === 0 ? (
        <Empty
          art={searchMode ? 'search' : folderId === 'trash' ? 'trash' : folderId === 'archive' ? 'archive' : 'folder'}
          compact
          title={emptyTitle}
          description={searchMode ? t('email.search.empty_hint') : undefined}
          action={folderId === 'trash'
            ? <Button size="sm" variant="ghost" onClick={onManageTrash}>{t('email.trash.manage')}</Button>
            : undefined}
        />
      ) : (
        <>
          {status === 'error' && error && (
            <div role="alert" className="border-b border-[var(--border-subtle)] bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-12)] text-[var(--danger)]">
              {error}
            </div>
          )}
          <ul
            ref={listRef}
            aria-label={t('email.a11y.message_list')}
            aria-busy={refreshing}
            onKeyDown={onListKeyDown}
            onScroll={(event) => listScrollPositions.set(listKey, event.currentTarget.scrollTop)}
            onFocusCapture={() => {
              const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('[data-email-open]') ?? [])]
              const index = buttons.findIndex((button) => button === document.activeElement)
              if (index >= 0) {
                lastFocusedIndex.current = index
                const focused = buttons[index]
                if (focused?.dataset.emailId) listFocusTargets.set(listKey, focused.dataset.emailId)
              }
            }}
            className="m-0 min-h-0 list-none overflow-y-auto p-0"
          >
            {messages.map((message) => (
              <MessageRow
                key={message.id}
                message={message}
                selected={selectedId === message.id}
                batchSelected={selectedIds.has(message.id)}
                selectedIds={selectedIds}
                dragEnabled={dragEnabled}
                density={density}
                searchMode={searchMode}
                query={query}
                folders={folders}
                tags={tags}
                onOpen={() => onOpen(message)}
                onToggleSelect={(modifiers) => onToggleSelect(message, modifiers)}
                onToggleStar={() => onToggleStar(message)}
                onToggleRead={() => onToggleRead(message)}
                onMove={(targetFolderId) => onMove(message, targetFolderId)}
                onArchive={() => onArchive(message)}
                onTag={(tag) => onTag(message, tag)}
                onDelete={() => onDelete(message)}
                onRetry={() => onRetry(message)}
              />
            ))}
          </ul>
        </>
      )}
      <Pager page={page} pageCount={pageCount} onPage={onPage} label={t('email.list.pagination')} />
    </section>
  )
}
