import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { X } from 'lucide-react'
import type { QueryHistoryEntry, QueryResult, SavedQuery } from '@shared/development/database/types'
import { HISTORY_LIMIT_MAX, MAX_SAVED_QUERIES, MAX_SAVED_SQL_LENGTH, MAX_TRANSACTION_STATEMENTS } from '@shared/development/database/types'
import { utf8ByteLength } from '@shared/text-utils'
import { splitSqlStatements, isWriteSql, isDestructiveSql, isSchemaChangeSql } from '@shared/development/database/sql-utils'
import { useUi } from '../../../store/ui'
import { t } from '../../../lib/i18n'
import { IconButton } from '../../../components/primitives'
import { Segmented } from '../../../components/form'
import { confirm } from '../../../components/overlay'
import { useMediaQuery } from '../../../lib/hooks'
import { ApiError } from '../../../lib/api'
import { downloadBlob, downloadTextFile } from './export-utils'
import { diagnoseSql } from './sql-diagnostics'
import { canvasToPngBlob, renderCodeSnapshot } from './snapshot'
import { isExplainPlanResult, toExplainPlanRows } from './ExplainPlanView'
import { AiSqlPanel } from './AiSqlPanel'
import { AgentPanel } from './AgentPanel'
import { getDatabaseCapabilities, isAbortError } from './drivers'
import { databaseCapabilityReason } from './capability-text'
import { useQueryExecution } from './use-query-execution'
import { buildQueryInsights } from './query-insights'
import { measureQueryResults } from './query-stats'
import { readJsonPreference, writeJsonPreference } from './preferences'
import { bindPlaceholders, bindSqlStatements, findPlaceholders, type PlaceholderValues } from './placeholders'
import { formatSql } from './format-sql'
import { createSavedQuery, deleteSavedQuery, describeError, listHistory, listSavedQueries, runBatch, updateSavedQuery, getSettings, updateSettings, MAX_BATCH_STATEMENTS } from './api'
import { LOCAL_HISTORY_PREFIX, LOCAL_SAVED_METADATA_PREFIX, LOCAL_SAVED_PREFIX, SAVED_QUERY_IMPORT_MAX_BYTES, SAVED_QUERY_NAMESPACE_MAX_CHARS, SAVED_QUERY_NAME_MAX_CHARS, historyEntry, isRecord, mergeSavedQueryMetadata, metaCount, parameterTemplate, queryCancellationMessage, queryLimitReason, readSavedQueryMetadata, savedQueryEntry, savedQueryKey, savedQueryMetadata, savedText, withSavedQueryMetadata } from './query-tab-support'
import type { ImportedSavedQuery, QueryTabProps, SavedParameterTemplate } from './query-tab-support'
import { QueryTabView } from './QueryTabView'
export { clearLocalQueryStorage } from './query-tab-support'
export type { QueryDraftState } from './query-tab-support'

