import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Bookmark,
  Blocks,
  Eraser,
  FolderPen,
  History,
  Loader2,
  MoreHorizontal,
  Play,
  Save,
  Search,
  Settings,
  Sparkles,
  Square,
  Star,
  Trash2,
  BarChart3,
  Camera,
  Code2,
  Download,
  FileUp,
  Table2,
  Upload,
  Wand2,
  X,
} from 'lucide-react'
import type { DatabaseCapabilities, QueryHistoryEntry, QueryResult, SavedQuery, SchemaModel } from '@shared/development/database/types'
import { HISTORY_LIMIT_MAX, MAX_SAVED_QUERIES, MAX_SAVED_SQL_LENGTH, MAX_TRANSACTION_STATEMENTS } from '@shared/development/database/types'
import { utf8ByteLength } from '@shared/text-utils'
import { splitSqlStatements, isWriteSql, isDestructiveSql, isSchemaChangeSql } from '@shared/development/database/sql-utils'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { useUi } from '../../../store/ui'
import { cn } from '../../../lib/cn'
import { t } from '../../../lib/i18n'
import { Button, IconButton } from '../../../components/primitives'
import { Input, Field, Segmented } from '../../../components/form'
import { Drawer, Menu, Modal, confirm } from '../../../components/overlay'
import { useMediaQuery } from '../../../lib/hooks'
import { ApiError } from '../../../lib/api'
import { ToolbarPanel } from './ToolbarPanel'
import { SqlEditor } from './SqlEditor'
import { ResultGrid } from './ResultGrid'
import { RowDetailPanel } from './RowDetailPanel'
import { ExportPanel } from './ExportPanel'
import { DatabaseDumpDialog } from './DatabaseDumpDialog'
import { downloadBlob, downloadTextFile } from './export-utils'
import { StructurePeekDialog } from './StructurePeekDialog'
import { ResultChart } from './ResultChart'
import { diagnoseSql } from './sql-diagnostics'
import { canvasToPngBlob, renderCodeSnapshot } from './snapshot'
import { AggregatePanel } from './AggregatePanel'
import { ExplainPlanView, isExplainPlanResult, toExplainPlanRows } from './ExplainPlanView'
import { AiSqlPanel } from './AiSqlPanel'
import { AgentPanel } from './AgentPanel'
import { getDatabaseCapabilities, isAbortError, type StudioDriver } from './drivers'
import { databaseCapabilityReason } from './capability-text'
import { useQueryExecution } from './use-query-execution'
import { buildQueryInsights } from './query-insights'
import { readJsonPreference, writeJsonPreference } from './preferences'
import { bindPlaceholders, bindSqlStatements, findPlaceholders, type PlaceholderValues } from './placeholders'
import { formatSql } from './format-sql'
import { SQL_SNIPPETS } from './snippets'
import {
  clearHistory,
  createSavedQuery,
  deleteSavedQuery,
  describeError,
  listHistory,
  listSavedQueries,
  runBatch,
  updateSavedQuery,
  getSettings,
  updateSettings,
  MAX_BATCH_STATEMENTS,
} from './api'

const LOCAL_HISTORY_PREFIX = 'inkstone.development.database.history.'
const LOCAL_SAVED_PREFIX = 'inkstone.development.database.saved.'
const LOCAL_SAVED_METADATA_PREFIX = 'inkstone.development.database.saved-metadata.'

/** Drops the local history and saved-query metadata of a connection that no longer exists. */
export function clearLocalQueryStorage(connectionId: string): void {
  for (const prefix of [LOCAL_HISTORY_PREFIX, LOCAL_SAVED_PREFIX, LOCAL_SAVED_METADATA_PREFIX]) {
    try {
      localStorage.removeItem(`${prefix}${connectionId}`)
    } catch (error) {
      console.warn('[inkstone] Local query storage could not be removed', prefix, error)
    }
  }
}
const SAVED_QUERY_NAME_MAX_CHARS = 100
const SAVED_QUERY_NAMESPACE_MAX_CHARS = 50
const SAVED_QUERY_PARAMETER_MAX_CHARS = 4_096
const SAVED_QUERY_ID_MAX_CHARS = 200
const SAVED_QUERY_IMPORT_MAX_BYTES = MAX_SAVED_SQL_LENGTH * MAX_SAVED_QUERIES * 2 + 64 * 1024

type SavedParameterTemplate = Record<string, string>

