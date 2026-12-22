/** Data table cell context menu item builders. */
import { FileJson, FileText, Filter, Link2, Plus, Wand2 } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { sqlLiteral, toMarkdown, toUpdateSql } from './export-utils'
import type { FilterOperator } from './types'

interface ContextMenuPosition {
  row: number
  col: number
  x: number
  y: number
}

interface CellEditorState {
  row: number
  col: number
  value: string
  format: 'text' | 'json'
}

interface DataTableContextMenuParams {
  contextMenu: ContextMenuPosition
  setContextMenu: (value: ContextMenuPosition | null) => void
  columns: string[]
  rows: unknown[][]
  pkColumns: string[]
  rowidAlias: string | null
  rowids: unknown[]
  table: { name: string }
  setReferenceRequest: (request: { column: string; row: number | null } | null) => void
  setCellDirty: (row: number, column: number, value: unknown) => void
  clearCellDirty: (row: number, column: number) => void
  updateCellDirty: (row: number, column: number, value: unknown) => void
  setCellEditor: (state: CellEditorState | null) => void
  setTransformCell: (state: { row: number; col: number } | null) => void
  copy: (text: string) => Promise<unknown>
  onError: (message: string) => void
  addQuickFilter: (column: string, op: FilterOperator, value: string) => void
  openInsert: () => void
  duplicateRow: (rowIndex: number, withKeys: boolean) => void
  bulkSet: (column: string) => Promise<void>
  deleteRows: (targets: Set<number>) => Promise<void>
  selectedRows: Set<number>
}

export function buildDataTableContextMenu({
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
  onError,
  addQuickFilter,
  openInsert,
  duplicateRow,
  bulkSet,
  deleteRows,
  selectedRows,
}: DataTableContextMenuParams) {
  return [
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
  ]
}
