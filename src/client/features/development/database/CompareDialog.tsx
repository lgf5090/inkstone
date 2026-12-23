import { useCallback, useEffect, useRef, useState } from 'react'
import { Copy, Download, GitCompare, Loader2 } from 'lucide-react'
import type { DatabaseConnectionView, SchemaModel } from '@shared/development/database/types'
import { MAX_QUERY_ROWS } from '@shared/development/database/types'
import { t } from '../../../lib/i18n'
import { copyText } from '../../../lib/clipboard'
import { Button } from '../../../components/primitives'
import { Checkbox, Segmented } from '../../../components/form'
import { Modal, confirm } from '../../../components/overlay'
import { SelectMenu } from '../../../components/select-menu'
import { useUi } from '../../../store/ui'
import { createDriver, type StudioDriver } from './drivers'
import { isConnectionLocked } from './connection-policy'
import { loadSchema } from './schema-utils'
import { parseCreateTableDefinitions } from './schema-parse'
import { diffSchemas, objectDiffStatements, schemaStatements, type TableShape } from './schema-diff'
import { diffRows, type DataDiffResult } from './data-diff'
import { objectDiffEntries, type SchemaObjectShapes } from './schema-diff'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { downloadTextFile } from './export-utils'

type Mode = 'schema' | 'data'
type CompareTarget = { kind: 'remote'; id: string } | { kind: 'local'; file: File }

interface CompareContext {
  target: CompareTarget
  mode: Mode
  table: string | null
  extraTables: string[]
  keys: string[]
}

function sameTarget(left: CompareTarget, right: CompareTarget): boolean {
  if (left.kind === 'remote' && right.kind === 'remote') return left.id === right.id
  if (left.kind === 'local' && right.kind === 'local') return left.file === right.file
  return false
}

function matchesContext(result: CompareResult, context: CompareContext): boolean {
  return sameTarget(result.target, context.target)
    && result.mode === context.mode
    && result.table === context.table
    && result.extraTables.length === context.extraTables.length
    && result.extraTables.every((name, index) => name === context.extraTables[index])
    && result.keys.length === context.keys.length
    && result.keys.every((key, index) => key === context.keys[index])
}

function shapesOf(schema: SchemaModel): TableShape[] {
  return schema.tables.map((table) => {
    const definitions = parseCreateTableDefinitions(table.sql)?.columns
    return {
      name: table.name,
      sql: table.sql,
      constraints: table.tableConstraints,
      withoutRowid: table.withoutRowid,
      strict: table.strict,
      columns: table.columns.map((column) => ({
        ...column,
        ...(definitions?.has(column.name.toLowerCase()) ? { definition: definitions.get(column.name.toLowerCase()) } : {}),
      })),
    }
  })
}

function emptyDiff(): DataDiffResult {
  return { inserts: [], updates: [], deletes: [], unchanged: 0 }
}

