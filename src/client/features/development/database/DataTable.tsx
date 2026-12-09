import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  Camera,
  ChevronLeft,
  ChevronRight,
  Code2,
  Columns3,
  FileJson,
  FileText,
  Filter,
  Link2,
  Loader2,
  Plus,
  RefreshCw,
  Save,
  Search,
  Trash2,
  Undo2,
  Upload,
  Wand2,
  X,
} from 'lucide-react'
import type { ParsedTable, QueryResult, TableSortRule } from '@shared/development/database/types'
import { MAX_QUERY_BYTES, MAX_QUERY_ROWS } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { t, type MessageKey } from '../../../lib/i18n'
import { copyText } from '../../../lib/clipboard'
import { useUi } from '../../../store/ui'
import { Button, IconButton } from '../../../components/primitives'
import { Checkbox, Field, Input } from '../../../components/form'
import { Drawer, Menu, Modal, confirm, prompt } from '../../../components/overlay'
import { SelectMenu } from '../../../components/select-menu'
import { searchableColumns } from './data-search'
import { ResultGrid } from './ResultGrid'
import { RowDetailPanel } from './RowDetailPanel'
import { DistinctValuePanel } from './DistinctValuePanel'
import { CellTransformDialog } from './CellTransformDialog'
import { CsvImportDialog } from './CsvImportDialog'
import { DataGenerateDialog } from './DataGenerateDialog'
import { SNAPSHOT_MAX_ROWS, canvasToPngBlob, renderGridSnapshot } from './snapshot'
import { ExportPanel } from './ExportPanel'
import { AggregatePanel } from './AggregatePanel'
import { ToolbarPanel } from './ToolbarPanel'
import type { StudioDriver, StudioStatement } from './drivers'
import { availableRowidAlias, buildCountSql, buildTableDataSql, internalRowidAlias, safePrimaryKeyColumns } from './schema-utils'
import { buildWhere } from './filter-ops'
import {
  asRowMutationConflict,
  buildDelete,
  buildRowsAffectedAssertion,
  buildUpdate,
  duplicatePrimaryKeyRows,
  fromTemporalInput,
  loadForeignKeyReferenceRows,
  rowKeyOf,
  summarizeChildReferences,
  temporalKind,
  toTemporalInput,
  type ForeignKeyReferenceRows,
  type RowMutationStatement,
} from './row-ops'
import { insertRowsInChunks } from './transfer-ops'
import { downloadBlob, projectColumns, sqlLiteral, toMarkdown, toUpdateSql } from './export-utils'
import { ColumnProfileDialog, type ColumnProfileTarget } from './ColumnProfileDialog'
import { loadHiddenColumns, saveHiddenColumns } from './grid-layout'
import { loadTableViewState, saveTableViewState } from './table-view-state'
import { streamTableRows } from './table-export'
import { isSensitiveColumn, maskValue } from './sensitive-columns'
import type { FilterCondition, FilterOperator } from './types'
import { useStudioRequest } from './use-studio-request'
import { useDataTableDirtyGuard } from './use-data-table-dirty-guard'

const PAGE_SIZES = [50, 100, 200] as const

const OPERATORS: Array<{ value: FilterOperator; labelKey: string }> = [
  { value: 'equals', labelKey: 'development.database.table.op_equals' },
  { value: 'notEquals', labelKey: 'development.database.table.op_not_equals' },
  { value: 'contains', labelKey: 'development.database.table.op_contains' },
  { value: 'startsWith', labelKey: 'development.database.table.op_starts_with' },
  { value: 'endsWith', labelKey: 'development.database.table.op_ends_with' },
  { value: 'gt', labelKey: 'development.database.table.op_gt' },
  { value: 'gte', labelKey: 'development.database.table.op_gte' },
  { value: 'lt', labelKey: 'development.database.table.op_lt' },
  { value: 'lte', labelKey: 'development.database.table.op_lte' },
  { value: 'isNull', labelKey: 'development.database.table.op_is_null' },
  { value: 'notNull', labelKey: 'development.database.table.op_not_null' },
]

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

