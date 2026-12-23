
import { Camera, ChevronLeft, ChevronRight, Code2, Columns3, Filter, Loader2, Plus, RefreshCw, Save, Search, Trash2, Undo2, Upload, Wand2, X } from 'lucide-react'
import type { ParsedTable, TableSortRule } from '@shared/development/database/types'
import { MAX_QUERY_BYTES, MAX_QUERY_ROWS } from '@shared/development/database/types'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { t } from '../../../lib/i18n'
import { Button, IconButton } from '../../../components/primitives'
import { Checkbox, Input } from '../../../components/form'
import { Drawer, Menu, Modal } from '../../../components/overlay'
import { SelectMenu } from '../../../components/select-menu'
import { ResultGrid } from './ResultGrid'
import { RowDetailPanel } from './RowDetailPanel'
import { DistinctValuePanel } from './DistinctValuePanel'
import { CellTransformDialog } from './CellTransformDialog'
import { CsvImportDialog } from './CsvImportDialog'
import { DataGenerateDialog } from './DataGenerateDialog'
import { ExportPanel } from './ExportPanel'
import { AggregatePanel } from './AggregatePanel'
import { ToolbarPanel } from './ToolbarPanel'
import type { StudioDriver } from './drivers'
import { ColumnProfileDialog, type ColumnProfileTarget } from './ColumnProfileDialog'
import type { FilterCondition } from './types'
import type { CellEditControl } from './grid-enhancements'
import { FilterDialog, ReferenceRowsDialog, TooltipIcon } from './DataTableDialogs'
import { operatorLabelKey, type ReferenceRequest } from './DataTableDialogs'