interface SavedQueryMetadata {
  parameters?: SavedParameterTemplate
  isFavorite?: boolean
}

type SavedQueryMetadataMap = Record<string, SavedQueryMetadata>

interface ImportedSavedQuery {
  name: string
  sql: string
  namespace: string
  parameters: SavedParameterTemplate
  isFavorite: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function savedText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function parameterTemplate(value: unknown, sql: string): SavedParameterTemplate {
  if (!isRecord(value)) return {}
  const template: SavedParameterTemplate = Object.create(null) as SavedParameterTemplate
  for (const name of findPlaceholders(sql)) {
    const parameter = value[name]
    if (typeof parameter === 'string') template[name] = parameter.slice(0, SAVED_QUERY_PARAMETER_MAX_CHARS)
  }
  return template
}

function savedQueryEntry(value: unknown, connectionId: string): SavedQuery | null {
  if (!isRecord(value)) return null
  const id = savedText(value.id, SAVED_QUERY_ID_MAX_CHARS)
  const name = savedText(value.name, SAVED_QUERY_NAME_MAX_CHARS)
  const sql = typeof value.sql === 'string' ? value.sql : ''
  if (!id || !name || !sql.trim() || sql.length > MAX_SAVED_SQL_LENGTH) return null
  const parameters = parameterTemplate(value.parameters, sql)
  return {
    id,
    connectionId,
    name,
    sql,
    namespace: savedText(value.namespace, SAVED_QUERY_NAMESPACE_MAX_CHARS) || 'default',
    updatedAt: typeof value.updatedAt === 'number' && Number.isFinite(value.updatedAt) ? Math.max(0, value.updatedAt) : 0,
    ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
    ...(value.isFavorite === true ? { isFavorite: true } : {}),
  }
}

function readSavedQueryMetadata(connectionId: string): SavedQueryMetadataMap {
  const value = readJsonPreference<unknown>(`${LOCAL_SAVED_METADATA_PREFIX}${connectionId}`, {})
  if (!isRecord(value)) return {}
  const metadata: SavedQueryMetadataMap = Object.create(null) as SavedQueryMetadataMap
  for (const [id, entry] of Object.entries(value)) {
    if (!id || id.length > SAVED_QUERY_ID_MAX_CHARS || !isRecord(entry)) continue
    const parameters: SavedParameterTemplate = Object.create(null) as SavedParameterTemplate
    if (isRecord(entry.parameters)) {
      for (const [name, parameter] of Object.entries(entry.parameters)) {
        if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) && typeof parameter === 'string') {
          parameters[name] = parameter.slice(0, SAVED_QUERY_PARAMETER_MAX_CHARS)
        }
      }
    }
    metadata[id] = {
      ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
      ...(entry.isFavorite === true ? { isFavorite: true } : {}),
    }
  }
  return metadata
}

function savedQueryMetadata(entries: SavedQuery[]): SavedQueryMetadataMap {
  const metadata: SavedQueryMetadataMap = Object.create(null) as SavedQueryMetadataMap
  for (const entry of entries) {
    const parameters = parameterTemplate(entry.parameters, entry.sql)
    metadata[entry.id] = {
      ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
      ...(entry.isFavorite ? { isFavorite: true } : {}),
    }
  }
  return metadata
}

function mergeSavedQueryMetadata(entries: SavedQuery[], metadata: SavedQueryMetadataMap): SavedQuery[] {
  return entries.map((entry) => {
    const preferences = metadata[entry.id]
    const parameters = parameterTemplate(preferences?.parameters, entry.sql)
    return {
      ...entry,
      ...(Object.keys(parameters).length > 0 ? { parameters } : {}),
      ...(preferences?.isFavorite ? { isFavorite: true } : {}),
    }
  })
}

function withSavedQueryMetadata(entry: SavedQuery, parameters: SavedParameterTemplate, isFavorite = false): SavedQuery {
  const template = parameterTemplate(parameters, entry.sql)
  const next = { ...entry }
  if (Object.keys(template).length > 0) next.parameters = template
  else delete next.parameters
  if (isFavorite) next.isFavorite = true
  else delete next.isFavorite
  return next
}

function savedQueryKey(name: string, namespace: string): string {
  return `${namespace.trim().toLowerCase()}\u0000${name.trim().toLowerCase()}`
}

