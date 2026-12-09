import { useEffect, useMemo, useRef, useState } from 'react'
import { ArrowRightLeft, FileUp, Loader2 } from 'lucide-react'
import type { DatabaseConnectionView, SchemaModel } from '@shared/development/database/types'
import { t } from '../../../lib/i18n'
import { Button } from '../../../components/primitives'
import { Checkbox, Segmented } from '../../../components/form'
import { Modal, confirm } from '../../../components/overlay'
import { SelectMenu } from '../../../components/select-menu'
import { useUi } from '../../../store/ui'
import { createDriver, isAbortError, isLocalSqliteFileName, MAX_LOCAL_SQLITE_FILE_BYTES, validateLocalSqliteHeader, type StudioDriver } from './drivers'
import { loadSchema } from './schema-utils'
import { isConnectionLocked } from './connection-policy'
import { buildTransferPlan, DataTransferCancelledError, DEFAULT_TRANSFER_BUDGET } from './transfer-ops'

const TARGET_TRANSACTION_CANCEL_MESSAGE = 'Cancellation was requested while the target transaction was running; it may have completed.'

type Mode = 'both' | 'structure' | 'data'
type SourceMode = 'current' | 'file'
type Status = { state: 'pending' | 'running' | 'done' | 'failed' | 'cancelled'; rows?: number; message?: string }

interface FileSource {
  driver: StudioDriver
  schema: SchemaModel
  name: string
}

export interface DataTransferDialogProps {
  open: boolean
  sourceDriver: StudioDriver
  sourceLabel: string
  sourceConnectionId?: string
  schema: SchemaModel
  connections: DatabaseConnectionView[]
  onClose: () => void
  onError: (message: string) => void
}

