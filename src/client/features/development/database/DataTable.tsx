import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ParsedTable, QueryResult, TableSortRule } from '@shared/development/database/types'
import { MAX_QUERY_ROWS } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { t } from '../../../lib/i18n'
import { copyText } from '../../../lib/clipboard'
import { useUi } from '../../../store/ui'
import { confirm, prompt } from '../../../components/overlay'
import { searchableColumns } from './data-search'
import { SNAPSHOT_MAX_ROWS, canvasToPngBlob, renderGridSnapshot } from './snapshot'
import type { StudioDriver, StudioStatement } from './drivers'
import { isAbortError } from './drivers'
import { availableRowidAlias, buildCountSql, buildTableDataSql, internalRowidAlias, safePrimaryKeyColumns } from './schema-utils'
import { buildWhere } from './filter-ops'
import { asRowMutationConflict, buildDelete, buildRowsAffectedAssertion, buildUpdate, duplicatePrimaryKeyRows, fromTemporalInput, loadForeignKeyReferenceRows, rowKeyOf, summarizeChildReferences, temporalKind, toTemporalInput, type RowMutationStatement } from './row-ops'
import { insertRowsInChunks } from './transfer-ops'
import { downloadBlob, projectColumns } from './export-utils'
import { type ColumnProfileTarget } from './ColumnProfileDialog'
import { loadHiddenColumns, saveHiddenColumns } from './grid-layout'
import { loadTableViewState, saveTableViewState } from './table-view-state'
import { streamTableRows } from './table-export'
import { isSensitiveColumn, maskValue } from './sensitive-columns'
import type { FilterCondition, FilterOperator } from './types'
import { useStudioRequest } from './use-studio-request'
import { useDataTableDirtyGuard } from './use-data-table-dirty-guard'
import { buildDataTableContextMenu } from './data-table-context-menu'
import { type ReferenceRequest } from './DataTableDialogs'
import { DataTableView } from './DataTableView'
import { buildCursorPageSql, buildPasteUpdates, coerceEditValue, editControlForColumn } from './grid-enhancements'
import { loadForeignKeyOptions } from './foreign-key-options'
const PAGE_SIZES = [50, 100, 200] as const


export interface DataTableProps {
  ensureWritable?: () => Promise<boolean>
  onSchemaChanged?: () => void
  onDirtyChange?: (dirty: boolean) => void
  driver: StudioDriver
  table: ParsedTable
  active?: boolean
  /** Stable key (connection + table) used to persist the grid layout. */
  gridKey?: string
  /** Masks password/token columns in the grid, exports and snapshots when on. */
  maskSensitive?: boolean
  onError: (message: string) => void
}

function isBlobValue(value: unknown): boolean {
  return value instanceof Uint8Array || (Boolean(value) && typeof value === 'object' && '__inkstone_blob__' in (value as object))
}