function historyEntry(value: unknown): QueryHistoryEntry {
  if (typeof value === 'string') {
    return { id: `local-${value.length}`, connectionId: 'local', query: value, executedAt: 0, durationMs: 0, error: null }
  }
  const entry = value as Partial<QueryHistoryEntry>
  return {
    id: entry.id ?? `local-${entry.executedAt ?? 0}`,
    connectionId: entry.connectionId ?? 'local',
    query: entry.query ?? '',
    executedAt: entry.executedAt ?? 0,
    durationMs: entry.durationMs ?? 0,
    error: entry.error ?? null,
  }
}

function resultTableName(sql: string): string | null {
  const match = sql.match(/\bfrom\s+("(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[A-Za-z_][A-Za-z0-9_$]*)/i)
  if (!match?.[1]) return null
  return match[1].replace(/^"|"$/g, '').replace(/^`|`$/g, '').replace(/^\[|\]$/g, '')
}

function metaCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null
}

function formatByteLimit(bytes: number): string {
  return bytes % 1024 === 0 ? `${bytes / 1024} KB` : `${bytes.toLocaleString()} bytes`
}

function queryLimitReason(
  capabilities: DatabaseCapabilities,
  label: string,
  maxSqlBytes: number,
  maxParameters: number,
): string | null {
  if (maxSqlBytes > capabilities.maxSqlBytes) {
    return `${label} SQL exceeds the ${formatByteLimit(capabilities.maxSqlBytes)} per-statement limit (${maxSqlBytes.toLocaleString()} bytes).`
  }
  if (maxParameters > capabilities.maxParameters) {
    return `${label} SQL exceeds the ${capabilities.maxParameters.toLocaleString()} parameter per-statement limit (${maxParameters.toLocaleString()} parameters).`
  }
  return null
}

export interface QueryDraftState {
  sql: string
  dirty: boolean
  revision: number
}

function queryCancellationMessage(cause: unknown, canCancel: boolean, unavailableReason?: string): string {
  const cancelled = t('tasks.edit_cancelled')
  if (canCancel) return cancelled
  const reason = isAbortError(cause) && cause.message.includes('main-thread')
    ? t('development.database.capability.cancel_sqlite')
    : unavailableReason
  return reason ? `${cancelled} — ${reason}` : cancelled
}

export interface QueryTabProps {
  driver: StudioDriver
  connectionId: string
  connectionType: 'd1' | 'turso' | 'sqlite'
  schemaModel: SchemaModel
  initialSql?: string
  initialDirty?: boolean
  active?: boolean
  writesBlocked?: boolean
  /** Masks password/token columns in the result grid and exports when on. */
  maskSensitive?: boolean
  onDraftChange?: (sql: string) => void
  onDraftStateChange?: (state: QueryDraftState) => void
  onSchemaChanged?: () => void
  ensureWritable?: () => Promise<boolean>
  onOpenSql?: (sql: string) => void
  onSqlChange?: (sql: string) => void
  onError: (message: string) => void
}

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

  const pushHistory = useCallback((text: string, durationMs: number, failure: string | null) => {
    const entry: QueryHistoryEntry = {
      id: `local-${Date.now()}`,
      connectionId,
      query: text,
      executedAt: Date.now(),
      durationMs,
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
      pushHistory(target, Date.now() - startedAt, null)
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

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex min-h-40 shrink-0 flex-col border-b border-[var(--border-subtle)]">
          <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1">
            <Button
              size="sm"
              onClick={() => void execute()}
              disabled={running || !sql.trim() || Boolean(capabilityLimitReason)}
              aria-describedby={capabilityLimitReason ? capabilityReasonId : undefined}
              title={capabilityLimitReason ?? undefined}
            >
              {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
              {statementCount > 1 ? t('development.database.query.run_all') : t('development.database.query.run')}
            </Button>
            <Button
              variant="secondary"
              size="sm"
              onClick={() => void explain()}
              disabled={running || !sql.trim() || Boolean(capabilityLimitReason)}
              aria-describedby={capabilityLimitReason ? capabilityReasonId : undefined}
              title={capabilityLimitReason ?? undefined}
            >
              {t('development.database.query.explain')}
            </Button>
            {running && (
              <>
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => queryAbort.current?.abort()}
                  disabled={!canCancelQuery}
                  aria-describedby={canCancelQuery ? undefined : cancelReasonId}
                  title={canCancelQuery ? undefined : cancelUnavailableReason}
                >
                  <Square size={13} />
                  {t('development.database.query.file_stop')}
                </Button>
                {!canCancelQuery && (
                  <span
                    id={cancelReasonId}
                    role="status"
                    className="max-w-64 text-[length:var(--text-11)] leading-relaxed text-[var(--danger)]"
                  >
                    {cancelUnavailableReason}
                  </span>
                )}
              </>
            )}
            <Button variant="secondary" size="sm" onClick={() => setSidePanel((current) => current ? null : 'ai')} aria-pressed={sidePanel !== null}>
              <Sparkles size={14} />
              {t('development.database.query.ai')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => setRestoreOpen(true)} title={t('development.database.query.run_file')} disabled={running}>
              <FileUp size={14} />
              {t('development.database.query.run_file')}
            </Button>
            <Button ref={moreAnchor} variant="secondary" size="sm" onClick={() => setMoreOpen((value) => !value)} aria-haspopup="menu" aria-expanded={moreOpen}>
              <MoreHorizontal size={14} />
              {t('development.database.query.more')}
            </Button>
            <div className="flex-1" />
            {!sqlIsWrite && sql.trim() && (
              <span className="hidden text-[length:var(--text-11)] text-[var(--text-tertiary)] sm:inline">{t('development.database.query.read_only')}</span>
            )}
            <Button variant="secondary" size="sm" onClick={() => openSaveQuery()}>
              <Save size={14} />
              {t('development.database.query.save')}
            </Button>
          </div>
          {capabilityLimitReason && (
            <p
              id={capabilityReasonId}
              role="alert"
              className="shrink-0 border-b border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-11)] leading-relaxed text-[var(--danger)]"
            >
              {capabilityLimitReason}
            </p>
          )}
          <Menu
            anchor={moreAnchor}
            open={moreOpen}
            onClose={() => setMoreOpen(false)}
            label={t('development.database.query.more')}
            items={[
              { id: 'snapshot', label: t('development.database.snapshot.code'), icon: <Camera size={13} />, disabled: !sql.trim(), onSelect: () => { setMoreOpen(false); void snapshotCode() } },
              { id: 'chart', label: t('development.database.chart.title'), icon: <BarChart3 size={13} />, disabled: results.length === 0, onSelect: () => { setMoreOpen(false); setChartOpen((value) => !value) } },
              { id: 'peek', label: t('development.database.query.peek_title'), icon: <Table2 size={13} />, onSelect: () => { setMoreOpen(false); setPeekOpen(true) } },
              { id: 'format', label: t('development.database.query.format'), icon: <Wand2 size={13} />, onSelect: () => { setMoreOpen(false); void format() } },
              { id: 'snippets', label: t('development.database.snippets.title'), icon: <Blocks size={13} />, onSelect: () => { setMoreOpen(false); setSnippetsOpen(true) } },
              { id: 'clear', label: t('development.database.query.clear_results'), icon: <Eraser size={13} />, disabled: results.length === 0, onSelect: () => { setMoreOpen(false); clearResults() } },
              { id: 'history', label: t('development.database.query.history'), icon: <History size={13} />, separatorBefore: true, onSelect: () => { setMoreOpen(false); setHistoryOpen(true) } },
              { id: 'saved', label: t('development.database.query.saved_queries'), icon: <Bookmark size={13} />, onSelect: () => { setMoreOpen(false); setSavedOpen(true) } },
            ]}
          />
          <div className="min-h-28 flex-1">
            <SqlEditor
              value={sql}
              onChange={setSql}
              schema={namespace}
              ariaLabel={t('development.database.query.editor_label')}
              onExecute={(text) => { if (!capabilityLimitReason) void execute(text) }}
              onFormat={() => void format()}
              onCursorChange={(line, column) => setCursor({ line, column })}
              {...(insertRequest ? { insertRequest } : {})}
              className="h-full min-h-0"
            />
          </div>
          <div className="flex shrink-0 items-center gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-0.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            <span className="tabular-nums">{t('development.database.query.line')} {cursor.line}, {t('development.database.query.column')} {cursor.column + 1}</span>
            <div className="flex-1" />
            {diagnostics.length > 0 && (
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] text-[var(--warning)]" role="status">
                {diagnostics.map((diagnostic) => diagnostic.kind === 'missing_table'
                  ? t('development.database.diag.missing_table', { name: diagnostic.name })
                  : t('development.database.diag.unknown_column', { table: diagnostic.table, column: diagnostic.column })).join(' · ')}
              </span>
            )}
            <span className="hidden lg:inline">{t('development.database.query.status_hints')}</span>
          </div>
          {placeholders.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5">
              <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.query.placeholders')}</span>
              {placeholders.map((name) => (
                <label key={name} className="flex items-center gap-1">
                  <span className="font-mono text-[length:var(--text-11)] text-[var(--accent)]">:{name}</span>
                  <Input
                    value={String(placeholderValues[name] ?? '')}
                    onChange={(event) => setPlaceholderValues((current) => ({ ...current, [name]: event.target.value }))}
                    onKeyDown={(event) => { if (isImeComposing(event) || capabilityLimitReason) return; if (isEnterKey(event)) void execute() }}
                    placeholder={t('development.database.query.placeholder_value')}
                    className="h-7 w-36 text-[length:var(--text-11)]"
                  />
                </label>
              ))}
            </div>
          )}
          {progress && (
            <div className="flex shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1">
              <Loader2 size={12} className="animate-spin text-[var(--accent)]" />
              <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {t('development.database.query.executing', { current: progress.current, total: progress.total })}
              </span>
              <div className="h-1 flex-1 overflow-hidden rounded-full bg-[var(--bg-inset)]">
                <div className="h-full rounded-full bg-[var(--accent)] transition-all" style={{ width: `${(progress.current / progress.total) * 100}%` }} />
              </div>
            </div>
          )}
        </div>

        <div className="flex min-h-0 flex-1 flex-col">
          {error && <div role="alert" className="shrink-0 border-b border-[var(--danger)]/30 bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-12)] text-[var(--danger)]">{error}</div>}
          {results.length > 0 && (
            <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1">
              <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
                {results.map((result, index) => (
                  <Button
                    key={index}
                    variant={index === activeResult ? 'primary' : 'ghost'}
                    size="sm"
                    onClick={() => selectResult(index)}
                    aria-pressed={index === activeResult}
                    title={t('development.database.query.result_meta', {
                      n: index + 1,
                      rows: result.rows.length,
                      ms: result.durationMs,
                    })}
                  >
                    {t('development.database.query.result', { n: index + 1 })}
                    <span className="ml-1 opacity-70">{result.columns.length} {t('development.database.query.cols')}</span>
                    {result.rows.length > 0 && <span className="ml-1 opacity-70">{t('development.database.query.result_rows', { count: result.rows.length })}</span>}
                    <span className="ml-1 tabular-nums opacity-60">{result.durationMs}{t('development.database.query.ms')}</span>
                    {typeof result.rowsAffected === 'number' && result.rowsAffected > 0 && <span className="ml-1 opacity-70">{t('development.database.query.affected', { count: result.rowsAffected })}</span>}
                  </Button>
                ))}
              </div>
              {active && (
                <Button variant="secondary" size="sm" onClick={() => setSqlOpen((value) => !value)} aria-pressed={sqlOpen}>
                  <Code2 size={14} />
                  {t('development.database.grid.show_sql')}
                </Button>
              )}
              {active && <ExportPanel columns={active.columns} rows={filteredRows} pageRows={active.rows} tableName={resultTableName(executedSql) ?? t('development.database.query.result_name', { n: activeResult + 1 })} selectedRows={selectedRows} truncated={Boolean(active.truncated)} maskSensitive={maskSensitive} />}
              {active && <AggregatePanel columns={active.columns} rows={filteredRows} selectedRows={selectedRows} />}
              {active?.truncated && (
                <span className="shrink-0 rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--warning)]">
                  {t('development.database.query.truncated', { rows: capabilities.maxResultRows, size: capabilities.maxResultBytes / (1024 * 1024) })}
                </span>
              )}
              {queryInsights?.slow && (
                <span role="status" className="shrink-0 rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--warning)]">
                  {t('development.database.query.slow')}
                </span>
              )}
              {active && (
                <span data-query-metrics className="shrink-0 pl-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {filteredRows.length.toLocaleString()} {t('development.database.query.rows')} · {active.durationMs}{t('development.database.query.ms')}
                  {rowsRead !== null && <> · {t('development.database.query.rows_read', { count: rowsRead })}</>}
                  {rowsWritten !== null && <> · {t('development.database.query.rows_written', { count: rowsWritten })}</>}
                  {changes !== null && <> · {t('development.database.query.affected', { count: changes })}</>}
                </span>
              )}
            </div>
          )}
          {sqlOpen && executedSql && (
            <div className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5">
              <pre className="max-h-32 overflow-auto font-mono text-[length:var(--text-11)] leading-relaxed text-[var(--text-secondary)] whitespace-pre-wrap break-all">{executedSql}</pre>
            </div>
          )}
          {chartOpen && active && (
            <div className="h-64 shrink-0 overflow-hidden border-b border-[var(--border-subtle)] bg-[var(--bg-base)]">
              <ResultChart columns={active.columns} rows={filteredRows} className="h-full" />
            </div>
          )}
          {active && (
            <div className="flex shrink-0 items-center gap-1.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1.5">
              <div className="relative min-w-0 flex-1">
                <Search size={13} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
                <Input
                  value={resultSearch}
                  onChange={(event) => {
                    setResultSearch(event.target.value)
                    setSelectedRows(new Set())
                    setDetailRow(null)
                  }}
                  onKeyDown={(event) => { if (isImeComposing(event)) return; if (event.key === 'Escape') setResultSearch('') }}
                  placeholder={t('development.database.query.search_result', { n: activeResult + 1, cols: active.columns.length })}
                  className="h-8 pl-8 pr-8 text-[length:var(--text-11)]"
                />
                {resultSearch && (
                  <button type="button" onClick={() => setResultSearch('')} aria-label={t('development.database.common.clear')} className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-tertiary)]">
                    <X size={12} />
                  </button>
                )}
              </div>
            </div>
          )}
          <div className="relative min-h-0 flex-1">
            <div className="absolute inset-0">
              {active ? (
                isExplainPlanResult(active.columns) ? (
                  <ExplainPlanView rows={toExplainPlanRows(active.rows)} sql={executedSql} className="h-full" />
                ) : (
                  <ResultGrid
                    columns={active.columns}
                    rows={filteredRows}
                    selectedRows={selectedRows}
                    onSelectionChange={setSelectedRows}
                    selectedRow={detailRow}
                    onRowClick={selectDetailRow}
                    layoutKey={`query:${connectionId}`}
                    maskSensitive={maskSensitive}
                  />
                )
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                  <span>{running ? t('development.database.query.executing_hint') : t('development.database.query.result_placeholder')}</span>
                  {!running && (
                    <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                      {t('development.database.query.row_cap', { rows: capabilities.maxResultRows, size: capabilities.maxResultBytes / (1024 * 1024) })}
                    </span>
                  )}
                </div>
              )}
            </div>
            <Modal
              open={snippetsOpen}
              onClose={() => setSnippetsOpen(false)}
              title={t('development.database.snippets.title')}
              description={t('development.database.snippets.description')}
              width={560}
            >
              <ul className="space-y-1">
                {SQL_SNIPPETS.map((snippet) => (
                  <li key={snippet.id}>
                    <button
                      type="button"
                      data-snippet-id={snippet.id}
                      onClick={() => {
                        snippetSeq.current += 1
                        setInsertRequest({ text: snippet.sql, nonce: snippetSeq.current })
                        setSnippetsOpen(false)
                      }}
                      className="w-full rounded-[var(--r-md)] border border-[var(--border-subtle)] px-2.5 py-2 text-left hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]"
                    >
                      <span className="block text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t(snippet.labelKey)}</span>
                      <span className="block text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t(snippet.descriptionKey)}</span>
                      <pre className="mt-1 overflow-hidden font-mono text-[length:var(--text-10)] leading-relaxed text-[var(--text-quaternary)]">{snippet.sql}</pre>
                    </button>
                  </li>
                ))}
              </ul>
            </Modal>
            <StructurePeekDialog open={peekOpen} tables={schemaModel.tables} onClose={() => setPeekOpen(false)} onOpenSql={(text) => { if (onOpenSql) onOpenSql(text); else setSql(text) }} />
            {detail !== null && detailRow !== null && (
              <div className="absolute inset-y-0 right-0 z-20 w-[85vw] max-w-sm">
                <RowDetailPanel
                  columns={active?.columns ?? []}
                  row={detail}
                  title={t('development.database.query.row_detail', { n: activeResult + 1, row: detailRow + 1 })}
                  onClose={() => setDetailRow(null)}
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {!isMobile && anyPanelMounted && (
        <aside aria-label={t('development.database.query.ai_panel')} className={cn('relative z-20 w-[360px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-base)]', sidePanel ? 'flex' : 'hidden')}>
          {sidePanelControls}
          {sidePanelContent}
        </aside>
      )}

      <Drawer
        open={isMobile && sidePanel !== null}
        onClose={() => setSidePanel(null)}
        title={t('development.database.query.ai_panel')}
        width={360}
        bodyClassName="flex min-h-0 flex-1 flex-col overflow-hidden p-0"
      >
        {sidePanelControls}
        {sidePanelContent}
      </Drawer>

      <ToolbarPanel open={historyOpen} onClose={() => setHistoryOpen(false)} anchor={moreAnchor} label={t('development.database.query.history')} width={340} suspended={settingsOpen}>
        <div className="mb-2 flex items-center gap-1.5">
          <Input value={historySearch} onChange={(event) => setHistorySearch(event.target.value)} placeholder={t('development.database.query.search_history')} className="h-8 text-[length:var(--text-11)]" />
          <IconButton label={t('development.database.query.history_settings')} size="sm" onClick={() => { setHistoryOpen(false); setSettingsOpen(true) }}>
            <Settings size={13} />
          </IconButton>
        </div>
        <div className="max-h-64 overflow-y-auto">
          {filteredHistory.length === 0 ? (
            <div className="px-1 py-3 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.query.no_history')}</div>
          ) : filteredHistory.map((entry, index) => (
            <button
              key={`${entry.id}-${index}`}
              type="button"
              onClick={() => { setSql(entry.query); setHistoryOpen(false) }}
              className="flex w-full items-center gap-1.5 rounded px-1.5 py-1.5 text-left hover:bg-[var(--bg-hover)]"
            >
              <span className={cn('min-w-0 flex-1 truncate font-mono text-[length:var(--text-11)]', entry.error ? 'text-[var(--danger)]' : 'text-[var(--text-secondary)]')}>
                {entry.query}
              </span>
              {entry.error && (
                <span className="shrink-0 rounded bg-[var(--danger-soft)] px-1 text-[length:var(--text-11)] text-[var(--danger)]" title={entry.error}>
                  {t('development.database.query.history_failed')}
                </span>
              )}
              <span className="shrink-0 tabular-nums text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                {entry.durationMs}{t('development.database.query.ms')}
              </span>
            </button>
          ))}
        </div>
        {history.length > 0 && (
          <Button variant="ghost" size="sm" className="mt-2 w-full justify-start text-[var(--danger)]" onClick={() => { void (async () => {
            const ok = await confirm({
              title: t('development.database.query.clear_history_title'),
              description: t('development.database.query.clear_history_description'),
              confirmLabel: t('development.database.query.clear_history'),
              tone: 'danger',
            })
            if (!ok) return
            if (!isLocal) await clearHistory(connectionId)
            setHistory([])
            if (isLocal) writeJsonPreference(`${LOCAL_HISTORY_PREFIX}${connectionId}`, [])
          })().catch((cause) => onError(cause instanceof Error ? cause.message : String(cause))) }}>
            <Trash2 size={13} />
            {t('development.database.query.clear_history')}
          </Button>
        )}
      </ToolbarPanel>

      <ToolbarPanel open={savedOpen} onClose={() => setSavedOpen(false)} anchor={moreAnchor} label={t('development.database.query.saved_queries')} width={360} suspended={saveOpen || renameNamespace !== null || groupConfirm}>
        {groups.length === 0 ? (
          <div className="px-1 py-3 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.query.no_saved')}</div>
        ) : groups.map(([group, items]) => (
          <div key={group} className="mb-2">
            <div className="flex items-center gap-1 px-1 py-1">
              <span data-saved-namespace={group} className="min-w-0 flex-1 truncate text-[length:var(--text-11)] font-semibold text-[var(--text-tertiary)]">{group} ({items.length})</span>
              <IconButton label={t('development.database.query.rename_group')} size="xs" onClick={() => setRenameNamespace({ old: group, value: group })}>
                <FolderPen size={12} />
              </IconButton>
              <IconButton label={t('development.database.query.delete_group')} size="xs" onClick={() => void deleteGroup(group)}>
                <Trash2 size={12} />
              </IconButton>
            </div>
            {items.map((item) => (
              <div key={item.id} className="flex items-center gap-1">
                <button type="button" data-saved-query-name={item.name} onClick={() => openSavedQuery(item)} className="min-w-0 flex-1 truncate rounded px-1.5 py-1 text-left text-[length:var(--text-11)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]">
                  {item.name}
                </button>
                <IconButton
                  label={item.isFavorite ? t('development.database.app.unfavorite') : t('development.database.app.favorite')}
                  size="xs"
                  onClick={() => toggleSavedFavorite(item)}
                  className={item.isFavorite ? 'text-[var(--warning)]' : undefined}
                >
                  <Star size={12} />
                </IconButton>
                <IconButton label={t('development.database.query.update_saved')} size="xs" onClick={() => openSaveQuery(item)}>
                  <Bookmark size={12} />
                </IconButton>
                <IconButton label={t('development.database.query.delete_saved')} size="xs" onClick={() => void removeSaved(item)}>
                  <Trash2 size={12} />
                </IconButton>
              </div>
            ))}
          </div>
        ))}
        <div className="mt-2 flex gap-1.5 border-t border-[var(--border-subtle)] pt-2">
          <Button variant="ghost" size="sm" disabled={saved.length === 0} onClick={exportLibrary}>
            <Download size={13} />
            {t('development.database.query.library_export')}
          </Button>
          <Button variant="ghost" size="sm" onClick={() => libraryInput.current?.click()}>
            <Upload size={13} />
            {t('development.database.query.library_import')}
          </Button>
          <input ref={libraryInput} type="file" accept=".json" aria-label={t('development.database.query.library_import')} className="hidden" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importLibrary(file) }} />
        </div>
      </ToolbarPanel>

      <Modal
        open={saveOpen}
        onClose={() => setSaveOpen(false)}
        title={editingSaved ? t('development.database.query.update_saved') : t('development.database.query.save_query')}
        width={420}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setSaveOpen(false)}>{t('development.database.common.cancel')}</Button>
            <Button size="sm" onClick={() => void saveQuery()} disabled={!saveName.trim() || !sql.trim()}>{t('development.database.common.save')}</Button>
          </>
        }
      >
        <div className="space-y-3">
          <Field label={t('development.database.query.name')} required>
            <Input value={saveName} onChange={(event) => setSaveName(event.target.value)} maxLength={SAVED_QUERY_NAME_MAX_CHARS} placeholder={t('development.database.query.name_placeholder')} />
          </Field>
          <Field label={t('development.database.query.namespace')}>
            <Input value={saveNamespace} onChange={(event) => setSaveNamespace(event.target.value)} maxLength={SAVED_QUERY_NAMESPACE_MAX_CHARS} placeholder="default" />
          </Field>
          {placeholders.map((name) => (
            <label key={name} className="flex items-center gap-2">
              <span className="w-20 shrink-0 truncate font-mono text-[length:var(--text-11)] text-[var(--accent)]">:{name}</span>
              <Input
                aria-label={`:${name}`}
                value={saveParameters[name] ?? ''}
                onChange={(event) => setSaveParameters((current) => ({ ...current, [name]: event.target.value }))}
                maxLength={SAVED_QUERY_PARAMETER_MAX_CHARS}
                placeholder={t('development.database.query.placeholder_value')}
                className="h-8 text-[length:var(--text-11)]"
              />
            </label>
          ))}
        </div>
      </Modal>

      <Modal
        open={renameNamespace !== null}
        onClose={() => setRenameNamespace(null)}
        title={t('development.database.query.rename_group_title', { name: renameNamespace?.old ?? '' })}
        width={360}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setRenameNamespace(null)}>{t('development.database.common.cancel')}</Button>
            <Button size="sm" onClick={() => { if (renameNamespace) void renameGroup(renameNamespace.old, renameNamespace.value) }}>{t('development.database.query.rename')}</Button>
          </>
        }
      >
        <Input value={renameNamespace?.value ?? ''} onChange={(event) => setRenameNamespace((current) => current ? { ...current, value: event.target.value } : current)} />
      </Modal>

      <Modal
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        title={t('development.database.query.history_settings')}
        width={360}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setSettingsOpen(false)}>{t('development.database.common.cancel')}</Button>
            <Button size="sm" onClick={() => void saveHistoryLimit()}>{t('development.database.common.save')}</Button>
          </>
        }
      >
        <Field label={t('development.database.query.history_limit')} hint={t('development.database.query.history_limit_hint')}>
          <Input type="number" min={5} max={500} value={String(historyLimited)} onChange={(event) => setHistoryLimited(Number(event.target.value))} />
        </Field>
      </Modal>

      <DatabaseDumpDialog
        open={restoreOpen}
        mode="restore"
        driver={driver}
        schema={schemaModel}
        connectionName={driver.label}
        ensureWritable={ensureWritable}
        onSchemaChanged={onSchemaChanged}
        onClose={() => setRestoreOpen(false)}
        onError={onError}
      />
    </div>
  )
}