interface ReferenceRequest {
  column: string
  row: number | null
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
  const [hasMore, setHasMore] = useState(false)
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(false)
  const [loadTableView] = useState(() => (
    gridKey ? loadTableViewState(gridKey, table.columns.map((column) => column.name)) : null
  ))
  const [page, setPage] = useState(0)
  const [pageSize, setPageSize] = useState<number>(loadTableView?.pageSize ?? 50)
  const [sort, setSort] = useState<TableSortRule[]>(loadTableView?.sort ?? [])
  const [filters, setFilters] = useState<FilterCondition[]>(loadTableView?.filters ?? [])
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
        } catch {
          if (request.isCurrent()) setTotal(null)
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

  const searchBooted = useRef(false)
  useEffect(() => {
    if (!active) return
    if (!searchBooted.current) {
      searchBooted.current = true
      return
    }
    if (searchTimer.current) clearTimeout(searchTimer.current)
    searchTimer.current = setTimeout(() => {
      void (async () => {
        if (!(await discardEditsIfConfirmed())) return
        const next = buildWhere(filters, search, textSearchColumns)
        setDebouncedSearch(search)
        await loadAfterDiscard(0, pageSize, sort, next)
      })()
    }, 300)
    return () => {
      if (searchTimer.current) clearTimeout(searchTimer.current)
    }
  }, [search, active])

  const totalPages = total === null ? 0 : Math.max(1, Math.ceil(total / pageSize))
  const goPage = (next: number) => {
    if (next > page && total === null && !hasMore) return
    const clamped = total === null
      ? Math.max(0, next)
      : Math.max(0, Math.min(next, totalPages - 1))
    if (clamped !== page) void reload(clamped, pageSize, sort, where, true)
  }

  const applySort = async (next: TableSortRule[]) => {
    if (!(await discardEditsIfConfirmed())) return
    setSort(next)
    await loadAfterDiscard(0, pageSize, next, where)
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
    if (!(await discardEditsIfConfirmed())) return
    setFilters(next)
    await loadAfterDiscard(0, pageSize, sort, buildWhere(next, debouncedSearch, textSearchColumns))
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
  }

  const commitEdit = () => {
    if (!editing) return
    const kind = kindAt(editing.col)
    setCellDirty(editing.row, editing.col, kind ? fromTemporalInput(editValue, kind) : editValue)
    setEditing(null)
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

  const contextItems = contextMenu ? [
    {
      id: 'references',
      label: t('development.database.doc.references'),
      icon: <Link2 size={13} />,
      onSelect: () => {
        const column = columns[contextMenu.col]
        if (column) setReferenceRequest({ column, row: contextMenu.row })
        setContextMenu(null)
      },
    },
    {
      id: 'null',
      label: t('development.database.table.set_null'),
      onSelect: () => { setCellDirty(contextMenu.row, contextMenu.col, null); setContextMenu(null) },
    },
    {
      id: 'empty',
      label: t('development.database.table.set_empty_string'),
      onSelect: () => { setCellDirty(contextMenu.row, contextMenu.col, ''); setContextMenu(null) },
    },
    {
      id: 'default',
      label: t('development.database.table.restore_default'),
      onSelect: () => { clearCellDirty(contextMenu.row, contextMenu.col); setContextMenu(null) },
    },
    {
      id: 'timestamp',
      label: t('development.database.table.unix_timestamp'),
      onSelect: () => { setCellDirty(contextMenu.row, contextMenu.col, Math.floor(Date.now() / 1000).toString()); setContextMenu(null) },
    },
    {
      id: 'uuid',
      label: 'UUID',
      onSelect: () => { setCellDirty(contextMenu.row, contextMenu.col, crypto.randomUUID()); setContextMenu(null) },
    },
    {
      id: 'text',
      label: t('development.database.table.text_editor'),
      icon: <FileText size={13} />,
      separatorBefore: true,
      onSelect: () => {
        setCellEditor({ row: contextMenu.row, col: contextMenu.col, value: String(rows[contextMenu.row]?.[contextMenu.col] ?? ''), format: 'text' })
        setContextMenu(null)
      },
    },
    {
      id: 'json',
      label: t('development.database.table.json_editor'),
      icon: <FileJson size={13} />,
      onSelect: () => {
        setCellEditor({ row: contextMenu.row, col: contextMenu.col, value: String(rows[contextMenu.row]?.[contextMenu.col] ?? ''), format: 'json' })
        setContextMenu(null)
      },
    },
    {
      id: 'transform',
      label: t('development.database.grid.transform_open'),
      icon: <Wand2 size={13} />,
      onSelect: () => {
        setTransformCell({ row: contextMenu.row, col: contextMenu.col })
        setContextMenu(null)
      },
    },
    {
      id: 'copy-cell',
      label: t('development.database.table.copy_cell'),
      onSelect: () => {
        const value = rows[contextMenu.row]?.[contextMenu.col]
        void copy(value === null || value === undefined ? '' : String(value))
        setContextMenu(null)
      },
    },
    {
      id: 'copy-columns',
      label: t('development.database.table.copy_columns'),
      onSelect: () => {
        void copy(columns.join(', '))
        setContextMenu(null)
      },
    },
    {
      id: 'paste',
      label: t('development.database.table.paste'),
      onSelect: () => {
        void (async () => {
          try {
            const text = await navigator.clipboard.readText()
            const lines = text.split(/\r?\n/)
            for (let rowOffset = 0; rowOffset < lines.length; rowOffset++) {
              const targetRow = contextMenu.row + rowOffset
              if (targetRow >= rows.length) break
              const cells = lines[rowOffset]!.split('\t')
              for (let columnOffset = 0; columnOffset < cells.length; columnOffset++) {
                const targetColumn = contextMenu.col + columnOffset
                if (targetColumn >= columns.length) break
                updateCellDirty(targetRow, targetColumn, cells[columnOffset]!)
              }
            }
          } catch (cause) {
            onError(cause instanceof Error ? cause.message : String(cause))
          }
          setContextMenu(null)
        })()
      },
    },
    {
      id: 'filter-equals',
      label: t('development.database.table.filter_equals'),
      icon: <Filter size={13} />,
      separatorBefore: true,
      onSelect: () => {
        const value = rows[contextMenu.row]?.[contextMenu.col]
        addQuickFilter(columns[contextMenu.col] ?? '', 'equals', value === null || value === undefined ? '' : String(value))
        setContextMenu(null)
      },
    },
    {
      id: 'filter-contains',
      label: t('development.database.table.filter_contains'),
      onSelect: () => {
        const value = rows[contextMenu.row]?.[contextMenu.col]
        addQuickFilter(columns[contextMenu.col] ?? '', 'contains', value === null || value === undefined ? '' : String(value))
        setContextMenu(null)
      },
    },
    {
      id: 'filter-null',
      label: t('development.database.table.filter_is_null'),
      onSelect: () => { addQuickFilter(columns[contextMenu.col] ?? '', 'isNull', ''); setContextMenu(null) },
    },
    {
      id: 'copy-row-tsv',
      label: t('development.database.table.copy_row_tsv'),
      separatorBefore: true,
      onSelect: () => {
        const row = rows[contextMenu.row] ?? []
        void copy(`${columns.join('\t')}\n${columns.map((_, index) => String(row[index] ?? '')).join('\t')}`)
        setContextMenu(null)
      },
    },
    {
      id: 'copy-row-json',
      label: t('development.database.table.copy_row_json'),
      onSelect: () => {
        const row = rows[contextMenu.row] ?? []
        void copy(JSON.stringify(Object.fromEntries(columns.map((column, index) => [column, row[index] ?? null])), null, 2))
        setContextMenu(null)
      },
    },
    {
      id: 'copy-row-sql',
      label: t('development.database.table.copy_row_sql'),
      onSelect: () => {
        const row = rows[contextMenu.row] ?? []
        void copy(`INSERT INTO ${quoteIdent(table.name)} (${columns.map(quoteIdent).join(', ')}) VALUES (${columns.map((_, index) => sqlLiteral(row[index])).join(', ')});`)
        setContextMenu(null)
      },
    },
    {
      id: 'copy-row-update',
      label: t('development.database.table.copy_row_update'),
      onSelect: () => {
        const rowIndex = contextMenu.row
        const row = rows[rowIndex] ?? []
        const keyIndexes = pkColumns.map((name) => columns.indexOf(name)).filter((index) => index >= 0)
        const keys: Array<{ column: string; value: unknown }> = keyIndexes.length > 0
          ? keyIndexes.map((index) => ({ column: columns[index]!, value: row[index] }))
          : rowidAlias !== null && rowids[rowIndex] !== undefined
            ? [{ column: rowidAlias, value: rowids[rowIndex] }]
            : []
        const statement = toUpdateSql(table.name, columns, row, keys)
        if (statement) void copy(statement)
        else useUi.getState().toast({ title: t('development.database.table.copy_update_no_key'), tone: 'warning' })
        setContextMenu(null)
      },
    },
    {
      id: 'copy-row-markdown',
      label: t('development.database.table.copy_row_markdown'),
      onSelect: () => {
        void copy(toMarkdown(columns, [rows[contextMenu.row] ?? []]))
        setContextMenu(null)
      },
    },
    {
      id: 'insert',
      label: t('development.database.table.insert_row'),
      icon: <Plus size={13} />,
      separatorBefore: true,
      onSelect: () => { openInsert(); setContextMenu(null) },
    },
    {
      id: 'duplicate',
      label: t('development.database.table.duplicate_no_pk'),
      onSelect: () => { duplicateRow(contextMenu.row, false); setContextMenu(null) },
    },
    {
      id: 'duplicate-pk',
      label: t('development.database.table.duplicate_with_pk'),
      onSelect: () => { duplicateRow(contextMenu.row, true); setContextMenu(null) },
    },
    ...(selectedRows.size > 1 ? [{
      id: 'bulk-set',
      label: t('development.database.table.bulk_set', { count: selectedRows.size }),
      separatorBefore: true,
      onSelect: () => {
        const column = columns[contextMenu.col]
        setContextMenu(null)
        if (column) void bulkSet(column)
      },
    }] : []),
    {
      id: 'delete',
      label: t('development.database.table.delete_selected'),
      tone: 'danger' as const,
      separatorBefore: true,
      onSelect: () => {
        const targets = selectedRows.size > 0 ? selectedRows : new Set([contextMenu.row])
        setContextMenu(null)
        void deleteRows(targets)
      },
    },
  ] : []

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5">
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
            <Button variant="secondary" size="sm" onClick={() => setGenerateOpen(true)}>
              <Wand2 size={14} />
              {t('development.database.generate.button')}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => void deleteSelected()} disabled={selectedRows.size === 0}>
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
        <ExportPanel columns={visibleColumns} rows={visible.rows} tableName={table.name} selectedRows={selectedRows} truncated={truncated} maskSensitive={maskSensitive} streamTable={streamTable} />
        <AggregatePanel columns={visibleColumns} rows={visible.rows} selectedRows={selectedRows} />
        <Button variant="secondary" size="sm" aria-label={t('development.database.snapshot.grid')} onClick={() => void snapshotGrid()}>
          <Camera size={14} />
          <span className="hidden xl:inline">{t('development.database.snapshot.grid')}</span>
        </Button>
        <Button variant="secondary" size="sm" onClick={() => setSqlOpen((value) => !value)} aria-pressed={sqlOpen} aria-label={t('development.database.grid.show_sql')}>
          <Code2 size={14} />
          <span className="hidden xl:inline">{t('development.database.grid.show_sql')}</span>
        </Button>
        <Button ref={columnsAnchor} variant="secondary" size="sm" onClick={() => setColumnsOpen((value) => !value)} aria-haspopup="dialog" aria-expanded={columnsOpen} aria-label={t('development.database.table.columns')}>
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
        <div className="flex-1" />
        <div className="flex items-center gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {truncated && (
            <span className="shrink-0 rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--warning)]">
              {t('development.database.query.truncated', { rows: MAX_QUERY_ROWS, size: MAX_QUERY_BYTES / (1024 * 1024) })}
            </span>
          )}
          <span className="hidden sm:inline">{total === null ? t('development.database.table.total_unknown') : t('development.database.table.total_rows', { count: total })}</span>
          <SelectMenu
            label={t('development.database.table.page_size')}
            value={String(pageSize)}
            options={PAGE_SIZES.map((size) => ({ value: String(size), label: `${size}/${t('development.database.table.page')}` }))}
            onChange={(value) => void reload(0, Number(value), sort, where)}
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
                if (searchTimer.current) clearTimeout(searchTimer.current)
                void (async () => {
                  if (!(await discardEditsIfConfirmed())) return
                  setDebouncedSearch(search)
                  await loadAfterDiscard(0, pageSize, sort, buildWhere(filters, search, textSearchColumns))
                })()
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
              <span className="opacity-70">{t(OPERATORS.find((entry) => entry.value === filter.op)?.labelKey as MessageKey)}</span>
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
            editable
            editing={editing}
            onEdit={startEdit}
            editValue={editValue}
            onEditValueChange={setEditValue}
            onEditCommit={commitEdit}
            onEditCancel={() => setEditing(null)}
            onCellContextMenu={(row, col, x, y) => setContextMenu({ row, col, x, y })}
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
    </div>
  )
}