export function QueryTab({
  driver,
  connectionId,
  connectionType,
  schemaModel,
  initialSql,
  initialDirty = Boolean(initialSql),
  active: tabActive = true,
  writesBlocked = false,
  maskSensitive = false,
  onDraftChange,
  onDraftStateChange,
  onSchemaChanged,
  ensureWritable,
  onOpenSql,
  onSqlChange,
  onError,
}: QueryTabProps) {
  const isLocal = connectionType === 'sqlite'
  const isMobile = useMediaQuery('(max-width: 639px)')
  const capabilities = getDatabaseCapabilities(connectionType)
  const canCancelQuery = driver.canCancelQuery ?? capabilities.canCancelQuery
  const cancelUnavailableReason = databaseCapabilityReason(connectionType, 'canCancelQuery')
  const capabilityReasonId = useId()
  const cancelReasonId = useId()
  const [sql, setSqlState] = useState(initialSql ?? '')
  const sqlRef = useRef(sql)
  const sqlRevision = useRef(0)
  const formatRequestSeq = useRef(0)
  const baselineSql = initialDirty ? '' : initialSql ?? ''
  const dirty = sql !== baselineSql
  const setSql = useCallback((next: string | ((current: string) => string)) => {
    const value = typeof next === 'function' ? next(sqlRef.current) : next
    if (value === sqlRef.current) return
    sqlRef.current = value
    sqlRevision.current += 1
    setSqlState(value)
  }, [])
  const {
    results,
    setResults,
    executedSql,
    setExecutedSql,
    activeResult,
    setActiveResult,
    running,
    setRunning,
    error,
    setError,
    progress,
    setProgress,
    detailRow,
    setDetailRow,
    selectedRows,
    setSelectedRows,
    showResults,
    clearResults,
    runExclusive,
  } = useQueryExecution()
  const queryAbort = useRef<AbortController | null>(null)
  const [sqlOpen, setSqlOpen] = useState(false)
  const [peekOpen, setPeekOpen] = useState(false)
  const [chartOpen, setChartOpen] = useState(false)
  const [diagnosticSql, setDiagnosticSql] = useState(sql)
  useEffect(() => {
    const timer = setTimeout(() => setDiagnosticSql(sql), 150)
    return () => clearTimeout(timer)
  }, [sql])
  const diagnostics = useMemo(
    () => (diagnosticSql.trim() && diagnosticSql.length <= 20_000 ? diagnoseSql(diagnosticSql, schemaModel) : []),
    [schemaModel, diagnosticSql],
  )
  const sqlIsWrite = useMemo(() => isWriteSql(sql), [sql])
  const [restoreOpen, setRestoreOpen] = useState(false)
  const libraryInput = useRef<HTMLInputElement>(null)
  const [cursor, setCursor] = useState({ line: 1, column: 0 })
  const [resultSearch, setResultSearch] = useState('')
  const [debouncedResultSearch, setDebouncedResultSearch] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedResultSearch(resultSearch), 200)
    return () => clearTimeout(timer)
  }, [resultSearch])
  const [history, setHistory] = useState<QueryHistoryEntry[]>([])
  const [saved, setSaved] = useState<SavedQuery[]>([])
  const [historySearch, setHistorySearch] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [savedOpen, setSavedOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [snippetsOpen, setSnippetsOpen] = useState(false)
  const [insertRequest, setInsertRequest] = useState<{ text: string; nonce: number } | undefined>(undefined)
  const snippetSeq = useRef(0)
  const [historyLimited, setHistoryLimited] = useState(30)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [saveNamespace, setSaveNamespace] = useState('')
  const [saveParameters, setSaveParameters] = useState<SavedParameterTemplate>({})
  const [editingSaved, setEditingSaved] = useState<SavedQuery | null>(null)
  const [renameNamespace, setRenameNamespace] = useState<{ old: string; value: string } | null>(null)
  const [groupConfirm, setGroupConfirm] = useState(false)
  const [placeholderValues, setPlaceholderValues] = useState<PlaceholderValues>({})
  const [sidePanel, setSidePanel] = useState<'ai' | 'agent' | null>(null)
  const [panelVisited, setPanelVisited] = useState({ ai: false, agent: false })
  useEffect(() => {
    if (!sidePanel) return
    setPanelVisited((current) => current[sidePanel] ? current : { ...current, [sidePanel]: true })
  }, [sidePanel])
  const anyPanelMounted = panelVisited.ai || panelVisited.agent
  const moreAnchor = useRef<HTMLButtonElement>(null)
  const settingsSaving = useRef(false)

  const commitSaved = useCallback((next: SavedQuery[]) => {
    setSaved(next)
    if (isLocal) writeJsonPreference(`${LOCAL_SAVED_PREFIX}${connectionId}`, next)
    else writeJsonPreference(`${LOCAL_SAVED_METADATA_PREFIX}${connectionId}`, savedQueryMetadata(next))
  }, [connectionId, isLocal])

  const namespace = useMemo(() => {
    const result: Record<string, string[]> = {}
    for (const table of schemaModel.tables) result[table.name] = table.columns.map((column) => column.name)
    return result
  }, [schemaModel])

  const sqlStatements = useMemo(() => splitSqlStatements(sql), [sql])
  const statementCount = sqlStatements.length
  const maxStatementSqlBytes = useMemo(
    () => Math.max(0, ...sqlStatements.map((statement) => utf8ByteLength(statement))),
    [sqlStatements],
  )
  const aiTables = useMemo(
    () => schemaModel.tables.map((table) => ({ name: table.name, columns: table.columns.map((column) => ({ name: column.name, type: column.type })) })),
    [schemaModel],
  )

  const placeholders = useMemo(() => findPlaceholders(sql), [sql])
  const maxStatementParameters = useMemo(() => {
    if (placeholders.length === 0) return 0
    const values = Object.fromEntries(placeholders.map((name) => [name, null]))
    return Math.max(0, ...bindSqlStatements(sql, values).map((statement) => statement.params.length))
  }, [placeholders, sql])
  const capabilityLimitReason = queryLimitReason(
    capabilities,
    driver.label,
    maxStatementSqlBytes,
    maxStatementParameters,
  )

  useEffect(() => {
    setPlaceholderValues((current) => {
      const next: PlaceholderValues = {}
      for (const name of placeholders) next[name] = current[name] ?? ''
      return next
    })
  }, [placeholders])

  useEffect(() => {
    if (!isLocal) {
      const metadata = readSavedQueryMetadata(connectionId)
      void listHistory(connectionId).then(setHistory).catch((cause) => onError(describeError(cause)))
      void listSavedQueries(connectionId)
        .then((entries) => {
          const merged = mergeSavedQueryMetadata(
            entries.map((entry) => savedQueryEntry(entry, connectionId)).filter((entry): entry is SavedQuery => entry !== null),
            metadata,
          )
          setSaved(merged)
          writeJsonPreference(`${LOCAL_SAVED_METADATA_PREFIX}${connectionId}`, savedQueryMetadata(merged))
        })
        .catch((cause) => onError(describeError(cause)))
    } else {
      setHistory(readJsonPreference<unknown[]>(`${LOCAL_HISTORY_PREFIX}${connectionId}`, []).slice(0, HISTORY_LIMIT_MAX).map(historyEntry))
      setSaved(readJsonPreference<unknown[]>(`${LOCAL_SAVED_PREFIX}${connectionId}`, [])
        .map((entry) => savedQueryEntry(entry, connectionId))
        .filter((entry): entry is SavedQuery => entry !== null))
    }
    void getSettings().then((settings) => setHistoryLimited(settings.historyLimit)).catch((error) => console.warn('[inkstone] Development database history settings could not be read:', error))
  }, [connectionId, isLocal, onError])

  useEffect(() => {
    if (!isLocal) return
    setHistory((current) => current.slice(0, historyLimited))
  }, [historyLimited, isLocal])

  useEffect(() => {
    if (initialSql !== undefined) setSql(initialSql)
  }, [initialSql, setSql])

  useEffect(() => {
    onDraftStateChange?.({ sql, dirty, revision: sqlRevision.current })
  }, [sql, dirty, onDraftStateChange])

  useEffect(() => {
    if (!tabActive) return
    onDraftChange?.(sql)
    onSqlChange?.(sql)
  }, [sql, tabActive, onDraftChange, onSqlChange])

  const pushHistory = useCallback((text: string, durationMs: number, failure: string | null, metrics?: { rows: number; bytes: number }) => {
    const entry: QueryHistoryEntry = {
      id: `local-${Date.now()}`,
      connectionId,
      query: text,
      executedAt: Date.now(),
      durationMs,
      rows: metrics?.rows ?? null,
      bytes: metrics?.bytes ?? null,
      error: failure,
    }
    setHistory((current) => {
      const next = [entry, ...current.filter((item) => item.query !== text)].slice(0, historyLimited)
      if (isLocal) writeJsonPreference(`${LOCAL_HISTORY_PREFIX}${connectionId}`, next)
      return next
    })
  }, [connectionId, historyLimited, isLocal])

  const executeUnlocked = useCallback(async (text?: string) => {
    const target = (text ?? sql).trim()
    if (!target) {
      setError(t('development.database.query.no_statements'))
      return
    }
    let statements: ReturnType<typeof bindSqlStatements>
    try {
      statements = bindSqlStatements(target, placeholderValues)
    } catch (cause) {
      setError(describeError(cause))
      return
    }
    if (statements.length === 0) {
      setError(t('development.database.query.no_statements'))
      return
    }
    let confirmedProduction = false
    if (ensureWritable && statements.some((statement) => isWriteSql(statement.sql))) {
      const ok = await ensureWritable()
      if (!ok) return
      confirmedProduction = true
    }
    if (statements.some((statement) => isDestructiveSql(statement.sql))) {
      const ok = await confirm({
        title: t('development.database.query.destructive_title'),
        description: t('development.database.query.destructive_description'),
        confirmLabel: t('development.database.query.run'),
        tone: 'danger',
      })
      if (!ok) return
    }
    const controller = new AbortController()
    queryAbort.current = controller
    setRunning(true)
    setError(null)
    const startedAt = Date.now()
    let failedAt: number | null = null
    const next: QueryResult[] = []
    const writeScript = statements.some((statement) => isWriteSql(statement.sql))
    // A multi-statement script that writes must not silently commit chunk by chunk: D1/libSQL
    // batches are atomic only inside one request, and the local driver can run the whole script in
    // one transaction up to the same 500-statement ceiling.
    const transactional = writeScript && statements.length > 1 && statements.length <= MAX_TRANSACTION_STATEMENTS
    try {
      if (transactional) {
        setProgress({ current: statements.length, total: statements.length })
        try {
          await driver.transaction(statements, { confirmProduction: confirmedProduction, signal: controller.signal })
        } catch (cause) {
          if (cause instanceof ApiError) {
            const index = (cause.details as { statementIndex?: unknown } | undefined)?.statementIndex
            if (typeof index === 'number' && Number.isInteger(index) && index >= 0) failedAt = index + 1
          }
          throw cause
        }
        next.push({
          columns: ['#', t('development.database.query.transaction_statement')],
          rows: statements.map((statement, index) => [
            index + 1,
            statement.sql.length > 200 ? `${statement.sql.slice(0, 197)}...` : statement.sql,
          ]),
          durationMs: Date.now() - startedAt,
          rowsAffected: statements.length,
        })
      } else if (!isLocal && statements.length > 1) {
        if (writeScript) {
          useUi.getState().toast({
            title: t('development.database.query.transaction_chunked', {
              max: MAX_TRANSACTION_STATEMENTS,
              size: MAX_BATCH_STATEMENTS,
            }),
            tone: 'warning',
          })
        }
        for (let offset = 0; offset < statements.length; offset += MAX_BATCH_STATEMENTS) {
          const chunk = statements.slice(offset, offset + MAX_BATCH_STATEMENTS)
          setProgress({ current: Math.min(offset + chunk.length, statements.length), total: statements.length })
          try {
            next.push(...await runBatch(connectionId, chunk, true, confirmedProduction, controller.signal))
          } catch (cause) {
            if (cause instanceof ApiError) {
              const index = (cause.details as { statementIndex?: unknown } | undefined)?.statementIndex
              if (typeof index === 'number' && Number.isInteger(index) && index >= 0) failedAt = offset + index + 1
            }
            throw cause
          }
        }
      } else {
        for (let index = 0; index < statements.length; index++) {
          setProgress({ current: index + 1, total: statements.length })
          const statement = statements[index]!
          next.push(await driver.query(statement.sql, statement.params, { recordHistory: true, confirmProduction: confirmedProduction, signal: controller.signal }))
        }
      }
      controller.signal.throwIfAborted()
      showResults(next, target)
      pushHistory(target, Date.now() - startedAt, null, measureQueryResults(next))
      if (statements.some((statement) => isSchemaChangeSql(statement.sql))) onSchemaChanged?.()
      if (!isLocal) {
        void listHistory(connectionId).then(setHistory).catch((cause) => console.warn('[inkstone] Development database history could not be re-read:', cause))
      }
    } catch (cause) {
      if (isAbortError(cause) || controller.signal.aborted) {
        const message = queryCancellationMessage(cause, driver.canCancelQuery ?? capabilities.canCancelQuery, cancelUnavailableReason)
        if (next.length > 0) {
          setResults(next)
          setExecutedSql(target)
          setActiveResult(0)
        }
        setError(message)
        pushHistory(target, Date.now() - startedAt, message)
        return
      }
      const message = describeError(cause)
      const detail = failedAt !== null
        ? `${message} — ${t('development.database.query.batch_partial', { n: failedAt })}`
        : message
      const finalDetail = transactional
        ? `${detail} — ${t('development.database.query.transaction_rolled_back')}`
        : detail
      if (next.length > 0) {
        setResults(next)
        setExecutedSql(target)
        setActiveResult(0)
      }
      setError(finalDetail)
      pushHistory(target, Date.now() - startedAt, finalDetail)
    } finally {
      if (queryAbort.current === controller) queryAbort.current = null
      setProgress(null)
      setRunning(false)
    }
  }, [capabilities, connectionId, driver, ensureWritable, isLocal, onError, onSchemaChanged, placeholderValues, pushHistory, sql])

  const execute = useCallback(async (text?: string) => {
    await runExclusive(() => executeUnlocked(text))
  }, [executeUnlocked, runExclusive])

  const exportLibrary = () => {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      queries: saved.map((entry) => ({
        name: entry.name,
        sql: entry.sql,
        namespace: entry.namespace,
        ...(entry.parameters && Object.keys(entry.parameters).length > 0 ? { parameters: entry.parameters } : {}),
        ...(entry.isFavorite ? { isFavorite: true } : {}),
      })),
    }
    downloadTextFile(`saved-queries-${Date.now()}.json`, JSON.stringify(payload, null, 2), 'application/json')
  }

  const importLibrary = async (file: File) => {
    if (file.size > SAVED_QUERY_IMPORT_MAX_BYTES) {
      onError(t('development.database.query.library_invalid'))
      return
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(await file.text())
    } catch {
      onError(t('development.database.query.library_invalid'))
      return
    }
    const entries = isRecord(parsed) && Array.isArray(parsed.queries) ? parsed.queries : []
    const valid = entries.flatMap((entry): ImportedSavedQuery[] => {
      if (!isRecord(entry)) return []
      const name = savedText(entry.name, SAVED_QUERY_NAME_MAX_CHARS)
      const sql = typeof entry.sql === 'string' ? entry.sql : ''
      if (!name || !sql.trim() || sql.length > MAX_SAVED_SQL_LENGTH) return []
      return [{
        name,
        sql,
        namespace: savedText(entry.namespace, SAVED_QUERY_NAMESPACE_MAX_CHARS) || 'default',
        parameters: parameterTemplate(entry.parameters, sql),
        isFavorite: entry.isFavorite === true,
      }]
    })
    if (valid.length === 0) {
      onError(t('development.database.query.library_empty'))
      return
    }
    let created = 0
    let skipped = 0
    try {
      const seen = new Set(saved.map((entry) => savedQueryKey(entry.name, entry.namespace)))
      if (isLocal) {
        const now = Date.now()
        const additions: SavedQuery[] = []
        for (const entry of valid) {
          const key = savedQueryKey(entry.name, entry.namespace)
          if (seen.has(key) || saved.length + additions.length >= MAX_SAVED_QUERIES) {
            skipped += 1
            continue
          }
          seen.add(key)
          const item: SavedQuery = { id: `local-${now}-${created}`, connectionId, name: entry.name, sql: entry.sql, namespace: entry.namespace, updatedAt: now }
          additions.push(withSavedQueryMetadata(item, entry.parameters, entry.isFavorite))
          created += 1
        }
        if (additions.length > 0) commitSaved([...additions, ...saved])
      } else {
        const additions: SavedQuery[] = []
        for (const entry of valid) {
          const key = savedQueryKey(entry.name, entry.namespace)
          if (seen.has(key) || saved.length + additions.length >= MAX_SAVED_QUERIES) {
            skipped += 1
            continue
          }
          seen.add(key)
          const item = await createSavedQuery({ connectionId, name: entry.name, sql: entry.sql, namespace: entry.namespace })
          additions.push(withSavedQueryMetadata(item, entry.parameters, entry.isFavorite))
          created += 1
        }
        const entries = await listSavedQueries(connectionId)
        commitSaved(mergeSavedQueryMetadata(entries, savedQueryMetadata([...additions, ...saved])))
      }
      useUi.getState().toast({ title: t('development.database.query.library_done', { created, skipped }), tone: 'success' })
    } catch (cause) {
      onError(describeError(cause))
    }
  }

  const snapshotCode = async () => {
    if (!sql.trim()) return
    const canvas = renderCodeSnapshot(sql, `${connectionType.toUpperCase()} · SQL`)
    const blob = await canvasToPngBlob(canvas)
    if (!blob) {
      onError(t('development.database.snapshot.failed'))
      return
    }
    downloadBlob('query-snapshot.png', blob)
    useUi.getState().toast({ title: t('development.database.snapshot.done'), tone: 'success' })
  }

  const explain = useCallback(async () => {
    const target = sql.trim()
    if (!target) return
    const statements = splitSqlStatements(target)
    const first = statements[0]
    if (!first) {
      setError(t('development.database.query.no_statements'))
      return
    }
    let statement: ReturnType<typeof bindPlaceholders>
    try {
      statement = bindPlaceholders(first, placeholderValues)
    } catch (cause) {
      setError(describeError(cause))
      return
    }
    const controller = new AbortController()
    queryAbort.current = controller
    setRunning(true)
    setError(null)
    try {
      const result = await driver.query(`EXPLAIN QUERY PLAN ${statement.sql}`, statement.params, { recordHistory: true, signal: controller.signal })
      controller.signal.throwIfAborted()
      showResults([result], target)
    } catch (cause) {
      setError(isAbortError(cause) || controller.signal.aborted
        ? queryCancellationMessage(cause, driver.canCancelQuery ?? capabilities.canCancelQuery, cancelUnavailableReason)
        : describeError(cause))
    } finally {
      if (queryAbort.current === controller) queryAbort.current = null
      setRunning(false)
    }
  }, [capabilities, driver, placeholderValues, sql])

  const format = useCallback(async () => {
    const text = sqlRef.current
    const revision = sqlRevision.current
    const request = ++formatRequestSeq.current
    const result = await formatSql(text)
    if (request !== formatRequestSeq.current || revision !== sqlRevision.current) return
    if (!result.ok) {
      onError(result.error)
      return
    }
    setSql(result.sql)
  }, [onError, setSql])

  const active = results[activeResult]
  const filteredRows = useMemo(() => {
    if (!active) return []
    const query = debouncedResultSearch.trim().toLowerCase()
    if (!query) return active.rows
    return active.rows.filter((row) => active.columns.some((_, index) => {
      const value = row[index]
      return value !== null && value !== undefined && String(value).toLowerCase().includes(query)
    }))
  }, [active, debouncedResultSearch])

  const selectResult = (index: number) => {
    setActiveResult(index)
    setResultSearch('')
    setDebouncedResultSearch('')
    setDetailRow(null)
    setSelectedRows(new Set())
  }

  const selectDetailRow = useCallback((index: number) => setDetailRow(index), [])

  const openSaveQuery = (item?: SavedQuery) => {
    setEditingSaved(item ?? null)
    setSaveName(item?.name ?? '')
    setSaveNamespace(item?.namespace ?? '')
    setSaveParameters(Object.fromEntries(placeholders.map((name) => [
      name,
      String(placeholderValues[name] ?? item?.parameters?.[name] ?? ''),
    ])))
    setSavedOpen(false)
    setSaveOpen(true)
  }

  const openSavedQuery = (item: SavedQuery) => {
    setSql(item.sql)
    setPlaceholderValues(Object.fromEntries(findPlaceholders(item.sql).map((name) => [name, item.parameters?.[name] ?? ''])))
    setSavedOpen(false)
  }

  const toggleSavedFavorite = (item: SavedQuery) => {
    commitSaved(saved.map((entry) => entry.id === item.id ? { ...entry, isFavorite: !entry.isFavorite } : entry))
  }

  const saveQuery = async () => {
    if (!saveName.trim() || !sql.trim()) return
    if (sql.length > MAX_SAVED_SQL_LENGTH) {
      onError(t('development.database.query.library_invalid'))
      return
    }
    const queryNamespace = saveNamespace.trim().slice(0, SAVED_QUERY_NAMESPACE_MAX_CHARS) || 'default'
    const name = saveName.trim().slice(0, SAVED_QUERY_NAME_MAX_CHARS)
    const parameters = parameterTemplate(saveParameters, sql)
    try {
      if (isLocal) {
        const now = Date.now()
        const item: SavedQuery = editingSaved
          ? { ...editingSaved, name, sql, namespace: queryNamespace, updatedAt: now }
          : { id: `local-${now}`, connectionId, name, sql, namespace: queryNamespace, updatedAt: now }
        const withMetadata = withSavedQueryMetadata(item, parameters, editingSaved?.isFavorite ?? false)
        const next = editingSaved
          ? saved.map((entry) => entry.id === withMetadata.id ? withMetadata : entry)
          : [...saved, withMetadata]
        commitSaved(next)
      } else if (editingSaved) {
        const updated = await updateSavedQuery(editingSaved.id, { name, sql, namespace: queryNamespace })
        const withMetadata = withSavedQueryMetadata(updated, parameters, editingSaved.isFavorite ?? false)
        commitSaved(saved.map((entry) => entry.id === withMetadata.id ? withMetadata : entry))
      } else {
        const created = await createSavedQuery({ connectionId, name, sql, namespace: queryNamespace })
        const withMetadata = withSavedQueryMetadata(created, parameters)
        commitSaved([withMetadata, ...saved])
      }
      setSaveOpen(false)
      setEditingSaved(null)
      setSaveName('')
      setSaveNamespace('')
      setSaveParameters({})
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const removeSaved = async (item: SavedQuery) => {
    const ok = await confirm({
      title: t('development.database.query.delete_saved_title', { name: item.name }),
      description: t('development.database.query.delete_saved_description'),
      confirmLabel: t('development.database.query.delete_saved_confirm'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      if (!isLocal) await deleteSavedQuery(item.id)
      const next = saved.filter((entry) => entry.id !== item.id)
      commitSaved(next)
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const renameGroup = async (oldName: string, value: string) => {
    const nextName = value.trim() || 'default'
    if (nextName === oldName) return
    try {
      if (isLocal) {
        const next = saved.map((entry) => (entry.namespace || 'default') === oldName ? { ...entry, namespace: nextName } : entry)
        commitSaved(next)
      } else {
        let next = saved
        for (const entry of saved.filter((item) => (item.namespace || 'default') === oldName)) {
          const updated = await updateSavedQuery(entry.id, { namespace: nextName })
          next = next.map((item) => item.id === updated.id ? withSavedQueryMetadata(updated, item.parameters ?? {}, item.isFavorite ?? false) : item)
        }
        commitSaved(next)
      }
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      setRenameNamespace(null)
    }
  }

  const deleteGroup = async (name: string) => {
    setGroupConfirm(true)
    const ok = await confirm({
      title: t('development.database.query.delete_group_title', { name }),
      description: t('development.database.query.delete_group_description'),
      confirmLabel: t('development.database.query.delete_group'),
      tone: 'danger',
    })
    setGroupConfirm(false)
    if (!ok) return
    try {
      if (isLocal) {
        commitSaved(saved.filter((entry) => (entry.namespace || 'default') !== name))
      } else {
        for (const entry of saved.filter((item) => (item.namespace || 'default') === name)) await deleteSavedQuery(entry.id)
        commitSaved(saved.filter((entry) => (entry.namespace || 'default') !== name))
      }
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const saveHistoryLimit = async () => {
    if (settingsSaving.current) return
    if (historyLimited < 5 || historyLimited > 500) {
      onError(t('development.database.query.history_limit_range'))
      return
    }
    settingsSaving.current = true
    try {
      await updateSettings(historyLimited)
      if (!isLocal) {
        const entries = await listHistory(connectionId)
        setHistory(entries)
      } else {
        const next = history.slice(0, historyLimited)
        setHistory(next)
        writeJsonPreference(`${LOCAL_HISTORY_PREFIX}${connectionId}`, next)
      }
      setSettingsOpen(false)
    } catch (cause) {
      onError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      settingsSaving.current = false
    }
  }

  const insertSql = (text: string) => {
    const cleaned = text.replace(/^```(?:sql)?\s*/i, '').replace(/\s*```\s*$/, '').trim()
    if (!cleaned) return
    setSql((current) => {
      const base = current.trim()
      if (!base) return `${cleaned};`
      return `${base}${base.endsWith(';') ? '' : ';'}\n\n${cleaned};`
    })
  }

  const filteredHistory = history.filter((entry) => entry.query.toLowerCase().includes(historySearch.trim().toLowerCase()))
  const groups = useMemo(() => {
    const map = new Map<string, SavedQuery[]>()
    for (const entry of saved) {
      const name = entry.namespace || 'default'
      map.set(name, [...(map.get(name) ?? []), entry])
    }
    return [...map.entries()]
      .toSorted(([left], [right]) => left.localeCompare(right, undefined, { sensitivity: 'base' }))
      .map(([name, items]) => [
        name,
        items.toSorted((left, right) => {
          if (Boolean(left.isFavorite) !== Boolean(right.isFavorite)) return left.isFavorite ? -1 : 1
          if (left.updatedAt !== right.updatedAt) return right.updatedAt - left.updatedAt
          return left.name.localeCompare(right.name, undefined, { sensitivity: 'base' })
        }),
      ] as const)
  }, [saved])

  const detail = detailRow !== null ? filteredRows[detailRow] : null
  const rowsRead = metaCount(active?.meta?.rows_read)
  const rowsWritten = metaCount(active?.meta?.rows_written)
  const changes = metaCount(active?.meta?.changes) ?? (typeof active?.rowsAffected === 'number' ? metaCount(active.rowsAffected) : null)
  const queryInsights = useMemo(() => active
    ? buildQueryInsights(active, executedSql, active && isExplainPlanResult(active.columns) ? toExplainPlanRows(active.rows) : [])
    : null, [active, executedSql])

  const sidePanelControls = sidePanel ? (
    <div className="flex h-10 shrink-0 items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2">
      <Segmented
        value={sidePanel}
        onChange={(value: 'ai' | 'agent') => setSidePanel(value)}
        label={t('development.database.query.ai_mode')}
        options={[
          { value: 'ai', label: t('development.database.query.ai') },
          { value: 'agent', label: t('development.database.query.agent') },
        ]}
        size="sm"
        className="min-w-0 flex-1"
      />
      {!isMobile && (
        <IconButton label={t('development.database.query.close_sidebar')} size="sm" onClick={() => setSidePanel(null)}>
          <X size={14} />
        </IconButton>
      )}
    </div>
  ) : null

  const sidePanelContent = (
    <div className="min-h-0 flex-1">
      {panelVisited.ai && (
        <div className={sidePanel === 'ai' ? 'h-full' : 'hidden'}>
          <AiSqlPanel
            tables={aiTables}
            currentSql={sql}
            onInsert={insertSql}
            onError={onError}
            className="h-full"
          />
        </div>
      )}
      {panelVisited.agent && (
        <div className={sidePanel === 'agent' ? 'h-full' : 'hidden'}>
          <AgentPanel className="h-full" onToolComplete={onSchemaChanged} writesBlocked={writesBlocked} />
        </div>
      )}
    </div>
  )

  return <QueryTabView execute={execute} running={running} sql={sql} capabilityLimitReason={capabilityLimitReason} capabilityReasonId={capabilityReasonId} statementCount={statementCount} explain={explain} queryAbort={queryAbort} canCancelQuery={canCancelQuery} cancelReasonId={cancelReasonId} cancelUnavailableReason={cancelUnavailableReason} setSidePanel={setSidePanel} sidePanel={sidePanel} setRestoreOpen={setRestoreOpen} moreAnchor={moreAnchor} setMoreOpen={setMoreOpen} moreOpen={moreOpen} sqlIsWrite={sqlIsWrite} openSaveQuery={openSaveQuery} snapshotCode={snapshotCode} results={results} setChartOpen={setChartOpen} setPeekOpen={setPeekOpen} format={format} setSnippetsOpen={setSnippetsOpen} clearResults={clearResults} setHistoryOpen={setHistoryOpen} setSavedOpen={setSavedOpen} setSql={setSql} namespace={namespace} setCursor={setCursor} insertRequest={insertRequest} cursor={cursor} diagnostics={diagnostics} placeholders={placeholders} placeholderValues={placeholderValues} setPlaceholderValues={setPlaceholderValues} progress={progress} error={error} activeResult={activeResult} selectResult={selectResult} active={active} setSqlOpen={setSqlOpen} sqlOpen={sqlOpen} filteredRows={filteredRows} executedSql={executedSql} selectedRows={selectedRows} maskSensitive={maskSensitive} capabilities={capabilities} queryInsights={queryInsights} rowsRead={rowsRead} rowsWritten={rowsWritten} changes={changes} chartOpen={chartOpen} resultSearch={resultSearch} setResultSearch={setResultSearch} setSelectedRows={setSelectedRows} setDetailRow={setDetailRow} detailRow={detailRow} selectDetailRow={selectDetailRow} connectionId={connectionId} snippetsOpen={snippetsOpen} snippetSeq={snippetSeq} setInsertRequest={setInsertRequest} peekOpen={peekOpen} schemaModel={schemaModel} onOpenSql={onOpenSql} detail={detail} isMobile={isMobile} anyPanelMounted={anyPanelMounted} sidePanelControls={sidePanelControls} sidePanelContent={sidePanelContent} historyOpen={historyOpen} settingsOpen={settingsOpen} historySearch={historySearch} setHistorySearch={setHistorySearch} history={history} filteredHistory={filteredHistory} isLocal={isLocal} onError={onError} setHistory={setHistory} setSettingsOpen={setSettingsOpen} savedOpen={savedOpen} saveOpen={saveOpen} renameNamespace={renameNamespace} groupConfirm={groupConfirm} groups={groups} saved={saved} libraryInput={libraryInput} setRenameNamespace={setRenameNamespace} deleteGroup={deleteGroup} openSavedQuery={openSavedQuery} toggleSavedFavorite={toggleSavedFavorite} removeSaved={removeSaved} exportLibrary={exportLibrary} importLibrary={importLibrary} setSaveOpen={setSaveOpen} editingSaved={editingSaved} saveName={saveName} setSaveName={setSaveName} saveNamespace={saveNamespace} setSaveNamespace={setSaveNamespace} saveParameters={saveParameters} setSaveParameters={setSaveParameters} saveQuery={saveQuery} renameGroup={renameGroup} historyLimited={historyLimited} setHistoryLimited={setHistoryLimited} saveHistoryLimit={saveHistoryLimit} restoreOpen={restoreOpen} driver={driver} ensureWritable={ensureWritable} onSchemaChanged={onSchemaChanged} />;
}
