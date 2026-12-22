import type { PointerEvent as ReactPointerEvent } from 'react'
import { KeyRound, Link2, Table2 } from 'lucide-react'
import type { ParsedTable } from '@shared/development/database/types'
import { cn } from '../../../lib/cn'
import { t } from '../../../lib/i18n'
import { ERD_NODE_HEADER_HEIGHT, ERD_NODE_ROW_HEIGHT } from './flow-layout'
import type { DiagramDraft, DiagramTable } from './diagram'

export function renderErdNode(options: {
  id: string
  mode: 'view' | 'edit'
  draft: DiagramDraft | null
  tableById: Map<string, DiagramTable>
  tables: ParsedTable[]
  fkColumns: Map<string, Set<string>>
  viewFkColumns: Map<string, Set<string>>
  onStartRelationDrag: (tableId: string, columnName: string, event: ReactPointerEvent) => void
  onRequestRelation: (tableId: string, columnName: string) => void
}) {
  const { id, mode, draft, tableById, tables, fkColumns, viewFkColumns, onStartRelationDrag, onRequestRelation } = options
    const table = mode === 'edit' && draft
      ? tableById.get(id) ?? null
      : tables.find((entry) => entry.name === id) ?? null
    if (!table) return null
    const tableId = 'id' in table ? table.id : table.name
    const foreign = fkColumns.get(id) ?? viewFkColumns.get(id) ?? new Set<string>()
    return (
      <div className="flex h-full w-full flex-col overflow-hidden rounded-[var(--r-lg)] border border-[var(--border-default)] bg-[var(--bg-raised)] shadow-[var(--shadow-pop)]">
        <div
          className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-hover)] px-2.5"
          style={{ height: ERD_NODE_HEADER_HEIGHT }}
        >
          <Table2 size={12} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-11)] font-semibold text-[var(--text-primary)]">
            {table.name}
          </span>
        </div>
        <div className="min-h-0 flex-1">
          {table.columns.map((column) => {
            const isForeignKey = foreign.has(column.name)
            return (
              <div
                key={'id' in column ? column.id : column.name}
                data-erd-table={table.name}
                data-erd-column={column.name}
                data-fk={isForeignKey ? 'true' : undefined}
                className={cn(
                  'group flex items-center gap-1.5 px-2.5 font-mono text-[length:var(--text-11)]',
                  isForeignKey && 'bg-[var(--accent-soft)]',
                )}
                style={{ height: ERD_NODE_ROW_HEIGHT }}
              >
                <span className="flex w-3 shrink-0 justify-center text-[var(--accent)]">
                  {column.pk && (
                    <KeyRound
                      size={10}
                      role="img"
                      aria-label={t('development.database.erd.primary_key')}
                    />
                  )}
                </span>
                <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">{column.name}</span>
                <span className="max-w-[42%] shrink-0 truncate text-[length:var(--text-9-5)] text-[var(--text-tertiary)]">
                  {column.type}
                </span>
                {isForeignKey && (
                  <Link2
                    size={9}
                    role="img"
                    aria-label={t('development.database.erd.foreign_key')}
                    className="shrink-0 text-[var(--accent)]"
                  />
                )}
                {mode === 'edit' && (
                  <button
                    type="button"
                    aria-label={t('development.database.diagram.column_handle', { column: column.name })}
                    className="shrink-0 rounded p-0.5 text-[var(--text-tertiary)] opacity-0 hover:bg-[var(--bg-hover)] hover:text-[var(--accent)] focus-visible:opacity-100 focus-visible:ring-1 focus-visible:ring-[var(--accent)] group-hover:opacity-100"
                    onPointerDown={(event) => onStartRelationDrag(tableId, column.name, event)}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' && event.key !== ' ') return
                      event.preventDefault()
                      onRequestRelation(tableId, column.name)
                    }}
                  >
                    <Link2 size={9} aria-hidden="true" />
                  </button>
                )}
              </div>
            )
          })}
          {table.columns.length === 0 && (
            <div
              className="flex items-center px-2.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]"
              style={{ height: ERD_NODE_ROW_HEIGHT }}
            >
              {t('development.database.erd.no_columns')}
            </div>
          )}
        </div>
      </div>
    )

}
