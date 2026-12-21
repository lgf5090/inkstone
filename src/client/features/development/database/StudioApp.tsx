import { Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Loader2, Table2 } from 'lucide-react'
import type { DatabaseConnectionView, SchemaModel } from '@shared/development/database/types'
import { useBreakpoint } from '../../../lib/hooks'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { useAssistant } from '../../chat/assistant-store'
import type { DatabaseAssistantContext } from '@shared/development/database/assistant-context'
import { MAX_DATABASE_CONTEXT_COLUMNS, MAX_DATABASE_CONTEXT_SQL, MAX_DATABASE_CONTEXT_TABLES } from '@shared/development/database/assistant-context'
import { ApiError } from '../../../lib/api'
import { LoadingBlock } from '../../../components/feedback'
import { confirm } from '../../../components/overlay'
import { StudioSidebar, type ConnectionFilter } from './StudioSidebar'
import { forgetConnectionMetadata } from './connection-metadata'
import { QueryTab, clearLocalQueryStorage } from './QueryTab'
import { DataTable } from './DataTable'
import { SchemaEditor } from './SchemaEditor'
import { MassDropPanel } from './MassDropPanel'
import { LocalMaintenancePanel } from './LocalMaintenancePanel'
import { createDriver, type StudioDriver } from './drivers'
import { deleteConnection, listConnections } from './api'
import { loadSchema } from './schema-utils'
import { useStudioRequest } from './use-studio-request'
import { useStudioLocalFiles } from './useStudioLocalFiles'
import { useStudioDrafts } from './useStudioDrafts'
import { useStudioGuards } from './useStudioGuards'
import { useStudioConnectionActions } from './useStudioConnectionActions'
import { useStudioTabActions } from './useStudioTabActions'
import { useStudioDiscardConfirm } from './useStudioDiscardConfirm'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { downloadTextFile, toSchemaSql } from './export-utils'
import { schemaToMarkdown } from './export-doc'
import { documentLabels } from './export-doc-labels'
import { loadStudioLayout, saveStudioLayout, STUDIO_SIDEBAR_WIDTH } from './layout'
import { clearStudioSession, loadStudioSession } from './session'
import { readMaskPreference } from './sensitive-columns'
import { saveGuards } from './guards'
import type { StudioSelection, StudioTab } from './types'
import { EMPTY_SCHEMA, ErdView, nextTabId, queryTab, sortConnections } from './studio-app-support'
import type { StudioTabState } from './studio-app-support'
import { StudioAppView } from './StudioAppView'
import { StudioMainRegion } from './StudioMainRegion'
export function StudioApp() {
  const studioId = useId()
  const breakpoint = useBreakpoint()
  const isSmall = breakpoint === 'mobile' || breakpoint === 'tablet'
  const initialLayout = useMemo(loadStudioLayout, [])
  const [connections, setConnections] = useState<DatabaseConnectionView[]>([])
  const [connectionsLoading, setConnectionsLoading] = useState(true)
  const [connectionsError, setConnectionsError] = useState<string | null>(null)
  const [selection, setSelection] = useState<StudioSelection | null>(null)
  const [schema, setSchema] = useState<SchemaModel | null>(null)
  const [schemaError, setSchemaError] = useState<string | null>(null)
  const [schemaLoading, setSchemaLoading] = useState(false)
  const [diagramDirty, setDiagramDirty] = useState(false)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [dumpOpen, setDumpOpen] = useState(false)
  const [transferOpen, setTransferOpen] = useState(false)
  const [compareOpen, setCompareOpen] = useState(false)
  const [contextSql, setContextSql] = useState('')
  const [driver, setDriver] = useState<StudioDriver | null>(null)
  // Session-scoped write lock: it protects against accidental edits in a shared screen recording
  // session, but the server-side connection guard remains the real boundary.
  const [sessionReadOnly, setSessionReadOnly] = useState(false)
  const [maskSensitive, setMaskSensitive] = useState(readMaskPreference)
  const [connSearch, setConnSearch] = useState('')
  const [connFilter, setConnFilter] = useState<ConnectionFilter>('all')
  const [tableSearch, setTableSearch] = useState('')
  const [sidebarWidth, setSidebarWidth] = useState(
    initialLayout.sidebarWidth ?? STUDIO_SIDEBAR_WIDTH.default,
  )
  const autoWidth = useRef(initialLayout.sidebarWidth === undefined)
  const restoredSession = useRef(false)
  const restoredDraft = useRef('')
  const { start: startSchemaRequest, cancel: cancelSchemaRequest } = useStudioRequest()
  const [sidebarCollapsed, setSidebarCollapsed] = useState(Boolean(initialLayout.sidebarCollapsed))
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const notify = useCallback((title: string, description?: string, tone: 'default' | 'success' | 'warning' | 'danger' = 'danger') => {
    useUi.getState().toast({ title, description, tone })
  }, [])

  const notifyError = useCallback((message: string) => {
    notify(t('development.database.error.title'), message, 'danger')
  }, [notify])

  const sessionKeyRef = useRef<string | null>(null)
  const sessionRestoredRef = useRef<string | null>(null)

  const {
    localFile,
    localEpoch,
    recentLocalFiles,
    recentLocalLoading,
    recentLocalError,
    localSaving,
    localDirty,
    setLocalDirty,
    localFileRef,
    refreshRecentLocal,
    handleLocalFile,
    handleNewLocal,
    handleRecentLocal,
    handleRemoveRecentLocal,
    handleSaveLocal,
    handleDownloadLocal,
  } = useStudioLocalFiles({
    selection,
    driver,
    setSelection,
    setMobileSidebarOpen,
    setDialogOpen,
    notify,
    notifyError,
    confirmDiscardLocal: () => confirmDiscardLocal(),
    sessionKeyRef,
    sessionRestoredRef,
  })

  const {
    tabs,
    setTabs,
    activeTabId,
    setActiveTabId,
    dirtyTabs,
    setDirtyTabs,
    queryDrafts,
    setQueryDrafts,
    queryDraftsRef,
    draftHandlers,
    queryStateHandlers,
    setTabDirty,
    clearQueryDraft,
    cancelPendingDraft,
    draftHandlerFor,
    queryStateHandlerFor,
    visitedTabIds,
  } = useStudioDrafts({ selection, localDirty, sessionKeyRef, sessionRestoredRef })
  const [editingConnection, setEditingConnection] = useState<DatabaseConnectionView | null>(null)
  const [sqlViewOpen, setSqlViewOpen] = useState<{ kind: 'view' | 'trigger'; name: string; sql: string } | null>(null)
  const [sqlDraft, setSqlDraft] = useState('')
  const [definitionSaving, setDefinitionSaving] = useState(false)
  const menuAnchor = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null



  const refreshConnections = useCallback(async () => {
    setConnectionsLoading(true)
    try {
      const list = sortConnections(await listConnections())
      setConnections(list)
      setConnectionsError(null)
      if (!restoredSession.current) {
        restoredSession.current = true
        const wanted = initialLayout.activeConnectionId
        if (wanted && list.some((connection) => connection.id === wanted)) {
          restoredDraft.current = initialLayout.draft ?? ''
          setSelection({ kind: 'saved', id: wanted })
        }
      }
      setSelection((current) => {
        if (!current || current.kind !== 'saved') return current
        return list.some((connection) => connection.id === current.id) ? current : null
      })
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      setConnectionsError(message)
      notifyError(message)
    } finally {
      setConnectionsLoading(false)
    }
  }, [notifyError, initialLayout])

  useEffect(() => {
    void refreshConnections()
  }, [refreshConnections])


  useEffect(() => {
    saveStudioLayout({ sidebarWidth, sidebarCollapsed })
  }, [sidebarWidth, sidebarCollapsed])

  useEffect(() => {
    if (!autoWidth.current) return
    const measure = (name: string) => {
      let width = 0
      for (const character of name) width += character.charCodeAt(0) > 255 ? 14 : 7.5
      return width
    }
    const estimated = Math.min(STUDIO_SIDEBAR_WIDTH.max, Math.max(
      STUDIO_SIDEBAR_WIDTH.default,
      ...connections.map((connection) => measure(connection.name) + 120),
      ...(schema?.tables.map((table) => measure(table.name) + 64) ?? []),
    ))
    setSidebarWidth((current) => Math.max(current, estimated))
    if (schema) autoWidth.current = false
  }, [connections, schema])

  const activeSaved = selection?.kind === 'saved'
    ? connections.find((connection) => connection.id === selection.id) ?? null
    : null

  const {
    guards,
    setGuards,
    guard,
    unlockedUntil,
    unlocked,
    unlockAsk,
    updateGuard,
    lockNow,
    ensureWritable,
    finishUnlock,
  } = useStudioGuards({
    selection,
    localFile,
    activeSaved,
    setConnections,
    refreshConnections,
    sessionReadOnly,
    notify,
    notifyError,
  })


  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return
      if (event.key !== 'k' && event.key !== 'K') return
      event.preventDefault()
      event.stopImmediatePropagation()
      setPaletteOpen((value) => !value)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [])


  const reloadSchema = useCallback(async (target: StudioDriver) => {
    const request = startSchemaRequest()
    setSchemaLoading(true)
    setSchemaError(null)
    try {
      const model = await loadSchema(target)
      if (!request.isCurrent()) return
      setSchema(model)
    } catch (error) {
      if (!request.isCurrent()) return
      setSchema(null)
      const message = error instanceof Error ? error.message : String(error)
      const said = error instanceof ApiError ? error.serverMessage : undefined
      const detail = said && said !== message ? `${message} — ${said}` : message
      setSchemaError(detail)
      notifyError(detail)
    } finally {
      if (request.isCurrent()) setSchemaLoading(false)
    }
  }, [notifyError, startSchemaRequest])

  const applyDiagramDdl = useCallback(async (statements: string[]) => {
    if (!driver) throw new Error(t('development.database.diagram.no_connection'))
    const runnable = statements.filter((statement) => (
      !/^(?:begin|commit|rollback|savepoint|release|pragma\s+foreign_keys)\b/i.test(statement.trim())
    ))
    await driver.transaction(
      runnable.map((sql) => ({ sql })),
      { confirmProduction: true, foreignKeysOff: true },
    )
    await reloadSchema(driver)
  }, [driver, reloadSchema])

  // Only a user switching the active database may rebuild the driver. Save As updates the file
  // name and storage pointers in place; it must not clear tabs or query drafts.
  const selectionKey = selection
    ? selection.kind === 'saved' ? `saved:${selection.id}` : `local:${localEpoch}`
    : null

  useEffect(() => {
    cancelSchemaRequest()
    cancelPendingDraft()
    queryDraftsRef.current = {}
    setQueryDrafts({})
    draftHandlers.current.clear()
    queryStateHandlers.current.clear()
    setDirtyTabs({})
    setSchema(null)
    setSchemaError(null)
    setTableSearch('')
    setLocalDirty(false)
    setDriver((previous) => {
      previous?.close()
      return null
    })
    if (!selection) {
      sessionKeyRef.current = null
      sessionRestoredRef.current = null
      setTabs((current) => current.length ? current : [queryTab()])
      return
    }

    const currentLocal = localFileRef.current
    let next: StudioDriver
    try {
      next = selection.kind === 'local'
        ? createDriver({
            kind: 'local',
            label: currentLocal?.name ?? selection.name,
            ...(currentLocal?.file ? { file: currentLocal.file } : {}),
            ...(currentLocal?.opfsId ? { opfsId: currentLocal.opfsId } : {}),
            ...(currentLocal?.handle ? { handle: currentLocal.handle } : {}),
            onDirtyChange: setLocalDirty,
            onWarning: (message) => notify(currentLocal?.name ?? selection.name, message, 'warning'),
          })
        : createDriver({
            kind: 'remote',
            connectionId: selection.id,
            type: activeSaved?.type ?? 'd1',
            label: activeSaved?.name ?? t('development.database.app.title'),
          })
    } catch (error) {
      notifyError(error instanceof Error ? error.message : String(error))
      return
    }

    setDriver(next)
    const restored = selection.kind === 'saved' && selection.id === initialLayout.activeConnectionId
      ? restoredDraft.current
      : ''
    restoredDraft.current = ''
    if (selection.kind === 'saved') {
      saveStudioLayout({ activeConnectionId: selection.id, ...(restored ? {} : { draft: '' }) })
    }
    const sessionKey = selection.kind === 'saved'
      ? `saved:${selection.id}`
      : `local:${currentLocal?.opfsId ?? selection.name}`
    const storedSession = loadStudioSession(sessionKey)
    const nextTabs: StudioTabState[] = []
    for (const entry of storedSession?.tabs ?? []) {
      if (entry.kind === 'query') nextTabs.push(queryTab(entry.sql || undefined, false))
      else if (entry.kind === 'tools' || entry.kind === 'erd') nextTabs.push({ id: nextTabId(), kind: entry.kind })
      else if (entry.table) nextTabs.push({ id: nextTabId(), kind: entry.kind, table: entry.table })
    }
    if (nextTabs.length === 0) nextTabs.push(queryTab(restored || undefined, false))
    sessionKeyRef.current = sessionKey
    sessionRestoredRef.current = sessionKey
    setTabs(nextTabs)
    const restoredIndex = Math.min(storedSession?.activeIndex ?? 0, nextTabs.length - 1)
    setActiveTabId(nextTabs[restoredIndex]!.id)
    void reloadSchema(next)
    return () => {
      next.close()
    }
    // selectionKey encodes the database identity; selection name changes must not rebuild the driver.
  }, [selectionKey, activeSaved?.type, notifyError, reloadSchema, initialLayout, cancelPendingDraft, cancelSchemaRequest])


  const { confirmDiagramDiscard, confirmDiscardTab, confirmDiscardLocal } = useStudioDiscardConfirm({
    diagramDirty,
    tabs,
    dirtyTabs,
    queryDraftsRef,
    selection,
    localDirty,
  })


  const handleSaved = (connection: DatabaseConnectionView) => {
    void (async () => {
      if (!(await confirmDiscardLocal())) return
      const wasCreating = editingConnection === null
      setConnections((current) => sortConnections([
        ...current.filter((entry) => entry.id !== connection.id),
        connection,
      ]))
      setSelection((current) => {
        if (current?.kind === 'saved' && current.id === connection.id) return current
        if (wasCreating || !current) return { kind: 'saved', id: connection.id }
        return current
      })
      setMobileSidebarOpen(false)
    })()
  }

  const handleDelete = async (connection: DatabaseConnectionView) => {
    if (selection?.kind === 'saved' && selection.id === connection.id && !(await confirmDiscardLocal())) return
    const ok = await confirm({
      title: t('development.database.app.delete_title', { name: connection.name }),
      description: t('development.database.app.delete_description'),
      confirmLabel: t('development.database.app.delete_connection'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      await deleteConnection(connection.id)
      forgetConnectionMetadata(connection.id)
      clearLocalQueryStorage(connection.id)
      clearStudioSession(`saved:${connection.id}`)
      if (connection.id in guards) {
        const next = { ...guards }
        delete next[connection.id]
        saveGuards(next)
        setGuards(next)
      }
      if (selection?.kind === 'saved' && selection.id === connection.id) setSelection(null)
      await refreshConnections()
      notify(t('development.database.app.delete_done', { name: connection.name }), undefined, 'success')
    } catch (error) {
      notifyError(error instanceof Error ? error.message : String(error))
    }
  }

  const handleExportSchema = () => {
    if (!schema) return
    const sql = toSchemaSql(schema)
    if (!sql) {
      notify(t('development.database.app.no_objects'), undefined, 'warning')
      return
    }
    const base = (activeSaved?.name ?? localFile?.name.replace(/\.[^.]+$/, '') ?? 'database').replace(/[\\/:*?"<>|]+/g, '-')
    downloadTextFile(`${base}.schema.sql`, sql, 'application/sql')
    const count = schema.tables.length
      + schema.indexes.filter((entry) => entry.sql).length
      + schema.views.length
      + schema.triggers.length
    notify(t('development.database.app.export_schema_done', { count }), undefined, 'success')
  }

  const handleExportDoc = () => {
    if (!schema) return
    if (schema.tables.length === 0) {
      notify(t('development.database.app.no_objects'), undefined, 'warning')
      return
    }
    const base = (activeSaved?.name ?? localFile?.name.replace(/\.[^.]+$/, '') ?? 'database').replace(/[\/:*?"<>|]+/g, '-')
    downloadTextFile(
      `${base}.md`,
      schemaToMarkdown(schema, documentLabels(), { title: base }),
      'text/markdown',
    )
    notify(t('development.database.doc.export_done'), undefined, 'success')
  }


  const saveDefinition = async () => {
    if (!sqlViewOpen || !driver) return
    const definition = sqlViewOpen
    const text = sqlDraft.trim()
    const kindWord = definition.kind === 'view' ? 'view' : 'trigger'
    if (!new RegExp(`^\\s*create\\s+(?:temp(?:orary)?\\s+)?${kindWord}\\b`, 'i').test(text)) {
      notify(t('development.database.app.definition_kind'), undefined, 'danger')
      return
    }
    if (!(await ensureWritable())) return
    const ok = await confirm({
      title: t('development.database.app.definition_confirm_title', { name: definition.name }),
      description: t('development.database.app.definition_confirm'),
      confirmLabel: t('development.database.app.definition_save'),
      tone: 'danger',
    })
    if (!ok) return
    setDefinitionSaving(true)
    try {
      await driver.transaction([
        { sql: `DROP ${definition.kind === 'view' ? 'VIEW' : 'TRIGGER'} IF EXISTS ${quoteIdent(definition.name)}` },
        { sql: text },
      ], { confirmProduction: true })
      setSqlViewOpen(null)
      await reloadSchema(driver)
      notify(t('development.database.app.definition_done', { name: definition.name }), undefined, 'success')
    } catch (error) {
      notifyError(error instanceof Error ? error.message : String(error))
    } finally {
      setDefinitionSaving(false)
    }
  }

  const contextSqlTimer = useRef<number | null>(null)
  const handleContextSql = useCallback((text: string) => {
    if (contextSqlTimer.current !== null) window.clearTimeout(contextSqlTimer.current)
    contextSqlTimer.current = window.setTimeout(() => setContextSql(text), 500)
  }, [])
  useEffect(() => () => {
    if (contextSqlTimer.current !== null) window.clearTimeout(contextSqlTimer.current)
  }, [])

  const assistantDockOpen = useUi((state) => state.assistantDockOpen)
  const databaseContext = useMemo<DatabaseAssistantContext | null>(() => {
    if (!selection) return null
    const name = selection.kind === 'local' ? selection.name : activeSaved?.name ?? ''
    const tables = (schema?.tables ?? []).slice(0, MAX_DATABASE_CONTEXT_TABLES).map((table) => ({
      name: table.name,
      columns: table.columns.slice(0, MAX_DATABASE_CONTEXT_COLUMNS).map((column) => ({ name: column.name, type: column.type })),
    }))
    return {
      ...(selection.kind === 'saved' ? { connectionId: selection.id } : {}),
      connectionName: name,
      connectionType: activeSaved?.type ?? 'sqlite',
      ...(activeTab && (activeTab.kind === 'data' || activeTab.kind === 'schema') && activeTab.table ? { activeTable: activeTab.table } : {}),
      ...(contextSql.trim() ? { sql: contextSql.slice(0, MAX_DATABASE_CONTEXT_SQL) } : {}),
      tables,
      views: (schema?.views ?? []).map((view) => view.name),
    }
  }, [activeSaved?.name, activeSaved?.type, activeTab, contextSql, schema, selection])

  const assistantTools = useAssistant((state) => state.turn?.tools)
  const assistantWriteCount = useMemo(
    () => (assistantTools ?? []).filter((tool) => tool.name.startsWith('database_') && tool.status === 'success').length,
    [assistantTools],
  )
  const lastAssistantWrite = useRef(0)
  useEffect(() => {
    if (assistantWriteCount === 0) {
      lastAssistantWrite.current = 0
      return
    }
    if (assistantWriteCount <= lastAssistantWrite.current) return
    lastAssistantWrite.current = assistantWriteCount
    if (driver) void reloadSchema(driver)
  }, [assistantWriteCount, driver, reloadSchema])

  useEffect(() => {
    const onChange = (event: Event) => {
      const tool = (event as CustomEvent<{ tool?: string }>).detail?.tool
      if (!tool || !tool.startsWith('database_') || !driver) return
      void reloadSchema(driver)
    }
    window.addEventListener('inkstone:assistant-tool', onChange)
    return () => window.removeEventListener('inkstone:assistant-tool', onChange)
  }, [driver, reloadSchema])



  const { handleFlags, handleReorder, handleMove } = useStudioConnectionActions({
    connections,
    setConnections,
    notifyError,
  })

  const { openDataTab, openSchemaTab, openQueryTab, openToolsTab, openErdTab, closeTab, tabTitle, openTab, focusTab } = useStudioTabActions({
    tabs,
    activeTabId,
    setTabs,
    setActiveTabId,
    isSmall,
    setMobileSidebarOpen,
    setMenuOpen,
    cancelPendingDraft,
    clearQueryDraft,
    setTabDirty,
    confirmDiagramDiscard,
    confirmDiscardTab,
  })


  const tableForTab = (tab: StudioTab) => tab.table ? schema?.tables.find((table) => table.name === tab.table) ?? null : null
  const renderTabContent = (tab: StudioTabState, active: boolean) => {
    if (!driver) return null
    const table = tableForTab(tab)
    if (tab.kind === 'query') {
      return (
        <QueryTab
          key={tab.id}
          driver={driver}
          connectionId={connectionId}
          connectionType={connectionType}
          schemaModel={schema ?? EMPTY_SCHEMA}
          {...(tab.initialSql !== undefined ? { initialSql: tab.initialSql } : {})}
          {...(tab.initialDirty !== undefined ? { initialDirty: tab.initialDirty } : {})}
          active={active}
          writesBlocked={sessionReadOnly || Boolean((guard.readOnly && !unlocked) || guard.production)}
          maskSensitive={maskSensitive}
          onDraftChange={draftHandlerFor(tab.id, connectionId)}
          onDraftStateChange={queryStateHandlerFor(tab.id)}
          onSchemaChanged={() => void reloadSchema(driver)}
          ensureWritable={ensureWritable}
          onOpenSql={(text) => openQueryTab(text)}
          onSqlChange={handleContextSql}
          onError={notifyError}
        />
      )
    }
    if (tab.kind === 'data') {
      if (!table) {
        if (schema === null || schemaLoading) {
          return (
            <div className="flex h-full items-center justify-center gap-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
              <Loader2 size={14} className="animate-spin" />
              {t('development.database.app.connecting')}
            </div>
          )
        }
        return (
          <div className="flex h-full flex-col items-center justify-center gap-2 text-[var(--text-tertiary)]">
            <Table2 size={28} className="opacity-40" />
            <p className="text-[length:var(--text-13)]">
              {t('development.database.app.table_missing', { table: tab.table ?? '' })}
            </p>
          </div>
        )
      }
      return <DataTable key={tab.id} driver={driver} table={table} active={active} gridKey={`${connectionId}:${table.name}`} maskSensitive={maskSensitive} ensureWritable={ensureWritable} onSchemaChanged={() => void reloadSchema(driver)} onDirtyChange={(dirty) => setTabDirty(tab.id, dirty)} onError={notifyError} />
    }
    if (tab.kind === 'schema') {
      return (
        <SchemaEditor
          key={tab.id}
          driver={driver}
          table={table}
          schemaModel={schema ?? EMPTY_SCHEMA}
          onSchemaChanged={() => void reloadSchema(driver)}
          onDirtyChange={(dirty) => setTabDirty(tab.id, dirty)}
          ensureWritable={ensureWritable}
          onError={notifyError}
          onTableCreated={(name) => openDataTab(name)}
        />
      )
    }
    if (tab.kind === 'tools') {
      return (
        <div key={tab.id} className="flex h-full min-h-0 flex-col overflow-auto">
          {driver.type === 'sqlite' && (
            <LocalMaintenancePanel
              driver={driver}
              schema={schema ?? { tables: [], views: [], triggers: [], indexes: [] }}
              onSchemaChanged={() => void reloadSchema(driver)}
              ensureWritable={ensureWritable}
              onError={notifyError}
            />
          )}
          <MassDropPanel
            driver={driver}
            tables={schema?.tables ?? []}
            onSchemaChanged={() => void reloadSchema(driver)}
            ensureWritable={ensureWritable}
            onError={notifyError}
          />
        </div>
      )
    }
    if (tab.kind === 'erd') {
      return (
        <Suspense fallback={<LoadingBlock />}>
          <ErdView
            tables={schema?.tables ?? []}
            schema={schema ?? EMPTY_SCHEMA}
            className="h-full w-full"
            editable={Boolean(driver) && !(schema?.unparsedTables?.length)}
            connectionKey={connectionId}
            ensureWritable={ensureWritable}
            onApplyDdl={applyDiagramDdl}
            onDirtyChange={(dirty) => {
              setDiagramDirty(dirty)
              setTabDirty(tab.id, dirty)
            }}
            remote={driver?.type !== 'sqlite'}
            onOpenData={openDataTab}
            onOpenSchema={openSchemaTab}
          />
        </Suspense>
      )
    }
    return null
  }

  const sidebar = (
    <StudioSidebar
      collapsed={!isSmall && sidebarCollapsed}
      connections={connections}
      loading={connectionsLoading}
      connectionsError={connectionsError}
      onRetryConnections={() => void refreshConnections()}
      selection={selection}
      localName={localFile?.name}
      localDirty={localDirty}
      localRecentId={localFile?.recent?.id ?? localFile?.opfsId}
      recentLocalFiles={recentLocalFiles}
      recentLocalLoading={recentLocalLoading}
      recentLocalError={recentLocalError}
      onRetryRecentLocal={() => void refreshRecentLocal()}
      onSelectRecentLocal={handleRecentLocal}
      onRemoveRecentLocal={handleRemoveRecentLocal}
      onSaveLocal={() => void handleSaveLocal()}
      localSaving={localSaving}
      onNewLocal={handleNewLocal}
      schema={schema}
      schemaError={schemaError}
      schemaLoading={schemaLoading}
      onRetrySchema={() => { if (driver) void reloadSchema(driver) }}
      tableSearch={tableSearch}
      onTableSearch={setTableSearch}
      connSearch={connSearch}
      onConnSearch={setConnSearch}
      connFilter={connFilter}
      onConnFilter={setConnFilter}
      onSelectSaved={(id) => {
        void (async () => {
          if (!(await confirmDiscardLocal())) return
          setSelection((current) => current?.kind === 'saved' && current.id === id ? current : { kind: 'saved', id })
          setMobileSidebarOpen(false)
        })()
      }}
      onSelectLocal={() => {
        void (async () => {
          if (!localFile || !(await confirmDiscardLocal())) return
          setSelection((current) => current?.kind === 'local'
            ? current
            : { kind: 'local', name: localFile.name, file: localFile.file })
          setMobileSidebarOpen(false)
        })()
      }}
      onDownloadLocal={() => void handleDownloadLocal()}
      onNew={() => {
        setEditingConnection(null)
        setDialogOpen(true)
      }}
      onEdit={(connection) => {
        setEditingConnection(connection)
        setDialogOpen(true)
      }}
      onDelete={(connection) => void handleDelete(connection)}
      onToggleFavorite={(connection) => void handleFlags(connection, { isFavorite: !connection.isFavorite })}
      onTogglePinned={(connection) => void handleFlags(connection, { isPinned: !connection.isPinned })}
      onReorder={handleReorder}
      onMove={handleMove}
      onOpenData={openDataTab}
      onOpenSchema={openSchemaTab}
      onExportSchema={handleExportSchema}
      onExportDoc={handleExportDoc}
      onSearchData={() => setSearchOpen(true)}
      onExportDatabase={() => setDumpOpen(true)}
      guard={guard}
      unlockedUntil={unlockedUntil}
      onGuardChange={updateGuard}
      onLockNow={lockNow}
      onViewSql={(definition) => { setSqlViewOpen(definition); setSqlDraft(definition.sql) }}
      onCollapse={() => setSidebarCollapsed(true)}
      onExpand={() => setSidebarCollapsed(false)}
      collapsible={!isSmall}
    />
  )

  const connectionId = selection?.kind === 'saved'
    ? selection.id
    : selection?.kind === 'local'
      ? `local:${localFile?.opfsId ?? selection.name}:${localFile?.file?.size ?? 0}:${localFile?.file?.lastModified ?? 0}`
      : ''
  const connectionType = driver?.type ?? 'd1'

  const queryTabNumbers = useMemo(() => {
    const numbers = new Map<string, number>()
    let count = 0
    for (const tab of tabs) {
      if (tab.kind === 'query') {
        count += 1
        numbers.set(tab.id, count)
      }
    }
    return numbers
  }, [tabs])

  const main = (
    <StudioMainRegion tabs={tabs} activeTabId={activeTabId} Boolean={Boolean} dirtyTabs={dirtyTabs} queryDrafts={queryDrafts} queryTabNumbers={queryTabNumbers} tabTitle={tabTitle} studioId={studioId} setActiveTabId={setActiveTabId} focusTab={focusTab} closeTab={closeTab} menuAnchor={menuAnchor} setMenuOpen={setMenuOpen} menuOpen={menuOpen} assistantDockOpen={assistantDockOpen} selection={selection} maskSensitive={maskSensitive} setMaskSensitive={setMaskSensitive} sessionReadOnly={sessionReadOnly} setSessionReadOnly={setSessionReadOnly} setShortcutsOpen={setShortcutsOpen} isSmall={isSmall} activeSaved={activeSaved} openQueryTab={openQueryTab} schema={schema} openTab={openTab} openToolsTab={openToolsTab} openErdTab={openErdTab} driver={driver} connections={connections} setTransferOpen={setTransferOpen} setCompareOpen={setCompareOpen} setEditingConnection={setEditingConnection} setDialogOpen={setDialogOpen} activeTab={activeTab} visitedTabIds={visitedTabIds} renderTabContent={renderTabContent} />
  )

  return <StudioAppView isSmall={isSmall} setMobileSidebarOpen={setMobileSidebarOpen} selection={selection} activeSaved={activeSaved} setEditingConnection={setEditingConnection} setDialogOpen={setDialogOpen} main={main} assistantDockOpen={assistantDockOpen} databaseContext={databaseContext} mobileSidebarOpen={mobileSidebarOpen} Math={Math} sidebarWidth={sidebarWidth} sidebar={sidebar} sidebarCollapsed={sidebarCollapsed} autoWidth={autoWidth} setSidebarWidth={setSidebarWidth} driver={driver} dumpOpen={dumpOpen} schema={schema} localFile={localFile} setDumpOpen={setDumpOpen} notifyError={notifyError} compareOpen={compareOpen} connections={connections} setCompareOpen={setCompareOpen} transferOpen={transferOpen} setTransferOpen={setTransferOpen} searchOpen={searchOpen} setSearchOpen={setSearchOpen} openDataTab={openDataTab} paletteOpen={paletteOpen} setPaletteOpen={setPaletteOpen} Boolean={Boolean} confirmDiscardLocal={confirmDiscardLocal} setSelection={setSelection} openSchemaTab={openSchemaTab} setSqlViewOpen={setSqlViewOpen} setSqlDraft={setSqlDraft} openQueryTab={openQueryTab} handleExportSchema={handleExportSchema} reloadSchema={reloadSchema} setShortcutsOpen={setShortcutsOpen} shortcutsOpen={shortcutsOpen} dialogOpen={dialogOpen} editingConnection={editingConnection} handleSaved={handleSaved} handleLocalFile={handleLocalFile} recentLocalFiles={recentLocalFiles} handleRecentLocal={handleRecentLocal} sqlViewOpen={sqlViewOpen} sqlDraft={sqlDraft} notify={notify} definitionSaving={definitionSaving} saveDefinition={saveDefinition} unlockAsk={unlockAsk} finishUnlock={finishUnlock} />;
}
