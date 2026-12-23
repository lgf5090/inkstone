import { memo, useEffect, useMemo, useRef, useState, type ClipboardEvent as ReactClipboardEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, BarChart3, ChevronsUpDown, EyeOff, Link2, ListFilter, Pin, PinOff, X } from 'lucide-react'
import { INKSTONE_BLOB_KEY, type TableSortRule } from '@shared/development/database/types'
import { cn } from '../../../lib/cn'
import { isImeComposing } from '../../../lib/ime'
import { t } from '../../../lib/i18n'
import { copyText } from '../../../lib/clipboard'
import { useUi } from '../../../store/ui'
import { Button } from '../../../components/primitives'
import { Menu } from '../../../components/overlay'
import { toMarkdown } from './export-utils'
import { estimateColumnWidth, parseClipboardMatrix, type CellEditControl } from './grid-enhancements'
import { GridEditCell } from './GridEditCell'
import { GridQuickFilterCell } from './GridQuickFilterCell'
import { isSensitiveColumn, maskValue } from './sensitive-columns'
import {
  GRID_DEFAULT_COLUMN_WIDTH,
  GRID_MAX_COLUMN_WIDTH,
  GRID_MIN_COLUMN_WIDTH,
  loadGridLayout,
  saveGridLayout,
} from './grid-layout'

const ROW_HEIGHT = 34
const OVERSCAN = 8
const COLUMN_OVERSCAN = 2
const DEFAULT_COLUMN_WIDTH = GRID_DEFAULT_COLUMN_WIDTH
const MIN_COLUMN_WIDTH = GRID_MIN_COLUMN_WIDTH
const MAX_COLUMN_WIDTH = GRID_MAX_COLUMN_WIDTH
const COLUMN_RESIZE_STEP = 10
const ROW_NUMBER_WIDTH = 46
const DEFAULT_VIEWPORT_WIDTH = 1_200
export const RESULT_GRID_COLUMN_BUDGET = 64

export interface ResultGridProps {
  columns: string[]
  rows: unknown[][]
  sort?: TableSortRule[]
  onSort?: (column: string, additive: boolean) => void
  onSortDir?: (column: string, direction: 'ASC' | 'DESC') => void
  onDistinctColumn?: (column: string) => void
  onProfileColumn?: (columnIndex: number) => void
  onViewReferences?: (columnIndex: number) => void
  editInputType?: (columnIndex: number) => 'date' | 'time' | 'datetime-local' | undefined
  editControl?: CellEditControl | null
  fkOptions?: string[]
  onEditCommitValue?: (value: string) => void
  quickFilters?: Record<string, string>
  onQuickFilterChange?: (column: string, value: string) => void
  hiddenColumns?: Set<number>
  onToggleColumn?: (columnIndex: number) => void
  selectedRows?: Set<number>
  onSelectionChange?: (rows: Set<number>) => void
  selectedRow?: number | null
  onRowClick?: (rowIndex: number) => void
  rowKeyHint?: string
  dirty?: ReadonlyMap<number, ReadonlyMap<number, unknown>>
  editable?: boolean
  editing?: { row: number; col: number } | null
  onEdit?: (row: number, col: number) => void
  editValue?: string
  onEditValueChange?: (value: string) => void
  onEditCommit?: () => void
  onEditCancel?: () => void
  onCellContextMenu?: (row: number, col: number, x: number, y: number) => void
  onPasteMatrix?: (row: number, col: number, matrix: string[][]) => void
  /** Stable key (connection + table) used to persist column widths and pinned columns. */
  layoutKey?: string
  /** Masks password/token style columns; editing still works on the real value. */
  maskSensitive?: boolean
  className?: string
}

interface BlobValue {
  [INKSTONE_BLOB_KEY]: string
}

function blobSize(encoded: unknown): number | null {
  if (typeof encoded !== 'string') return null
  if (encoded.length === 0) return 0
  if (encoded.length % 4 === 1) return null
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) return null
  if (encoded.includes('=') && encoded.length % 4 !== 0) return null
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0
  return Math.max(0, Math.floor((encoded.length * 3) / 4) - padding)
}

