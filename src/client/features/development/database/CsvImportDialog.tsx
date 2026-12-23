import { useEffect, useMemo, useRef, useState } from 'react'
import { Loader2, Upload } from 'lucide-react'
import { MAX_TRANSACTION_STATEMENTS, type ParsedTable } from '@shared/development/database/types'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Checkbox, Input, Segmented } from '../../../components/form'
import { Modal } from '../../../components/overlay'
import { SelectMenu } from '../../../components/select-menu'
import { useUi } from '../../../store/ui'
import { isAbortError, type StudioDriver, type StudioStatement } from './drivers'
import { databaseCapabilityReason } from './capability-text'
import {
  CsvParseError,
  MAX_CSV_ROWS,
  inferColumnType,
  type ParsedCsv,
} from './csv-parse'
import { readImportFile, type ImportEncoding } from './import-formats'
import { buildInsertStatements } from './transfer-ops'

const MAX_IMPORT_ROWS = MAX_CSV_ROWS

type CsvParseState =
  | { state: 'ready'; parsed: ParsedCsv }
  | { state: 'empty' }
  | { state: 'invalid' | 'too-large'; message: string }

interface CsvFileIssue {
  kind: 'invalid' | 'too-large'
  message: string
}

function fileIssue(error: unknown): CsvFileIssue {
  return {
    kind: error instanceof CsvParseError ? error.kind : 'invalid',
    message: error instanceof Error ? error.message : String(error),
  }
}

export interface CsvImportDialogProps {
  open: boolean
  table: ParsedTable
  driver: StudioDriver
  ensureWritable?: () => Promise<boolean>
  onClose: () => void
  onImported: () => void
  onSchemaChanged?: () => void
  onError: (message: string) => void
}