async function readDataDiff(
  sourceDriver: StudioDriver,
  targetDriver: StudioDriver,
  table: string,
  keys: string[],
  isCurrent: () => boolean,
): Promise<{ diff: DataDiffResult; truncated: boolean } | null> {
  const orderBy = keys.map(quoteIdent).join(', ')
  const rowSql = `SELECT * FROM ${quoteIdent(table)} ORDER BY ${orderBy} LIMIT ${MAX_QUERY_ROWS + 1}`
  const sourceRows = await sourceDriver.query(rowSql)
  if (!isCurrent()) return null
  const targetRows = await targetDriver.query(rowSql)
  if (!isCurrent()) return null
  const sourceOverflow = Boolean(sourceRows.truncated || sourceRows.rows.length > MAX_QUERY_ROWS)
  const targetOverflow = Boolean(targetRows.truncated || targetRows.rows.length > MAX_QUERY_ROWS)
  if (!sourceOverflow && !targetOverflow) {
    const diff = diffRows({
      table,
      keyColumns: keys,
      sourceColumns: sourceRows.columns,
      sourceRows: sourceRows.rows,
      targetColumns: targetRows.columns,
      targetRows: targetRows.rows,
    })
    return { diff, truncated: false }
  }
  const probeDiff = diffRows({
    table,
    keyColumns: keys,
    sourceColumns: sourceRows.columns,
    sourceRows: sourceRows.rows.slice(0, MAX_QUERY_ROWS),
    targetColumns: targetRows.columns,
    targetRows: targetRows.rows.slice(0, MAX_QUERY_ROWS),
  }, { allowDeletes: false })
  const chunkEligible = sourceRows.rows.length > MAX_QUERY_ROWS
    || targetRows.rows.length > MAX_QUERY_ROWS
    || (sourceRows.truncated && sourceRows.rows.length >= MAX_QUERY_ROWS)
    || (targetRows.truncated && targetRows.rows.length >= MAX_QUERY_ROWS)
  if (!chunkEligible) return { diff: probeDiff, truncated: true }
  const chunkPage = MAX_QUERY_ROWS
  const maxPages = 50
  const combined = emptyDiff()
  try {
    let offset = 0
    for (let page = 0; page < maxPages; page += 1) {
      const sql = `SELECT * FROM ${quoteIdent(table)} ORDER BY ${orderBy} LIMIT ${chunkPage} OFFSET ${offset}`
      const sourcePage = await sourceDriver.query(sql)
      if (!isCurrent()) return null
      const targetPage = await targetDriver.query(sql)
      if (!isCurrent()) return null
      if (sourcePage.rows.length > chunkPage || targetPage.rows.length > chunkPage) throw new Error('Page exceeds requested limit')
      if (sourcePage.rows.length === 0 && targetPage.rows.length === 0) return { diff: combined, truncated: false }
      const chunk = diffRows({
        table,
        keyColumns: keys,
        sourceColumns: sourcePage.columns,
        sourceRows: sourcePage.rows,
        targetColumns: targetPage.columns,
        targetRows: targetPage.rows,
      })
      combined.inserts.push(...chunk.inserts)
      combined.updates.push(...chunk.updates)
      combined.deletes.push(...chunk.deletes)
      combined.unchanged = (combined.unchanged ?? 0) + (chunk.unchanged ?? 0)
      const sourceDone = sourcePage.rows.length < chunkPage && !sourcePage.truncated
      const targetDone = targetPage.rows.length < chunkPage && !targetPage.truncated
      if (sourcePage.truncated || targetPage.truncated) {
        return { diff: { ...combined, deletes: [] }, truncated: true }
      }
      if (sourceDone && targetDone) return { diff: combined, truncated: false }
      offset += chunkPage
    }
    return { diff: { ...combined, deletes: [] }, truncated: true }
  } catch {
    // Chunked reads can fail against inconsistent snapshots; keep the safe capped probe instead.
    return { diff: probeDiff, truncated: true }
  }
}

function compareReportHtml(summary: string, statements: string[]): string {
  const escape = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  return `<!doctype html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Compare report</title>\n<style>body{font-family:system-ui,sans-serif;margin:16px}pre{background:#f2f4f7;padding:12px;overflow:auto;font-size:12px}</style>\n</head>\n<body>\n<h1>Database compare report</h1>\n<p>${escape(summary)}</p>\n<pre>${escape(statements.join('\n'))}</pre>\n</body>\n</html>\n`
}

function sameStatements(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((statement, index) => statement === right[index])
}

export interface CompareDialogProps {
  open: boolean
  sourceDriver: StudioDriver
  sourceLabel: string
  sourceConnectionId?: string
  sourceSchema: SchemaModel
  connections: DatabaseConnectionView[]
  onClose: () => void
  onError: (message: string) => void
}

interface CompareResult extends CompareContext {
  statements: string[]
  summary: string
  truncated?: boolean
  manual?: boolean
}