export function renderCellValue(value: unknown): { text: string; className?: string; title?: string } {
  if (value === null || value === undefined) return { text: 'NULL', className: 'italic text-[var(--text-quaternary)]' }
  if (typeof value === 'number' || typeof value === 'bigint') {
    return { text: String(value), className: 'text-right tabular-nums' }
  }
  if (typeof value === 'boolean') return { text: value ? 'true' : 'false', className: 'text-right tabular-nums' }
  if (value instanceof Uint8Array) {
    return { text: `[BLOB ${value.byteLength} bytes]`, className: 'text-[var(--text-tertiary)]' }
  }
  if (value && typeof value === 'object' && INKSTONE_BLOB_KEY in value) {
    const size = blobSize((value as BlobValue)[INKSTONE_BLOB_KEY])
    const text = size === null ? '[BLOB]' : `[BLOB ${size} bytes]`
    return { text, className: 'text-[var(--text-tertiary)]' }
  }
  if (typeof value === 'object') {
    const text = JSON.stringify(value)
    return { text: text.length > 200 ? `${text.slice(0, 200)}…` : text, title: text }
  }
  const text = String(value)
  return text.length > 200 ? { text: `${text.slice(0, 200)}…`, title: text } : { text, title: text }
}

export const ResultGrid = memo(function ResultGrid({
  columns,
  rows,
  sort,
  onSort,
  onSortDir,
  onDistinctColumn,
  onProfileColumn,
  onViewReferences,
  editInputType,
  editControl,
  fkOptions,
  onEditCommitValue,
  quickFilters,
  onQuickFilterChange,
  hiddenColumns,
  onToggleColumn,
  selectedRows,
  onSelectionChange,
  selectedRow,
  onRowClick,
  rowKeyHint,
  dirty,
  editable = false,
  editing,
  onEdit,
  editValue,
  onEditValueChange,
  onEditCommit,
  onEditCancel,
  onCellContextMenu,
  onPasteMatrix,
  layoutKey,
  maskSensitive = false,
  className,
}: ResultGridProps) {
  const viewport = useRef<HTMLDivElement>(null)
  const editInput = useRef<HTMLInputElement | HTMLSelectElement>(null)
  const [scrollTop, setScrollTop] = useState(0)
  const [scrollLeft, setScrollLeft] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(600)
  const [viewportWidth, setViewportWidth] = useState(DEFAULT_VIEWPORT_WIDTH)
  const [pinned, setPinned] = useState<Set<number>>(() => layoutKey ? loadGridLayout(layoutKey, columns).pinned : new Set())
  const [widths, setWidths] = useState<Record<number, number>>(() => layoutKey ? loadGridLayout(layoutKey, columns).widths : {})
  const [menu, setMenu] = useState<{ col: number; x: number; y: number } | null>(null)

  useEffect(() => {
    if (!layoutKey) return
    const timer = setTimeout(() => saveGridLayout(layoutKey, columns, widths, pinned), 300)
    return () => clearTimeout(timer)
  }, [layoutKey, columns, widths, pinned])

  useEffect(() => {
    const element = viewport.current
    if (!element) return
    const measure = () => {
      setViewportHeight(element.clientHeight || 600)
      setViewportWidth(element.clientWidth || DEFAULT_VIEWPORT_WIDTH)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (editing) editInput.current?.focus()
  }, [editing])

  const visibleColumns = useMemo(
    () => columns.map((_, index) => index).filter((index) => !hiddenColumns?.has(index)),
    [columns, hiddenColumns],
  )

  const pinnedLeft = useMemo(() => {
    const map = new Map<number, number>()
    let left = ROW_NUMBER_WIDTH
    for (const index of visibleColumns) {
      if (!pinned.has(index)) continue
      map.set(index, left)
      left += widths[index] ?? DEFAULT_COLUMN_WIDTH
    }
    return map
  }, [visibleColumns, pinned, widths])

  const columnLayout = useMemo(() => {
    let left = ROW_NUMBER_WIDTH
    const entries = visibleColumns.map((column, vpos) => {
      const width = widths[column] ?? DEFAULT_COLUMN_WIDTH
      const entry = { column, vpos, left, right: left + width, width }
      left += width
      return entry
    })
    return { entries, totalWidth: left }
  }, [visibleColumns, widths])

  const renderedColumns = useMemo(() => {
    if (visibleColumns.length <= RESULT_GRID_COLUMN_BUDGET) {
      return columnLayout.entries.map((entry) => ({ kind: 'column' as const, ...entry }))
    }
    const overscan = DEFAULT_COLUMN_WIDTH * COLUMN_OVERSCAN
    const viewportLeft = Math.max(0, scrollLeft - overscan)
    const viewportRight = scrollLeft + viewportWidth + overscan
    const rendered: Array<
      | { kind: 'column'; column: number; vpos: number; left: number; right: number; width: number }
      | { kind: 'spacer'; key: string; width: number }
    > = []
    let gapStart = -1
    let gapWidth = 0
    const flushGap = () => {
      if (gapStart < 0) return
      rendered.push({ kind: 'spacer', key: `spacer-${gapStart}`, width: gapWidth })
      gapStart = -1
      gapWidth = 0
    }
    for (const entry of columnLayout.entries) {
      const inWindow = entry.right >= viewportLeft && entry.left <= viewportRight
      if (pinned.has(entry.column) || inWindow) {
        flushGap()
        rendered.push({ kind: 'column', ...entry })
      } else {
        if (gapStart < 0) gapStart = entry.vpos
        gapWidth += entry.width
      }
    }
    flushGap()
    return rendered
  }, [columnLayout.entries, pinned, scrollLeft, viewportWidth, visibleColumns.length])

  const start = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - OVERSCAN)
  const end = Math.min(rows.length, Math.ceil((scrollTop + viewportHeight) / ROW_HEIGHT) + OVERSCAN)
  const visibleRows = rows.slice(start, end)

  const [focus, setFocus] = useState<{ row: number; vcol: number } | null>(null)
  const focusTarget = useMemo(() => {
    if (rows.length === 0 || visibleColumns.length === 0) return null
    const candidate = focus && focus.row < rows.length ? focus : { row: Math.min(start, rows.length - 1), vcol: 0 }
    return { row: candidate.row, vcol: Math.min(candidate.vcol, visibleColumns.length - 1) }
  }, [focus, rows.length, start, visibleColumns.length])

  const scrollRowIntoView = (row: number) => {
    const element = viewport.current
    if (!element) return
    const top = row * ROW_HEIGHT
    const bottom = top + ROW_HEIGHT
    let nextTop = element.scrollTop
    if (top < element.scrollTop) nextTop = top
    else if (bottom > element.scrollTop + element.clientHeight) nextTop = bottom - element.clientHeight
    if (nextTop === element.scrollTop) return
    element.scrollTop = nextTop
    setScrollTop(nextTop)
  }

  const scrollColumnIntoView = (vcol: number) => {
    const element = viewport.current
    const entry = columnLayout.entries[vcol]
    if (!element || !entry || pinned.has(entry.column)) return
    const pinnedWidth = visibleColumns.reduce((total, column) => (
      pinned.has(column) ? total + (widths[column] ?? DEFAULT_COLUMN_WIDTH) : total
    ), 0)
    let nextLeft = element.scrollLeft
    if (entry.left < element.scrollLeft + pinnedWidth) nextLeft = Math.max(0, entry.left - pinnedWidth)
    else if (entry.right > element.scrollLeft + element.clientWidth) nextLeft = entry.right - element.clientWidth
    if (nextLeft === element.scrollLeft) return
    element.scrollLeft = nextLeft
    setScrollLeft(nextLeft)
  }

  const focusCellElement = (row: number, vcol: number): boolean => {
    const selector = `[data-cell="${row}-${vcol}"]`
    const target = viewport.current?.querySelector<HTMLElement>(selector)
    if (!target) return false
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest', inline: 'nearest' })
    return true
  }

  const focusCell = (row: number, vcol: number) => {
    if (rows.length === 0 || visibleColumns.length === 0) return
    const nextRow = Math.max(0, Math.min(rows.length - 1, row))
    const nextVcol = Math.max(0, Math.min(visibleColumns.length - 1, vcol))
    setFocus({ row: nextRow, vcol: nextVcol })
    scrollRowIntoView(nextRow)
    scrollColumnIntoView(nextVcol)
    if (!focusCellElement(nextRow, nextVcol)) {
      setTimeout(() => focusCellElement(nextRow, nextVcol), 0)
    }
  }

  const moveFocus = (rowDelta: number, colDelta: number) => {
    if (!focusTarget) return
    focusCell(focusTarget.row + rowDelta, focusTarget.vcol + colDelta)
  }

  const copyFocusedCell = async () => {
    if (!focusTarget) return
    if (selectedRows && selectedRows.size > 1) {
      await copySelected()
      return
    }
    const value = rows[focusTarget.row]?.[visibleColumns[focusTarget.vcol] ?? -1]
    const ok = await copyText(value === null || value === undefined ? '' : String(value))
    useUi.getState().toast({
      title: ok ? t('development.database.grid.copied_cell') : t('development.database.common.copy_failed'),
      tone: ok ? 'success' : 'danger',
    })
  }

  const onGridKeyDown = (event: ReactKeyboardEvent<HTMLTableElement>) => {
    if (isImeComposing(event)) return
    if ((event.target as HTMLElement).closest('input, textarea, button, a, [role="separator"]')) return
    if (!focusTarget) return
    const { row, vcol } = focusTarget
    const page = Math.max(1, Math.ceil(viewportHeight / ROW_HEIGHT) - 1)
    if (event.key === 'ArrowDown') { event.preventDefault(); moveFocus(1, 0) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); moveFocus(-1, 0) }
    else if (event.key === 'ArrowRight') { event.preventDefault(); moveFocus(0, 1) }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); moveFocus(0, -1) }
    else if (event.key === 'PageDown') { event.preventDefault(); moveFocus(page, 0) }
    else if (event.key === 'PageUp') { event.preventDefault(); moveFocus(-page, 0) }
    else if (event.key === 'Home') { event.preventDefault(); if (event.metaKey || event.ctrlKey) focusCell(0, 0); else focusCell(row, 0) }
    else if (event.key === 'End') { event.preventDefault(); if (event.metaKey || event.ctrlKey) focusCell(rows.length - 1, visibleColumns.length - 1); else focusCell(row, visibleColumns.length - 1) }
    else if (event.key === 'Enter') {
      event.preventDefault()
      if (editable && !event.shiftKey) onEdit?.(row, visibleColumns[vcol]!)
      else onRowClick?.(row)
    } else if (event.key === 'F2' && editable) {
      event.preventDefault()
      onEdit?.(row, visibleColumns[vcol]!)
    } else if (event.key === ' ') {
      event.preventDefault()
      if (onSelectionChange) {
        const next = new Set(selectedRows ?? [])
        if (next.has(row)) next.delete(row)
        else next.add(row)
        onSelectionChange(next)
      }
    } else if ((event.metaKey || event.ctrlKey) && (event.key === 'c' || event.key === 'C')) {
      event.preventDefault()
      void copyFocusedCell()
    }
  }

  const handlePaste = (event: ReactClipboardEvent<HTMLTableElement>) => {
    if (!editable || !onPasteMatrix || !focusTarget) return
    if ((event.target as HTMLElement).closest('input, textarea')) return
    const text = event.clipboardData.getData('text/plain')
    if (!text) return
    event.preventDefault()
    onPasteMatrix(focusTarget.row, visibleColumns[focusTarget.vcol]!, parseClipboardMatrix(text))
  }

  const autoFitColumn = (column: number) => {
    const values = rows.map((row) => row[column])
    const next = Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, estimateColumnWidth(columns[column] ?? '', values)))
    setWidths((previous) => ({ ...previous, [column]: next }))
  }

  const toggleRow = (index: number, event: MouseEvent) => {
    if (!onSelectionChange) return
    const next = new Set(selectedRows ?? [])
    if (event.shiftKey && selectedRows && selectedRows.size > 0) {
      const anchor = Math.min(...selectedRows)
      for (let cursor = Math.min(anchor, index); cursor <= Math.max(anchor, index); cursor++) next.add(cursor)
    } else if (event.ctrlKey || event.metaKey) {
      if (next.has(index)) next.delete(index)
      else next.add(index)
    } else {
      next.clear()
      next.add(index)
    }
    onSelectionChange(next)
  }

  const copySelected = async () => {
    if (!selectedRows || selectedRows.size === 0) return
    const tsv = Array.from(selectedRows)
      .sort((left, right) => left - right)
      .map((index) => columns.map((_, column) => {
        const value = rows[index]?.[column]
        return value === null || value === undefined ? '' : String(value)
      }).join('\t'))
      .join('\n')
    const ok = await copyText(tsv)
    useUi.getState().toast({
      title: ok ? t('development.database.grid.copied_tsv') : t('development.database.common.copy_failed'),
      tone: ok ? 'success' : 'danger',
    })
  }

  const resize = (event: ReactPointerEvent, column: number) => {
    event.preventDefault()
    event.stopPropagation()
    const startX = event.clientX
    const startWidth = widths[column] ?? DEFAULT_COLUMN_WIDTH
    const move = (pointer: globalThis.PointerEvent) => {
      setWidths((current) => ({
        ...current,
        [column]: Math.max(MIN_COLUMN_WIDTH, startWidth + pointer.clientX - startX),
      }))
    }
    const up = () => {
      document.removeEventListener('pointermove', move)
      document.removeEventListener('pointerup', up)
      document.body.style.cursor = ''
    }
    document.body.style.cursor = 'col-resize'
    document.addEventListener('pointermove', move)
    document.addEventListener('pointerup', up)
  }

  const resizeWithKeyboard = (event: ReactKeyboardEvent, column: number) => {
    const current = widths[column] ?? DEFAULT_COLUMN_WIDTH
    const max = Math.max(MAX_COLUMN_WIDTH, current)
    let next: number
    if (event.key === 'ArrowLeft' || event.key === 'ArrowUp') {
      next = Math.max(MIN_COLUMN_WIDTH, current - COLUMN_RESIZE_STEP)
    } else if (event.key === 'ArrowRight' || event.key === 'ArrowDown') {
      next = Math.min(max, current + COLUMN_RESIZE_STEP)
    } else if (event.key === 'Home') {
      next = MIN_COLUMN_WIDTH
    } else if (event.key === 'End') {
      next = max
    } else {
      return
    }
    event.preventDefault()
    event.stopPropagation()
    setWidths((previous) => ({ ...previous, [column]: next }))
  }

  const openMenu = (column: number, event: MouseEvent) => {
    event.preventDefault()
    const rect = (event.currentTarget as HTMLElement).getBoundingClientRect()
    setMenu({ col: column, x: rect.left, y: rect.bottom + 4 })
  }

  const copySelectedMarkdown = async () => {
    const selected = Array.from(selectedRows ?? []).sort((left, right) => left - right)
      .map((index) => rows[index])
      .filter((row): row is unknown[] => Boolean(row))
    if (selected.length === 0) return
    const ok = await copyText(toMarkdown(columns, selected))
    useUi.getState().toast({
      title: ok ? t('development.database.grid.copied_markdown') : t('development.database.common.copy_failed'),
      tone: ok ? 'success' : 'danger',
    })
  }

  const menuItems = menu ? [
    {
      id: 'pin',
      label: pinned.has(menu.col) ? t('development.database.grid.unpin') : t('development.database.grid.pin'),
      icon: pinned.has(menu.col) ? <PinOff size={13} /> : <Pin size={13} />,
      onSelect: () => {
        setPinned((current) => {
          const next = new Set(current)
          if (next.has(menu.col)) next.delete(menu.col)
          else next.add(menu.col)
          return next
        })
        setMenu(null)
      },
    },
    ...(onSortDir ? [
      {
        id: 'asc',
        label: t('development.database.grid.sort_asc'),
        icon: <ArrowUp size={13} />,
        onSelect: () => {
          onSortDir(columns[menu.col]!, 'ASC')
          setMenu(null)
        },
      },
      {
        id: 'desc',
        label: t('development.database.grid.sort_desc'),
        icon: <ArrowDown size={13} />,
        onSelect: () => {
          onSortDir(columns[menu.col]!, 'DESC')
          setMenu(null)
        },
      },
    ] : []),
    ...(onDistinctColumn ? [{
      id: 'distinct',
      label: t('development.database.grid.distinct_values'),
      icon: <ListFilter size={13} />,
      separatorBefore: true,
      onSelect: () => {
        onDistinctColumn(columns[menu.col]!)
        setMenu(null)
      },
    }] : []),
    ...(onProfileColumn ? [{
      id: 'profile',
      label: t('development.database.grid.profile_column'),
      icon: <BarChart3 size={13} />,
      onSelect: () => {
        onProfileColumn(menu.col)
        setMenu(null)
      },
    }] : []),
    ...(onViewReferences ? [{
      id: 'references',
      label: t('development.database.doc.references'),
      icon: <Link2 size={13} />,
      onSelect: () => {
        onViewReferences(menu.col)
        setMenu(null)
      },
    }] : []),
    ...(onToggleColumn ? [{
      id: 'hide',
      label: t('development.database.grid.hide_column'),
      icon: <EyeOff size={13} />,
      separatorBefore: true,
      onSelect: () => {
        onToggleColumn(menu.col)
        setMenu(null)
      },
    }] : []),
  ] : []

  const tableColumns = visibleColumns.length + 1
  const showQuickFilter = Boolean(onQuickFilterChange)
  const filterRowOffset = showQuickFilter ? 1 : 0

  return (
    <div className={cn('relative h-full min-h-0', className)}>
      <div
        ref={viewport}
        className="h-full overflow-auto overscroll-contain"
        onScroll={(event) => {
          setScrollTop(event.currentTarget.scrollTop)
          setScrollLeft(event.currentTarget.scrollLeft)
        }}
      >
        <table
          role="grid"
          aria-label={t('development.database.grid.label')}
          aria-rowcount={rows.length + 1 + filterRowOffset}
          aria-colcount={tableColumns}
          data-result-column-count={columns.length}
          data-column-virtualization-recommended={columns.length > RESULT_GRID_COLUMN_BUDGET ? 'true' : undefined}
          data-column-virtualization={visibleColumns.length > RESULT_GRID_COLUMN_BUDGET ? 'true' : undefined}
          aria-multiselectable={onSelectionChange ? true : undefined}
          onKeyDown={onGridKeyDown}
          onPaste={handlePaste}
          className="table-fixed border-collapse text-[length:var(--text-12)]"
          style={{ width: columnLayout.totalWidth, minWidth: columnLayout.totalWidth }}
        >
          <thead className="sticky top-0 z-20 bg-[var(--bg-sunken)]">
            <tr role="row">
              <th
                scope="col"
                role="columnheader"
                aria-colindex={1}
                className="sticky left-0 z-30 border-b border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-1 text-center text-[length:var(--text-11)] font-medium text-[var(--text-tertiary)]"
                style={{ width: ROW_NUMBER_WIDTH, minWidth: ROW_NUMBER_WIDTH, maxWidth: ROW_NUMBER_WIDTH }}
              >
                #
              </th>
              {renderedColumns.map((entry) => {
                if (entry.kind === 'spacer') {
                  return <th key={entry.key} aria-hidden="true" style={{ width: entry.width, minWidth: entry.width, maxWidth: entry.width }} />
                }
                const { column, vpos } = entry
                const name = columns[column]!
                const ruleIndex = sort?.findIndex((rule) => rule.column === name) ?? -1
                const rule = ruleIndex >= 0 ? sort?.[ruleIndex] : undefined
                const sorted = Boolean(rule)
                const direction = rule?.dir === 'ASC'
                  ? t('development.database.grid.sort_asc')
                  : t('development.database.grid.sort_desc')
                const sortLabel = rule
                  ? `${direction}${(sort?.length ?? 0) > 1 ? ` ${ruleIndex + 1}` : ''}`
                  : t('development.database.grid.click_sort')
                const icon = !rule ? <ArrowUpDown size={12} /> : rule.dir === 'ASC' ? <ArrowUp size={12} /> : <ArrowDown size={12} />
                const isPinned = pinned.has(column)
                const width = widths[column] ?? DEFAULT_COLUMN_WIDTH
                return (
                  <th
                    key={`${name}-${column}`}
                    scope="col"
                    role="columnheader"
                    aria-colindex={vpos + 2}
                    aria-sort={rule ? (rule.dir === 'ASC' ? 'ascending' : 'descending') : undefined}
                    className={cn('group relative border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-0 py-0 text-left', isPinned && 'sticky z-30')}
                    style={{
                      width,
                      minWidth: MIN_COLUMN_WIDTH,
                      maxWidth: width,
                      ...(isPinned ? { left: pinnedLeft.get(column) } : {}),
                    }}
                  >
                    <div className="flex w-full items-center gap-0.5 px-1.5 py-1.5">
                      <button
                        type="button"
                        onClick={(event) => onSort?.(name, event.shiftKey)}
                        aria-label={`${name}: ${sortLabel}`}
                        title={sorted ? (rule!.dir === 'ASC' ? t('development.database.grid.sort_asc_cancel') : t('development.database.grid.sort_desc_cancel')) : t('development.database.grid.click_sort')}
                        className="flex min-w-0 flex-1 items-center gap-1 truncate text-left font-semibold text-[var(--text-primary)]"
                      >
                        <span className="truncate">{name}</span>
                        {onSort && <span aria-hidden="true" className={cn('shrink-0', sorted ? 'text-[var(--accent)]' : 'opacity-30')}>{icon}</span>}
                        {sorted && (sort?.length ?? 0) > 1 && (
                          <span aria-label={String(ruleIndex + 1)} className="shrink-0 rounded-full bg-[var(--accent-soft)] px-1 text-[length:var(--text-11)] font-medium text-[var(--accent)]">
                            {ruleIndex + 1}
                          </span>
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={(event) => openMenu(column, event)}
                        aria-label={t('development.database.grid.column_actions')}
                        title={t('development.database.grid.column_actions')}
                        className="rounded p-0.5 text-[var(--text-quaternary)] opacity-0 transition-opacity hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover:opacity-100"
                      >
                        <ChevronsUpDown size={12} />
                      </button>
                    </div>
                    <div
                      role="separator"
                      tabIndex={0}
                      aria-label={name}
                      aria-orientation="vertical"
                      aria-valuemin={MIN_COLUMN_WIDTH}
                      aria-valuemax={Math.max(MAX_COLUMN_WIDTH, width)}
                      aria-valuenow={width}
                      aria-valuetext={`${width}px`}
                      className="absolute right-0 top-0 z-30 h-full w-1.5 cursor-col-resize hover:bg-[var(--accent)]/40 focus-visible:bg-[var(--accent)] focus-visible:outline-none"
                      onPointerDown={(event) => resize(event, column)}
                      onDoubleClick={(event) => { event.stopPropagation(); autoFitColumn(column) }}
                      onKeyDown={(event) => resizeWithKeyboard(event, column)}
                    />
                  </th>
                )
              })}
            </tr>
            {showQuickFilter && (
              <tr role="row" data-quick-filter-row="true">
                <th
                  scope="col"
                  className="sticky left-0 z-30 border-b border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-1"
                  style={{ width: ROW_NUMBER_WIDTH, minWidth: ROW_NUMBER_WIDTH, maxWidth: ROW_NUMBER_WIDTH }}
                >
                  <ListFilter size={11} className="mx-auto text-[var(--text-quaternary)]" aria-hidden="true" />
                </th>
                {renderedColumns.map((entry) => {
                  if (entry.kind === 'spacer') {
                    return <th key={`filter-${entry.key}`} aria-hidden="true" style={{ width: entry.width, minWidth: entry.width, maxWidth: entry.width }} />
                  }
                  const name = columns[entry.column]!
                  return (
                    <GridQuickFilterCell
                      key={`filter-${name}-${entry.column}`}
                      column={name}
                      value={quickFilters?.[name] ?? ''}
                      pinnedLeft={pinned.has(entry.column) ? pinnedLeft.get(entry.column) ?? null : null}
                      onApply={onQuickFilterChange!}
                    />
                  )
                })}
              </tr>
            )}
          </thead>
          <tbody>
            <tr aria-hidden="true" style={{ height: start * ROW_HEIGHT }}>
              <td colSpan={tableColumns} />
            </tr>
            {visibleRows.map((row, visibleIndex) => {
              const index = start + visibleIndex
              const selected = selectedRows?.has(index) ?? false
              const detail = selectedRow === index
              return (
                <tr
                  key={index}
                  role="row"
                  aria-rowindex={index + 2 + filterRowOffset}
                  aria-selected={selected}
                  onClick={(event) => {
                    if (event.shiftKey || event.ctrlKey || event.metaKey) {
                      toggleRow(index, event)
                      return
                    }
                    onSelectionChange?.(new Set([index]))
                    if ((event.target as HTMLElement).closest('th')) onRowClick?.(index)
                  }}
                  className={cn(
                    'border-b border-[var(--border-subtle)] transition-colors',
                    detail ? 'bg-[var(--bg-active)]' : selected ? 'bg-[var(--accent-soft)]' : 'hover:bg-[var(--bg-hover)]',
                  )}
                  style={{ height: ROW_HEIGHT }}
                >
                  <th
                    scope="row"
                    role="rowheader"
                    aria-colindex={1}
                    className="sticky left-0 z-10 border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-1 text-center text-[length:var(--text-11)] font-normal text-[var(--text-quaternary)]"
                  >
                    {index + 1}
                  </th>
                  {renderedColumns.map((entry) => {
                    if (entry.kind === 'spacer') {
                      return <td key={entry.key} aria-hidden="true" style={{ width: entry.width, minWidth: entry.width, maxWidth: entry.width }} />
                    }
                    const { column, vpos } = entry
                    const isPinned = pinned.has(column)
                    const pendingCells = dirty?.get(index)
                    const pending = pendingCells?.has(column) ? pendingCells.get(column) : undefined
                    const hasPending = pendingCells?.has(column) ?? false
                    const cell = renderCellValue(maskSensitive && isSensitiveColumn(columns[column] ?? '')
                      ? maskValue(hasPending ? pending : row[column])
                      : hasPending ? pending : row[column])
                    const isEditing = editable && editing?.row === index && editing.col === column
                    const isFocused = focusTarget?.row === index && focusTarget.vcol === vpos
                    if (isEditing) {
                      return (
                        <td
                          key={`${column}-${index}`}
                          role="gridcell"
                          aria-colindex={vpos + 2}
                          data-cell={`${index}-${vpos}`}
                          tabIndex={-1}
                          onFocus={() => setFocus({ row: index, vcol: vpos })}
                          className={cn('p-0', isPinned && 'sticky z-[var(--z-sticky)]')}
                          style={isPinned ? { left: pinnedLeft.get(column), background: 'var(--bg-base)' } : undefined}
                        >
                          <GridEditCell
                            inputRef={editInput}
                            column={columns[column] ?? ''}
                            value={editValue ?? ''}
                            inputType={editInputType?.(column)}
                            control={editControl ?? null}
                            fkOptions={fkOptions ?? []}
                            onChange={(value) => onEditValueChange?.(value)}
                            onCommit={(value) => {
                              if (value !== undefined && onEditCommitValue) onEditCommitValue(value)
                              else onEditCommit?.()
                            }}
                            onCancel={() => onEditCancel?.()}
                          />
                        </td>
                      )
                    }
                    return (
                      <td
                        key={`${column}-${index}`}
                        role="gridcell"
                        aria-colindex={vpos + 2}
                        aria-selected={selected}
                        data-cell={`${index}-${vpos}`}
                        tabIndex={isFocused ? 0 : -1}
                        onFocus={() => setFocus({ row: index, vcol: vpos })}
                        onClick={() => setFocus({ row: index, vcol: vpos })}
                        className={cn('truncate px-1.5', cell.className, hasPending && 'bg-[var(--warning-soft)] shadow-[inset_2px_0_0_var(--warning)]', isFocused && 'shadow-[inset_0_0_0_2px_var(--accent)]', editable && 'cursor-cell', isPinned && (hasPending ? 'sticky z-10' : 'sticky z-10 bg-[var(--bg-base)]'))}
                        style={isPinned ? { left: pinnedLeft.get(column) } : undefined}
                        title={hasPending ? `${cell.title ?? cell.text} · ${t('development.database.table.uncommitted')}` : cell.title}
                        onDoubleClick={() => editable && onEdit?.(index, column)}
                        onContextMenu={(event) => {
                          if (!onCellContextMenu) return
                          event.preventDefault()
                          onCellContextMenu(index, column, event.clientX, event.clientY)
                        }}
                      >
                        {cell.text}
                      </td>
                    )
                  })}
                </tr>
              )
            })}
            <tr aria-hidden="true" style={{ height: Math.max(0, rows.length - end) * ROW_HEIGHT }}>
              <td colSpan={tableColumns} />
            </tr>
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className={cn('pointer-events-none absolute inset-x-0 flex flex-col items-center gap-1 py-8 text-[var(--text-tertiary)]', showQuickFilter ? 'top-16' : 'top-10')}>
            <span className="text-[length:var(--text-13)]">{t('development.database.grid.no_data')}</span>
            {rowKeyHint && <span className="text-[length:var(--text-11)] opacity-70">{rowKeyHint}</span>}
          </div>
        )}
      </div>

      {rows.length > 0 && rowKeyHint && (
        <div className="pointer-events-none absolute bottom-0.5 left-2 z-10 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
          {rowKeyHint}
        </div>
      )}

      {selectedRows && selectedRows.size > 0 && onSelectionChange && (
        <div className="pointer-events-none absolute bottom-3 left-1/2 z-20 -translate-x-1/2">
          <div className="pointer-events-auto flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-overlay)] px-3 py-1.5 text-[length:var(--text-12)] shadow-[var(--shadow-pop)]">
            <span>{t('development.database.grid.selected_rows', { count: selectedRows.size })}</span>
            <Button variant="secondary" size="sm" onClick={() => void copySelected()}>
              {t('development.database.grid.copy_tsv')}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => void copySelectedMarkdown()}>
              {t('development.database.grid.copy_markdown')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => onSelectionChange(new Set())}>
              <X size={12} />
              {t('development.database.common.clear')}
            </Button>
          </div>
        </div>
      )}

      <Menu
        anchor={menu ? { x: menu.x, y: menu.y } : { x: 0, y: 0 }}
        open={menu !== null}
        onClose={() => setMenu(null)}
        label={t('development.database.grid.column_actions')}
        items={menuItems}
        width={190}
      />
    </div>
  )
})
