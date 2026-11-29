import { useRef, useState, type ReactElement } from 'react'
import { ArrowUpDown, Filter, LayoutGrid, Search, TextSearch, X } from 'lucide-react'
import type { MemoDisplayPreferences, MemoOrderDirection, MemoOrderField } from '@shared/memos/types'
import { Button } from '../../../components/primitives'
import { TooltipIconButton } from '../../../components/tooltip-icon-button'
import { Input } from '../../../components/form'
import { TagChip } from '../../../components/TagChip'
import { useFilterInput } from '../../../components/FilterInput'
import { Menu, type MenuItem } from '../../../components/overlay'
import { useDebouncedDraft } from '../../../lib/hooks'
import { t, type MessageKey } from '../../../lib/i18n'
import type { MemoQuickFilter, MemoUrlState } from '../url-state'
import { MemoQuickFind } from './MemoQuickFind'

interface SortOption {
  id: string
  orderBy: MemoOrderField
  order: MemoOrderDirection
  labelKey: MessageKey
}

const SORT_OPTIONS: readonly SortOption[] = [
  { id: 'created-desc', orderBy: 'created', order: 'desc', labelKey: 'memos.feed.sort_created_desc' },
  { id: 'created-asc', orderBy: 'created', order: 'asc', labelKey: 'memos.feed.sort_created_asc' },
  { id: 'updated-desc', orderBy: 'updated', order: 'desc', labelKey: 'memos.feed.sort_updated_desc' },
  { id: 'updated-asc', orderBy: 'updated', order: 'asc', labelKey: 'memos.feed.sort_updated_asc' },
]

const COLUMN_OPTIONS: readonly (readonly [MemoDisplayPreferences['columns'], MessageKey])[] = [
  [1, 'memos.feed.columns_1'],
  [2, 'memos.feed.columns_2'],
  [3, 'memos.feed.columns_3'],
  ['auto', 'memos.feed.columns_auto'],
]

interface QuickOption {
  id: MemoQuickFilter
  labelKey: MessageKey
  separatorBefore?: boolean
}

const QUICK_OPTIONS: readonly QuickOption[] = [
  { id: 'pinned', labelKey: 'memos.feed.quick_pinned' },
  { id: 'has_link', labelKey: 'memos.feed.quick_has_link' },
  { id: 'has_code', labelKey: 'memos.feed.quick_has_code' },
  { id: 'has_task_list', labelKey: 'memos.feed.quick_has_task_list' },
  { id: 'has_incomplete_tasks', labelKey: 'memos.feed.quick_has_incomplete_tasks' },
  { id: 'has_location', labelKey: 'memos.feed.quick_has_location' },
  { id: 'has_image', labelKey: 'memos.feed.quick_has_image' },
  { id: 'has_audio', labelKey: 'memos.feed.quick_has_audio' },
  { id: 'no_tags', labelKey: 'memos.feed.quick_no_tags' },
  { id: 'last_year_today', labelKey: 'memos.feed.quick_last_year_today', separatorBefore: true },
  { id: 'source_web', labelKey: 'memos.feed.source_web', separatorBefore: true },
  { id: 'source_share', labelKey: 'memos.feed.source_share' },
  { id: 'source_api', labelKey: 'memos.feed.source_api' },
  { id: 'source_import', labelKey: 'memos.feed.source_import' },
  { id: 'source_assistant', labelKey: 'memos.feed.source_assistant' },
  { id: 'visibility_public', labelKey: 'memos.visibility.public', separatorBefore: true },
  { id: 'visibility_protected', labelKey: 'memos.visibility.protected' },
  { id: 'visibility_private', labelKey: 'memos.visibility.private' },
  { id: 'recent_7d', labelKey: 'memos.feed.quick_recent_7d' },
  { id: 'recent_30d', labelKey: 'memos.feed.quick_recent_30d' },
]