export function CompareDialog({ open, sourceDriver, sourceLabel, sourceConnectionId, sourceSchema, connections, onClose, onError }: CompareDialogProps) {
  const targets = connections.filter((connection) => connection.id !== sourceConnectionId)
  const [mode, setMode] = useState<Mode>('schema')
  const [targetId, setTargetId] = useState('')
  const [tableName, setTableName] = useState('')
  const [extraTables, setExtraTables] = useState<string[]>([])
  const [keys, setKeys] = useState<string[]>([])
  const [running, setRunning] = useState(false)
  const [applying, setApplying] = useState(false)
  const [result, setResult] = useState<CompareResult | null>(null)
  const [localTarget, setLocalTarget] = useState<{ name: string; file: File } | null>(null)
  const localDriverRef = useRef<StudioDriver | null>(null)
  const localInput = useRef<HTMLInputElement>(null)
  const requestSequenceRef = useRef(0)
  const operationRef = useRef<'compare' | 'apply' | null>(null)

  const busy = running || applying
  const table = sourceSchema.tables.find((entry) => entry.name === tableName) ?? sourceSchema.tables[0] ?? null
  const keyCandidates = table?.columns.map((column) => column.name) ?? []
  const selectedTarget = targets.find((connection) => connection.id === targetId)
  const targetIdentity: CompareTarget | null = localTarget
    ? { kind: 'local', file: localTarget.file }
    : selectedTarget ? { kind: 'remote', id: selectedTarget.id } : null
  const effectiveKeys = keys.length > 0
    ? keys
    : table?.columns.filter((column) => column.pk).map((column) => column.name) ?? []
  const currentContext: CompareContext | null = targetIdentity ? {
    target: targetIdentity,
    mode,
    table: mode === 'data' ? table?.name ?? null : null,
    extraTables: mode === 'data' ? extraTables : [],
    keys: mode === 'data' ? [...effectiveKeys] : [],
  } : null
  const currentContextRef = useRef(currentContext)
  currentContextRef.current = currentContext
  const resultMatchesCurrent = result !== null && currentContext !== null && matchesContext(result, currentContext)

  const closeLocalDriver = useCallback(() => {
    localDriverRef.current?.close()
    localDriverRef.current = null
  }, [])

  const clearResult = useCallback(() => {
    requestSequenceRef.current += 1
    setResult(null)
  }, [])

  useEffect(() => {
    if (mode !== 'data') return
    const primary = table?.columns.filter((column) => column.pk).map((column) => column.name) ?? []
    setKeys(primary)
    setResult(null)
  }, [mode, table?.name])

  useEffect(() => {
    if (!open) {
      setResult(null)
      setRunning(false)
    }
    return () => {
      requestSequenceRef.current += 1
      if (operationRef.current === 'compare') operationRef.current = null
      closeLocalDriver()
    }
  }, [open, closeLocalDriver])

  const makeTargetDriver = (target: CompareTarget): StudioDriver | null => {
    if (target.kind === 'local') {
      if (!localDriverRef.current) localDriverRef.current = createDriver({ kind: 'local', label: target.file.name, file: target.file })
      return localDriverRef.current
    }
    const connection = targets.find((entry) => entry.id === target.id)
    if (!connection) return null
    return createDriver({ kind: 'remote', connectionId: connection.id, type: connection.type, label: connection.name })
  }

  const compare = async () => {
    if (operationRef.current || !targetIdentity) return
    const sequence = ++requestSequenceRef.current
    const context: CompareContext = {
      target: targetIdentity,
      mode,
      table: mode === 'data' ? table?.name ?? null : null,
      extraTables: mode === 'data' ? extraTables : [],
      keys: mode === 'data' ? [...effectiveKeys] : [],
    }
    operationRef.current = 'compare'
    setRunning(true)
    setResult(null)
    let targetDriver: StudioDriver | null = null
    let closeAfter = false
    try {
      targetDriver = makeTargetDriver(context.target)
      if (!targetDriver) return
      closeAfter = context.target.kind === 'remote'
      if (context.mode === 'schema') {
        const targetSchema = await loadSchema(targetDriver)
        if (requestSequenceRef.current !== sequence) return
        const diffs = diffSchemas(shapesOf(sourceSchema), shapesOf(targetSchema))
        const statements = schemaStatements(diffs, shapesOf(sourceSchema))
        statements.push(...objectDiffStatements(sourceSchema, targetSchema))
        const objectChanges = objectDiffEntries(sourceSchema as SchemaObjectShapes, targetSchema as SchemaObjectShapes)
        const missing = diffs.filter((diff) => diff.missingInTarget).length
        const added = diffs.reduce((total, diff) => total + diff.addedColumns.length, 0)
        const changed = diffs.filter((diff) => diff.typeChanges.length > 0 || diff.removedColumns.length > 0 || diff.constraintChanges.length > 0).length
        const manual = changed > 0 || diffs.some((diff) => diff.manualColumns.length > 0)
        setResult({
          ...context,
          keys: [...context.keys],
          statements,
          summary: t('development.database.compare.schema_summary', { missing, added, changed, objects: objectChanges.length }),
          ...(manual ? { manual: true } : {}),
        })
      } else {
        if (!table || context.keys.length === 0) {
          onError(t('development.database.compare.need_key'))
          return
        }
        const total: DataDiffResult = emptyDiff()
        let truncated = false
        let compared = 0
        for (const name of [table.name, ...context.extraTables]) {
          const tableKeys = context.keys.length > 0 ? context.keys : sourceSchema.tables.find((entry) => entry.name === name)?.columns.filter((column) => column.pk).map((column) => column.name) ?? []
          if (tableKeys.length === 0) {
            onError(t('development.database.compare.need_key'))
            return
          }
          const data = await readDataDiff(sourceDriver, targetDriver, name, tableKeys, () => requestSequenceRef.current === sequence)
          if (!data || requestSequenceRef.current !== sequence) return
          compared += 1
          truncated = truncated || data.truncated
          total.inserts.push(...data.diff.inserts)
          total.updates.push(...data.diff.updates)
          total.deletes.push(...data.diff.deletes)
          total.unchanged = (total.unchanged ?? 0) + (data.diff.unchanged ?? 0)
        }
        setResult({
          ...context,
          keys: [...context.keys],
          statements: [...total.inserts, ...total.updates, ...total.deletes],
          summary: t('development.database.compare.data_summary', {
            inserts: total.inserts.length,
            updates: total.updates.length,
            deletes: total.deletes.length,
            unchanged: total.unchanged ?? 0,
            tables: compared,
          }),
          ...(truncated ? { truncated: true } : {}),
        })
      }
    } catch (error) {
      if (requestSequenceRef.current === sequence) onError(error instanceof Error ? error.message : String(error))
    } finally {
      if (closeAfter) targetDriver?.close()
      if (requestSequenceRef.current === sequence) {
        operationRef.current = null
        setRunning(false)
      }
    }
  }

  const apply = async () => {
    const currentResult = result
    if (!currentResult || currentResult.statements.length === 0 || currentResult.truncated || operationRef.current) return
    const context = currentContextRef.current
    const requireRecompare = () => {
      clearResult()
      onError(`${t('common.retry')}: ${t('development.database.compare.run')}`)
    }
    if (!context || !matchesContext(currentResult, context)) {
      requireRecompare()
      return
    }
    const remoteTargetId = context.target.kind === 'remote' ? context.target.id : null
    const target = remoteTargetId ? targets.find((connection) => connection.id === remoteTargetId) : null
    if (remoteTargetId && !target) {
      requireRecompare()
      return
    }
    const sequence = requestSequenceRef.current
    operationRef.current = 'apply'
    setApplying(true)
    let targetDriver: StudioDriver | null = null
    let closeAfter = false
    try {
      if (target) {
        // A timed unlock from the sidebar must also unlock compare/apply; the server allows writes
        // until unlockedUntil, so the client guard follows the same rule.
        if (isConnectionLocked(target)) {
          onError(t('development.database.transfer.readonly_target', { name: target.name }))
          return
        }
        if (target.production) {
          const proceed = await confirm({
            title: t('development.database.guard.prod_title', { name: target.name }),
            description: t('development.database.guard.prod_description'),
            confirmLabel: t('development.database.guard.prod_confirm'),
            tone: 'danger',
          })
          if (!proceed) return
        }
      }
      const ok = await confirm({
        title: t('development.database.compare.apply_title', { count: currentResult.statements.length }),
        description: t('development.database.compare.apply_description'),
        confirmLabel: t('development.database.compare.apply'),
        tone: 'danger',
      })
      if (!ok) return
      const isCurrent = () => {
        const latestContext = currentContextRef.current
        return requestSequenceRef.current === sequence && latestContext !== null && matchesContext(currentResult, latestContext)
      }
      if (!isCurrent()) {
        requireRecompare()
        return
      }
      targetDriver = makeTargetDriver(currentResult.target)
      if (!targetDriver) {
        requireRecompare()
        return
      }
      closeAfter = currentResult.target.kind === 'remote'
      if (currentResult.mode === 'data') {
        if (!currentResult.table) {
          requireRecompare()
          return
        }
        const freshTotal = emptyDiff()
        let freshTruncated = false
        for (const name of [currentResult.table, ...currentResult.extraTables]) {
          const fresh = await readDataDiff(sourceDriver, targetDriver, name, currentResult.keys, isCurrent)
          if (!fresh) {
            requireRecompare()
            return
          }
          freshTruncated = freshTruncated || fresh.truncated
          freshTotal.inserts.push(...fresh.diff.inserts)
          freshTotal.updates.push(...fresh.diff.updates)
          freshTotal.deletes.push(...fresh.diff.deletes)
        }
        const statements = [...freshTotal.inserts, ...freshTotal.updates, ...freshTotal.deletes]
        if (freshTruncated || !sameStatements(statements, currentResult.statements)) {
          requireRecompare()
          return
        }
      }
      await targetDriver.transaction(currentResult.statements.map((sql) => ({ sql })), { confirmProduction: true })
      if (requestSequenceRef.current === sequence) {
        useUi.getState().toast({ title: t('development.database.compare.applied', { count: currentResult.statements.length }), tone: 'success' })
        setResult(null)
      }
    } catch (error) {
      if (requestSequenceRef.current === sequence) {
        onError(t('development.database.compare.apply_failed', { done: 0, total: currentResult.statements.length, message: error instanceof Error ? error.message : String(error) }))
      }
    } finally {
      if (closeAfter) targetDriver?.close()
      operationRef.current = null
      setApplying(false)
    }
  }

  const copyAll = async () => {
    if (!result) return
    const ok = await copyText(result.statements.join('\n'))
    useUi.getState().toast({ title: ok ? t('development.database.common.copied') : t('development.database.common.copy_failed'), tone: ok ? 'success' : 'danger' })
  }

  return (
    <Modal
      open={open}
      dismissible={!busy}
      onClose={() => { if (!busy) onClose() }}
      title={t('development.database.compare.title')}
      description={t('development.database.compare.hint', { source: sourceLabel })}
      width={680}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={onClose} disabled={busy}>{t('development.database.common.cancel')}</Button>
          {result && (
            <>
              <Button variant="ghost" size="sm" onClick={() => void copyAll()}>
                <Copy size={13} />
                {t('development.database.common.copy')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => downloadTextFile('compare.sql', `${result.statements.join('\n')}\n`, 'application/sql')} disabled={result.statements.length === 0}>
                <Download size={13} />
                {t('development.database.compare.download')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => downloadTextFile('compare-report.html', compareReportHtml(result.summary, result.statements), 'text/html')} disabled={result.statements.length === 0 && !result.summary}>
                <Download size={13} />
                {t('development.database.compare.download_html')}
              </Button>
              <Button size="sm" onClick={() => void apply()} disabled={busy || !resultMatchesCurrent || result.truncated || result.statements.length === 0}>
                {applying ? <Loader2 size={13} className="animate-spin" /> : <GitCompare size={13} />}
                {t('development.database.compare.apply')}
              </Button>
            </>
          )}
          {(!result || !resultMatchesCurrent) && (
            <Button size="sm" onClick={() => void compare()} disabled={busy || !targetIdentity}>
              {running ? <Loader2 size={13} className="animate-spin" /> : <GitCompare size={13} />}
              {t('development.database.compare.run')}
            </Button>
          )}
        </>
      }
    >
      <div className="space-y-3">
        <div className="flex flex-wrap items-end gap-2">
          <div className="min-w-48 flex-1">
            <div className="mb-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.compare.target')}</div>
            <SelectMenu
              label={t('development.database.compare.target')}
              value={targetId}
              options={targets.map((connection) => ({ value: connection.id, label: `${connection.name} · ${connection.type === 'd1' ? 'D1' : 'Turso'}` }))}
              disabled={busy}
              onChange={(value) => {
                if (busy) return
                closeLocalDriver()
                setLocalTarget(null)
                setTargetId(value)
                clearResult()
              }}
            />
          </div>
          <div className="flex flex-col items-start gap-1">
            <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.compare.or_local')}</span>
            <Button variant="secondary" size="sm" disabled={busy} onClick={() => { if (!busy) localInput.current?.click() }}>
              {localTarget ? localTarget.name : t('development.database.compare.local_file')}
            </Button>
            <input ref={localInput} type="file" accept=".db,.sqlite,.sqlite3,.db3" className="hidden" disabled={busy} onChange={(event) => {
              const file = event.currentTarget.files?.[0]
              event.currentTarget.value = ''
              if (!file || busy) return
              closeLocalDriver()
              setLocalTarget({ name: file.name, file })
              setTargetId('')
              clearResult()
            }} />
          </div>
          <Segmented
            value={mode}
            disabled={busy}
            onChange={(value) => {
              if (busy) return
              setMode(value)
              clearResult()
            }}
            label={t('development.database.compare.mode')}
            options={[
              { value: 'schema', label: t('development.database.compare.mode_schema') },
              { value: 'data', label: t('development.database.compare.mode_data') },
            ]}
          />
        </div>

        {mode === 'data' && (
          <div className="flex flex-wrap items-end gap-2">
            <div className="min-w-40 flex-1">
              <div className="mb-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.compare.table')}</div>
              <SelectMenu
                label={t('development.database.compare.table')}
                value={table?.name ?? ''}
                options={sourceSchema.tables.map((entry) => ({ value: entry.name, label: entry.name }))}
                disabled={busy}
                onChange={(value) => {
                  if (busy) return
                  setTableName(value)
                  setExtraTables([])
                  setKeys([])
                  clearResult()
                }}
              />
            </div>
            <div className="min-w-48 flex-1">
              <div className="mb-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.compare.keys', { count: keys.length })}</div>
              <div className="flex flex-wrap gap-1">
                {keyCandidates.map((candidate) => (
                  <Button
                    key={candidate}
                    variant="ghost"
                    size="sm"
                    aria-pressed={keys.includes(candidate)}
                    disabled={busy}
                    onClick={() => {
                      if (busy) return
                      setKeys((current) => current.includes(candidate) ? current.filter((item) => item !== candidate) : [...current, candidate])
                      clearResult()
                    }}
                    className={keys.includes(candidate)
                      ? 'bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[length:var(--text-11)] text-[var(--accent)]'
                      : 'bg-[var(--bg-sunken)] px-1.5 py-0.5 font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]'}
                  >
                    {candidate}
                  </Button>
                ))}
              </div>
            </div>
          </div>
        )}
        {mode === 'data' && sourceSchema.tables.length > 1 && (
          <div className="flex flex-wrap items-center gap-2" role="group" aria-label={t('development.database.compare.extra_tables')}>
            <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.compare.extra_tables')}</span>
            {sourceSchema.tables.filter((entry) => entry.name !== table?.name).map((entry) => (
              <label key={entry.name} className="flex items-center gap-1 text-[length:var(--text-11)] text-[var(--text-secondary)]">
                <Checkbox
                  checked={extraTables.includes(entry.name)}
                  disabled={busy}
                  ariaLabel={entry.name}
                  onChange={(checked) => {
                    if (busy) return
                    setExtraTables((current) => checked ? [...current, entry.name] : current.filter((name) => name !== entry.name))
                    clearResult()
                  }}
                />
                {entry.name}
              </label>
            ))}
          </div>
        )}

        {targets.length === 0 && (
          <p className="py-4 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">{t('development.database.transfer.no_target')}</p>
        )}

        {result && (
          <div className="space-y-2">
            <p className="text-[length:var(--text-12)] text-[var(--text-primary)]">{result.summary}</p>
            {result.truncated && (
              <p role="status" className="rounded-[var(--r-md)] border border-[var(--warning)]/30 bg-[var(--warning-soft)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--warning)]">
                {t('development.database.compare.truncated_note', { rows: MAX_QUERY_ROWS })}
              </p>
            )}
            {result.manual && (
              <p role="status" className="rounded-[var(--r-md)] border border-[var(--warning)]/30 bg-[var(--warning-soft)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--warning)]">
                {t('development.database.compare.manual_rebuild_note')}
              </p>
            )}
            <pre className="max-h-64 overflow-auto rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] p-2 font-mono text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-all">{result.statements.join('\n') || t('development.database.compare.no_changes')}</pre>
            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.compare.apply_hint')}</p>
          </div>
        )}
      </div>
    </Modal>
  )
}
