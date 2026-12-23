import { useEffect, useMemo, useRef, useState } from 'react'
import { Download, Loader2, Upload } from 'lucide-react'
import { MAX_TRANSACTION_STATEMENTS, type SchemaModel } from '@shared/development/database/types'
import { isSchemaChangeSql, isWriteSql } from '@shared/development/database/sql-utils'
import { utf8ByteLength } from '@shared/text-utils'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Checkbox, Segmented } from '../../../components/form'
import { SelectMenu } from '../../../components/select-menu'
import { Modal } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { getDatabaseCapabilities, isAbortError, type StudioDriver, type StudioStatement } from './drivers'
import { databaseCapabilityReason, databaseCapabilitySummary } from './capability-text'
import { createExportSink, type ExportSink } from './export-stream'
import {
  buildJsonImportStatements,
  DataTransferCancelledError,
  DEFAULT_DUMP_BUDGET,
  DEFAULT_IMPORT_BUDGET,
  executeDataStatements,
  parseJsonImport,
  parseSqlRestore,
  prepareSqlRestoreStatements,
  type DataExecutionMode,
  type DataExecutionOutcome,
  type JsonImportFormat,
  type ParsedJsonImport,
  type SqlRestorePlan,
  writeDatabaseDump,
} from './transfer-ops'

export interface DatabaseDumpDialogProps {
  open: boolean
  driver: StudioDriver
  schema: SchemaModel
  connectionName: string
  mode?: 'export' | 'restore'
  ensureWritable?: () => Promise<boolean>
  onSchemaChanged?: () => void
  onClose: () => void
  onError: (message: string) => void
}

export function DatabaseDumpDialog(props: DatabaseDumpDialogProps) {
  if (props.mode === 'restore') return <DatabaseRestoreDialog key={props.open ? 'open' : 'closed'} {...props} />
  return <DatabaseDumpExportDialog {...props} />
}

type RestoreSource =
  | { kind: 'sql'; name: string; plan: SqlRestorePlan }
  | { kind: 'json'; name: string; parsed: ParsedJsonImport }

const DANGEROUS_PREVIEW_LIMIT = 20
const JSON_PREVIEW_ROWS = 5
const SQL_PREVIEW_CHARS = 2_000

function restoreFormat(name: string): 'sql' | JsonImportFormat {
  const lower = name.toLowerCase()
  if (lower.endsWith('.json')) return 'json'
  if (lower.endsWith('.ndjson') || lower.endsWith('.jsonl')) return 'ndjson'
  if (lower.endsWith('.sql') || lower.endsWith('.txt')) return 'sql'
  throw new Error(t('development.database.import.choose_restore_file'))
}

