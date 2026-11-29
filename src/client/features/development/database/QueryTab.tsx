import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bookmark,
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
import type { QueryHistoryEntry, QueryResult, SavedQuery, SchemaModel } from '@shared/development/database/types'
import { HISTORY_LIMIT_MAX, MAX_QUERY_BYTES, MAX_QUERY_ROWS } from '@shared/development/database/types'
import { splitSqlStatements, isWriteSql, isDestructiveSql, isSchemaChangeSql } from '@shared/development/database/sql-utils'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { useUi } from '../../../store/ui'
import { cn } from '../../../lib/cn'
import { t } from '../../../lib/i18n'
import { Button, IconButton } from '../../../components/primitives'
import { Input, Field, Segmented } from '../../../components/form'
import { Menu, Modal, confirm } from '../../../components/overlay'
import { ApiError } from '../../../lib/api'
import { ToolbarPanel } from './ToolbarPanel'
import { SqlEditor } from './SqlEditor'
import { ResultGrid } from './ResultGrid'
import { RowDetailPanel } from './RowDetailPanel'
import { ExportPanel } from './ExportPanel'
import { downloadBlob, downloadTextFile } from './export-utils'
import { StructurePeekDialog } from './StructurePeekDialog'
import { ResultChart } from './ResultChart'
import { diagnoseSql } from './sql-diagnostics'
import { canvasToPngBlob, renderCodeSnapshot } from './snapshot'
import { AggregatePanel } from './AggregatePanel'
import { ExplainPlanView, isExplainPlanResult, toExplainPlanRows } from './ExplainPlanView'
import { AiSqlPanel } from './AiSqlPanel'
import { AgentPanel } from './AgentPanel'
import type { StudioDriver } from './drivers'
import { bindPlaceholders, bindSqlStatements, findPlaceholders, type PlaceholderValues } from './placeholders'
import { formatSql } from './format-sql'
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

function readLocal<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : fallback
  } catch (error) {
    console.warn('[inkstone] Development database local history could not be read:', error)
    return fallback
  }
}