import type { Dispatch, SetStateAction, RefObject, JSX } from 'react'
import type { StreamTableRowsResult } from './table-export'
import type { DataTableDirtyCells } from './use-data-table-dirty-guard'
export interface DataTableViewProps {
  reload: (targetPage: number, targetPageSize: number, targetSort: TableSortRule[], targetWhere?: { sql: string; params: unknown[]; } | null | undefined, skipCount?: boolean | undefined) => Promise<boolean>;
  page: number;
  pageSize: number;
  sort: TableSortRule[];
  where: { sql: string; params: unknown[]; } | null;
  loading: boolean;
  setFilterOpen: Dispatch<SetStateAction<boolean>>;
  filters: FilterCondition[];
  editable: boolean;
  openInsert: (prefill?: Record<string, unknown>) => void;
  setImportOpen: Dispatch<SetStateAction<boolean>>;
  setGenerateOpen: Dispatch<SetStateAction<boolean>>;
  deleteSelected: () => Promise<void>;
  selectedRows: Set<number>;
  dirtyCount: number;
  commitChanges: () => Promise<void>;
  clearDirty: () => void;
  setEditing: Dispatch<SetStateAction<{ row: number; col: number; } | null>>;
  visibleColumns: string[];
  visible: { columns: string[]; rows: unknown[][]; };
  table: ParsedTable;
  truncated: boolean;
  maskSensitive: boolean;
  streamTable: (onChunk: (columns: string[], rows: unknown[][]) => void | Promise<void>) => Promise<StreamTableRowsResult>;
  snapshotGrid: () => Promise<void>;
  setSqlOpen: Dispatch<SetStateAction<boolean>>;
  sqlOpen: boolean;
  columnsAnchor: RefObject<HTMLButtonElement | null>;
  setColumnsOpen: Dispatch<SetStateAction<boolean>>;
  columnsOpen: boolean;
  hiddenColumns: Set<number>;
  refreshSeconds: number;
  lastRefreshAt: Date | null;
  setRefreshSeconds: Dispatch<SetStateAction<number>>;
  total: number | null;
  countError: string | null;
  countLoading: boolean;
  retryCount: () => Promise<void>;
  submitSearch: () => Promise<void>;
  applyPageSize: (nextSize: number) => Promise<void>;
  goPage: (next: number) => void;
  totalPages: number;
  hasMore: boolean;
  loadingMore: boolean;
  loadMoreCursor: () => Promise<void>;
  canLoadMoreCursor: boolean;
  search: string;
  setSearch: Dispatch<SetStateAction<string>>;
  searchTimer: RefObject<ReturnType<typeof setTimeout> | null>;
  discardEditsIfConfirmed: () => Promise<boolean>;
  setDebouncedSearch: Dispatch<SetStateAction<string>>;
  loadAfterDiscard: (targetPage: number, targetPageSize: number, targetSort: TableSortRule[], targetWhere?: { sql: string; params: unknown[]; } | null, skipCount?: boolean) => Promise<void>;
  textSearchColumns: string[];
  applyFilters: (next: FilterCondition[]) => Promise<void>;
  setQuickFilter: (column: string, value: string) => void;
  quickFilters: Record<string, string>;
  loadError: string | null;
  mutationConflict: string | null;
  setMutationConflict: Dispatch<SetStateAction<string | null>>;
  columns: string[];
  rows: unknown[][];
  dirty: DataTableDirtyCells;
  sortBy: (column: string, additive: boolean) => void;
  sortOne: (column: string, dir: "ASC" | "DESC") => void;
  setDistinctColumn: Dispatch<SetStateAction<string | null>>;
  openProfile: (columnIndex: number) => void;
  openColumnReferences: (columnIndex: number) => void;
  setHiddenColumns: Dispatch<SetStateAction<Set<number>>>;
  setSelectedRows: Dispatch<SetStateAction<Set<number>>>;
  detailRow: number | null;
  setDetailRow: Dispatch<SetStateAction<number | null>>;
  editInputType: (column: number) => "date" | "time" | "datetime-local" | undefined;
  editControl: CellEditControl | null;
  fkOptions: string[];
  onEditCommitValue: (value: string) => void;
  onPasteMatrix: (row: number, col: number, matrix: string[][]) => void;
  editing: { row: number; col: number; } | null;
  startEdit: (row: number, column: number) => void;
  editValue: string;
  setEditValue: Dispatch<SetStateAction<string>>;
  commitEdit: () => void;
  setContextMenu: Dispatch<SetStateAction<{ row: number; col: number; x: number; y: number; } | null>>;
  gridKey: string | undefined;
  readOnlyColumns: Set<string>;
  saveDetail: (values: Record<string, string | null>) => Promise<void>;
  setReferenceRequest: Dispatch<SetStateAction<ReferenceRequest | null>>;
  contextMenu: { row: number; col: number; x: number; y: number; } | null;
  contextItems: ({ id: string; label: string; icon: JSX.Element; onSelect: () => void; separatorBefore?: undefined; tone?: undefined; } | { id: string; label: string; onSelect: () => void; icon?: undefined; separatorBefore?: undefined; tone?: undefined; } | { id: string; label: string; icon: JSX.Element; separatorBefore: boolean; onSelect: () => void; tone?: undefined; } | { id: string; label: string; separatorBefore: boolean; onSelect: () => void; icon?: undefined; tone?: undefined; } | { id: string; label: string; tone: "danger"; separatorBefore: boolean; onSelect: () => void; icon?: undefined; })[];
  driver: StudioDriver;
  referenceRequest: ReferenceRequest | null;
  cellEditor: { row: number; col: number; value: string; format: "text" | "json"; } | null;
  setCellEditor: Dispatch<SetStateAction<{ row: number; col: number; value: string; format: "text" | "json"; } | null>>;
  setCellDirty: (row: number, column: number, value: unknown) => void;
  insertOpen: boolean;
  setInsertOpen: Dispatch<SetStateAction<boolean>>;
  submitInsert: () => Promise<void>;
  insertCount: string;
  setInsertCount: Dispatch<SetStateAction<string>>;
  insertNulls: Set<string>;
  insertValues: Record<string, string>;
  setInsertValues: Dispatch<SetStateAction<Record<string, string>>>;
  setInsertNulls: Dispatch<SetStateAction<Set<string>>>;
  currentSql: string;
  generateOpen: boolean;
  ensureWritable: (() => Promise<boolean>) | undefined;
  onError: (message: string) => void;
  importOpen: boolean;
  onSchemaChanged: (() => void) | undefined;
  transformCell: { row: number; col: number; } | null;
  setTransformCell: Dispatch<SetStateAction<{ row: number; col: number; } | null>>;
  distinctColumn: string | null;
  searchColumns: string[];
  pickDistinct: (value: string | null) => void;
  profileColumn: ColumnProfileTarget | null;
  setProfileColumn: Dispatch<SetStateAction<ColumnProfileTarget | null>>;
  filterOpen: boolean;
  PAGE_SIZES: readonly [50, 100, 200];
}