export function DataTable({ driver, table, active = true, ensureWritable, onSchemaChanged, onDirtyChange, gridKey, maskSensitive = false, onError }: DataTableProps) {
  const pkColumns = useMemo(() => safePrimaryKeyColumns(table), [table])
  const rowidAlias = useMemo(() => availableRowidAlias(table), [table])
  const rowidResultAlias = useMemo(() => internalRowidAlias(table), [table])
  const useRowid = rowidAlias !== null
  const [rowidUnavailable, setRowidUnavailable] = useState(false)
  const editable = !table.unparsed && (pkColumns.length > 0 || (useRowid && !rowidUnavailable))
  const [columns, setColumns] = useState<string[]>(table.columns.map((column) => column.name))
  const [rows, setRows] = useState<unknown[][]>([])
  const [rowids, setRowids] = useState<unknown[]>([])
  const duplicatePkRows = useMemo(
    () => duplicatePrimaryKeyRows(rows, columns, pkColumns),
    [rows, columns, pkColumns],
  )
  const [total, setTotal] = useState<number | null>(null)
  const [countError, setCountError] = useState<string | null>(null)
  const [countLoading, setCountLoading] = useState(false)
  const [hasMore, setHasMore] = useState(false)
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadingMore, setLoadingMore] = useState(false)
  const [loadTableView] = useState(() => (
    gridKey ? loadTableViewState(gridKey, table.columns.map((column) => column.name)) : null
  ))
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState<number>(loadTableView?.pageSize ?? 50)
  const [sort, setSort] = useState<TableSortRule[]>(loadTableView?.sort ?? [])
  const [filters, setFilters] = useState<FilterCondition[]>(loadTableView?.filters ?? [])
  const filtersRef = useRef(filters)
  filtersRef.current = filters
  const [fkOptions, setFkOptions] = useState<string[]>([])
  const editToken = useRef(0)
  const [search, setSearch] = useState(loadTableView?.search ?? '')
  const [debouncedSearch, setDebouncedSearch] = useState(loadTableView?.search ?? '')
  const [filterOpen, setFilterOpen] = useState(false)
  const [columnsOpen, setColumnsOpen] = useState(false)
  const columnsAnchor = useRef<HTMLButtonElement>(null)
  const [hiddenColumns, setHiddenColumns] = useState<Set<number>>(() => (
    gridKey ? loadHiddenColumns(gridKey, table.columns.map((column) => column.name)) : new Set()
  ))
  const [profileColumn, setProfileColumn] = useState<ColumnProfileTarget | null>(null)
  const [selectedRows, setSelectedRows] = useState<Set<number>>(new Set())
  const [detailRow, setDetailRow] = useState<number | null>(null)
  const [editing, setEditing] = useState<{ row: number; col: number } | null>(null)
  const [editValue, setEditValue] = useState('')
  const [insertOpen, setInsertOpen] = useState(false)
  const [insertValues, setInsertValues] = useState<Record<string, string>>({})
  const [insertNulls, setInsertNulls] = useState<Set<string>>(new Set())
  const [contextMenu, setContextMenu] = useState<{ row: number; col: number; x: number; y: number } | null>(null)
  const [cellEditor, setCellEditor] = useState<{ row: number; col: number; value: string; format: 'text' | 'json' } | null>(null)
  const [distinctColumn, setDistinctColumn] = useState<string | null>(null)
  const [transformCell, setTransformCell] = useState<{ row: number; col: number } | null>(null)
  const [sqlOpen, setSqlOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [generateOpen, setGenerateOpen] = useState(false)
  const [insertCount, setInsertCount] = useState('1')
  const [refreshSeconds, setRefreshSeconds] = useState(0)
  const [lastRefreshAt, setLastRefreshAt] = useState<Date | null>(null)
  const [currentSql, setCurrentSql] = useState('')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [mutationConflict, setMutationConflict] = useState<string | null>(null)
  const [referenceRequest, setReferenceRequest] = useState<ReferenceRequest | null>(null)
  const searchTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const lastLoadError = useRef<string | null>(null)
  const dirtyCountRef = useRef(0)
  const { start: startLoad } = useStudioRequest()
  const confirmDiscard = useCallback(async () => await confirm({
    title: t('development.database.table.uncommitted'),
    description: t('development.database.table.refresh_blocked'),
    confirmLabel: t('development.database.table.discard'),
    tone: 'danger',
  }), [])
  const {
    dirty,
    dirtyCount,
    setCellDirty: updateCellDirty,
    setCellsDirty: updateCellsDirty,
    clearCellDirty: removeCellDirty,
    clearDirty,
    guardAction,
  } = useDataTableDirtyGuard({ confirmDiscard, onDirtyChange })
  dirtyCountRef.current = dirtyCount

  const searchColumns = useMemo(() => table.columns.map((column) => column.name), [table.columns])
  // BLOB columns cannot be searched as text; casting them forced a full scan for no useful match.
  const textSearchColumns = useMemo(() => searchableColumns(table.columns), [table.columns])
  const where = useMemo(() => buildWhere(filters, debouncedSearch, textSearchColumns), [filters, debouncedSearch, textSearchColumns])
  const readOnlyColumns = useMemo(
    () => new Set(table.columns.filter((column) => /blob/i.test(column.type) || Boolean(column.generated)).map((column) => column.name)),
    [table.columns],
  )
  const visible = useMemo(() => projectColumns(columns, rows, hiddenColumns), [columns, rows, hiddenColumns])
  const visibleColumns = visible.columns
  const quickFilters = useMemo(() => {
    const values: Record<string, string> = {}
    for (const filter of filters) {
      if (filter.id === `quick:${filter.column}`) values[filter.column] = filter.value
    }
    return values
  }, [filters])

  const load = useCallback(async (
    targetPage: number,
    targetPageSize: number,
    targetSort: TableSortRule[],
    targetWhere?: { sql: string; params: unknown[] } | null,
    skipCount = false,
    preserveDirty = false,
  ) => {
    const request = startLoad()
    setLoading(true)
    try {
      const whereValue = targetWhere === undefined ? where : targetWhere
      const probeLimit = targetPageSize + 1
      const data = buildTableDataSql(table.name, {
        limit: probeLimit,
        offset: targetPage * targetPageSize,
        ...(targetSort.length > 0 ? { sort: targetSort } : {}),
        ...(whereValue ? { whereSql: whereValue.sql, whereParams: whereValue.params } : {}),
      }, table.columns.map((column) => column.name))
      setCurrentSql(data.sql)
      setLastRefreshAt(new Date())

      let result: QueryResult
      let rowid = -1
      let rowidMissing = false
      if (useRowid) {
        const withRowid = data.sql.replace(
          /^SELECT \*/i,
          `SELECT ${quoteIdent(rowidAlias!)} AS ${quoteIdent(rowidResultAlias)}, *`,
        )
        try {
          result = await driver.query(withRowid, data.params, { signal: request.signal })
          if (result.columns[0] === rowidResultAlias) rowid = 0
          else {
            rowidMissing = true
            result = await driver.query(data.sql, data.params, { signal: request.signal })
          }
        } catch (cause) {
          const message = cause instanceof Error ? cause.message.toLowerCase() : String(cause).toLowerCase()
          if (!message.includes('rowid') && !message.includes('oid')) throw cause
          rowidMissing = true
          result = await driver.query(data.sql, data.params, { signal: request.signal })
        }
      } else {
        result = await driver.query(data.sql, data.params, { signal: request.signal })
      }
      if (!request.isCurrent()) return

      setRowidUnavailable(rowidMissing)
      const nextColumns = rowid >= 0
        ? result.columns.slice(1)
        : result.columns.length > 0 ? result.columns : table.columns.map((column) => column.name)
      const pageRows = result.rows.length > targetPageSize ? result.rows.slice(0, targetPageSize) : result.rows
      setColumns(nextColumns)
      setRowids(pageRows.map((row) => (rowid >= 0 ? row[0] : null)))
      setRows(pageRows.map((row) => (rowid >= 0 ? row.slice(1) : row)))
      setHasMore(result.rows.length > targetPageSize)
      setPage(targetPage)
      setPageSize(targetPageSize)
      setTruncated(Boolean(result.truncated))
      if (!preserveDirty) {
        clearDirty()
        setEditing(null)
        setSelectedRows(new Set())
        setDetailRow(null)
        setReferenceRequest(null)
      }
      lastLoadError.current = null
      setLoadError(null)

      if (!skipCount) {
        try {
          const count = buildCountSql(table.name, whereValue?.sql, whereValue?.params)
          const countResult = await driver.query(count.sql, count.params, { signal: request.signal })
          if (!request.isCurrent()) return
          const value = countResult.rows[0]?.[0]
          setTotal(typeof value === 'number' ? value : Number(value ?? 0))
          setCountError(null)
        } catch (cause) {
          if (!request.isCurrent() || isAbortError(cause)) return
          const message = cause instanceof Error ? cause.message : String(cause)
          console.warn('[inkstone] Development database count query failed:', cause)
          setTotal(null)
          setCountError(message)
        }
      }
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause)
      if (request.isCurrent() && message !== lastLoadError.current) {
        lastLoadError.current = message
        onError(message)
      }
      if (request.isCurrent()) setLoadError(message)
    } finally {
      if (request.isCurrent()) setLoading(false)
    }
  }, [clearDirty, driver, onError, rowidAlias, rowidResultAlias, startLoad, table, useRowid, where])

  const discardEditsIfConfirmed = async (): Promise<boolean> => {
    if (dirtyCountRef.current === 0) return true
    return await guardAction(async () => {
      clearDirty()
      setEditing(null)
    })
  }

  const loadAfterDiscard = async (
    targetPage: number,
    targetPageSize: number,
    targetSort: TableSortRule[],
    targetWhere?: { sql: string; params: unknown[] } | null,
    skipCount = false,
  ) => {
    setSelectedRows(new Set())
    setDetailRow(null)
    setReferenceRequest(null)
    await load(targetPage, targetPageSize, targetSort, targetWhere, skipCount, true)
  }

  const reload = async (...args: Parameters<typeof loadAfterDiscard>): Promise<boolean> => {
    if (!(await discardEditsIfConfirmed())) return false
    await loadAfterDiscard(...args)
    return true
  }

  const retryCount = async () => {
    const request = startLoad()
    setCountLoading(true)
    try {
      const count = buildCountSql(table.name, where?.sql, where?.params)
      const countResult = await driver.query(count.sql, count.params, { signal: request.signal })
      if (!request.isCurrent()) return
      const value = countResult.rows[0]?.[0]
      setTotal(typeof value === 'number' ? value : Number(value ?? 0))
      setCountError(null)
    } catch (cause) {
      if (!request.isCurrent() || isAbortError(cause)) return
      const message = cause instanceof Error ? cause.message : String(cause)
      console.warn('[inkstone] Development database count retry failed:', cause)
      setTotal(null)
      setCountError(message)
    } finally {
      if (request.isCurrent()) setCountLoading(false)
    }
  }

  const cancelSearchTimer = () => {
    if (searchTimer.current) {
      clearTimeout(searchTimer.current)
      searchTimer.current = null
    }
  }

  const booted = useRef(false)
  useEffect(() => {
    if (!active || booted.current) return
    booted.current = true
    void load(0, pageSize, [], where)
  }, [active, load, pageSize, where])

  useEffect(() => {
    if (!gridKey) return
    saveHiddenColumns(gridKey, columns, hiddenColumns)
  }, [gridKey, columns, hiddenColumns])

  useEffect(() => {
    if (!gridKey) return
    const timer = setTimeout(() => {
      saveTableViewState(gridKey, { filters, search, sort, pageSize })
    }, 400)
    return () => clearTimeout(timer)
  }, [gridKey, filters, search, sort, pageSize])

  const searchContextRef = useRef({ filters, pageSize, sort, textSearchColumns, discardEditsIfConfirmed, setDebouncedSearch, loadAfterDiscard })
  searchContextRef.current = { filters, pageSize, sort, textSearchColumns, discardEditsIfConfirmed, setDebouncedSearch, loadAfterDiscard }
  const runSearch = useCallback(async (nextSearch: string) => {
    if (searchTimer.current) {
      clearTimeout(searchTimer.current)
      searchTimer.current = null
    }
    const context = searchContextRef.current
    if (!(await context.discardEditsIfConfirmed())) return
    context.setDebouncedSearch(nextSearch)
    await context.loadAfterDiscard(0, context.pageSize, context.sort, buildWhere(context.filters, nextSearch, context.textSearchColumns))
  }, [])
  const submitSearch = async () => {
    await runSearch(search)
  }

  const searchBooted = useRef(false)
  useEffect(() => {
    if (!active) return
    if (!searchBooted.current) {
      searchBooted.current = true
      return
    }
    if (searchTimer.current) clearTimeout(searchTimer.current)
    searchTimer.current = setTimeout(() => { void runSearch(search) }, 300)
    return () => {
      if (searchTimer.current) {
        clearTimeout(searchTimer.current)
        searchTimer.current = null
      }
    }
  }, [search, active, runSearch])

  const totalPages = total === null ? 0 : Math.max(1, Math.ceil(total / pageSize))
  const canLoadMoreCursor = hasMore && rows.length > 0 && filters.length === 0 && debouncedSearch === '' && sort.length === 0
    && !loading && !loadingMore
    && ((useRowid && !rowidUnavailable && rowids[rows.length - 1] != null) || pkColumns.length > 0)
  const loadMoreCursor = async () => {
    if (!canLoadMoreCursor) return
    const lastRow = rows[rows.length - 1]
    const cursor = buildCursorPageSql({
      table: table.name,
      columns,
      pkColumns,
      rowidAlias: useRowid && !rowidUnavailable ? rowidAlias : null,
      rowidResultAlias,
      rowidValue: useRowid && !rowidUnavailable ? rowids[rows.length - 1] : null,
      lastRow,
      limit: pageSize + 1,
    })
    if (!cursor) return
    const request = startLoad()
    setLoadingMore(true)
    try {
      const result = await driver.query(cursor.sql, cursor.params, { signal: request.signal })
      if (!request.isCurrent()) return
      const fetched = result.rows.length > pageSize ? result.rows.slice(0, pageSize) : result.rows
      if (cursor.rowidMode) {
        setRowids((current) => [...current, ...fetched.map((row) => row[0])])
        setRows((current) => [...current, ...fetched.map((row) => row.slice(1))])
      } else {
        setRowids((current) => [...current, ...fetched.map(() => null)])
        setRows((current) => [...current, ...fetched])
      }
      setHasMore(result.rows.length > pageSize)
      setTruncated((current) => current || Boolean(result.truncated))
    } catch (cause) {
      if (!request.isCurrent() || isAbortError(cause)) return
      onError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (request.isCurrent()) setLoadingMore(false)
    }
  }
  const goPage = (next: number) => {
    if (next > page && total === null && !hasMore) return
    const clamped = total === null
      ? Math.max(0, next)
      : Math.max(0, Math.min(next, totalPages - 1))
    if (clamped !== page) void reload(clamped, pageSize, sort, where, true)
  }

  const applySort = async (next: TableSortRule[]) => {
    cancelSearchTimer()
    if (!(await discardEditsIfConfirmed())) return
    setSort(next)
    setDebouncedSearch(search)
    await loadAfterDiscard(0, pageSize, next, buildWhere(filters, search, textSearchColumns))
  }

  const sortBy = (column: string, additive: boolean) => {
    const index = sort.findIndex((rule) => rule.column === column)
    const current = index >= 0 ? sort[index] : undefined
    if (!additive) {
      if (!current) void applySort([{ column, dir: 'ASC' }])
      else if (current.dir === 'ASC') void applySort([{ column, dir: 'DESC' }])
      else void applySort([])
      return
    }
    if (!current) {
      void applySort([...sort, { column, dir: 'ASC' }])
      return
    }
    if (current.dir === 'ASC') {
      void applySort(sort.map((rule) => rule.column === column ? { column, dir: 'DESC' } : rule))
      return
    }
    void applySort(sort.filter((rule) => rule.column !== column))
  }

  const sortOne = (column: string, dir: 'ASC' | 'DESC') => {
    void applySort([{ column, dir }])
  }

  const applyFilters = async (next: FilterCondition[]) => {
    cancelSearchTimer()
    if (!(await discardEditsIfConfirmed())) return
    setFilters(next)
    setDebouncedSearch(search)
    await loadAfterDiscard(0, pageSize, sort, buildWhere(next, search, textSearchColumns))
  }

  const setQuickFilter = (column: string, value: string) => {
    const id = `quick:${column}`
    const current = filtersRef.current.filter((filter) => filter.id !== id)
    const trimmed = value.trim()
    const next: FilterCondition[] = trimmed
      ? [...current, { id, column, op: 'contains', value: trimmed }]
      : current
    void applyFilters(next)
  }

  const applyPageSize = async (nextSize: number) => {
    cancelSearchTimer()
    if (!(await discardEditsIfConfirmed())) return
    setDebouncedSearch(search)
    await loadAfterDiscard(0, nextSize, sort, buildWhere(filters, search, textSearchColumns))
  }

  const keyFor = (rowIndex: number) => rowKeyOf(
    rows[rowIndex] ?? [],
    columns,
    duplicatePkRows.has(rowIndex) ? [] : pkColumns,
    rowids[rowIndex],
    { rowidAlias: rowidUnavailable ? null : rowidAlias },
  )

  const snapshotFor = (rowIndex: number): Array<[string, unknown]> => columns.map((column, index) => [column, rows[rowIndex]?.[index]])

  const setCellDirty = (row: number, column: number, value: unknown) => {
    updateCellDirty(row, column, value)
  }

  const clearCellDirty = (row: number, column: number) => {
    removeCellDirty(row, column)
  }

  const typeByName = useMemo(() => new Map(table.columns.map((column) => [column.name, column.type])), [table.columns])
  const kindAt = (column: number) => temporalKind(typeByName.get(columns[column] ?? ''))
  const editInputType = (column: number) => {
    const kind = kindAt(column)
    return kind === 'datetime' ? 'datetime-local' as const : kind ?? undefined
  }

  const startEdit = (row: number, column: number) => {
    if (!editable) return
    const key = keyFor(row)
    if (key.kind === 'none') {
      // Silently ignoring the double-click made a read-only row look broken.
      useUi.getState().toast({ title: t('development.database.table.row_readonly'), tone: 'warning' })
      return
    }
    const columnName = columns[column]
    if (columnName && readOnlyColumns.has(columnName)) {
      useUi.getState().toast({ title: t('development.database.table.column_readonly', { column: columnName }), tone: 'warning' })
      return
    }
    const pending = dirty.get(row)
    const value = pending?.has(column) ? pending.get(column) : rows[row]?.[column]
    if (isBlobValue(value)) return
    const kind = kindAt(column)
    const text = value === null || value === undefined ? '' : String(value)
    setEditing({ row, col: column })
    setEditValue(kind ? toTemporalInput(text, kind) : text)
    setFkOptions([])
    editToken.current += 1
    const token = editToken.current
    const reference = table.columns.find((entry) => entry.name === columnName)?.references
    if (reference) {
      void loadForeignKeyOptions(driver, reference)
        .then((options) => {
          if (editToken.current === token) setFkOptions(options)
        })
        .catch(() => undefined)
    }
  }

  const commitEditValue = (raw: string) => {
    if (!editing) return
    const columnName = columns[editing.col] ?? ''
    const meta = table.columns.find((entry) => entry.name === columnName)
    const kind = kindAt(editing.col)
    setCellDirty(editing.row, editing.col, kind ? fromTemporalInput(raw, kind) : coerceEditValue(meta, raw))
    setEditing(null)
    editToken.current += 1
  }

  const commitEdit = () => {
    commitEditValue(editValue)
  }

  const commitChanges = async () => {
    if (!(await allowed())) return
    if (dirtyCount === 0) return
    const statements: RowMutationStatement[] = []
    const keyless: number[] = []
    for (const [rowIndex, cells] of dirty) {
      const key = keyFor(rowIndex)
      if (key.kind === 'none') {
        keyless.push(rowIndex + 1)
        continue
      }
      const changes = [...cells].map(([column, value]) => [columns[column] ?? '', value] as const).filter(([column]) => column)
      const statement = buildUpdate(table.name, key, changes, snapshotFor(rowIndex))
      if (statement) statements.push(statement)
    }
    if (keyless.length > 0) {
      // Committing the rest would leave the grid half-saved and hide which rows were skipped.
      useUi.getState().toast({
        title: t('development.database.table.rows_without_key', { count: keyless.length }),
        tone: 'warning',
      })
      return
    }
    if (statements.length === 0) return
    try {
      await runRowMutations(statements)
      dirtyCountRef.current = 0
      clearDirty()
      setEditing(null)
      void loadAfterDiscard(page, pageSize, sort, where)
    } catch (cause) {
      reportMutationFailure(cause, 'development.database.table.transaction_failed')
    }
  }

  const describeDeleteImpact = async (targets: Set<number>): Promise<string | null> => {
    if (targets.size !== 1 || pkColumns.length === 0) return null
    const row = rows[[...targets][0]!]
    if (!row) return null
    const counts = new Map<string, number>()
    for (const key of pkColumns) {
      try {
        const references = await loadForeignKeyReferenceRows(driver, { table: table.name, column: key, columns, row })
        for (const entry of summarizeChildReferences(references)) {
          counts.set(entry.table, (counts.get(entry.table) ?? 0) + entry.count)
        }
      } catch (cause) {
        // The preview is advisory: a refused PRAGMA must not block the delete the user asked for.
        console.warn('[inkstone] Development database delete preview failed:', cause)
      }
    }
    if (counts.size === 0) return null
    const list = [...counts.entries()]
      .map(([name, count]) => t('development.database.table.delete_reference_item', { table: name, count: count >= MAX_QUERY_ROWS ? `${count}+` : count }))
      .join(', ')
    return t('development.database.table.delete_reference_warning', { tables: list })
  }

  const deleteRows = async (targets: Set<number>) => {
    if (targets.size === 0) return
    if (!(await allowed())) return
    const impact = await describeDeleteImpact(targets)
    const okToDelete = await confirm({
      title: t('development.database.table.delete_title', { count: targets.size }),
      description: impact
        ? `${t('development.database.table.delete_description')} ${impact}`
        : t('development.database.table.delete_description'),
      confirmLabel: t('development.database.table.delete'),
      tone: 'danger',
    })
    if (!okToDelete) return
    const statements: RowMutationStatement[] = []
    for (const rowIndex of targets) {
      const statement = buildDelete(table.name, keyFor(rowIndex), snapshotFor(rowIndex))
      if (statement) statements.push(statement)
    }
    if (statements.length === 0 || !(await discardEditsIfConfirmed())) return
    try {
      await runRowMutations(statements)
      setSelectedRows(new Set())
      void loadAfterDiscard(page, pageSize, sort, where)
    } catch (cause) {
      reportMutationFailure(cause, 'development.database.table.delete_failed')
    }
  }

  const deleteSelected = async () => {
    await deleteRows(selectedRows)
  }

  const openInsert = (prefill?: Record<string, unknown>) => {
    const values: Record<string, string> = {}
    const nulls = new Set<string>()
    if (prefill) {
      for (const column of table.columns) {
        if (!(column.name in prefill)) continue
        const value = prefill[column.name]
        values[column.name] = value === null || value === undefined ? '' : String(value)
        if (value === null) nulls.add(column.name)
      }
    }
    setInsertValues(values)
    setInsertNulls(nulls)
    setInsertOpen(true)
  }

  const duplicateRow = (rowIndex: number, withKeys: boolean) => {
    const prefill: Record<string, unknown> = {}
    columns.forEach((column, index) => {
      if (!withKeys && pkColumns.includes(column)) return
      prefill[column] = rows[rowIndex]?.[index] ?? null
    })
    openInsert(prefill)
  }

  const allowed = async () => (ensureWritable ? await ensureWritable() : true)

  const runRowMutations = async (statements: RowMutationStatement[]) => {
    setMutationConflict(null)
    if (driver.type === 'sqlite') {
      await driver.transaction(statements, { confirmProduction: true })
      return
    }
    const guarded: StudioStatement[] = []
    for (const statement of statements) {
      guarded.push({ sql: statement.sql, params: statement.params }, buildRowsAffectedAssertion())
    }
    await driver.transaction(guarded, { confirmProduction: true })
  }

  const reportMutationFailure = (cause: unknown, messageKey: 'development.database.table.transaction_failed' | 'development.database.table.delete_failed') => {
    const conflict = asRowMutationConflict(cause)
    if (conflict) {
      setMutationConflict(conflict.message)
      onError(t('common.save_failed'))
      return
    }
    onError(t(messageKey, { message: cause instanceof Error ? cause.message : String(cause) }))
  }

  const submitInsert = async () => {
    if (!(await allowed())) return
    const entries = table.columns
      .filter((column) => insertNulls.has(column.name) || column.name in insertValues)
      .map((column) => [
        column.name,
        insertNulls.has(column.name) ? null : insertValues[column.name],
      ] as const)
    if (entries.length === 0 || !(await discardEditsIfConfirmed())) return
    const columns = entries.map(([column]) => column)
    const row = entries.map(([, value]) => value)
    const count = Math.max(1, Math.min(100, Math.trunc(Number(insertCount)) || 1))
    const rows = Array.from({ length: count }, () => row)
    try {
      const outcome = await insertRowsInChunks(driver, table.name, columns, rows, undefined, { confirmProduction: true })
      if (outcome.failed > 0) {
        if (outcome.inserted > 0) {
          setInsertOpen(false)
          setInsertCount('1')
          void loadAfterDiscard(page, pageSize, sort, where)
        }
        onError(t('development.database.table.insert_partial', {
          done: outcome.inserted,
          total: count,
          message: outcome.errors[0] ?? '',
        }))
        return
      }
      setInsertOpen(false)
      setInsertCount('1')
      void loadAfterDiscard(page, pageSize, sort, where)
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const bulkSet = async (column: string) => {
    if (!(await allowed())) return
    const targets = [...selectedRows].filter((index) => rows[index])
    if (targets.length === 0 || !column) return
    const current = rows[targets[0]!]?.[columns.indexOf(column)]
    const value = await prompt({
      title: t('development.database.table.bulk_title', { column, count: targets.length }),
      description: t('development.database.table.bulk_hint', { count: targets.length }),
      ...(current === null || current === undefined ? {} : { defaultValue: String(current) }),
    })
    if (value === null) return
    const statements: RowMutationStatement[] = []
    let keyless = 0
    for (const rowIndex of targets) {
      const key = keyFor(rowIndex)
      if (key.kind === 'none') {
        keyless += 1
        continue
      }
      const statement = buildUpdate(table.name, key, [[column, value]], snapshotFor(rowIndex))
      if (statement) statements.push(statement)
    }
    if (keyless > 0) {
      useUi.getState().toast({
        title: t('development.database.table.rows_without_key', { count: keyless }),
        tone: 'warning',
      })
      return
    }
    if (statements.length === 0 || !(await discardEditsIfConfirmed())) return
    try {
      await runRowMutations(statements)
    } catch (cause) {
      reportMutationFailure(cause, 'development.database.table.transaction_failed')
      return
    }
    useUi.getState().toast({ title: t('development.database.table.bulk_done', { count: statements.length }), tone: 'success' })
    setSelectedRows(new Set())
    void loadAfterDiscard(page, pageSize, sort, where)
  }

  const refreshRef = useRef<() => void>(() => {})
  refreshRef.current = () => {
    if (!loading) void reload(page, pageSize, sort, where)
  }
  useEffect(() => {
    if (!active || refreshSeconds <= 0) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') refreshRef.current()
    }, refreshSeconds * 1000)
    return () => clearInterval(timer)
  }, [refreshSeconds, active])

  const saveDetail = async (values: Record<string, string | null>) => {
    if (!(await allowed())) return
    if (detailRow === null) return
    const key = keyFor(detailRow)
    if (key.kind === 'none') {
      onError(t('development.database.table.row_readonly'))
      return
    }
    const changes = Object.entries(values).filter(([column]) => !readOnlyColumns.has(column))
    const statement = buildUpdate(table.name, key, changes, snapshotFor(detailRow))
    if (!statement || !(await discardEditsIfConfirmed())) return
    try {
      await runRowMutations([statement])
      void loadAfterDiscard(page, pageSize, sort, where)
    } catch (cause) {
      reportMutationFailure(cause, 'development.database.table.transaction_failed')
      throw cause
    }
  }

  const copy = async (text: string) => {
    const ok = await copyText(text)
    useUi.getState().toast({
      title: ok ? t('development.database.common.copied') : t('development.database.common.copy_failed'),
      tone: ok ? 'success' : 'danger',
    })
  }

  const streamTable = async (onChunk: (columns: string[], rows: unknown[][]) => void | Promise<void>) => {
    const streamColumns = table.columns.map((column) => column.name)
    return await streamTableRows(driver, table, { onPage: (pageRows) => onChunk(streamColumns, pageRows) })
  }

  const snapshotGrid = async () => {
    const visible = columns.filter((_, index) => !hiddenColumns.has(index))
    const indexes = columns.map((_, index) => index).filter((index) => !hiddenColumns.has(index))
    const sensitive = columns.map((column) => maskSensitive && isSensitiveColumn(column))
    const text = rows.slice(0, SNAPSHOT_MAX_ROWS).map((row) => indexes.map((index) => {
      const value = sensitive[index] ? maskValue(row[index]) : row[index]
      if (value === null || value === undefined) return 'NULL'
      if (value instanceof Uint8Array) return `[BLOB ${value.byteLength}B]`
      return String(value)
    }))
    const canvas = renderGridSnapshot({ columns: visible, rows: text, title: `${table.name} · ${rows.length} ${t('development.database.query.rows')}` })
    const blob = await canvasToPngBlob(canvas)
    if (!blob) {
      onError(t('development.database.snapshot.failed'))
      return
    }
    downloadBlob(`${table.name.replace(/[\\/:*?"<>|]+/g, '-')}-snapshot.png`, blob)
    useUi.getState().toast({ title: t('development.database.snapshot.done'), tone: 'success' })
  }

  const addQuickFilter = (column: string, op: FilterOperator, value: string) => {
    if (!column) return
    const next = [...filters, {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      column,
      op,
      value: op === 'isNull' || op === 'notNull' ? '' : value,
    }]
    void applyFilters(next)
  }

  const pickDistinct = (value: string | null) => {
    if (!distinctColumn) return
    const next = [...filters, {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      column: distinctColumn,
      op: (value === null ? 'isNull' : 'equals') as FilterOperator,
      value: value ?? '',
    }]
    void applyFilters(next)
    setDistinctColumn(null)
  }

  const openColumnReferences = (columnIndex: number) => {
    const column = columns[columnIndex]
    if (!column) return
    const row = detailRow ?? (selectedRows.size === 1 ? [...selectedRows][0]! : null)
    setReferenceRequest({ column, row })
  }

  const openProfile = (columnIndex: number) => {
    const column = columns[columnIndex]
    if (!column) return
    const type = table.columns.find((entry) => entry.name === column)?.type ?? ''
    setProfileColumn({ column, type })
  }

  const contextItems = contextMenu ? buildDataTableContextMenu({
    contextMenu,
    setContextMenu,
    columns,
    rows,
    pkColumns,
    rowidAlias,
    rowids,
    table,
    setReferenceRequest,
    setCellDirty,
    clearCellDirty,
    updateCellDirty,
    setCellEditor,
    setTransformCell,
    copy,
    onError: (message) => useUi.getState().toast({ title: message, tone: 'danger' }),
    addQuickFilter,
    openInsert,
    duplicateRow,
    bulkSet,
    deleteRows,
    selectedRows,
  }) : []

  return <DataTableView reload={reload} page={page} pageSize={pageSize} sort={sort} where={where} loading={loading} setFilterOpen={setFilterOpen} filters={filters} editable={editable} openInsert={openInsert} setImportOpen={setImportOpen} setGenerateOpen={setGenerateOpen} deleteSelected={deleteSelected} selectedRows={selectedRows} dirtyCount={dirtyCount} commitChanges={commitChanges} clearDirty={clearDirty} setEditing={setEditing} visibleColumns={visibleColumns} visible={visible} table={table} truncated={truncated} maskSensitive={maskSensitive} streamTable={streamTable} snapshotGrid={snapshotGrid} setSqlOpen={setSqlOpen} sqlOpen={sqlOpen} columnsAnchor={columnsAnchor} setColumnsOpen={setColumnsOpen} columnsOpen={columnsOpen} hiddenColumns={hiddenColumns} refreshSeconds={refreshSeconds} lastRefreshAt={lastRefreshAt} setRefreshSeconds={setRefreshSeconds} total={total} countError={countError} countLoading={countLoading} retryCount={retryCount} submitSearch={submitSearch} applyPageSize={applyPageSize} goPage={goPage} totalPages={totalPages} hasMore={hasMore} loadingMore={loadingMore} loadMoreCursor={loadMoreCursor} canLoadMoreCursor={canLoadMoreCursor} search={search} setSearch={setSearch} searchTimer={searchTimer} discardEditsIfConfirmed={discardEditsIfConfirmed} setDebouncedSearch={setDebouncedSearch} loadAfterDiscard={loadAfterDiscard} textSearchColumns={textSearchColumns} applyFilters={applyFilters} setQuickFilter={setQuickFilter} quickFilters={quickFilters} loadError={loadError} mutationConflict={mutationConflict} setMutationConflict={setMutationConflict} columns={columns} rows={rows} dirty={dirty} sortBy={sortBy} sortOne={sortOne} setDistinctColumn={setDistinctColumn} openProfile={openProfile} openColumnReferences={openColumnReferences} setHiddenColumns={setHiddenColumns} setSelectedRows={setSelectedRows} detailRow={detailRow} setDetailRow={setDetailRow} editInputType={editInputType} editControl={editing ? editControlForColumn(table.columns.find((entry) => entry.name === columns[editing.col])) : null} fkOptions={fkOptions} onEditCommitValue={commitEditValue} editing={editing} startEdit={startEdit} editValue={editValue} setEditValue={setEditValue} commitEdit={commitEdit} onPasteMatrix={(row, col, matrix) => { const updates = buildPasteUpdates({ rowCount: rows.length, columns, readOnlyColumns, startRow: row, startCol: col, matrix }); updateCellsDirty(updates.map((update) => ({ row: update.row, column: update.col, value: update.value }))) }} setContextMenu={setContextMenu} gridKey={gridKey} readOnlyColumns={readOnlyColumns} saveDetail={saveDetail} setReferenceRequest={setReferenceRequest} contextMenu={contextMenu} contextItems={contextItems} driver={driver} referenceRequest={referenceRequest} cellEditor={cellEditor} setCellEditor={setCellEditor} setCellDirty={setCellDirty} insertOpen={insertOpen} setInsertOpen={setInsertOpen} submitInsert={submitInsert} insertCount={insertCount} setInsertCount={setInsertCount} insertNulls={insertNulls} insertValues={insertValues} setInsertValues={setInsertValues} setInsertNulls={setInsertNulls} currentSql={currentSql} generateOpen={generateOpen} ensureWritable={ensureWritable} onError={onError} importOpen={importOpen} onSchemaChanged={onSchemaChanged} transformCell={transformCell} setTransformCell={setTransformCell} distinctColumn={distinctColumn} searchColumns={searchColumns} pickDistinct={pickDistinct} profileColumn={profileColumn} setProfileColumn={setProfileColumn} filterOpen={filterOpen} PAGE_SIZES={PAGE_SIZES} />;
}