function DatabaseRestoreDialog({ open, driver, schema, ensureWritable, onSchemaChanged, onClose, onError }: DatabaseDumpDialogProps) {
  const [source, setSource] = useState<RestoreSource | null>(null)
  const [loadingFile, setLoadingFile] = useState(false)
  const [fileError, setFileError] = useState<string | null>(null)
  const [executionMode, setExecutionMode] = useState<DataExecutionMode>('transaction')
  const [targetTable, setTargetTable] = useState('')
  const [mapping, setMapping] = useState<string[]>([])
  const [running, setRunning] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const [outcome, setOutcome] = useState<DataExecutionOutcome | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const cancelRef = useRef(false)
  const abortRef = useRef<AbortController | null>(null)
  const fileSeq = useRef(0)
  const capabilities = getDatabaseCapabilities(driver.type)

  useEffect(() => () => {
    fileSeq.current++
    cancelRef.current = true
    abortRef.current?.abort()
  }, [])

  const table = schema.tables.find((entry) => entry.name === targetTable) ?? null
  const targetColumns = useMemo(() => table?.columns.filter((column) => !column.generated) ?? [], [table])
  const effectiveMapping = useMemo(() => source?.kind === 'json'
    ? source.parsed.columns.map((column, index) => mapping[index] ?? (targetColumns.some((target) => target.name === column) ? column : ''))
    : [], [mapping, source, targetColumns])

  const prepared = useMemo<{ statements: StudioStatement[]; sourceIndexes: number[]; error: string | null }>(() => {
    if (!source) return { statements: [], sourceIndexes: [], error: null }
    try {
      if (source.kind === 'sql') return { ...prepareSqlRestoreStatements(source.plan), error: null }
      if (!table) return { statements: [], sourceIndexes: [], error: null }
      return { statements: buildJsonImportStatements(table, source.parsed, effectiveMapping), sourceIndexes: [], error: null }
    } catch (error) {
      return { statements: [], sourceIndexes: [], error: error instanceof Error ? error.message : String(error) }
    }
  }, [effectiveMapping, source, table])

  const limitReason = useMemo(() => {
    if (executionMode === 'transaction' && prepared.statements.length > MAX_TRANSACTION_STATEMENTS) {
      return t('development.database.transfer.too_many_statements', { max: MAX_TRANSACTION_STATEMENTS })
    }
    const oversized = prepared.statements.find((statement) => utf8ByteLength(statement.sql) > capabilities.maxSqlBytes)
    if (oversized) {
      return t('development.database.import.sql_too_large', { sqlKb: (capabilities.maxSqlBytes / 1024).toLocaleString() })
    }
    return null
  }, [capabilities.maxSqlBytes, executionMode, prepared.statements])

  const chooseFile = async (file: File | undefined) => {
    if (!file || running || loadingFile) return
    const seq = ++fileSeq.current
    setSource(null)
    setOutcome(null)
    setProgress(null)
    setFileError(null)
    setTargetTable('')
    setMapping([])
    setLoadingFile(true)
    try {
      if (file.size > DEFAULT_IMPORT_BUDGET.maxBytes) {
        throw new Error(`Import byte budget exceeded (${file.size}/${DEFAULT_IMPORT_BUDGET.maxBytes}).`)
      }
      const format = restoreFormat(file.name)
      const text = (await file.text()).replace(/^\uFEFF/, '')
      if (seq !== fileSeq.current) return
      setSource(format === 'sql'
        ? { kind: 'sql', name: file.name, plan: parseSqlRestore(text) }
        : { kind: 'json', name: file.name, parsed: parseJsonImport(text, format) })
    } catch (error) {
      if (seq === fileSeq.current) setFileError(error instanceof Error ? error.message : String(error))
    } finally {
      if (seq === fileSeq.current) setLoadingFile(false)
    }
  }

  const stop = () => {
    cancelRef.current = true
    abortRef.current?.abort()
  }

  const run = async () => {
    if (!source || running || prepared.statements.length === 0 || prepared.error || limitReason) return
    if (ensureWritable && prepared.statements.some((statement) => isWriteSql(statement.sql)) && !(await ensureWritable())) return
    cancelRef.current = false
    const controller = new AbortController()
    abortRef.current = controller
    setRunning(true)
    setOutcome(null)
    setProgress({ done: 0, total: prepared.statements.length })
    try {
      const next = await executeDataStatements(driver, prepared.statements, {
        mode: executionMode,
        signal: controller.signal,
        foreignKeysOff: source.kind === 'sql',
        sourceIndexes: prepared.sourceIndexes,
        shouldCancel: () => cancelRef.current,
        onProgress: (done, total) => setProgress({ done, total }),
      })
      setOutcome(next)
      if (next.completed > 0 && prepared.statements.some((statement) => isSchemaChangeSql(statement.sql))) onSchemaChanged?.()
      if (next.cancelled) return
      if (next.failures.length > 0) {
        useUi.getState().toast({
          title: t('development.database.query.file_done', { count: next.completed }),
          description: t('development.database.query.file_failed', { count: next.failures.length }),
          tone: 'warning',
        })
      } else {
        useUi.getState().toast({
          title: source.kind === 'json'
            ? t('development.database.import.done', { count: source.parsed.rows.length })
            : t('development.database.query.file_done', { count: next.completed }),
          tone: 'success',
        })
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error))
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      setRunning(false)
      setProgress(null)
    }
  }

  const dangerous = source?.kind === 'sql'
    ? source.plan.dangerousIndexes.slice(0, DANGEROUS_PREVIEW_LIMIT).map((sourceIndex) => ({
      index: sourceIndex,
      sql: source.plan.statements[source.plan.sourceIndexes.indexOf(sourceIndex)]?.sql ?? '',
    }))
    : []
  const canRun = Boolean(source && !loadingFile && !fileError && !prepared.error && !limitReason && prepared.statements.length > 0)

  return (
    <Modal
      open={open}
      onClose={() => { if (!running && !loadingFile) onClose() }}
      dismissible={!running && !loadingFile}
      title={t('development.database.transfer.title')}
      width={680}
      footer={
        <>
          <Button
            variant="ghost"
            size="sm"
            onClick={() => { if (running) stop(); else onClose() }}
            disabled={loadingFile}
          >
            {running ? (source?.kind === 'sql' ? t('development.database.query.file_stop') : t('development.database.transfer.stop')) : t('development.database.common.cancel')}
          </Button>
          <Button
            size="sm"
            variant={dangerous.length > 0 ? 'danger' : 'primary'}
            onClick={() => void run()}
            disabled={!canRun || running}
          >
            {running ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
            {t('development.database.import.run')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex items-center gap-2">
          <Button variant="secondary" size="sm" onClick={() => fileInput.current?.click()} disabled={running || loadingFile}>
            <Upload size={13} />
            {t('development.database.import.choose_file')}
          </Button>
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] text-[var(--text-secondary)]">
            {source?.name ?? t('development.database.import.no_file')}
          </span>
          <input
            ref={fileInput}
            type="file"
            accept=".sql,.txt,.json,.ndjson,.jsonl"
            className="hidden"
            disabled={running || loadingFile}
            onChange={(event) => {
              const file = event.target.files?.[0]
              event.target.value = ''
              void chooseFile(file)
            }}
          />
        </div>

        {source?.kind === 'json' && <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.import.too_many', { max: DEFAULT_IMPORT_BUDGET.maxRows })}</p>}
        {loadingFile && <p role="status" className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('common.loading')}</p>}
        {fileError && <p role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] text-[var(--danger)]">{fileError}</p>}

        {source && (
          <>
            <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">{databaseCapabilitySummary(driver.type)}</p>
            {databaseCapabilityReason(driver.type, 'canCancelQuery') && (
              <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--warning)]">{databaseCapabilityReason(driver.type, 'canCancelQuery')}</p>
            )}
            {source.kind === 'sql' && databaseCapabilityReason(driver.type, 'supportsForeignKeyToggle') && (
              <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--warning)]">{databaseCapabilityReason(driver.type, 'supportsForeignKeyToggle')}</p>
            )}
            <div>
              <div className="mb-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.dump.execution_mode')}</div>
              <Segmented
                value={executionMode}
                onChange={setExecutionMode}
                disabled={running}
                label={t('development.database.dump.execution_mode')}
                options={[
                  { value: 'transaction', label: t('development.database.dump.mode_transaction') },
                  { value: 'batch', label: t('development.database.dump.mode_batch') },
                ]}
              />
              <p className="mt-1 text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">
                {executionMode === 'transaction'
                  ? t('development.database.diagram.save_hint')
                  : t('development.database.compare.apply_description')}
              </p>
              {executionMode === 'batch' && driver.type !== 'sqlite' && prepared.statements.length > 20 && (
                <p className="mt-1 text-[length:var(--text-11)] leading-relaxed text-[var(--warning)]">
                  {t('development.database.dump.batch_warning', { count: prepared.statements.length })}
                </p>
              )}
            </div>

            {source.kind === 'sql' ? (
              <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5 text-[length:var(--text-11)] text-[var(--text-secondary)]">
                {t('development.database.query.file_progress', { name: source.name, done: source.plan.statements.length, total: source.plan.statements.length })}
              </div>
            ) : (
              <>
                <div>
                  <span className="mb-1 block text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.query.peek_table')}</span>
                  <SelectMenu
                    label={t('development.database.query.peek_table')}
                    value={targetTable}
                    options={[
                      { value: '', label: t('development.database.query.peek_table') },
                      ...schema.tables.map((entry) => ({ value: entry.name, label: entry.name })),
                    ]}
                    onChange={setTargetTable}
                    disabled={running}
                    width={260}
                  />
                </div>
                {table && (
                  <div className="overflow-x-auto rounded-[var(--r-md)] border border-[var(--border-subtle)]">
                    <div className="border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                      {t('development.database.import.preview', { rows: source.parsed.rows.length, columns: source.parsed.columns.length })}
                    </div>
                    <table className="w-full border-collapse text-[length:var(--text-11)]">
                      <thead className="bg-[var(--bg-sunken)] text-left">
                        <tr>
                          {source.parsed.columns.map((column, index) => (
                            <th key={column} className="min-w-40 px-2 py-1 font-medium">
                              <span className="block truncate font-mono text-[var(--text-primary)]">{column}</span>
                              <SelectMenu
                                label={`${column} →`}
                                value={effectiveMapping[index] ?? ''}
                                options={[
                                  { value: '', label: t('development.database.import.skip') },
                                  ...targetColumns.map((target) => ({ value: target.name, label: `${target.name} · ${target.type || 'BLOB'}` })),
                                ]}
                                onChange={(value) => setMapping((current) => {
                                  const next = [...current]
                                  next[index] = value
                                  return next
                                })}
                                disabled={running}
                                width={220}
                                size="sm"
                              />
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {source.parsed.rows.slice(0, JSON_PREVIEW_ROWS).map((row, rowIndex) => (
                          <tr key={rowIndex} className="border-t border-[var(--border-subtle)]">
                            {row.map((value, columnIndex) => (
                              <td key={columnIndex} className="max-w-48 truncate px-2 py-1 font-mono text-[var(--text-secondary)]" title={JSON.stringify(value) ?? ''}>
                                {value === null ? 'NULL' : typeof value === 'object' ? JSON.stringify(value) : String(value)}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </>
            )}

            {source.kind === 'sql' && dangerous.length > 0 && (
              <section className="rounded-[var(--r-md)] border border-[var(--warning)]/30 bg-[var(--warning-soft)] p-2">
                <h3 className="text-[length:var(--text-12)] font-semibold text-[var(--warning)]">{t('development.database.query.destructive_title')}</h3>
                <p className="mt-1 text-[length:var(--text-11)] leading-relaxed text-[var(--warning)]">
                  {t('development.database.query.file_destructive', { count: source.plan.statements.length })}
                </p>
                <div className="mt-2 space-y-1">
                  {dangerous.map(({ index, sql }) => (
                    <pre key={index} title={sql} className="max-h-24 overflow-auto whitespace-pre-wrap break-all rounded-[var(--r-sm)] bg-[var(--bg-sunken)] p-1.5 font-mono text-[length:var(--text-11)] text-[var(--text-primary)]">
                      #{index + 1} · {sql.slice(0, SQL_PREVIEW_CHARS)}{sql.length > SQL_PREVIEW_CHARS ? '…' : ''}
                    </pre>
                  ))}
                  {source.plan.dangerousIndexes.length > DANGEROUS_PREVIEW_LIMIT && (
                    <p className="text-[length:var(--text-11)] text-[var(--warning)]">+{source.plan.dangerousIndexes.length - DANGEROUS_PREVIEW_LIMIT}</p>
                  )}
                </div>
              </section>
            )}

            {(prepared.error || limitReason) && (
              <p role="alert" className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] text-[var(--danger)]">
                {prepared.error ?? limitReason}
              </p>
            )}
          </>
        )}

        {progress && (
          <div className="flex items-center gap-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]" role="status">
            <Loader2 size={12} className="animate-spin" />
            <span className="flex-1">{t('development.database.query.executing', { current: progress.done, total: progress.total })}</span>
            <Button variant="ghost" size="sm" onClick={stop}>{source?.kind === 'sql' ? t('development.database.query.file_stop') : t('development.database.transfer.stop')}</Button>
          </div>
        )}

        {outcome && (
          <section className="space-y-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] p-2" aria-live="polite">
            <div className="text-[length:var(--text-12)] font-semibold text-[var(--text-primary)]">
              {outcome.cancelled
                ? t('tasks.edit_cancelled')
                : outcome.failures.length > 0
                  ? t('development.database.query.file_failed', { count: outcome.failures.length })
                  : t('development.database.query.file_done', { count: outcome.completed })}
            </div>
            {outcome.failures.map((failure, index) => (
              <p key={index} className="break-all text-[length:var(--text-11)] text-[var(--danger)]">
                {failure.index === null ? t('development.database.transfer.status_failed') : `#${failure.index}`} · {failure.message}
              </p>
            ))}
            {outcome.results.length > 0 && (
              <ul className="space-y-1">
                {outcome.results.map((result, index) => (
                  <li key={index} className="text-[length:var(--text-11)] text-[var(--text-secondary)]">
                    {t('development.database.query.result', { n: index + 1 })} · {t('development.database.import.preview', { rows: result.rows.length, columns: result.columns.length })}
                    {typeof result.rowsAffected === 'number' && <> · {t('development.database.query.affected', { count: result.rowsAffected })}</>}
                    {result.truncated && <> · {t('development.database.query.truncated', { rows: capabilities.maxResultRows, size: capabilities.maxResultBytes / (1024 * 1024) })}</>}
                  </li>
                ))}
              </ul>
            )}
          </section>
        )}
      </div>
    </Modal>
  )
}

function DatabaseDumpExportDialog({ open, driver, schema, connectionName, onClose, onError }: DatabaseDumpDialogProps) {
  const [includeStructure, setIncludeStructure] = useState(true)
  const [includeData, setIncludeData] = useState(true)
  const [includeObjects, setIncludeObjects] = useState(true)
  const [dropFirst, setDropFirst] = useState(false)
  const [running, setRunning] = useState(false)
  const [cancelled, setCancelled] = useState(false)
  const [progress, setProgress] = useState<{ done: number; total: number; table: string } | null>(null)
  const cancelRef = useRef<AbortController | null>(null)

  const run = async () => {
    if (running) return
    const controller = new AbortController()
    cancelRef.current = controller
    setCancelled(false)
    setRunning(true)
    let sink: ExportSink | null = null
    try {
      const base = (connectionName || 'database').replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|]+/g, '-')
      sink = await createExportSink(`${base}.dump.sql`, 'application/sql;charset=utf-8')
      if (!sink) return
      await writeDatabaseDump({
        query: (sql, params) => driver.query(sql, params, { signal: controller.signal }),
      }, schema, {
        includeStructure,
        includeData,
        includeObjects,
        dropFirst,
        shouldCancel: () => controller.signal.aborted,
        onProgress: (table, done, total) => setProgress({ done, total, table }),
      }, (chunk) => sink!.write(chunk))
      if (controller.signal.aborted) throw new DataTransferCancelledError()
      await sink.close()
      useUi.getState().toast({
        title: t('development.database.dump.done'),
        tone: 'success',
      })
      onClose()
    } catch (error) {
      if (sink) await sink.abort()
      if (error instanceof DataTransferCancelledError || isAbortError(error)) {
        setCancelled(true)
        return
      }
      onError(error instanceof Error ? error.message : String(error))
    } finally {
      if (cancelRef.current === controller) cancelRef.current = null
      setRunning(false)
      setProgress(null)
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => { if (!running) onClose() }}
      dismissible={!running}
      title={t('development.database.dump.title')}
      description={t('development.database.dump.hint', { tables: schema.tables.length })}
      width={480}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={running}>{t('development.database.common.cancel')}</Button>
          <Button size="sm" onClick={() => void run()} disabled={running || (!includeStructure && !includeData && !includeObjects)}>
            {running ? <Loader2 size={13} className="animate-spin" /> : <Download size={13} />}
            {t('development.database.dump.run')}
          </Button>
        </>
      }
    >
      <div className="space-y-2.5">
        {([
          [includeStructure, setIncludeStructure, 'structure'],
          [includeData, setIncludeData, 'data'],
          [includeObjects, setIncludeObjects, 'objects'],
          [dropFirst, setDropFirst, 'drop'],
        ] as const).map(([checked, setChecked, key]) => (
          <label key={key} className="flex items-center gap-2">
            <Checkbox checked={checked} onChange={setChecked} ariaLabel={t(`development.database.dump.${key}`)} />
            <span className="text-[length:var(--text-12)] text-[var(--text-primary)]">{t(`development.database.dump.${key}`)}</span>
          </label>
        ))}
        <p className="text-[length:var(--text-11)] leading-relaxed text-[var(--text-tertiary)]">{t('development.database.dump.warning', { rows: DEFAULT_DUMP_BUDGET.maxRowsPerTable })}</p>
        {progress && (
          <div className="flex items-center gap-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]" role="status">
            <Loader2 size={12} className="animate-spin" />
            {t('development.database.dump.progress', { done: progress.done, total: progress.total, table: progress.table })}
            <Button variant="ghost" size="sm" onClick={() => cancelRef.current?.abort()}>{t('development.database.transfer.stop')}</Button>
          </div>
        )}
        {cancelled && <p role="status" className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('tasks.edit_cancelled')}</p>}
      </div>
    </Modal>
  )
}