function ReferenceRowsDialog({
  driver,
  table,
  columns,
  request,
  row,
  onClose,
}: {
  driver: StudioDriver
  table: string
  columns: string[]
  request: ReferenceRequest | null
  row: readonly unknown[] | null
  onClose: () => void
}) {
  const [state, setState] = useState<{ loading: boolean; error: string | null; references: ForeignKeyReferenceRows[] | null }>({
    loading: false,
    error: null,
    references: null,
  })

  useEffect(() => {
    if (!request) {
      setState({ loading: false, error: null, references: null })
      return
    }
    let cancelled = false
    setState({ loading: true, error: null, references: null })
    void loadForeignKeyReferenceRows(driver, { table, column: request.column, columns, row })
      .then((references) => {
        if (!cancelled) setState({ loading: false, error: null, references })
      })
      .catch((cause: unknown) => {
        if (!cancelled) setState({ loading: false, error: cause instanceof Error ? cause.message : String(cause), references: null })
      })
    return () => { cancelled = true }
  }, [driver, table, columns, request, row])

  return (
    <Modal
      open={request !== null}
      onClose={onClose}
      title={request ? `${t('development.database.doc.references')} · ${table}.${request.column}` : t('development.database.doc.references')}
      description={t('development.database.query.read_only')}
      width={760}
      footer={<Button variant="ghost" size="sm" onClick={onClose}>{t('common.close')}</Button>}
    >
      <div className="max-h-[60vh] min-h-40 space-y-3 overflow-auto">
        {state.loading ? (
          <div role="status" className="flex items-center justify-center gap-2 py-8 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            <Loader2 size={14} className="animate-spin" />
            {t('development.database.export.loading')}
          </div>
        ) : state.error ? (
          <p role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] text-[var(--danger)]">{state.error}</p>
        ) : state.references?.length === 0 ? (
          <p className="py-8 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.database.grid.no_data')}</p>
        ) : state.references?.map((reference, index) => (
          <section key={`${reference.direction}-${reference.table}-${index}`} aria-label={reference.table}>
            <div className="mb-1 flex items-center gap-2 px-1">
              <h3 className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{reference.table}</h3>
              <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.search.row_count', { count: reference.rows.length })}</span>
            </div>
            <div className="h-56 overflow-hidden rounded-[var(--r-md)] border border-[var(--border-subtle)]">
              <ResultGrid columns={reference.columns} rows={reference.rows} />
            </div>
          </section>
        ))}
      </div>
    </Modal>
  )
}