const QUICK_BY_ID = new Map(QUICK_OPTIONS.map((option) => [option.id, option]))

export interface MemoFiltersProps {
  query: Pick<MemoUrlState, 'q' | 'tag' | 'filter' | 'quick'>
  display: MemoDisplayPreferences
  onSearch: (value: string) => void
  onRemoveTag: () => void
  onRemoveFilter: () => void
  onToggleQuick: (quick: MemoQuickFilter) => void
  onRemoveQuick: (quick: MemoQuickFilter) => void
  onClear: () => void
  onSortChange: (orderBy: MemoOrderField, order: MemoOrderDirection) => void
  onDisplayChange: (patch: Partial<Pick<MemoDisplayPreferences, 'columns' | 'compact' | 'linkPreview'>>) => void
}

export function MemoFilters({
  query,
  display,
  onSearch,
  onRemoveTag,
  onRemoveFilter,
  onToggleQuick,
  onRemoveQuick,
  onClear,
  onSortChange,
  onDisplayChange,
}: MemoFiltersProps): ReactElement {
  const { draft, setDraft } = useDebouncedDraft(query.q, onSearch, 300)
  const { field, clear } = useFilterInput({
    value: draft,
    escapeWhenEmpty: 'blur',
    onClear: () => setDraft(''),
  })
  const [sortOpen, setSortOpen] = useState(false)
  const [displayOpen, setDisplayOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [quickFindOpen, setQuickFindOpen] = useState(false)
  const sortRef = useRef<HTMLButtonElement>(null)
  const displayRef = useRef<HTMLButtonElement>(null)
  const filterRef = useRef<HTMLButtonElement>(null)
  const hasFilters = query.q.trim() !== ''
    || query.tag !== null
    || query.filter.trim() !== ''
    || query.quick.length > 0

  const sortItems: MenuItem[] = SORT_OPTIONS.map((option) => ({
    id: option.id,
    label: t(option.labelKey),
    checked: display.timeBasis === option.orderBy && display.order === option.order,
    onSelect: () => onSortChange(option.orderBy, option.order),
  }))

  const filterItems: MenuItem[] = QUICK_OPTIONS.map((option) => ({
    id: `quick-${option.id}`,
    label: t(option.labelKey),
    checked: query.quick.includes(option.id),
    separatorBefore: option.separatorBefore,
    onSelect: () => onToggleQuick(option.id),
  }))

  const displayItems: MenuItem[] = [
    ...COLUMN_OPTIONS.map(([columns, labelKey]) => ({
      id: `columns-${columns}`,
      label: t(labelKey),
      checked: display.columns === columns,
      onSelect: () => onDisplayChange({ columns }),
    })),
    {
      id: 'compact',
      label: t('memos.feed.compact'),
      checked: display.compact,
      separatorBefore: true,
      onSelect: () => onDisplayChange({ compact: !display.compact }),
    },
    {
      id: 'link-preview',
      label: t('memos.feed.link_preview'),
      checked: display.linkPreview,
      onSelect: () => onDisplayChange({ linkPreview: !display.linkPreview }),
    },
    {
      id: 'time-created',
      label: t('memos.feed.time_created'),
      checked: display.timeBasis === 'created',
      separatorBefore: true,
      onSelect: () => onSortChange('created', display.order),
    },
    {
      id: 'time-updated',
      label: t('memos.feed.time_updated'),
      checked: display.timeBasis === 'updated',
      onSelect: () => onSortChange('updated', display.order),
    },
  ]

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <div className="flex w-full min-w-0 items-center gap-1 sm:w-72">
        <div className="min-w-0 flex-1">
          <Input
            {...field}
            type="search"
            aria-label={t('memos.feed.search_label')}
            placeholder={t('memos.feed.search_placeholder')}
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            leading={<Search size={13} />}
            trailing={draft ? (
              <TooltipIconButton label={t('memos.feed.clear_search')} size="xs" onClick={clear}>
                <X size={12} />
              </TooltipIconButton>
            ) : undefined}
            className="h-9 text-[length:var(--text-12)] [&::-webkit-search-cancel-button]:hidden [&::-webkit-search-results-button]:hidden md:h-7"
          />
        </div>
        <TooltipIconButton
          label={t('memos.feed.quick_find')}
          tooltipSide="bottom"
          size="sm"
          className="size-9 md:size-7"
          aria-haspopup="dialog"
          aria-expanded={quickFindOpen}
          onClick={() => setQuickFindOpen(true)}
        >
          <TextSearch size={14} />
        </TooltipIconButton>
      </div>
      {query.tag ? (
        <TagChip
          label={query.tag}
          sigil
          pressed
          onPress={onRemoveTag}
          ariaLabel={t('memos.feed.remove_tag', { tag: query.tag })}
          trailing={<X size={10} aria-hidden="true" />}
        />
      ) : null}
      {query.filter.trim() ? (
        <TagChip
          label={query.filter}
          pressed
          onPress={onRemoveFilter}
          ariaLabel={t('memos.feed.remove_filter')}
          className="max-w-[var(--memo-filter-chip-max-width)]"
          trailing={<X size={10} aria-hidden="true" />}
        />
      ) : null}
      {query.quick.map((id) => {
        const option = QUICK_BY_ID.get(id)
        if (!option) return null
        const label = t(option.labelKey)
        return (
          <TagChip
            key={id}
            label={label}
            pressed
            onPress={() => onRemoveQuick(id)}
            ariaLabel={t('memos.feed.remove_quick', { filter: label })}
            trailing={<X size={10} aria-hidden="true" />}
          />
        )
      })}
      {hasFilters ? (
        <Button size="sm" variant="ghost" className="h-9 md:h-7" onClick={onClear}>
          {t('memos.feed.clear_filters')}
        </Button>
      ) : null}
      <div className="ml-auto flex shrink-0 items-center gap-1">
        <TooltipIconButton
          ref={filterRef}
          label={t('memos.feed.filters')}
          tooltipSide="bottom"
          size="sm"
          active={filterOpen || query.quick.length > 0}
          aria-haspopup="menu"
          aria-expanded={filterOpen}
          onClick={() => setFilterOpen((value) => !value)}
        >
          <Filter size={14} />
        </TooltipIconButton>
        <Menu
          anchor={filterRef}
          open={filterOpen}
          onClose={() => setFilterOpen(false)}
          items={filterItems}
          label={t('memos.feed.filters')}
          align="end"
          width={220}
        />
        <TooltipIconButton
          ref={sortRef}
          label={t('memos.feed.sort')}
          tooltipSide="bottom"
          size="sm"
          active={sortOpen}
          aria-haspopup="menu"
          aria-expanded={sortOpen}
          onClick={() => setSortOpen((value) => !value)}
        >
          <ArrowUpDown size={14} />
        </TooltipIconButton>
        <Menu
          anchor={sortRef}
          open={sortOpen}
          onClose={() => setSortOpen(false)}
          items={sortItems}
          label={t('memos.feed.sort')}
          align="end"
          width={220}
        />
        <TooltipIconButton
          ref={displayRef}
          label={t('memos.feed.display')}
          tooltipSide="bottom"
          size="sm"
          active={displayOpen}
          aria-haspopup="menu"
          aria-expanded={displayOpen}
          onClick={() => setDisplayOpen((value) => !value)}
        >
          <LayoutGrid size={14} />
        </TooltipIconButton>
        <Menu
          anchor={displayRef}
          open={displayOpen}
          onClose={() => setDisplayOpen(false)}
          items={displayItems}
          label={t('memos.feed.display')}
          align="end"
          width={220}
        />
      </div>
      {quickFindOpen ? (
        <MemoQuickFind open query={query} onClose={() => setQuickFindOpen(false)} />
      ) : null}
    </div>
  )
}