export function CsvImportDialog({ open, table, driver, ensureWritable, onClose, onImported, onSchemaChanged, onError }: CsvImportDialogProps) {
  const [selectedFile, setSelectedFile] = useState<File | null>(null)
  const [fileName, setFileName] = useState('')
  const [parsed, setParsed] = useState<ParsedCsv | null>(null)
  const [fileFailure, setFileFailure] = useState<CsvFileIssue | null>(null)
  const [loadingFile, setLoadingFile] = useState(false)
  const [hasHeader, setHasHeader] = useState(true)
  const [encoding, setEncoding] = useState<ImportEncoding>('auto')
  const [delimiterChoice, setDelimiterChoice] = useState<'auto' | ',' | ';' | '\\t'>('auto')
  const [nullText, setNullText] = useState('')
  const [mode, setMode] = useState<'existing' | 'new'>('existing')
  const [newName, setNewName] = useState('')
  const [mapping, setMapping] = useState<string[]>([])
  const [running, setRunning] = useState(false)
  const [cancelledMessage, setCancelledMessage] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const cancelRef = useRef<AbortController | null>(null)

  useEffect(() => {
    if (!selectedFile) return
    let active = true
    setLoadingFile(true)
    setFileFailure(null)
    setParsed(null)
    void readImportFile(selectedFile, {
      hasHeader,
      encoding,
      ...(delimiterChoice === 'auto' ? {} : { delimiter: delimiterChoice }),
    }).then((next) => {
      if (!active) return
      if (next.headers.length === 0 || next.rows.length === 0) setParsed(null)
      else setParsed(next)
    }).catch((error: unknown) => {
      if (active) setFileFailure(fileIssue(error))
    }).finally(() => {
      if (active) setLoadingFile(false)
    })
    return () => { active = false }
  }, [delimiterChoice, encoding, hasHeader, selectedFile])
  const parseState = parsed
    ? ({ state: 'ready', parsed } as CsvParseState)
    : selectedFile && !loadingFile && !fileFailure
      ? ({ state: 'empty' } as CsvParseState)
      : null

  const targetColumns = table.columns.map((column) => column.name)

  const reset = () => {
    setSelectedFile(null)
    setParsed(null)
    setFileName('')
    setFileFailure(null)
    setLoadingFile(false)
    setMapping([])
    setProgress(null)
    setCancelledMessage(null)
    setHasHeader(true)
    setEncoding('auto')
    setDelimiterChoice('auto')
    setNullText('')
    setMode('existing')
    setNewName('')
  }

  const chooseFile = (file: File | null) => {
    if (!file) return
    setFileName(file.name)
    setFileFailure(null)
    setParsed(null)
    setMapping([])
    setSelectedFile(file)
  }

  const effectiveMapping = useMemo(() => {
    if (!parsed) return []
    if (mode === 'new') return parsed.headers.map((header) => header)
    return parsed.headers.map((header, index) => {
      const chosen = mapping[index]
      if (chosen !== undefined) return chosen
      return targetColumns.includes(header) ? header : ''
    })
  }, [mapping, mode, parsed, targetColumns])

  const run = async () => {
    if (!parsed || running) return
    const targets = effectiveMapping.filter(Boolean)
    if (targets.length === 0) {
      onError(t('development.database.import.no_columns'))
      return
    }
    if (mode === 'new' && !newName.trim()) {
      onError(t('development.database.import.new_name_required'))
      return
    }
    if (ensureWritable && !(await ensureWritable())) return
    const controller = new AbortController()
    cancelRef.current = controller
    setCancelledMessage(null)
    setRunning(true)
    const targetTable = mode === 'new' ? newName.trim() : table.name
    try {
      const statements: StudioStatement[] = []
      if (mode === 'new') {
        const columns = parsed.headers.map((header, index) => {
          const values = parsed.rows.map((row) => row[index] ?? '')
          return `${quoteIdent(header)} ${inferColumnType(values)}`
        })
        statements.push({ sql: `CREATE TABLE ${quoteIdent(targetTable)} (${columns.join(', ')})` })
      }
      const indexes = effectiveMapping.map((target, index) => target ? index : -1).filter((index) => index >= 0)
      const rows = parsed.rows.map((row) => indexes.map((sourceIndex) => {
        const value = row[sourceIndex] ?? ''
        return nullText !== '' && value === nullText ? null : value
      }))
      statements.push(...buildInsertStatements(targetTable, targets, rows))
      if (statements.length > MAX_TRANSACTION_STATEMENTS) {
        throw new Error(t('development.database.transfer.too_many_statements', { max: MAX_TRANSACTION_STATEMENTS }))
      }
      setProgress({ done: 0, total: rows.length })
      await driver.transaction(statements, { confirmProduction: true, signal: controller.signal })
      controller.signal.throwIfAborted()
      setProgress({ done: rows.length, total: rows.length })
      useUi.getState().toast({
        title: t('development.database.import.done', { count: rows.length }),
        tone: 'success',
      })
      if (mode === 'new') onSchemaChanged?.()
      onImported()
      reset()
      onClose()
    } catch (error) {
      if (isAbortError(error) || controller.signal.aborted) {
        const cancelled = t('tasks.edit_cancelled')
        const reason = driver.canCancelQuery === false
          ? isAbortError(error) && error.message.includes('main-thread')
            ? t('development.database.capability.cancel_sqlite')
            : databaseCapabilityReason(driver.type, 'canCancelQuery')
          : undefined
        setCancelledMessage(reason ? `${cancelled} — ${reason}` : cancelled)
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
      onClose={() => { if (!running && !loadingFile) onClose() }}
      dismissible={!running && !loadingFile}
      title={t('development.database.import.title', { table: table.name })}
      description={t('development.database.import.hint', { max: MAX_IMPORT_ROWS })}
      width={620}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={running || loadingFile}>{t('development.database.common.cancel')}</Button>
          <Button size="sm" onClick={() => void run()} disabled={!parsed || running || parsed.rows.length === 0}>
            {running && <Loader2 size={13} className="animate-spin" />}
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
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] text-[var(--text-secondary)]">{fileName || t('development.database.import.no_file')}</span>
          <input ref={fileInput} type="file" accept=".csv,.tsv,.txt,.json,.xlsx" className="hidden" disabled={running || loadingFile} onChange={(event) => chooseFile(event.target.files?.[0] ?? null)} />
        </div>

        {loadingFile && (
          <p role="status" className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('common.loading')}</p>
        )}

        {!loadingFile && fileFailure && (
          <p role="alert" data-csv-state={fileFailure.kind} className={`rounded-[var(--r-md)] border p-2 text-[length:var(--text-11)] leading-relaxed ${fileFailure.kind === 'too-large' ? 'border-[var(--warning)]/30 bg-[var(--warning-soft)] text-[var(--warning)]' : 'border-[var(--danger)]/30 bg-[var(--danger-soft)] text-[var(--danger)]'}`}>
            {fileFailure.message}
          </p>
        )}

        {!loadingFile && !fileFailure && parseState?.state === 'empty' && (
          <p role="status" data-csv-state="empty" className="rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2 text-[length:var(--text-11)] text-[var(--text-secondary)]">
            {t('development.database.grid.no_data')}
          </p>
        )}

        {!loadingFile && !fileFailure && parseState && parseState.state !== 'ready' && parseState.state !== 'empty' && (
          <p role="alert" data-csv-state={parseState.state} className="rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--danger)]">
            {'message' in parseState ? parseState.message : ''}
          </p>
        )}

        <div className="flex flex-wrap items-center gap-3">
          <Checkbox checked={hasHeader} onChange={setHasHeader} ariaLabel={t('development.database.import.has_header')} />
          <span className="text-[length:var(--text-11)] text-[var(--text-secondary)]">{t('development.database.import.has_header')}</span>
          <SelectMenu
            label={t('development.database.import.encoding')}
            value={encoding}
            options={[
              { value: 'auto', label: t('development.database.import.encoding_auto') },
              { value: 'utf-8', label: 'UTF-8' },
              { value: 'utf-16le', label: 'UTF-16 LE' },
              { value: 'gbk', label: 'GBK' },
            ]}
            onChange={(value) => setEncoding(value as ImportEncoding)}
            width={130}
            size="sm"
          />
          <SelectMenu
            label={t('development.database.import.delimiter_choice')}
            value={delimiterChoice}
            options={[
              { value: 'auto', label: t('development.database.import.delimiter_auto') },
              { value: ',', label: ',' },
              { value: ';', label: ';' },
              { value: '\t', label: 'TAB' },
            ]}
            onChange={(value) => setDelimiterChoice(value as ',' | ';' | '\t' | 'auto')}
            width={100}
            size="sm"
          />
          <span className="text-[length:var(--text-11)] text-[var(--text-secondary)]">{t('development.database.import.null_text')}</span>
          <Input value={nullText} onChange={(event) => setNullText(event.target.value)} className="h-7 w-24 text-[length:var(--text-11)]" />
          <Segmented
            value={mode}
            onChange={setMode}
            label={t('development.database.import.mode')}
            options={[
              { value: 'existing', label: t('development.database.import.mode_existing') },
              { value: 'new', label: t('development.database.import.mode_new') },
            ]}
          />
        </div>

        {mode === 'new' && (
          <label className="flex items-center gap-2">
            <span className="text-[length:var(--text-11)] text-[var(--text-secondary)]">{t('development.database.import.new_name')}</span>
            <Input value={newName} onChange={(event) => setNewName(event.target.value)} placeholder="imported_table" className="h-8 max-w-64" />
          </label>
        )}

        {parsed && (
          <div className="rounded-[var(--r-md)] border border-[var(--border-subtle)]">
            <div className="flex items-center justify-between border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              <span>{t('development.database.import.preview', { rows: parsed.rows.length, columns: parsed.headers.length })}</span>
              <span>{t('development.database.import.delimiter', { delimiter: parsed.delimiter === '\t' ? 'TAB' : parsed.delimiter })}</span>
            </div>
            <div className="max-h-64 overflow-auto">
              <table className="w-full border-collapse text-[length:var(--text-11)]">
                <thead className="sticky top-0 bg-[var(--bg-sunken)] text-left text-[var(--text-tertiary)]">
                  <tr>
                    {parsed.headers.map((header, index) => (
                      <th key={`${header}-${index}`} className="min-w-32 px-2 py-1 font-medium">
                        <span className="mb-1 block truncate font-mono text-[var(--text-primary)]">{header}</span>
                        {mode === 'existing' ? (
                          <SelectMenu
                            label={`${header} →`}
                            value={effectiveMapping[index] ?? ''}
                            options={[{ value: '', label: t('development.database.import.skip') }, ...targetColumns.map((column) => ({ value: column, label: column }))]}
                            onChange={(value) => setMapping((current) => {
                              const next = [...current]
                              next[index] = value
                              return next
                            })}
                            width={180}
                            size="sm"
                          />
                        ) : (
                          <span className="block text-[length:var(--text-11)] text-[var(--text-quaternary)]">{inferColumnType(parsed.rows.map((row) => row[index] ?? ''))}</span>
                        )}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {parsed.rows.slice(0, 6).map((row, rowIndex) => (
                    <tr key={rowIndex} className="border-t border-[var(--border-subtle)]">
                      {parsed.headers.map((_, columnIndex) => (
                        <td key={columnIndex} className="max-w-40 truncate px-2 py-1 font-mono text-[var(--text-secondary)]" title={row[columnIndex] ?? ''}>{row[columnIndex] ?? ''}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {progress && (
          <div className="flex items-center gap-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]" role="status">
            <Loader2 size={12} className="animate-spin" />
            {t('development.database.import.progress', { done: progress.done, total: progress.total })}
            <Button variant="ghost" size="sm" onClick={() => cancelRef.current?.abort()}>{t('development.database.query.file_stop')}</Button>
          </div>
        )}
        {cancelledMessage && <p role="status" className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{cancelledMessage}</p>}
      </div>
    </Modal>
  )
}