function TooltipIcon({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <IconButton label={label} size="sm" onClick={onClick} disabled={disabled}>
      {children}
    </IconButton>
  )
}

function FilterDialog({
  open,
  onClose,
  columns,
  filters,
  onChange,
}: {
  open: boolean
  onClose: () => void
  columns: string[]
  filters: FilterCondition[]
  onChange: (filters: FilterCondition[]) => void
}) {
  const [column, setColumn] = useState(columns[0] ?? '')
  const [op, setOp] = useState<FilterOperator>('contains')
  const [value, setValue] = useState('')

  useEffect(() => {
    if (open) {
      setColumn(columns[0] ?? '')
      setOp('contains')
      setValue('')
    }
  }, [open, columns])

  const add = () => {
    if (!column) return
    onChange([...filters, {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      column,
      op,
      value: op === 'isNull' || op === 'notNull' ? '' : value,
    }])
    setValue('')
  }

  return (
    <Modal
      open={open}
      onClose={onClose}
      title={t('development.database.table.filter_conditions')}
      width={460}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose}>{t('development.database.common.cancel')}</Button>
          <Button size="sm" onClick={add} disabled={!column}>{t('development.database.table.add_condition')}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="grid grid-cols-2 gap-2">
          <Field label={t('development.database.table.column')}>
            <SelectMenu label={t('development.database.table.column')} value={column} options={columns.map((name) => ({ value: name, label: name }))} onChange={setColumn} />
          </Field>
          <Field label={t('development.database.table.condition')}>
            <SelectMenu label={t('development.database.table.condition')} value={op} options={OPERATORS.map((entry) => ({ value: entry.value, label: t(entry.labelKey as MessageKey) }))} onChange={setOp} />
          </Field>
        </div>
        {op !== 'isNull' && op !== 'notNull' && (
          <Field label={t('development.database.table.value')}>
            <Input value={value} onChange={(event) => setValue(event.target.value)} onKeyDown={(event) => { if (isImeComposing(event)) return; if (isEnterKey(event)) add() }} />
          </Field>
        )}
        {filters.length > 0 && (
          <div className="flex flex-wrap gap-1">
            {filters.map((filter) => (
              <span key={filter.id} className="flex items-center gap-1 rounded bg-[var(--bg-inset)] px-1.5 py-0.5 text-[length:var(--text-11)]">
                {filter.column} {t(OPERATORS.find((entry) => entry.value === filter.op)?.labelKey as MessageKey)} {filter.value}
                <button type="button" onClick={() => onChange(filters.filter((entry) => entry.id !== filter.id))} aria-label={t('development.database.table.remove_filter')}>
                  <X size={10} />
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
    </Modal>
  )
}
