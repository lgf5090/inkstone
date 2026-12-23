/** Foreign key reference rows and filter condition dialogs for database tables. */
import { useEffect, useState, type ReactNode } from 'react'
import { Loader2, X } from 'lucide-react'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { t, type MessageKey } from '../../../lib/i18n'
import { Button, IconButton } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { SelectMenu } from '../../../components/select-menu'
import { ResultGrid } from './ResultGrid'
import type { StudioDriver } from './drivers'
import { loadForeignKeyReferenceRows, type ForeignKeyReferenceRows } from './row-ops'
import type { FilterCondition, FilterOperator } from './types'
export const OPERATORS: Array<{ value: FilterOperator; labelKey: MessageKey }> = [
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
export function operatorLabelKey(op: FilterOperator): MessageKey {
  return OPERATORS.find((entry) => entry.value === op)?.labelKey ?? 'development.database.table.op_equals'
}
export interface ReferenceRequest {
  column: string
  row: number | null
}

export function ReferenceRowsDialog({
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

export function TooltipIcon({ label, onClick, disabled, children }: { label: string; onClick: () => void; disabled?: boolean; children: ReactNode }) {
  return (
    <IconButton label={label} size="sm" onClick={onClick} disabled={disabled}>
      {children}
    </IconButton>
  )
}

export function FilterDialog({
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
            <SelectMenu label={t('development.database.table.condition')} value={op} options={OPERATORS.map((entry) => ({ value: entry.value, label: t(entry.labelKey) }))} onChange={setOp} />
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
                {filter.column} {t(operatorLabelKey(filter.op))} {filter.value}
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