export function DataTransferDialog({ open, sourceDriver, sourceLabel, sourceConnectionId, schema, connections, onClose, onError }: DataTransferDialogProps) {
  const [targetId, setTargetId] = useState('')
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [mode, setMode] = useState<Mode>('both')
  const [sourceMode, setSourceMode] = useState<SourceMode>('current')
  const [fileSource, setFileSource] = useState<FileSource | null>(null)
  const [fileLoading, setFileLoading] = useState(false)
  const fileInput = useRef<HTMLInputElement>(null)
  const [running, setRunning] = useState(false)
  const [status, setStatus] = useState<Record<string, Status>>({})
  const [progress, setProgress] = useState<{ index: number; total: number; table: string } | null>(null)
  const cancelRef = useRef<AbortController | null>(null)

  const activeSchema = sourceMode === 'file' ? fileSource?.schema ?? null : schema
  const activeDriver = sourceMode === 'file' ? fileSource?.driver ?? null : sourceDriver
  const activeLabel = sourceMode === 'file' ? fileSource?.name ?? t('development.database.transfer.source_file') : sourceLabel
  const tableNames = useMemo(() => activeSchema?.tables.map((table) => table.name) ?? [], [activeSchema])
  const targets = connections.filter((connection) => sourceMode === 'file' || connection.id !== sourceConnectionId)

  useEffect(() => {
    if (!open) return
    setSelected(new Set(tableNames))
    setStatus({})
    setTargetId('')
  }, [open, tableNames])

  // The temporary local driver must be closed when the file is replaced, the dialog closes or the
  // component unmounts: an OPFS-backed handle would otherwise stay open for the whole session.
  useEffect(() => {
    const current = fileSource
    return () => { current?.driver.close() }
  }, [fileSource])

  useEffect(() => {
    if (open) return
    setSourceMode('current')
    setFileSource(null)
  }, [open])

  const chooseFile = async (file: File | null) => {
    if (!file) return
    if (!isLocalSqliteFileName(file.name)) {
      onError(t('development.database.conn.file_type_invalid'))
      return
    }
    if (file.size > MAX_LOCAL_SQLITE_FILE_BYTES) {
      onError(t('development.database.conn.file_too_large'))
      return
    }
    setFileLoading(true)
    try {
      await validateLocalSqliteHeader(file)
      const driver = createDriver({ kind: 'local', label: file.name, file })
      try {
        const loaded = await loadSchema(driver)
        setFileSource({ driver, schema: loaded, name: file.name })
        setSourceMode('file')
      } catch (cause) {
        driver.close()
        throw cause
      }
    } catch (error) {
      onError(error instanceof Error ? error.message : String(error))
    } finally {
      setFileLoading(false)
      if (fileInput.current) fileInput.current.value = ''
    }
  }
  const chosen = tableNames.filter((name) => selected.has(name))

  const toggleAll = () => {
    setSelected((current) => current.size === tableNames.length ? new Set() : new Set(tableNames))
  }

  const run = async () => {
    const target = targets.find((connection) => connection.id === targetId)
    if (!target || chosen.length === 0 || running) return
    if (!activeDriver || !activeSchema) {
      onError(t('development.database.transfer.file_required'))
      return
    }
    // A read-only connection that the user unlocked from the sidebar is writable; the server accepts
    // the same timed unlock, so rejecting it here would be stricter than the policy.
    if (isConnectionLocked(target)) {
      onError(t('development.database.transfer.readonly_target', { name: target.name }))
      return
    }
    if (target.production) {
      const ok = await confirm({
        title: t('development.database.guard.prod_title', { name: target.name }),
        description: t('development.database.guard.prod_description'),
        confirmLabel: t('development.database.guard.prod_confirm'),
        tone: 'danger',
      })
      if (!ok) return
    }
    const controller = new AbortController()
    cancelRef.current = controller
    setRunning(true)
    const nextStatus: Record<string, Status> = {}
    for (const name of chosen) nextStatus[name] = { state: 'pending' }
    setStatus(nextStatus)
    let targetDriver: StudioDriver
    let writing = false
    try {
      targetDriver = createDriver({ kind: 'remote', connectionId: target.id, type: target.type, label: target.name })
    } catch (error) {
      if (cancelRef.current === controller) cancelRef.current = null
      onError(error instanceof Error ? error.message : String(error))
      setRunning(false)
      return
    }
    try {
      const plan = await buildTransferPlan({
        query: (sql, params) => activeDriver.query(sql, params, { signal: controller.signal }),
      }, activeSchema, chosen, {
        includeStructure: mode !== 'data',
        includeData: mode !== 'structure',
        shouldCancel: () => controller.signal.aborted,
        onProgress: (table, index, total) => {
          setProgress({ index, total, table })
          setStatus((current) => ({ ...current, [table]: { state: 'running' } }))
        },
      })
      if (controller.signal.aborted) throw new DataTransferCancelledError()
      writing = true
      await targetDriver.transaction(plan.statements, { confirmProduction: true, signal: controller.signal })
      if (controller.signal.aborted) {
        for (const name of chosen) {
          setStatus((current) => ({
            ...current,
            [name]: { state: 'cancelled', message: TARGET_TRANSACTION_CANCEL_MESSAGE },
          }))
        }
        return
      }
      for (const name of plan.tableOrder) {
        setStatus((current) => ({ ...current, [name]: { state: 'done', rows: plan.rowsByTable.get(name) ?? 0 } }))
      }
      useUi.getState().toast({
        title: t('development.database.transfer.done', { done: chosen.length }),
        tone: 'success',
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      if (error instanceof DataTransferCancelledError || isAbortError(error)) {
        const cancelledMessage = writing
          ? TARGET_TRANSACTION_CANCEL_MESSAGE
          : new DataTransferCancelledError().message
        for (const name of chosen) {
          setStatus((current) => ({ ...current, [name]: { state: 'cancelled', message: cancelledMessage } }))
        }
        return
      }
      for (const name of chosen) {
        setStatus((current) => ({ ...current, [name]: { state: 'failed', message } }))
      }
      onError(message)
    } finally {
      if (cancelRef.current === controller) cancelRef.current = null
      targetDriver.close()
      setRunning(false)
      setProgress(null)
    }
  }

  return (
    <Modal
      open={open}
      onClose={() => { if (!running) onClose() }}
      dismissible={!running}
      title={t('development.database.transfer.title')}
      description={t('development.database.transfer.hint', { source: activeLabel })}
      width={620}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={running}>{t('development.database.common.cancel')}</Button>
          <Button size="sm" onClick={() => void run()} disabled={running || !targetId || chosen.length === 0 || !activeDriver}>
            {running ? <Loader2 size={13} className="animate-spin" /> : <ArrowRightLeft size={13} />}
            {t('development.database.transfer.run')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-0 flex-1">
            <div className="mb-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.transfer.source')}</div>
            <Segmented
              value={sourceMode}
              onChange={setSourceMode}
              label={t('development.database.transfer.source')}
              options={[
                { value: 'current', label: t('development.database.transfer.source_current') },
                { value: 'file', label: t('development.database.transfer.source_file') },
              ]}
            />
          </div>
          <input
            ref={fileInput}
            type="file"
            accept=".sqlite,.sqlite3,.db"
            className="sr-only"
            aria-label={t('development.database.transfer.choose_file')}
            onChange={(event) => void chooseFile(event.target.files?.[0] ?? null)}
          />
          <Button variant="secondary" size="sm" onClick={() => fileInput.current?.click()} disabled={fileLoading || running}>
            {fileLoading ? <Loader2 size={13} className="animate-spin" /> : <FileUp size={13} />}
            {t('development.database.transfer.choose_file')}
          </Button>
        </div>
        {sourceMode === 'file' && (
          <p role={fileSource ? 'status' : 'alert'} className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {fileLoading
              ? t('development.database.transfer.file_loading')
              : fileSource
                ? t('development.database.transfer.file_ready', { name: fileSource.name, tables: fileSource.schema.tables.length })
                : t('development.database.transfer.file_required')}
          </p>
        )}
        {targets.length === 0 ? (
          <p className="py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.database.transfer.no_target')}</p>
        ) : (
          <>
            <div className="flex items-end gap-2">
              <div className="min-w-0 flex-1">
                <div className="mb-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.transfer.target')}</div>
                <SelectMenu
                  label={t('development.database.transfer.target')}
                  value={targetId}
                  options={targets.map((connection) => ({ value: connection.id, label: `${connection.name} · ${connection.type === 'd1' ? 'D1' : 'Turso'}` }))}
                  onChange={setTargetId}
                />
              </div>
              <Segmented
                value={mode}
                onChange={setMode}
                label={t('development.database.transfer.mode')}
                options={[
                  { value: 'both', label: t('development.database.transfer.mode_both') },
                  { value: 'structure', label: t('development.database.transfer.mode_structure') },
                  { value: 'data', label: t('development.database.transfer.mode_data') },
                ]}
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.transfer.objects', { count: chosen.length, total: tableNames.length })}</span>
                <Button variant="ghost" size="sm" onClick={toggleAll}>{t('development.database.transfer.select_all')}</Button>
              </div>
              <div className="max-h-56 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] p-1">
                {tableNames.map((name) => {
                  const entry = status[name]
                  return (
                    <label key={name} className="flex items-center gap-2 rounded px-1 py-1 hover:bg-[var(--bg-hover)]">
                      <Checkbox
                        checked={selected.has(name)}
                        onChange={(checked) => setSelected((current) => {
                          const next = new Set(current)
                          if (checked) next.add(name)
                          else next.delete(name)
                          return next
                        })}
                        ariaLabel={name}
                      />
                      <span className="min-w-0 flex-1 truncate font-mono text-[length:var(--text-11)] text-[var(--text-secondary)]">{name}</span>
                      {entry && (
                        <span className={entry.state === 'failed' ? 'text-[length:var(--text-11)] text-[var(--danger)]' : 'text-[length:var(--text-11)] text-[var(--text-tertiary)]'} title={entry.message}>
                          {entry.state === 'running' ? t('development.database.transfer.status_running')
                            : entry.state === 'done' ? t('development.database.transfer.status_done', { rows: entry.rows ?? 0 })
                              : entry.state === 'failed' ? t('development.database.transfer.status_failed')
                                : entry.state === 'cancelled' ? t('development.database.common.cancel')
                                  : ''}
                        </span>
                      )}
                    </label>
                  )
                })}
              </div>
            </div>

            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.transfer.row_cap', { rows: DEFAULT_TRANSFER_BUDGET.maxRowsPerTable })}</p>
            {progress && (
              <div className="flex items-center gap-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]" role="status">
                <Loader2 size={12} className="animate-spin" />
                {t('development.database.transfer.progress', { table: progress.table, index: progress.index + 1, total: progress.total })}
                <Button variant="ghost" size="sm" onClick={() => cancelRef.current?.abort()}>{t('development.database.transfer.stop')}</Button>
              </div>
            )}
          </>
        )}
      </div>
    </Modal>
  )
}
