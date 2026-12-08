import { useEffect, useRef, useState } from 'react'
import { Loader2, Square, Table2 } from 'lucide-react'
import type { ParsedTable } from '@shared/development/database/types'
import { t } from '../../../lib/i18n'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { Button } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import type { StudioDriver } from './drivers'
import { DATA_SEARCH_LIMIT_MAX, buildDataSearchSql, searchableColumns } from './data-search'

export interface DatabaseSearchPanelProps {
  open: boolean
  tables: ParsedTable[]
  driver: StudioDriver
  onClose: () => void
  onOpenTable: (table: string) => void
  onError: (message: string) => void
}

interface TableHit {
  table: string
  rows: unknown[][]
  columns: string[]
}

type SearchOutcome =
  | { status: 'complete' }
  | { status: 'cancelled'; done: number; total: number }

const SEARCH_CONCURRENCY = 3

export function DatabaseSearchPanel({ open, tables, driver, onClose, onOpenTable, onError }: DatabaseSearchPanelProps) {
  const [keyword, setKeyword] = useState('')
  const [limit, setLimit] = useState('20')
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number; table: string } | null>(null)
  const [hits, setHits] = useState<TableHit[]>([])
  const [failures, setFailures] = useState<Array<{ table: string; message: string }>>([])
  const [outcome, setOutcome] = useState<SearchOutcome | null>(null)
  const cancelled = useRef(false)
  const requestSeq = useRef(0)
  const completedTables = useRef(0)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (open) return
    requestSeq.current += 1
    cancelled.current = true
    abortRef.current?.abort()
    setRunning(false)
    setProgress(null)
  }, [open])

  useEffect(() => () => {
    requestSeq.current += 1
    cancelled.current = true
    abortRef.current?.abort()
  }, [])

  const reset = () => {
    setHits([])
    setFailures([])
    setProgress(null)
    setOutcome(null)
  }

  const close = () => {
    if (running) stop()
    onClose()
  }

  const run = async () => {
    const text = keyword.trim()
    if (!text || running) return
    const request = ++requestSeq.current
    reset()
    completedTables.current = 0
    cancelled.current = false
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    setRunning(true)
    const perTable = Math.max(1, Math.min(DATA_SEARCH_LIMIT_MAX, Math.trunc(Number(limit)) || 20))
    const found: TableHit[] = []
    const errors: Array<{ table: string; message: string }> = []
    const current = () => request === requestSeq.current && !cancelled.current && !controller.signal.aborted
    let cursor = 0
    try {
      // The panels used to await one table after another, so a remote database with 100 tables paid
      // 100 sequential HTTP round trips. Three workers keep D1/libSQL busy without flooding it.
      const workers = Array.from({ length: Math.min(SEARCH_CONCURRENCY, tables.length) }, async () => {
        while (current()) {
          const index = cursor++
          const table = tables[index]
          if (!table) return
          setProgress({ done: completedTables.current, total: tables.length, table: table.name })
          const columns = searchableColumns(table.columns)
          const built = buildDataSearchSql(table.name, columns, text, perTable)
          if (!built) {
            completedTables.current += 1
            continue
          }
          try {
            const result = await driver.query(built.sql, built.params, { signal: controller.signal })
            if (!current()) return
            if (result.rows.length > 0) {
              found.push({ table: table.name, rows: result.rows, columns: result.columns })
              setHits([...found])
            }
          } catch (error) {
            if (!current()) return
            errors.push({ table: table.name, message: error instanceof Error ? error.message : String(error) })
          }
          completedTables.current += 1
        }
      })
      await Promise.all(workers)
      if (!current()) return
      setHits(found)
      setFailures(errors)
      setOutcome({ status: 'complete' })
      if (errors.length > 0) {
        onError(t('development.database.search.table_failed', { table: errors[0]!.table, message: errors[0]!.message }))
      }
    } finally {
      if (request === requestSeq.current) {
        setRunning(false)
        setProgress(null)
      }
      if (abortRef.current === controller) abortRef.current = null
    }
  }

  const stop = () => {
    cancelled.current = true
    requestSeq.current += 1
    abortRef.current?.abort()
    setOutcome({ status: 'cancelled', done: completedTables.current, total: tables.length })
    setRunning(false)
    setProgress(null)
  }

  return (
    <Modal
      open={open}
      onClose={close}
      title={t('development.database.search.title')}
      description={t('development.database.search.hint', { tables: tables.length })}
      width={720}
      footer={<Button variant="ghost" size="sm" onClick={close}>{t('development.database.common.cancel')}</Button>}
    >
      <div className="space-y-3">
        <div className="flex items-end gap-2">
          <label className="min-w-0 flex-1">
            <span className="mb-1 block text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.search.keyword')}</span>
            <Input
              value={keyword}
              disabled={running}
              onChange={(event) => setKeyword(event.target.value)}
              onKeyDown={(event) => { if (isImeComposing(event)) return; if (isEnterKey(event)) void run() }}
              placeholder={t('development.database.search.placeholder')}
              className="h-8"
            />
          </label>
          <label className="w-28 shrink-0">
            <span className="mb-1 block text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.search.limit')}</span>
            <Input value={limit} disabled={running} onChange={(event) => setLimit(event.target.value)} className="h-8" inputMode="numeric" />
          </label>
          {running ? (
            <Button variant="secondary" size="sm" onClick={stop}>
              <Square size={12} />
              {t('development.database.search.stop')}
            </Button>
          ) : (
            <Button size="sm" onClick={() => void run()} disabled={!keyword.trim()}>
              {t('development.database.search.run')}
            </Button>
          )}
        </div>

        {running && progress && (
          <div className="flex items-center gap-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]" role="status">
            <Loader2 size={12} className="animate-spin" />
            {t('development.database.search.progress', { done: progress.done, total: progress.total, table: progress.table })}
          </div>
        )}
        {outcome?.status === 'cancelled' && !running && (
          <p role="status" data-testid="database-search-cancelled" className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {t('tasks.edit_cancelled')} · {t('settings.partially_completed_value0_value1', { value0: outcome.done, value1: outcome.total })}
          </p>
        )}

        <div className="max-h-80 space-y-2 overflow-y-auto">
          {failures.length > 0 && (
            <div role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--danger)]">
              {failures.slice(0, 3).map((failure) => (
                <p key={failure.table}>{t('development.database.search.table_failed', { table: failure.table, message: failure.message })}</p>
              ))}
            </div>
          )}
          {hits.length === 0 && outcome?.status === 'complete' && !running && (
            <p className="py-6 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.database.search.no_results')}</p>
          )}
          {hits.map((hit) => (
            <div key={hit.table} className="rounded-[var(--r-md)] border border-[var(--border-subtle)]">
              <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1">
                <Table2 size={12} className="text-[var(--text-tertiary)]" />
                <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-11)] text-[var(--text-primary)]">{hit.table}</span>
                <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.search.row_count', { count: hit.rows.length })}</span>
                <Button variant="ghost" size="sm" onClick={() => { onOpenTable(hit.table); close() }}>{t('development.database.search.open_table')}</Button>
              </div>
              <ul className="divide-y divide-[var(--border-subtle)]">
                {hit.rows.slice(0, 5).map((row, index) => (
                  <li key={index} className="truncate px-2 py-1 font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]" title={row.map((value) => String(value ?? '')).join(' | ')}>
                    {row.map((value) => String(value ?? 'NULL')).join(' | ')}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </Modal>
  )
}