function writeLocal(key: string, value: unknown): void {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch (error) {
    console.warn('[inkstone] Development database local history could not be saved:', error)
  }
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

export interface QueryTabProps {
  driver: StudioDriver
  connectionId: string
  connectionType: 'd1' | 'turso' | 'sqlite'
  schemaModel: SchemaModel
  initialSql?: string
  active?: boolean
  writesBlocked?: boolean
  onDraftChange?: (sql: string) => void
  onSchemaChanged?: () => void
  ensureWritable?: () => Promise<boolean>
  onOpenSql?: (sql: string) => void
  onSqlChange?: (sql: string) => void
  onError: (message: string) => void
}

export function QueryTab({ driver, connectionId, connectionType, schemaModel, initialSql, active: tabActive = true, writesBlocked = false, onDraftChange, onSchemaChanged, ensureWritable, onOpenSql, onSqlChange, onError }: QueryTabProps) {
  const isLocal = connectionType === 'sqlite'
  const [sql, setSql] = useState(initialSql ?? '')
  const [results, setResults] = useState<QueryResult[]>([])
  const [executedSql, setExecutedSql] = useState('')
  const [activeResult, setActiveResult] = useState(0)
  const [running, setRunning] = useState(false)
  const executionLock = useRef(false)
  const [sqlOpen, setSqlOpen] = useState(false)
  const [peekOpen, setPeekOpen] = useState(false)
  const [chartOpen, setChartOpen] = useState(false)
  const diagnostics = useMemo(() => (sql.trim() && sql.length <= 20_000 ? diagnoseSql(sql, schemaModel) : []), [schemaModel, sql])
  const [fileRunning, setFileRunning] = useState(false)
  const [fileRun, setFileRun] = useState<{ name: string; total: number; done: number; failed: Array<{ index: number; sql: string; message: string }> } | null>(null)
  const fileInput = useRef<HTMLInputElement>(null)
  const libraryInput = useRef<HTMLInputElement>(null)
  const fileCancel = useRef(false)
  const [error, setError] = useState<string | null>(null)
  const [progress, setProgress] = useState<{ current: number; total: number } | null>(null)
  const [cursor, setCursor] = useState({ line: 1, column: 0 })
  const [resultSearch, setResultSearch] = useState('')
  const [debouncedResultSearch, setDebouncedResultSearch] = useState('')
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedResultSearch(resultSearch), 200)
    return () => clearTimeout(timer)
  }, [resultSearch])
  const [detailRow, setDetailRow] = useState<number | null>(null)
  const [selectedRows, setSelectedRows] = useState<Set<number>>(new Set())
  const [history, setHistory] = useState<QueryHistoryEntry[]>([])
  const [saved, setSaved] = useState<SavedQuery[]>([])
  const [historySearch, setHistorySearch] = useState('')
  const [historyOpen, setHistoryOpen] = useState(false)
  const [savedOpen, setSavedOpen] = useState(false)
  const [moreOpen, setMoreOpen] = useState(false)
  const [historyLimited, setHistoryLimited] = useState(30)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [saveOpen, setSaveOpen] = useState(false)
  const [saveName, setSaveName] = useState('')
  const [saveNamespace, setSaveNamespace] = useState('')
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

  const namespace = useMemo(() => {
    const result: Record<string, string[]> = {}
    for (const table of schemaModel.tables) result[table.name] = table.columns.map((column) => column.name)
    return result
  }, [schemaModel])

  const statementCount = useMemo(() => splitSqlStatements(sql).length, [sql])
  const aiTables = useMemo(
    () => schemaModel.tables.map((table) => ({ name: table.name, columns: table.columns.map((column) => ({ name: column.name, type: column.type })) })),
    [schemaModel],
  )

  const placeholders = useMemo(() => findPlaceholders(sql), [sql])

  useEffect(() => {
    setPlaceholderValues((current) => {
      const next: PlaceholderValues = {}
      for (const name of placeholders) next[name] = current[name] ?? ''
      return next
    })
  }, [placeholders])

  useEffect(() => {
    if (!isLocal) {
      void listHistory(connectionId).then(setHistory).catch((cause) => onError(describeError(cause)))
      void listSavedQueries(connectionId).then(setSaved).catch((cause) => onError(describeError(cause)))
    } else {
      setHistory(readLocal<unknown[]>(`${LOCAL_HISTORY_PREFIX}${connectionId}`, []).slice(0, HISTORY_LIMIT_MAX).map(historyEntry))
      setSaved(readLocal<SavedQuery[]>(`${LOCAL_SAVED_PREFIX}${connectionId}`, []))
    }
    void getSettings().then((settings) => setHistoryLimited(settings.historyLimit)).catch((error) => console.warn('[inkstone] Development database history settings could not be read:', error))
  }, [connectionId, isLocal, onError])

  useEffect(() => {
    if (!isLocal) return
    setHistory((current) => current.slice(0, historyLimited))
  }, [historyLimited, isLocal])

  useEffect(() => {
    if (initialSql) setSql(initialSql)
  }, [initialSql])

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
      if (isLocal) writeLocal(`${LOCAL_HISTORY_PREFIX}${connectionId}`, next)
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
    setRunning(true)
    setError(null)
    const startedAt = Date.now()
    let failedAt: number | null = null
    try {
      const next: QueryResult[] = []
      if (!isLocal && statements.length > 1) {
        for (let offset = 0; offset < statements.length; offset += MAX_BATCH_STATEMENTS) {
          const chunk = statements.slice(offset, offset + MAX_BATCH_STATEMENTS)
          setProgress({ current: Math.min(offset + chunk.length, statements.length), total: statements.length })
          try {
            next.push(...await runBatch(connectionId, chunk, true, confirmedProduction))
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
          next.push(await driver.query(statement.sql, statement.params, { recordHistory: true, confirmProduction: confirmedProduction }))
        }
      }
      setResults(next)
      setExecutedSql(target)
      setActiveResult(0)
      setDetailRow(null)
      setSelectedRows(new Set())
      pushHistory(target, Date.now() - startedAt, null)
      if (statements.some((statement) => isSchemaChangeSql(statement.sql))) onSchemaChanged?.()
      if (!isLocal) {
        void listHistory(connectionId).then(setHistory).catch((cause) => console.warn('[inkstone] Development database history could not be re-read:', cause))
      }
    } catch (cause) {
      const message = describeError(cause)
      const detail = failedAt !== null
        ? `${message} — ${t('development.database.query.batch_partial', { n: failedAt })}`
        : message
      if (next.length > 0) {
        setResults(next)
        setExecutedSql(target)
        setActiveResult(0)
      }
      setError(detail)
      pushHistory(target, Date.now() - startedAt, detail)
    } finally {
      setProgress(null)
      setRunning(false)
    }
  }, [connectionId, driver, ensureWritable, isLocal, onError, onSchemaChanged, placeholderValues, pushHistory, sql])

  const execute = useCallback(async (text?: string) => {
    if (executionLock.current) return
    executionLock.current = true
    try {
      await executeUnlocked(text)
    } finally {
      executionLock.current = false
    }
  }, [executeUnlocked])

  const runSqlFile = async (file: File) => {
    if (executionLock.current) return
    executionLock.current = true
    try {
      await runSqlFileUnlocked(file)
    } finally {
      executionLock.current = false
    }
  }

  const runSqlFileUnlocked = async (file: File) => {
    const text = (await file.text()).replace(/^\uFEFF/, '')
    let statements: ReturnType<typeof bindSqlStatements>
    try {
      statements = bindSqlStatements(text, placeholderValues)
    } catch (cause) {
      onError(describeError(cause))
      return
    }
    if (statements.length === 0) {
      onError(t('development.database.query.file_empty'))
      return
    }
    if (statements.some((statement) => isWriteSql(statement.sql))) {
      if (ensureWritable && !(await ensureWritable())) return
      if (statements.some((statement) => isDestructiveSql(statement.sql))) {
        const ok = await confirm({
          title: t('development.database.query.destructive_title'),
          description: t('development.database.query.file_destructive', { count: statements.length }),
          confirmLabel: t('development.database.query.run'),
          tone: 'danger',
        })
        if (!ok) return
      }
    }
    const confirmedProduction = statements.some((statement) => isWriteSql(statement.sql)) && Boolean(ensureWritable)
    fileCancel.current = false
    setFileRunning(true)
    const failed: Array<{ index: number; sql: string; message: string }> = []
    let done = 0
    setFileRun({ name: file.name, total: statements.length, done: 0, failed: [] })
    try {
      for (let index = 0; index < statements.length; index++) {
        if (fileCancel.current) break
        try {
          const statement = statements[index]!
          await driver.query(statement.sql, statement.params, { confirmProduction: confirmedProduction })
        } catch (cause) {
          failed.push({ index: index + 1, sql: statements[index]!.sql.slice(0, 160), message: cause instanceof Error ? cause.message : String(cause) })
        }
        done = index + 1
        setFileRun({ name: file.name, total: statements.length, done, failed: [...failed] })
      }
      if (statements.some((statement) => isSchemaChangeSql(statement.sql))) onSchemaChanged?.()
      useUi.getState().toast({
        title: t('development.database.query.file_done', { count: done - failed.length }),
        ...(failed.length > 0 ? { description: t('development.database.query.file_failed', { count: failed.length }), tone: 'warning' as const } : { tone: 'success' as const }),
      })
    } finally {
      setFileRunning(false)
    }
  }

  const exportLibrary = () => {
    const payload = {
      version: 1,
      exportedAt: new Date().toISOString(),
      queries: saved.map((entry) => ({ name: entry.name, sql: entry.sql, namespace: entry.namespace })),
    }
    downloadTextFile(`saved-queries-${Date.now()}.json`, JSON.stringify(payload, null, 2), 'application/json')
  }

  const importLibrary = async (file: File) => {
    let parsed: unknown
    try {
      parsed = JSON.parse(await file.text())
    } catch {
      onError(t('development.database.query.library_invalid'))
      return
    }
    const entries = Array.isArray((parsed as { queries?: unknown })?.queries) ? (parsed as { queries: unknown[] }).queries : []
    const valid = entries.filter((entry): entry is { name: string; sql: string; namespace?: string } => {
      const record = entry as { name?: unknown; sql?: unknown }
      return typeof record.name === 'string' && record.name.trim().length > 0 && typeof record.sql === 'string'
    })
    if (valid.length === 0) {
      onError(t('development.database.query.library_empty'))
      return
    }
    let created = 0
    let skipped = 0
    try {
      if (isLocal) {
        const now = Date.now()
        const additions: SavedQuery[] = []
        for (const entry of valid) {
          const namespace = typeof entry.namespace === 'string' && entry.namespace ? entry.namespace : 'default'
          if (saved.some((item) => item.name === entry.name && (item.namespace || 'default') === namespace)) {
            skipped += 1
            continue
          }
          additions.push({ id: `local-${now}-${created}`, connectionId, name: entry.name, sql: entry.sql, namespace, updatedAt: now })
          created += 1
        }
        if (additions.length > 0) {
          const next = [...additions, ...saved]
          setSaved(next)
          writeLocal(`${LOCAL_SAVED_PREFIX}${connectionId}`, next)
        }
      } else {
        for (const entry of valid) {
          const namespace = typeof entry.namespace === 'string' && entry.namespace ? entry.namespace : 'default'
          if (saved.some((item) => item.name === entry.name && (item.namespace || 'default') === namespace)) {
            skipped += 1
            continue
          }
          await createSavedQuery({ connectionId, name: entry.name, sql: entry.sql, namespace })
          created += 1
        }
        setSaved(await listSavedQueries(connectionId))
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
    setRunning(true)
    setError(null)
    try {
      const result = await driver.query(`EXPLAIN QUERY PLAN ${statement.sql}`, statement.params, { recordHistory: true })
      setResults([result])
      setActiveResult(0)
      setDetailRow(null)
      setSelectedRows(new Set())
    } catch (cause) {
      setError(describeError(cause))
    } finally {
      setRunning(false)
    }
  }, [driver, placeholderValues, sql])

  const format = useCallback(async () => {
    const result = await formatSql(sql)
    if (!result.ok) {
      onError(result.error)
      return
    }
    setSql(result.sql)
  }, [onError, sql])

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

  const saveQuery = async () => {
    if (!saveName.trim() || !sql.trim()) return
    const queryNamespace = saveNamespace.trim() || 'default'
    try {
      if (isLocal) {
        const now = Date.now()
        const item: SavedQuery = editingSaved
          ? { ...editingSaved, name: saveName.trim(), sql, namespace: queryNamespace, updatedAt: now }
          : { id: `local-${now}`, connectionId, name: saveName.trim(), sql, namespace: queryNamespace, updatedAt: now }
        const next = editingSaved
          ? saved.map((entry) => entry.id === item.id ? item : entry)
          : [...saved, item]
        setSaved(next)
        writeLocal(`${LOCAL_SAVED_PREFIX}${connectionId}`, next)
      } else if (editingSaved) {
        const updated = await updateSavedQuery(editingSaved.id, { name: saveName.trim(), sql, namespace: queryNamespace })
        setSaved((current) => current.map((entry) => entry.id === updated.id ? updated : entry))
      } else {
        const created = await createSavedQuery({ connectionId, name: saveName.trim(), sql, namespace: queryNamespace })
        setSaved((current) => [created, ...current])
      }
      setSaveOpen(false)
      setEditingSaved(null)
      setSaveName('')
      setSaveNamespace('')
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
      setSaved(next)
      if (isLocal) writeLocal(`${LOCAL_SAVED_PREFIX}${connectionId}`, next)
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
        setSaved(next)
        writeLocal(`${LOCAL_SAVED_PREFIX}${connectionId}`, next)
      } else {
        for (const entry of saved.filter((item) => (item.namespace || 'default') === oldName)) {
          const updated = await updateSavedQuery(entry.id, { namespace: nextName })
          setSaved((current) => current.map((item) => item.id === updated.id ? updated : item))
        }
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
        const next = saved.filter((entry) => (entry.namespace || 'default') !== name)
        setSaved(next)
        writeLocal(`${LOCAL_SAVED_PREFIX}${connectionId}`, next)
      } else {
        for (const entry of saved.filter((item) => (item.namespace || 'default') === name)) await deleteSavedQuery(entry.id)
        setSaved((current) => current.filter((entry) => (entry.namespace || 'default') !== name))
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
        writeLocal(`${LOCAL_HISTORY_PREFIX}${connectionId}`, next)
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
    return [...map.entries()].map(
      ([name, items]) => [name, items.toSorted((left, right) => right.updatedAt - left.updatedAt)] as const,
    )
  }, [saved])

  const detail = detailRow !== null ? filteredRows[detailRow] : null

  return (
    <div className="flex h-full min-h-0">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <div className="flex min-h-40 shrink-0 flex-col border-b border-[var(--border-subtle)]">
          <div className="flex shrink-0 flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2 py-1">
            <Button size="sm" onClick={() => void execute()} disabled={running || !sql.trim()}>
              {running ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
              {statementCount > 1 ? t('development.database.query.run_all') : t('development.database.query.run')}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => void explain()} disabled={running || !sql.trim()}>
              {t('development.database.query.explain')}
            </Button>
            <Button variant="secondary" size="sm" onClick={() => setSidePanel((current) => current ? null : 'ai')} aria-pressed={sidePanel !== null}>
              <Sparkles size={14} />
              {t('development.database.query.ai')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => fileInput.current?.click()} title={t('development.database.query.run_file')} disabled={fileRunning}>
              <FileUp size={14} />
              {t('development.database.query.run_file')}
            </Button>
            <input ref={fileInput} type="file" accept=".sql,.txt" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void runSqlFile(file) }} />
            <Button ref={moreAnchor} variant="secondary" size="sm" onClick={() => setMoreOpen((value) => !value)} aria-haspopup="menu" aria-expanded={moreOpen}>
              <MoreHorizontal size={14} />
              {t('development.database.query.more')}
            </Button>
            <div className="flex-1" />
            {!isWriteSql(sql) && sql.trim() && (
              <span className="hidden text-[length:var(--text-11)] text-[var(--text-tertiary)] sm:inline">{t('development.database.query.read_only')}</span>
            )}
            <Button variant="secondary" size="sm" onClick={() => { setEditingSaved(null); setSaveName(''); setSaveNamespace(''); setSaveOpen(true) }}>
              <Save size={14} />
              {t('development.database.query.save')}
            </Button>
          </div>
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
              { id: 'clear', label: t('development.database.query.clear_results'), icon: <Eraser size={13} />, disabled: results.length === 0, onSelect: () => { setMoreOpen(false); setResults([]); setError(null) } },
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
              onExecute={(text) => void execute(text)}
              onFormat={() => void format()}
              onCursorChange={(line, column) => setCursor({ line, column })}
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
            <span className="hidden sm:inline">{t('development.database.query.status_hints')}</span>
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
                    onKeyDown={(event) => { if (isImeComposing(event)) return; if (isEnterKey(event)) void execute() }}
                    placeholder={t('development.database.query.placeholder_value')}
                    className="h-7 w-36 text-[length:var(--text-11)]"
                  />
                </label>
              ))}
            </div>
          )}
          {fileRun && (
            <div className="shrink-0 space-y-1 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5">
              <div className="flex items-center gap-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]" role="status">
                {fileRunning && <Loader2 size={12} className="animate-spin text-[var(--accent)]" />}
                <span className="min-w-0 flex-1 truncate">{t('development.database.query.file_progress', { name: fileRun.name, done: fileRun.done, total: fileRun.total })}</span>
                {fileRunning && (
                  <Button variant="ghost" size="sm" onClick={() => { fileCancel.current = true }}>{t('development.database.query.file_stop')}</Button>
                )}
                {!fileRunning && (
                  <Button variant="ghost" size="sm" onClick={() => setFileRun(null)}>{t('development.database.common.clear')}</Button>
                )}
              </div>
              {fileRun.failed.slice(0, 5).map((failure) => (
                <div key={failure.index} className="truncate text-[length:var(--text-11)] text-[var(--danger)]" title={failure.sql}>
                  #{failure.index} · {failure.message}
                </div>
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
                  <Button key={index} variant={index === activeResult ? 'primary' : 'ghost'} size="sm" onClick={() => selectResult(index)} aria-pressed={index === activeResult}>
                    {t('development.database.query.result', { n: index + 1 })}
                    <span className="ml-1 opacity-70">{result.columns.length} {t('development.database.query.cols')}</span>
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
              {active && <ExportPanel columns={active.columns} rows={filteredRows} tableName={resultTableName(executedSql) ?? t('development.database.query.result_name', { n: activeResult + 1 })} selectedRows={selectedRows} truncated={Boolean(active.truncated)} />}
              {active && <AggregatePanel columns={active.columns} rows={filteredRows} selectedRows={selectedRows} />}
              {active?.truncated && (
                <span className="shrink-0 rounded bg-[var(--warning-soft)] px-1.5 py-0.5 text-[length:var(--text-11)] text-[var(--warning)]">
                  {t('development.database.query.truncated', { rows: MAX_QUERY_ROWS, size: MAX_QUERY_BYTES / (1024 * 1024) })}
                </span>
              )}
              {active && (
                <span className="shrink-0 pl-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {filteredRows.length.toLocaleString()} {t('development.database.query.rows')} · {active.durationMs}{t('development.database.query.ms')}
                  {typeof active.meta?.rows_read === 'number' && <> · {t('development.database.query.rows_read', { count: active.meta.rows_read as number })}</>}
                  {typeof active.meta?.rows_written === 'number' && (active.meta.rows_written as number) > 0 && <> · {t('development.database.query.rows_written', { count: active.meta.rows_written as number })}</>}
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
                  <ExplainPlanView rows={toExplainPlanRows(active.rows)} className="h-full" />
                ) : (
                  <ResultGrid
                    columns={active.columns}
                    rows={filteredRows}
                    selectedRows={selectedRows}
                    onSelectionChange={setSelectedRows}
                    selectedRow={detailRow}
                    onRowClick={selectDetailRow}
                  />
                )
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-1 text-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                  <span>{running ? t('development.database.query.executing_hint') : t('development.database.query.result_placeholder')}</span>
                  {!running && (
                    <span className="text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                      {t('development.database.query.row_cap', { rows: MAX_QUERY_ROWS, size: MAX_QUERY_BYTES / (1024 * 1024) })}
                    </span>
                  )}
                </div>
              )}
            </div>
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

      {anyPanelMounted && (
        <aside aria-label={t('development.database.query.ai_panel')} className={cn('relative z-20 w-[360px] shrink-0 flex-col border-l border-[var(--border-subtle)] bg-[var(--bg-base)] max-sm:absolute max-sm:inset-y-0 max-sm:right-0 max-sm:w-full', sidePanel ? 'flex' : 'hidden')}>
          {sidePanel && (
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
              <IconButton label={t('development.database.query.close_sidebar')} size="sm" onClick={() => setSidePanel(null)}>
                <X size={14} />
              </IconButton>
            </div>
          )}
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
        </aside>
      )}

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
            if (isLocal) writeLocal(`${LOCAL_HISTORY_PREFIX}${connectionId}`, [])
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
              <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] font-semibold text-[var(--text-tertiary)]">{group} ({items.length})</span>
              <IconButton label={t('development.database.query.rename_group')} size="xs" onClick={() => setRenameNamespace({ old: group, value: group })}>
                <FolderPen size={12} />
              </IconButton>
              <IconButton label={t('development.database.query.delete_group')} size="xs" onClick={() => void deleteGroup(group)}>
                <Trash2 size={12} />
              </IconButton>
            </div>
            {items.map((item) => (
              <div key={item.id} className="flex items-center gap-1">
                <button type="button" onClick={() => { setSql(item.sql); setSavedOpen(false) }} className="min-w-0 flex-1 truncate rounded px-1.5 py-1 text-left text-[length:var(--text-11)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]">
                  {item.name}
                </button>
                <IconButton label={t('development.database.query.update_saved')} size="xs" onClick={() => { setEditingSaved(item); setSaveName(item.name); setSaveNamespace(item.namespace || 'default'); setSavedOpen(false); setSaveOpen(true) }}>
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
          <input ref={libraryInput} type="file" accept=".json" className="hidden" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) void importLibrary(file) }} />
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
            <Input value={saveName} onChange={(event) => setSaveName(event.target.value)} placeholder={t('development.database.query.name_placeholder')} />
          </Field>
          <Field label={t('development.database.query.namespace')}>
            <Input value={saveNamespace} onChange={(event) => setSaveNamespace(event.target.value)} placeholder="default" />
          </Field>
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
    </div>
  )
}