export function DataTableView({
  reload,
  page,
  pageSize,
  sort,
  where,
  loading,
  setFilterOpen,
  filters,
  editable,
  openInsert,
  setImportOpen,
  setGenerateOpen,
  deleteSelected,
  selectedRows,
  dirtyCount,
  commitChanges,
  clearDirty,
  setEditing,
  visibleColumns,
  visible,
  table,
  truncated,
  maskSensitive,
  streamTable,
  snapshotGrid,
  setSqlOpen,
  sqlOpen,
  columnsAnchor,
  setColumnsOpen,
  columnsOpen,
  hiddenColumns,
  refreshSeconds,
  lastRefreshAt,
  setRefreshSeconds,
  total,
  countError,
  countLoading,
  retryCount,
  submitSearch,
  applyPageSize,
  goPage,
  totalPages,
  hasMore,
  loadingMore,
  loadMoreCursor,
  canLoadMoreCursor,
  search,
  setSearch,
  applyFilters,
  setQuickFilter,
  quickFilters,
  loadError,
  mutationConflict,
  setMutationConflict,
  columns,
  rows,
  dirty,
  sortBy,
  sortOne,
  setDistinctColumn,
  openProfile,
  openColumnReferences,
  setHiddenColumns,
  setSelectedRows,
  detailRow,
  setDetailRow,
  editInputType,
  editControl,
  fkOptions,
  onEditCommitValue,
  onPasteMatrix,
  editing,
  startEdit,
  editValue,
  setEditValue,
  commitEdit,
  setContextMenu,
  gridKey,
  readOnlyColumns,
  saveDetail,
  setReferenceRequest,
  contextMenu,
  contextItems,
  driver,
  referenceRequest,
  cellEditor,
  setCellEditor,
  setCellDirty,
  insertOpen,
  setInsertOpen,
  submitInsert,
  insertCount,
  setInsertCount,
  insertNulls,
  insertValues,
  setInsertValues,
  setInsertNulls,
  currentSql,
  generateOpen,
  ensureWritable,
  onError,
  importOpen,
  onSchemaChanged,
  transformCell,
  setTransformCell,
  distinctColumn,
  searchColumns,
  pickDistinct,
  profileColumn,
  setProfileColumn,
  filterOpen,
  PAGE_SIZES,
}: DataTableViewProps) {
  return (<div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-2 overflow-x-auto border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5">
        <div role="group" aria-label={t('development.database.table.toolbar_data')} className="flex shrink-0 items-center gap-1">
          <TooltipIcon
            label={t('development.database.table.refresh')}
            onClick={() => void reload(page, pageSize, sort, where)}
          >
            {loading ? <Loader2 size={15} className="animate-spin" /> : <RefreshCw size={15} />}
          </TooltipIcon>
          <Button variant="secondary" size="sm" onClick={() => setFilterOpen(true)}>
            <Filter size={14} className={filters.length > 0 ? 'text-[var(--accent)]' : undefined} />
            {t('development.database.table.filter')}
            {filters.length > 0 && <span className="rounded bg-[var(--accent-soft)] px-1 text-[length:var(--text-11)] text-[var(--accent)]">{filters.length}</span>}
          </Button>
          {editable && (
            <>
              <Button size="sm" onClick={() => openInsert()}><Plus size={14} />{t('development.database.table.insert_row')}</Button>
              <Button variant="secondary" size="sm" onClick={() => setImportOpen(true)}>
                <Upload size={14} />
                {t('development.database.import.button')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setGenerateOpen(true)}>
                <Wand2 size={14} />
                {t('development.database.generate.button')}
              </Button>
              <Button variant="ghost" size="sm" className="text-[var(--danger)] hover:text-[var(--danger)]" onClick={() => void deleteSelected()} disabled={selectedRows.size === 0}>
                <Trash2 size={14} />
                {t('development.database.table.delete')}
                {selectedRows.size > 0 ? ` ${selectedRows.size}` : ''}
              </Button>
              {dirtyCount > 0 && (
                <>
                  <Button size="sm" onClick={() => void commitChanges()}>
                    <Save size={14} />
                    {t('development.database.table.commit', { count: dirtyCount })}
                  </Button>
                  <Button variant="ghost" size="sm" onClick={() => { clearDirty(); setEditing(null) }}>
                    <Undo2 size={14} />
                    {t('development.database.table.discard')}
                  </Button>
                </>
              )}
            </>
          )}
        </div>
        <span aria-hidden="true" className="h-4 w-px shrink-0 bg-[var(--border-subtle)]" />
        <div role="group" aria-label={t('development.database.table.toolbar_view')} className="flex shrink-0 items-center gap-1">
          <ExportPanel columns={visibleColumns} rows={visible.rows} tableName={table.name} selectedRows={selectedRows} truncated={truncated} maskSensitive={maskSensitive} streamTable={streamTable} />
          <AggregatePanel columns={visibleColumns} rows={visible.rows} selectedRows={selectedRows} />
          <Button variant="ghost" size="sm" aria-label={t('development.database.snapshot.grid')} onClick={() => void snapshotGrid()}>
            <Camera size={14} />
            <span className="hidden xl:inline">{t('development.database.snapshot.grid')}</span>
          </Button>
          <Button variant="ghost" size="sm" onClick={() => setSqlOpen((value) => !value)} aria-pressed={sqlOpen} aria-label={t('development.database.grid.show_sql')}>
            <Code2 size={14} />
            <span className="hidden xl:inline">{t('development.database.grid.show_sql')}</span>
          </Button>
          <Button ref={columnsAnchor} variant="ghost" size="sm" onClick={() => setColumnsOpen((value) => !value)} aria-haspopup="dialog" aria-expanded={columnsOpen} aria-label={t('development.database.table.columns')}>
            <Columns3 size={14} />
            <span className="hidden xl:inline">{t('development.database.table.columns')}</span>
            {hiddenColumns.size > 0 && <span className="rounded bg-[var(--accent-soft)] px-1 text-[length:var(--text-11)] text-[var(--accent)]">{hiddenColumns.size}</span>}
          </Button>
          {refreshSeconds > 0 && lastRefreshAt && (
            <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('development.database.table.refreshed_at', { time: lastRefreshAt.toLocaleTimeString(undefined, { hour12: false }) })}
            </span>
          )}
          <SelectMenu
            label={t('development.database.table.auto_refresh')}
            value={String(refreshSeconds)}
            options={[0, 5, 15, 30, 60].map((seconds) => ({ value: String(seconds), label: seconds === 0 ? t('development.database.table.auto_refresh_off') : t('development.database.table.refresh_every', { seconds }) }))}
            onChange={(value) => setRefreshSeconds(Number(value))}
            className="w-28"
            size="sm"
          />
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5">
        <div className="relative min-w-0 flex-1">
          <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
          <Input
            value={search}
            onChange={(event) => setSearch(event.target.value)}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return
              if (isEnterKey(event)) {
                void submitSearch()
              }
              if (event.key === 'Escape') setSearch('')
            }}
            placeholder={t('development.database.table.search_placeholder', { table: table.name })}
            className="h-8 pl-8 pr-8 text-[length:var(--text-11)]"
          />
          {search && (
            <button type="button" onClick={() => setSearch('')} aria-label={t('development.database.common.clear')} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-tertiary)]">
              <X size={12} />
            </button>
          )}
        </div>
      </div>

      {filters.length > 0 && (
        <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1">
          {filters.map((filter) => (
            <span key={filter.id} className="flex items-center gap-1 rounded bg-[var(--bg-inset)] px-1.5 py-0.5 text-[length:var(--text-11)]">
              <span className="font-medium">{filter.column}</span>
              <span className="opacity-70">{t(operatorLabelKey(filter.op))}</span>
              <span className="text-[var(--text-tertiary)]">{filter.op === 'isNull' || filter.op === 'notNull' ? '' : filter.value}</span>
              <button type="button" onClick={() => {
                const next = filters.filter((entry) => entry.id !== filter.id)
                void applyFilters(next)
              }} aria-label={t('development.database.table.remove_filter')} className="rounded p-0.5 text-[var(--text-tertiary)] hover:text-[var(--danger)]">
                <X size={11} />
              </button>
            </span>
          ))}
        </div>
      )}

      {total === null && (
        <div role="status" className="flex shrink-0 items-center gap-2 border-b border-[var(--warning)]/30 bg-[var(--warning-soft)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--warning)]">
          <span className="min-w-0 flex-1 truncate" title={countError ?? undefined}>
            {countError ? t('development.database.table.count_failed', { message: countError }) : t('development.database.table.total_unknown')}
          </span>
          <Button variant="secondary" size="sm" loading={countLoading} onClick={() => void retryCount()}>
            {t('development.database.table.retry_count')}
          </Button>
        </div>
      )}

      {loadError && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--danger)]">
          <span className="min-w-0 flex-1 truncate" title={loadError}>{loadError}</span>
          <Button variant="secondary" size="sm" onClick={() => void reload(page, pageSize, sort, where)}>{t('common.retry')}</Button>
        </div>
      )}

      {mutationConflict && (
        <div role="alert" className="flex shrink-0 items-center gap-2 border-b border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--danger)]">
          <span className="min-w-0 flex-1 truncate" title={mutationConflict}>{t('common.save_failed')} · {mutationConflict}</span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => void (async () => {
              if (await reload(page, pageSize, sort, where)) setMutationConflict(null)
            })()}
          >
            {t('development.database.table.refresh')}
          </Button>
        </div>
      )}

      <div className="relative min-h-0 flex-1">
        {editable ? (
          <ResultGrid
            columns={columns}
            rows={rows}
            dirty={dirty}
            sort={sort}
            onSort={sortBy}
            onSortDir={sortOne}
            onDistinctColumn={setDistinctColumn}
            onProfileColumn={openProfile}
            onViewReferences={openColumnReferences}
            hiddenColumns={hiddenColumns}
            onToggleColumn={(index) => setHiddenColumns((current) => {
              const next = new Set(current)
              if (next.has(index)) next.delete(index)
              else next.add(index)
              return next
            })}
            selectedRows={selectedRows}
            onSelectionChange={setSelectedRows}
            selectedRow={detailRow}
            onRowClick={(index) => setDetailRow(index)}
            rowKeyHint={t('development.database.table.double_click_edit')}
            editInputType={editInputType}
            editControl={editControl}
            fkOptions={fkOptions}
            onEditCommitValue={onEditCommitValue}
            quickFilters={quickFilters}
            onQuickFilterChange={setQuickFilter}
            editable
            editing={editing}
            onEdit={startEdit}
            editValue={editValue}
            onEditValueChange={setEditValue}
            onEditCommit={commitEdit}
            onEditCancel={() => setEditing(null)}
            onCellContextMenu={(row, col, x, y) => setContextMenu({ row, col, x, y })}
            onPasteMatrix={onPasteMatrix}
            maskSensitive={maskSensitive}
            {...(gridKey ? { layoutKey: gridKey } : {})}
          />
        ) : (
          <ResultGrid
            columns={columns}
            rows={rows}
            sort={sort}
            onSort={sortBy}
            onDistinctColumn={setDistinctColumn}
            onProfileColumn={openProfile}
            onViewReferences={openColumnReferences}
            hiddenColumns={hiddenColumns}
            onToggleColumn={(index) => setHiddenColumns((current) => {
              const next = new Set(current)
              if (next.has(index)) next.delete(index)
              else next.add(index)
              return next
            })}
            selectedRows={selectedRows}
            onSelectionChange={setSelectedRows}
            selectedRow={detailRow}
            onRowClick={(index) => setDetailRow(index)}
            rowKeyHint={t('development.database.table.readonly_hint')}
            quickFilters={quickFilters}
            onQuickFilterChange={setQuickFilter}
            maskSensitive={maskSensitive}
            {...(gridKey ? { layoutKey: gridKey } : {})}
          />
        )}
        {detailRow !== null && rows[detailRow] && (
          <Drawer
            open
            onClose={() => setDetailRow(null)}
            ariaLabel={t('development.database.table.row_detail', { table: table.name, row: detailRow + 1 })}
            width={384}
            bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden p-0"
          >
            <RowDetailPanel
              columns={columns}
              row={rows[detailRow]!}
              title={t('development.database.table.row_detail', { table: table.name, row: detailRow + 1 })}
              editable={editable}
              readOnlyColumns={readOnlyColumns}
              onSave={(values) => saveDetail(values)}
              onViewReferences={(column) => setReferenceRequest({ column, row: detailRow })}
              onClose={() => setDetailRow(null)}
            />
          </Drawer>
        )}
      </div>

      <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 border-t border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
        {truncated && (
          <span className="shrink-0 rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--warning)]">
            {t('development.database.query.truncated', { rows: MAX_QUERY_ROWS, size: MAX_QUERY_BYTES / (1024 * 1024) })}
          </span>
        )}
        <span className="mr-auto">{total === null ? t('development.database.table.total_unknown') : t('development.database.table.total_rows', { count: total })}</span>
        {hasMore && (
          <Button
            variant="secondary"
            size="sm"
            loading={loadingMore}
            disabled={!canLoadMoreCursor && !loadingMore}
            title={!canLoadMoreCursor ? t('development.database.table.load_more_hint') : undefined}
            onClick={() => void loadMoreCursor()}
          >
            {t('development.database.table.load_more')}
          </Button>
        )}
        <SelectMenu
          label={t('development.database.table.page_size')}
          value={String(pageSize)}
          options={PAGE_SIZES.map((size) => ({ value: String(size), label: `${size}/${t('development.database.table.page')}` }))}
          onChange={(value) => void applyPageSize(Number(value))}
          className="w-24"
          size="sm"
        />
        <IconButton label={t('development.database.table.prev_page')} size="sm" disabled={page <= 0 || loading} onClick={() => goPage(page - 1)}>
          <ChevronLeft size={14} />
        </IconButton>
        <span className="tabular-nums">
          {totalPages > 0
            ? `${page + 1}/${totalPages}`
            : hasMore ? `${page + 1}/?` : `${page + 1}/${page + 1}`}
        </span>
        {page >= 100 && (
          <span className="shrink-0 text-[var(--warning)]" title={t('development.database.table.deep_page_hint', { page: page + 1 })}>
            {'OFFSET'}
          </span>
        )}
        <IconButton
          label={t('development.database.table.next_page')}
          size="sm"
          disabled={loading || (total !== null ? page >= totalPages - 1 : !hasMore)}
          onClick={() => goPage(page + 1)}
        >
          <ChevronRight size={14} />
        </IconButton>
      </div>

      <ToolbarPanel open={columnsOpen} onClose={() => setColumnsOpen(false)} anchor={columnsAnchor} label={t('development.database.table.columns')} width={260}>
        <div className="mb-1 flex items-center justify-between px-1">
          <span className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('development.database.table.visible_columns', { shown: columns.length - hiddenColumns.size, total: columns.length })}</span>
          {hiddenColumns.size > 0 && <Button variant="ghost" size="sm" onClick={() => setHiddenColumns(new Set())}>{t('development.database.table.show_all')}</Button>}
        </div>
        <div className="max-h-80 overflow-y-auto">
          {columns.map((column, index) => (
            <label key={`${column}-${index}`} className="flex cursor-pointer items-center gap-2 rounded px-1.5 py-1 text-[length:var(--text-12)] hover:bg-[var(--bg-hover)]">
              <Checkbox
                checked={!hiddenColumns.has(index)}
                ariaLabel={column}
                onChange={() => setHiddenColumns((current) => {
                  const next = new Set(current)
                  if (next.has(index)) next.delete(index)
                  else next.add(index)
                  return next
                })}
              />
              <span className="truncate">{column}</span>
            </label>
          ))}
        </div>
      </ToolbarPanel>

      <Menu
        anchor={contextMenu ? { x: contextMenu.x, y: contextMenu.y } : { x: 0, y: 0 }}
        open={contextMenu !== null}
        onClose={() => setContextMenu(null)}
        label={t('development.database.table.cell_actions')}
        items={contextItems}
        width={230}
      />

      <ReferenceRowsDialog
        driver={driver}
        table={table.name}
        columns={columns}
        request={referenceRequest}
        row={referenceRequest?.row != null ? rows[referenceRequest.row] ?? null : null}
        onClose={() => setReferenceRequest(null)}
      />

      <Modal
        open={cellEditor !== null}
        onClose={() => setCellEditor(null)}
        title={cellEditor?.format === 'json' ? t('development.database.table.json_editor') : t('development.database.table.text_editor')}
        width={640}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setCellEditor(null)}>{t('development.database.common.cancel')}</Button>
            <Button size="sm" onClick={() => { if (cellEditor) { setCellDirty(cellEditor.row, cellEditor.col, cellEditor.value); setCellEditor(null) } }}>{t('development.database.table.save_to_cell')}</Button>
          </>
        }
      >
        <textarea
          value={cellEditor?.value ?? ''}
          onChange={(event) => setCellEditor((current) => current ? { ...current, value: event.target.value } : current)}
          spellCheck={false}
          className="h-[50vh] w-full resize-none rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-inset)] p-3 font-mono text-[length:var(--text-12)] text-[var(--text-primary)] outline-none"
        />
      </Modal>

      <Modal
        open={insertOpen}
        onClose={() => setInsertOpen(false)}
        title={t('development.database.table.insert_title', { table: table.name })}
        width={520}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setInsertOpen(false)}>{t('development.database.common.cancel')}</Button>
            <Button size="sm" onClick={() => void submitInsert()}>{t('development.database.table.insert')}</Button>
          </>
        }
      >
        <div className="mb-2 flex items-center gap-2">
          <span className="text-[length:var(--text-11)] text-[var(--text-secondary)]">{t('development.database.table.insert_count')}</span>
          <Input value={insertCount} onChange={(event) => setInsertCount(event.target.value)} className="h-8 w-20 text-[length:var(--text-12)]" inputMode="numeric" aria-label={t('development.database.table.insert_count')} />
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.table.insert_count_hint')}</span>
        </div>
        <div className="max-h-[60vh] space-y-2 overflow-y-auto pr-1">
          {table.columns.map((column) => (
            <div key={column.name} className="grid grid-cols-[120px_1fr_auto] items-center gap-2">
              <span className="truncate text-[length:var(--text-11)] text-[var(--text-secondary)]" title={column.name}>
                {column.name}{column.pk ? ' *' : ''}
              </span>
              <Input
                value={insertNulls.has(column.name) ? '' : (insertValues[column.name] ?? '')}
                disabled={insertNulls.has(column.name)}
                aria-label={column.name}
                placeholder={column.default ? t('development.database.table.default_prefix', { value: column.default }) : column.type}
                onChange={(event) => setInsertValues((current) => ({ ...current, [column.name]: event.target.value }))}
                className="h-8 text-[length:var(--text-12)]"
              />
              <Checkbox
                checked={insertNulls.has(column.name)}
                ariaLabel={t('development.database.table.null_for', { column: column.name })}
                onChange={(next) => setInsertNulls((current) => {
                  const set = new Set(current)
                  if (next) set.add(column.name)
                  else set.delete(column.name)
                  return set
                })}
                label={t('development.database.table.null')}
              />
            </div>
          ))}
        </div>
      </Modal>

      {sqlOpen && (
        <div className="shrink-0 border-t border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5">
          <pre className="max-h-32 overflow-auto font-mono text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-all">{currentSql || '—'}</pre>
        </div>
      )}

      <DataGenerateDialog
        open={generateOpen}
        table={table}
        driver={driver}
        {...(ensureWritable ? { ensureWritable } : {})}
        onClose={() => setGenerateOpen(false)}
        onGenerated={() => void reload(page, pageSize, sort, where)}
        onError={onError}
      />

      <CsvImportDialog
        open={importOpen}
        table={table}
        driver={driver}
        {...(ensureWritable ? { ensureWritable } : {})}
        onClose={() => setImportOpen(false)}
        onImported={() => void reload(page, pageSize, sort, where)}
        {...(onSchemaChanged ? { onSchemaChanged } : {})}
        onError={onError}
      />

      <CellTransformDialog
        open={transformCell !== null}
        column={transformCell ? columns[transformCell.col] ?? '' : ''}
        value={transformCell ? rows[transformCell.row]?.[transformCell.col] : null}
        onClose={() => setTransformCell(null)}
      />

      <DistinctValuePanel
        open={distinctColumn !== null}
        table={table.name}
        column={distinctColumn ?? columns[0] ?? ''}
        knownColumns={searchColumns}
        driver={driver}
        onPick={(value) => pickDistinct(value)}
        onClose={() => setDistinctColumn(null)}
      />

      <ColumnProfileDialog
        driver={driver}
        table={table.name}
        target={profileColumn}
        onClose={() => setProfileColumn(null)}
      />

      <FilterDialog
        open={filterOpen}
        onClose={() => setFilterOpen(false)}
        columns={searchColumns}
        filters={filters}
        onChange={(next) => { void applyFilters(next) }}
      />
    </div>);
}
