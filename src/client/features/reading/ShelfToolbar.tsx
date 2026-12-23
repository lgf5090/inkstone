/**
 * The shelf's filter row: free-text search, reading-state filter, layout choice and sort order.
 */
import { Images, LayoutGrid, List, Sparkles } from 'lucide-react'
import { Segmented } from '../../components/form'
import { FilterInput } from '../../components/FilterInput'
import { t } from '../../lib/i18n'
import type { Query as QueryNode } from '../../lib/query-match'
import type { ShelfFilter, ShelfSort } from './page-context'
import type { ShelfViewMode } from './shelf-view'

/** The four shelf layouts, in the order the toolbar offers them. */
export const SHELF_VIEW_ICONS: Record<ShelfViewMode, React.ReactNode> = {
  adaptive: <Sparkles size={13} />,
  grid: <LayoutGrid size={13} />,
  list: <List size={13} />,
  covers: <Images size={13} />,
}

export interface ShelfToolbarProps {
  query: string
  onQuery: (value: string) => void
  bookQuery: QueryNode
  filter: ShelfFilter
  onFilter: (value: ShelfFilter) => void
  shelfView: ShelfViewMode
  onShelfView: (mode: ShelfViewMode) => void
  sort: ShelfSort
  onSort: (value: ShelfSort) => void
}

export function ShelfToolbar({ query, onQuery, bookQuery, filter, onFilter, shelfView, onShelfView, sort, onSort }: ShelfToolbarProps) {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-2">
      <div className="min-w-[160px] flex-1 md:max-w-[280px]">
        <FilterInput
          size="panel"
          className="mt-0"
          value={query}
          onChange={onQuery}
          query={bookQuery}
          label={t('reading.search_shelf')}
          placeholder={t('reading.search_shelf_placeholder')}
        />
      </div>
      <Segmented
        size="sm"
        value={filter}
        onChange={onFilter}
        options={[
          { value: 'all', label: t('reading.filter_all') },
          { value: 'reading', label: t('reading.filter_reading') },
          { value: 'finished', label: t('reading.filter_finished') },
          { value: 'marked', label: t('reading.filter_marked') },
        ]}
      />
      <Segmented
        size="sm"
        value={shelfView}
        onChange={onShelfView}
        options={[
          { value: 'adaptive', title: t('reading.shelf_view_adaptive'), label: SHELF_VIEW_ICONS.adaptive },
          { value: 'grid', title: t('reading.shelf_view_grid'), label: SHELF_VIEW_ICONS.grid },
          { value: 'list', title: t('reading.shelf_view_list'), label: SHELF_VIEW_ICONS.list },
          { value: 'covers', title: t('reading.shelf_view_covers'), label: SHELF_VIEW_ICONS.covers },
        ]}
      />
      <Segmented
        size="sm"
        value={sort}
        onChange={onSort}
        options={[
          { value: 'recent', label: t('reading.sort_recent') },
          { value: 'added', label: t('reading.sort_added') },
          { value: 'title', label: t('reading.sort_title') },
          { value: 'progress', label: t('reading.sort_progress') },
        ]}
      />
    </div>
  )
}