import { lazy, Suspense, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  Bot,
  Code2,
  Database,
  Eye,
  EyeOff,
  FileCode2,
  ArrowRightLeft,
  GitBranch,
  GitCompare,
  Keyboard,
  Loader2,
  Lock,
  Menu as MenuIcon,
  Pencil,
  Plus,
  Table2,
  Trash2,
  Unlock,
  X,
} from 'lucide-react'
import type { DatabaseConnectionView, SchemaModel } from '@shared/development/database/types'
import { useBreakpoint } from '../../../lib/hooks'
import { isImeComposing } from '../../../lib/ime'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { useUi } from '../../../store/ui'
import { IS_DEMO_MODE } from '../../../lib/runtime'
import { AssistantDock } from '../../chat/AssistantDock'
import { useAssistant } from '../../chat/assistant-store'
import type { DatabaseAssistantContext } from '@shared/development/database/assistant-context'
import { MAX_DATABASE_CONTEXT_COLUMNS, MAX_DATABASE_CONTEXT_SQL, MAX_DATABASE_CONTEXT_TABLES } from '@shared/development/database/assistant-context'
import { ApiError } from '../../../lib/api'
import { copyText } from '../../../lib/clipboard'
import { Button, IconButton } from '../../../components/primitives'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { Drawer, Menu, Modal, Tooltip, confirm } from '../../../components/overlay'
import { Resizer } from '../../shell/Resizer'
import { ConnectionDialog } from './ConnectionDialog'
import { StudioSidebar, type ConnectionFilter } from './StudioSidebar'
import { forgetConnectionMetadata } from './connection-metadata'
import { QueryTab, clearLocalQueryStorage, type QueryDraftState } from './QueryTab'
import { DataTable } from './DataTable'
import { SchemaEditor } from './SchemaEditor'
import { MassDropPanel } from './MassDropPanel'
import { LocalMaintenancePanel } from './LocalMaintenancePanel'
import {
  createDriver,
  createLocalSqliteFile,
  listRecentLocalSqliteFiles,
  openLocalSqliteFile,
  openRecentLocalSqliteFile,
  pickLocalSqliteSaveHandle,
  removeRecentLocalSqliteFile,
  type LocalSqliteOpenFile,
  type LocalSqliteRecent,
  type LocalSqliteSaveResult,
  type StudioDriver,
} from './drivers'
import { deleteConnection, listConnections, saveConnectionOrder, unlockConnection, updateConnectionFlags } from './api'
import { loadSchema } from './schema-utils'
import { useStudioRequest } from './use-studio-request'
import { quoteIdent } from '@shared/development/database/sql-utils'
import { downloadBlob, downloadTextFile, toSchemaSql } from './export-utils'
import { schemaToMarkdown } from './export-doc'
import { documentLabels } from './export-doc-labels'
import { loadStudioLayout, saveStudioLayout, DRAFT_MAX_CHARS, STUDIO_SIDEBAR_WIDTH } from './layout'
import { clearStudioSession, loadStudioSession, saveStudioSession } from './session'
import { readMaskPreference, writeMaskPreference } from './sensitive-columns'
import { DEFAULT_GUARD, loadGuards, saveGuards, type ConnectionGuard } from './guards'
import { StudioCommandPalette } from './StudioCommandPalette'
import { ShortcutHelpDialog } from './ShortcutHelpDialog'
import { DatabaseSearchPanel } from './DatabaseSearchPanel'
import { DatabaseDumpDialog } from './DatabaseDumpDialog'
import { DataTransferDialog } from './DataTransferDialog'
import { CompareDialog } from './CompareDialog'
import type { StudioSelection, StudioTab, StudioTabKind } from './types'

const EMPTY_SCHEMA: SchemaModel = { tables: [], views: [], triggers: [], indexes: [] }
const ErdView = lazy(() => import('./ErdView').then((module) => ({ default: module.ErdView })))

const NEW_LOCAL_NAME = 'untitled.sqlite'
const DRAFT_DEBOUNCE_MS = 400

type StudioTabState = StudioTab & { initialDirty?: boolean }

let tabSeq = 0
function nextTabId(): string {
  tabSeq += 1
  return `db-${Date.now()}-${tabSeq}`
}

function queryTab(initialSql?: string, initialDirty = Boolean(initialSql)): StudioTabState {
  return { id: nextTabId(), kind: 'query', initialSql, initialDirty }
}

function sortConnections(list: DatabaseConnectionView[]): DatabaseConnectionView[] {
  return list.toSorted((left, right) => {
    if (left.isPinned !== right.isPinned) return left.isPinned ? -1 : 1
    if (left.isFavorite !== right.isFavorite) return left.isFavorite ? -1 : 1
    if (left.sort !== right.sort) return left.sort - right.sort
    return left.id.localeCompare(right.id)
  })
}

function moveItem<T>(items: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= items.length || to >= items.length) return items
  const next = [...items]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item!)
  return next
}

function tabKindIcon(kind: StudioTabKind) {
  if (kind === 'data') return <Table2 size={13} />
  if (kind === 'schema') return <Pencil size={13} />
  if (kind === 'tools') return <Trash2 size={13} />
  if (kind === 'erd') return <GitBranch size={13} />
  return <FileCode2 size={13} />
}

export function StudioApp() {
  const studioId = useId()
  const breakpoint = useBreakpoint()
  const isSmall = breakpoint === 'mobile' || breakpoint === 'tablet'
  const initialLayout = useMemo(loadStudioLayout, [])
  const [connections, setConnections] = useState<DatabaseConnectionView[]>([])
  const [connectionsLoading, setConnectionsLoading] = useState(true)
  const [connectionsError, setConnectionsError] = useState<string | null>(null)
  const [selection, setSelection] = useState<StudioSelection | null>(null)
  const [localFile, setLocalFile] = useState<LocalSqliteOpenFile | null>(null)
  const [localEpoch, setLocalEpoch] = useState(0)
  const [recentLocalFiles, setRecentLocalFiles] = useState<LocalSqliteRecent[]>([])
  const [recentLocalLoading, setRecentLocalLoading] = useState(true)
  const [recentLocalError, setRecentLocalError] = useState<string | null>(null)
  const [localSaving, setLocalSaving] = useState(false)
  const [schema, setSchema] = useState<SchemaModel | null>(null)
  const [schemaError, setSchemaError] = useState<string | null>(null)
  const [schemaLoading, setSchemaLoading] = useState(false)
  const [guards, setGuards] = useState<Record<string, ConnectionGuard>>(loadGuards)
  const [unlocks, setUnlocks] = useState<Record<string, number>>({})
  const [localDirty, setLocalDirty] = useState(false)
  const [diagramDirty, setDiagramDirty] = useState(false)
  const [dirtyTabs, setDirtyTabs] = useState<Record<string, boolean>>({})
  const [queryDrafts, setQueryDrafts] = useState<Record<string, QueryDraftState>>({})
  const [unlockAsk, setUnlockAsk] = useState<{ resolve: (ok: boolean) => void } | null>(null)
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  const [dumpOpen, setDumpOpen] = useState(false)
  const [transferOpen, setTransferOpen] = useState(false)
  const [compareOpen, setCompareOpen] = useState(false)
  const [contextSql, setContextSql] = useState('')
  const [driver, setDriver] = useState<StudioDriver | null>(null)
  const [tabs, setTabs] = useState<StudioTabState[]>(() => [queryTab()])
  const [activeTabId, setActiveTabId] = useState('')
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
  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const draftPending = useRef<{ tabId: string; connectionId: string; text: string } | null>(null)
  const draftHandlers = useRef(new Map<string, (text: string) => void>())
  const queryStateHandlers = useRef(new Map<string, (state: QueryDraftState) => void>())
  const queryDraftsRef = useRef(queryDrafts)
  const localFileRef = useRef<LocalSqliteOpenFile | null>(null)
  const activeTabIdRef = useRef('')
  const tabsRef = useRef(tabs)
  const sessionKeyRef = useRef<string | null>(null)
  const sessionRestoredRef = useRef<string | null>(null)
  const selectionRef = useRef<StudioSelection | null>(null)
  const { start: startSchemaRequest, cancel: cancelSchemaRequest } = useStudioRequest()
  const recentRequestSeq = useRef(0)
  const localOpenSeq = useRef(0)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(Boolean(initialLayout.sidebarCollapsed))
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false)
  const [dialogOpen, setDialogOpen] = useState(false)
  const [editingConnection, setEditingConnection] = useState<DatabaseConnectionView | null>(null)
  const [sqlViewOpen, setSqlViewOpen] = useState<{ kind: 'view' | 'trigger'; name: string; sql: string } | null>(null)
  const [sqlDraft, setSqlDraft] = useState('')
  const [definitionSaving, setDefinitionSaving] = useState(false)
  const menuAnchor = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const activeTab = tabs.find((tab) => tab.id === activeTabId) ?? null
  selectionRef.current = selection
  activeTabIdRef.current = activeTabId
  tabsRef.current = tabs

  const setTabDirty = useCallback((id: string, dirty: boolean) => {
    setDirtyTabs((current) => {
      if (Boolean(current[id]) === dirty) return current
      const next = { ...current }
      if (dirty) next[id] = true
      else delete next[id]
      return next
    })
  }, [])

  const setQueryDraftState = useCallback((id: string, state: QueryDraftState) => {
    const previous = queryDraftsRef.current[id]
    const next = { ...queryDraftsRef.current, [id]: state }
    queryDraftsRef.current = next
    // The tab strip and the close guard only read `dirty`; the SQL text and revision stay in the ref.
    // Updating state on every keystroke used to re-render the sidebar and every mounted tab.
    if (previous && previous.dirty === state.dirty) return
    setQueryDrafts(next)
    setTabDirty(id, state.dirty)
  }, [setTabDirty])

  const clearQueryDraft = useCallback((id: string) => {
    const next = { ...queryDraftsRef.current }
    delete next[id]
    queryDraftsRef.current = next
    setQueryDrafts(next)
    setTabDirty(id, false)
    draftHandlers.current.delete(id)
    queryStateHandlers.current.delete(id)
  }, [setTabDirty])

  const cancelPendingDraft = useCallback((tabId?: string) => {
    if (tabId && draftPending.current?.tabId !== tabId) return
    if (draftTimer.current) clearTimeout(draftTimer.current)
    draftTimer.current = null
    draftPending.current = null
  }, [])

  const persistSession = useCallback(() => {
    const key = sessionKeyRef.current
    if (!key || sessionRestoredRef.current !== key) return
    const currentTabs = tabsRef.current
    saveStudioSession(key, {
      tabs: currentTabs.map((tab) => ({
        kind: tab.kind,
        ...(tab.table ? { table: tab.table } : {}),
        ...(tab.kind === 'query' ? { sql: queryDraftsRef.current[tab.id]?.sql ?? tab.initialSql ?? '' } : {}),
      })),
      activeIndex: Math.max(0, currentTabs.findIndex((tab) => tab.id === activeTabIdRef.current)),
    })
  }, [])

  const persistDraft = useCallback((tabId: string, connectionId: string, text: string) => {
    const selection = selectionRef.current
    if (selection?.kind !== 'saved' || selection.id !== connectionId || activeTabIdRef.current !== tabId) return
    if (draftTimer.current) clearTimeout(draftTimer.current)
    draftPending.current = { tabId, connectionId, text }
    draftTimer.current = setTimeout(() => {
      const pending = draftPending.current
      draftPending.current = null
      draftTimer.current = null
      if (pending) saveStudioLayout({ activeConnectionId: pending.connectionId, draft: pending.text.slice(0, DRAFT_MAX_CHARS) })
      persistSession()
    }, DRAFT_DEBOUNCE_MS)
  }, [persistSession])

  const draftHandlerFor = (tabId: string, connectionId: string): ((text: string) => void) => {
    const existing = draftHandlers.current.get(tabId)
    if (existing) return existing
    const handler = (text: string) => persistDraft(tabId, connectionId, text)
    draftHandlers.current.set(tabId, handler)
    return handler
  }

  const queryStateHandlerFor = (tabId: string): ((state: QueryDraftState) => void) => {
    const existing = queryStateHandlers.current.get(tabId)
    if (existing) return existing
    const handler = (state: QueryDraftState) => setQueryDraftState(tabId, state)
    queryStateHandlers.current.set(tabId, handler)
    return handler
  }

  useEffect(() => () => {
    if (draftTimer.current) clearTimeout(draftTimer.current)
    draftTimer.current = null
    const pending = draftPending.current
    draftPending.current = null
    if (pending) saveStudioLayout({ activeConnectionId: pending.connectionId, draft: pending.text.slice(0, DRAFT_MAX_CHARS) })
  }, [])

  const notify = useCallback((title: string, description?: string, tone: 'default' | 'success' | 'warning' | 'danger' = 'danger') => {
    useUi.getState().toast({ title, description, tone })
  }, [])

  const notifyError = useCallback((message: string) => {
    notify(t('development.database.error.title'), message, 'danger')
  }, [notify])

  useEffect(() => {
    if (!localDirty) return
    // The page can disappear without an in-app exit, so the pending draft is flushed here. Raising the
    // browser's leave-page dialog is not an option: native prompts are banned across the app.
    const flushStudioDraftOnUnload = () => {
      const pending = draftPending.current
      if (!pending) return
      draftPending.current = null
      if (draftTimer.current) clearTimeout(draftTimer.current)
      draftTimer.current = null
      saveStudioLayout({
        activeConnectionId: pending.connectionId,
        draft: pending.text.slice(0, DRAFT_MAX_CHARS),
      })
    }
    window.addEventListener('beforeunload', flushStudioDraftOnUnload)
    window.addEventListener('pagehide', flushStudioDraftOnUnload)
    return () => {
      window.removeEventListener('beforeunload', flushStudioDraftOnUnload)
      window.removeEventListener('pagehide', flushStudioDraftOnUnload)
    }
  }, [localDirty])

  const refreshRecentLocal = useCallback(async () => {
    const request = ++recentRequestSeq.current
    setRecentLocalLoading(true)
    try {
      const recent = await listRecentLocalSqliteFiles()
      if (request !== recentRequestSeq.current) return
      setRecentLocalFiles(recent)
      setRecentLocalError(null)
    } catch (error) {
      if (request !== recentRequestSeq.current) return
      const message = error instanceof Error ? error.message : String(error)
      setRecentLocalFiles([])
      setRecentLocalError(message)
    } finally {
      if (request === recentRequestSeq.current) setRecentLocalLoading(false)
    }
  }, [])

  useEffect(() => {
    void refreshRecentLocal()
  }, [refreshRecentLocal])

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
    if (!activeTabId && tabs.length > 0) setActiveTabId(tabs[0]!.id)
  }, [activeTabId, tabs])

  useEffect(() => {
    const timer = setTimeout(persistSession, 400)
    return () => clearTimeout(timer)
  }, [tabs, activeTabId, persistSession])

  const [visitedTabIds, setVisitedTabIds] = useState<ReadonlySet<string>>(() => new Set())
  useEffect(() => {
    if (!activeTabId) return
    setVisitedTabIds((current) => {
      if (current.has(activeTabId)) return current
      const next = new Set(current)
      next.add(activeTabId)
      return next
    })
  }, [activeTabId])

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

  const guardKey = selection?.kind === 'saved'
    ? `saved:${selection.id}`
    : selection?.kind === 'local' ? `local:${localFile?.opfsId ?? selection.name}` : null
  const localGuard = guardKey ? guards[guardKey] : undefined
  const guard = selection?.kind === 'saved'
    ? {
        readOnly: activeSaved?.readOnly ?? false,
        production: activeSaved?.production ?? false,
      }
    : localGuard ?? DEFAULT_GUARD
  const unlockedUntil = selection?.kind === 'saved'
    ? activeSaved?.unlockedUntil
    : guardKey ? unlocks[guardKey] : undefined
  const unlocked = Boolean(unlockedUntil && unlockedUntil > Date.now())

  useEffect(() => {
    if (!guardKey || !unlockedUntil || unlockedUntil <= Date.now()) return
    const timeout = setTimeout(() => {
      if (selection?.kind === 'saved') {
        void refreshConnections()
        return
      }
      setUnlocks((current) => {
        if (!(guardKey in current)) return current
        const next = { ...current }
        delete next[guardKey]
        return next
      })
    }, unlockedUntil - Date.now())
    return () => clearTimeout(timeout)
  }, [guardKey, unlockedUntil, selection?.kind, refreshConnections])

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

  const updateGuard = (patch: Partial<ConnectionGuard>) => {
    if (!guardKey) return
    if (selection?.kind === 'saved' && activeSaved) {
      const next = { ...activeSaved, ...patch }
      setConnections((current) => current.map((entry) => entry.id === activeSaved.id ? next : entry))
      void updateConnectionFlags(activeSaved.id, patch)
        .then((saved) => setConnections((current) => current.map((entry) => entry.id === saved.id ? saved : entry)))
        .catch((error) => notifyError(error instanceof Error ? error.message : String(error)))
      return
    }
    const next = { ...guards, [guardKey]: { ...guard, ...patch } }
    setGuards(next)
    saveGuards(next)
    if (patch.readOnly === true) {
      setUnlocks((current) => {
        if (!(guardKey in current)) return current
        const copy = { ...current }
        delete copy[guardKey]
        return copy
      })
    }
  }

  const lockNow = () => {
    if (!guardKey) return
    if (selection?.kind === 'saved' && activeSaved) {
      void unlockConnection(activeSaved.id, 0)
        .then((saved) => setConnections((current) => current.map((entry) => entry.id === saved.id ? saved : entry)))
        .catch((error) => notifyError(error instanceof Error ? error.message : String(error)))
      return
    }
    setUnlocks((current) => {
      const next = { ...current }
      delete next[guardKey]
      return next
    })
  }

  const ensureWritable = async (): Promise<boolean> => {
    if (sessionReadOnly) {
      notify(t('development.database.app.read_only_blocked'), undefined, 'warning')
      return false
    }
    if (guard.readOnly && !unlocked) {
      const ok = await new Promise<boolean>((resolve) => setUnlockAsk({ resolve }))
      if (!ok) {
        notify(t('development.database.guard.cancelled'), undefined, 'warning')
        return false
      }
    }
    if (guard.production) {
      return await confirm({
        title: t('development.database.guard.prod_title', { name: activeSaved?.name ?? localFile?.name ?? '' }),
        description: t('development.database.guard.prod_description'),
        confirmLabel: t('development.database.guard.prod_confirm'),
        tone: 'danger',
      })
    }
    return true
  }

  const finishUnlock = (minutes: number | null) => {
    const ask = unlockAsk
    setUnlockAsk(null)
    if (!ask) return
    if (minutes === null) {
      ask.resolve(false)
      return
    }
    if (selection?.kind === 'saved' && activeSaved) {
      void unlockConnection(activeSaved.id, minutes)
        .then((saved) => {
          setConnections((current) => current.map((entry) => entry.id === saved.id ? saved : entry))
          ask.resolve(true)
        })
        .catch((error) => {
          notifyError(error instanceof Error ? error.message : String(error))
          ask.resolve(false)
        })
      return
    }
    if (guardKey) setUnlocks((current) => ({ ...current, [guardKey]: Date.now() + minutes * 60_000 }))
    ask.resolve(true)
  }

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

  const confirmDiagramDiscard = async (): Promise<boolean> => {
    if (!diagramDirty) return true
    return await confirm({
      title: t('development.database.diagram.discard_title'),
      description: t('development.database.diagram.discard_description'),
      confirmLabel: t('development.database.diagram.exit'),
      tone: 'danger',
    })
  }

  const confirmDiscardTab = async (id?: string): Promise<boolean> => {
    const pending = tabs.filter((tab) => (
      (dirtyTabs[tab.id] || (tab.kind === 'query' && queryDraftsRef.current[tab.id]?.dirty))
      && (id === undefined || tab.id === id)
    ))
    if (pending.length === 0) return true
    const hasData = pending.some((tab) => tab.kind === 'data')
    const hasQuery = pending.some((tab) => tab.kind === 'query')
    const title = hasData
      ? t('development.database.table.uncommitted')
      : hasQuery ? t('shell.unsaved_changes') : t('development.database.diagram.discard_title')
    const description = hasData
      ? t('development.database.table.refresh_blocked')
      : hasQuery ? undefined : t('development.database.diagram.discard_description')
    return await confirm({
      title,
      ...(description ? { description } : {}),
      confirmLabel: t(hasData || hasQuery ? 'development.database.table.discard' : 'development.database.diagram.exit'),
      tone: 'danger',
    })
  }

  const confirmDiscardLocal = async (): Promise<boolean> => {
    if (!(await confirmDiscardTab())) return false
    if (!(await confirmDiagramDiscard())) return false
    if (selection?.kind !== 'local' || !localDirty) return true
    return await confirm({
      title: t('development.database.app.local_discard_title'),
      description: t('development.database.app.local_discard_description'),
      confirmLabel: t('development.database.app.local_discard'),
      tone: 'danger',
    })
  }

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

  const activateLocalFile = (opened: LocalSqliteOpenFile) => {
    localFileRef.current = opened
    setLocalFile(opened)
    setSelection({ kind: 'local', name: opened.name, ...(opened.file ? { file: opened.file } : {}) })
    setLocalEpoch((epoch) => epoch + 1)
    setMobileSidebarOpen(false)
    setDialogOpen(false)
    if (opened.notice) notify(opened.name, opened.notice, 'warning')
    void refreshRecentLocal()
  }

  const handleRemoveRecentLocal = (id: string) => {
    void (async () => {
      const name = recentLocalFiles.find((entry) => entry.id === id)?.name ?? id
      const ok = await confirm({
        title: t('development.database.local.remove_recent_title', { name }),
        description: t('development.database.local.remove_recent_description'),
        confirmLabel: t('development.database.local.remove_recent'),
        tone: 'danger',
      })
      if (!ok) return
      try {
        await removeRecentLocalSqliteFile(id)
        await refreshRecentLocal()
        notify(t('development.database.local.remove_recent_done'), undefined, 'success')
      } catch (error) {
        notifyError(error instanceof Error ? error.message : String(error))
      }
    })()
  }

  const handleLocalFile = (file: File, handle?: FileSystemFileHandle) => {    void (async () => {
      const request = ++localOpenSeq.current
      if (!(await confirmDiscardLocal())) return
      try {
        const opened = await openLocalSqliteFile(file, handle)
        if (request === localOpenSeq.current) activateLocalFile(opened)
      } catch (error) {
        if (request === localOpenSeq.current) notifyError(error instanceof Error ? error.message : String(error))
      }
    })()
  }

  const handleNewLocal = () => {
    void (async () => {
      const request = ++localOpenSeq.current
      if (!(await confirmDiscardLocal())) return
      try {
        const opened = await createLocalSqliteFile(NEW_LOCAL_NAME)
        if (request === localOpenSeq.current) activateLocalFile(opened)
      } catch (error) {
        if (request === localOpenSeq.current) notifyError(error instanceof Error ? error.message : String(error))
      }
    })()
  }

  const handleRecentLocal = (id: string) => {
    void (async () => {
      const request = ++localOpenSeq.current
      if (!(await confirmDiscardLocal())) return
      try {
        const opened = await openRecentLocalSqliteFile(id)
        if (request === localOpenSeq.current) activateLocalFile(opened)
      } catch (error) {
        if (request === localOpenSeq.current) notifyError(error instanceof Error ? error.message : String(error))
      }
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

  const applyLocalSave = (result: LocalSqliteSaveResult) => {
    const current = localFileRef.current
    const changed = current !== null && result.dirty !== true && (
      current.name !== result.name
      || current.opfsId !== result.opfsId
      || current.handle !== result.handle
    )
    if (changed) {
      // The in-memory database stays the live source; only its persistence pointers change. The
      // driver is rebound instead of recreated, so tabs, drafts and scroll state survive Save As.
      const next: LocalSqliteOpenFile = {
        name: result.name,
        ...(result.opfsId ? { opfsId: result.opfsId } : {}),
        ...(result.handle ? { handle: result.handle } : {}),
        recent: result,
      }
      localFileRef.current = next
      setLocalFile(next)
      driver?.rebindStorage?.({
        ...(result.opfsId ? { opfsId: result.opfsId } : {}),
        ...(result.handle ? { handle: result.handle } : {}),
      })
      setSelection((active) => (active?.kind === 'local' ? { ...active, name: next.name } : active))
      // Save As changes the persistence identity, so the next visit must find the session there.
      const nextSessionKey = `local:${result.opfsId ?? next.name}`
      sessionKeyRef.current = nextSessionKey
      sessionRestoredRef.current = nextSessionKey
    }
    const recent: LocalSqliteRecent = {
      id: result.id,
      name: result.name,
      size: result.size,
      updatedAt: result.updatedAt,
      storage: result.storage,
    }
    setRecentLocalFiles((entries) => [recent, ...entries.filter((entry) => entry.id !== recent.id)])
    setLocalDirty(result.dirty ?? false)
    void refreshRecentLocal()
  }

  const handleSaveLocal = async () => {
    if (selection?.kind !== 'local' || !driver?.save) return
    setLocalSaving(true)
    try {
      const result = await driver.save()
      applyLocalSave(result)
      notify(t('common.save'), undefined, 'success')
    } catch (error) {
      notifyError(error instanceof Error ? error.message : String(error))
    } finally {
      setLocalSaving(false)
    }
  }

  const downloadLocalFile = async () => {
    if (!driver?.exportFile) throw new Error('The local database could not be exported.')
    const bytes = await driver.exportFile()
    const source = localFile?.name ?? 'database.sqlite'
    const filename = /\.(?:sqlite3?|db3?)$/i.test(source) ? source : `${source}.sqlite`
    downloadBlob(filename, new Blob([new Uint8Array(bytes)], { type: 'application/x-sqlite3' }))
    notify(t('development.database.app.download_sqlite_done'), undefined, 'success')
  }

  const handleDownloadLocal = async () => {
    if (selection?.kind !== 'local' || !driver?.exportFile) return
    setLocalSaving(true)
    try {
      if (!driver.save) {
        await downloadLocalFile()
        return
      }
      const picked = await pickLocalSqliteSaveHandle(localFile?.name ?? selection.name)
      if (picked.kind === 'cancelled') return
      if (picked.kind === 'unavailable') {
        const detail = picked.error
          ? `File System Access picker failed (${picked.error instanceof Error ? picked.error.message : String(picked.error)}); downloading instead.`
          : 'File System Access is unavailable; downloading instead.'
        notify(t('development.database.app.download_sqlite'), detail, 'warning')
        await downloadLocalFile()
        return
      }
      try {
        const result = await driver.save({ handle: picked.handle, saveAs: true })
        applyLocalSave(result)
        notify(t('development.database.app.download_sqlite_done'), undefined, 'success')
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        notify(t('development.database.app.download_sqlite'), `Direct save failed (${message}); downloading instead.`, 'warning')
        await downloadLocalFile()
      }
    } catch (error) {
      notifyError(error instanceof Error ? error.message : String(error))
    } finally {
      setLocalSaving(false)
    }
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

  const handleFlags = async (connection: DatabaseConnectionView, flags: { isFavorite?: boolean; isPinned?: boolean }) => {
    const next = { ...connection, ...flags }
    setConnections((current) => sortConnections(current.map((entry) => entry.id === connection.id ? next : entry)))
    try {
      const saved = await updateConnectionFlags(connection.id, flags)
      setConnections((current) => sortConnections(current.map((entry) => entry.id === saved.id ? saved : entry)))
    } catch (error) {
      setConnections((current) => sortConnections(current.map((entry) => entry.id === connection.id ? connection : entry)))
      notifyError(error instanceof Error ? error.message : String(error))
    }
  }

  const saveOrder = async (next: DatabaseConnectionView[]) => {
    const previous = connections
    setConnections(next)
    try {
      await saveConnectionOrder(next.map((connection) => connection.id))
    } catch (error) {
      setConnections(previous)
      notifyError(error instanceof Error ? error.message : String(error))
    }
  }

  const handleReorder = (sourceId: string, targetId: string) => {
    const from = connections.findIndex((connection) => connection.id === sourceId)
    const to = connections.findIndex((connection) => connection.id === targetId)
    if (from < 0 || to < 0) return
    void saveOrder(moveItem(connections, from, to))
  }

  const handleMove = (id: string, direction: 'up' | 'down') => {
    const index = connections.findIndex((connection) => connection.id === id)
    if (index < 0) return
    const target = direction === 'up' ? index - 1 : index + 1
    if (target < 0 || target >= connections.length) return
    void saveOrder(moveItem(connections, index, target))
  }

  const openTab = (tab: StudioTabState) => {
    const existing = tabs.find((entry) => entry.kind === tab.kind && entry.table === tab.table && tab.kind !== 'query')
    if (existing) {
      setActiveTabId(existing.id)
      if (isSmall) setMobileSidebarOpen(false)
      return
    }
    setTabs((current) => [...current, tab])
    setActiveTabId(tab.id)
    if (isSmall) setMobileSidebarOpen(false)
  }

  const openDataTab = (table: string) => {
    openTab({ id: nextTabId(), kind: 'data', table })
  }

  const openSchemaTab = (table: string) => {
    openTab({ id: nextTabId(), kind: 'schema', table })
  }

  const openQueryTab = (initialSql?: string) => {
    const tab = queryTab(initialSql)
    setTabs((current) => [...current, tab])
    setActiveTabId(tab.id)
    setMenuOpen(false)
  }

  const openToolsTab = () => {
    openTab({ id: nextTabId(), kind: 'tools' })
    setMenuOpen(false)
  }

  const openErdTab = () => {
    openTab({ id: nextTabId(), kind: 'erd' })
    setMenuOpen(false)
  }

  const focusTab = (id: string) => {
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>(`[data-tab-id="${id}"]`)?.focus({ preventScroll: true })
    })
  }

  const closeTab = (id: string) => {
    void (async () => {
      const target = tabs.find((tab) => tab.id === id)
      if (!target) return
      if (target.kind === 'erd' && !(await confirmDiagramDiscard())) return
      if (target && !(await confirmDiscardTab(id))) return
      const index = tabs.findIndex((tab) => tab.id === id)
      if (index < 0) return
      cancelPendingDraft(id)
      if (target.kind === 'query') clearQueryDraft(id)
      else setTabDirty(id, false)
      const next = tabs.filter((tab) => tab.id !== id)
      if (next.length === 0) {
        const replacement = queryTab()
        setTabs([replacement])
        setActiveTabId(replacement.id)
        focusTab(replacement.id)
        return
      }
      const adjacent = next[Math.min(index, next.length - 1)]!
      if (activeTabId === id) setActiveTabId(adjacent.id)
      setTabs(next)
      focusTab(adjacent.id)
    })()
  }

  const tabTitle = (tab: StudioTab) => {
    if (tab.kind === 'query') return t('development.database.app.query')
    if (tab.kind === 'tools') return t('development.database.app.mass_ops')
    if (tab.kind === 'erd') return t('development.database.app.erd')
    if (tab.table) return t('development.database.app.tab_with_table', {
      title: tab.kind === 'data' ? t('development.database.app.data') : t('development.database.app.schema'),
      table: tab.table,
    })
    return t('development.database.app.query')
  }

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
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex h-10 shrink-0 items-center gap-0.5 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-1.5">
        <div
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto"
          role="tablist"
          aria-label={t('development.database.app.tabs')}
        >
          {tabs.map((tab) => {
            const active = tab.id === activeTabId
            const dirty = Boolean(dirtyTabs[tab.id] || (tab.kind === 'query' && queryDrafts[tab.id]?.dirty))
            const title = tab.kind === 'query' && queryTabNumbers.size > 1
              ? `${t('development.database.app.query')} ${queryTabNumbers.get(tab.id)}`
              : tabTitle(tab)
            const tabId = `${studioId}-tab-${tab.id}`
            const panelId = `${studioId}-panel-${tab.id}`
            return (
              <div
                key={tab.id}
                className={cn(
                  'group flex h-8 max-w-52 min-w-0 shrink-0 items-center gap-1 rounded-t-[var(--r-md)] border border-b-0 px-1 text-[length:var(--text-12)]',
                  active
                    ? 'border-[var(--border-default)] bg-[var(--bg-base)] text-[var(--text-primary)]'
                    : 'border-transparent text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                )}
              >
                <button
                  type="button"
                  id={tabId}
                  data-tab-id={tab.id}
                  data-query-dirty={tab.kind === 'query' ? queryDrafts[tab.id]?.dirty ?? false : undefined}
                  data-query-revision={tab.kind === 'query' ? queryDrafts[tab.id]?.revision : undefined}
                  className="flex h-full min-w-0 flex-1 items-center gap-1 rounded-t-[var(--r-sm)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent)]"
                  role="tab"
                  aria-selected={active}
                  aria-controls={panelId}
                  tabIndex={active ? 0 : -1}
                  onClick={() => setActiveTabId(tab.id)}
                  onKeyDown={(event) => {
                    if (isImeComposing(event)) return
                    const index = tabs.findIndex((entry) => entry.id === tab.id)
                    const next = event.key === 'ArrowLeft'
                      ? (index - 1 + tabs.length) % tabs.length
                      : event.key === 'ArrowRight'
                        ? (index + 1) % tabs.length
                        : event.key === 'Home'
                          ? 0
                          : event.key === 'End'
                            ? tabs.length - 1
                            : -1
                    if (next < 0) return
                    event.preventDefault()
                    const target = tabs[next]!.id
                    setActiveTabId(target)
                    focusTab(target)
                  }}
                >
                  {tabKindIcon(tab.kind)}
                  <span className="min-w-0 flex-1 truncate">{title}</span>
                  {dirty && (
                    <span role="img" aria-label={t('shell.unsaved_changes')} title={t('shell.unsaved_changes')} className="size-1.5 shrink-0 rounded-full bg-current" />
                  )}
                </button>
                <button
                  type="button"
                  aria-label={`${t('development.database.app.close_tab')} ${title}`}
                  title={t('development.database.app.close_tab')}
                  onClick={() => closeTab(tab.id)}
                  className={cn(
                    'shrink-0 rounded p-0.5 text-[var(--text-quaternary)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--accent)]',
                    active ? 'opacity-70 group-hover:opacity-100 group-focus-within:opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100',
                  )}
                >
                  <X size={12} />
                </button>
              </div>
            )
          })}
        </div>
        <Tooltip label={t('development.database.app.new_tab')}>
          <IconButton
            ref={menuAnchor}
            label={t('development.database.app.new_tab')}
            size="sm"
            onClick={() => setMenuOpen((open) => !open)}
            aria-haspopup="menu"
            aria-expanded={menuOpen}
          >
            <Plus size={14} />
          </IconButton>
        </Tooltip>
        <Tooltip label={t('development.database.app.assistant')}>
          <IconButton
            label={t('development.database.app.assistant')}
            size="sm"
            active={assistantDockOpen}
            onClick={() => useUi.getState().toggleAssistantDock()}
          >
            <Bot size={14} />
          </IconButton>
        </Tooltip>
        {selection && (
          <Tooltip label={t(maskSensitive ? 'development.database.app.mask_on' : 'development.database.app.mask_off')}>
            <IconButton
              label={t(maskSensitive ? 'development.database.app.mask_on' : 'development.database.app.mask_off')}
              size="sm"
              active={maskSensitive}
              aria-pressed={maskSensitive}
              onClick={() => setMaskSensitive((value) => {
                writeMaskPreference(!value)
                return !value
              })}
            >
              {maskSensitive ? <EyeOff size={14} /> : <Eye size={14} />}
            </IconButton>
          </Tooltip>
        )}
        {selection && (
          <Tooltip label={t(sessionReadOnly ? 'development.database.app.read_only_on' : 'development.database.app.read_only_off')}>
            <IconButton
              label={t(sessionReadOnly ? 'development.database.app.read_only_on' : 'development.database.app.read_only_off')}
              size="sm"
              active={sessionReadOnly}
              aria-pressed={sessionReadOnly}
              onClick={() => setSessionReadOnly((value) => !value)}
            >
              {sessionReadOnly ? <Lock size={14} /> : <Unlock size={14} />}
            </IconButton>
          </Tooltip>
        )}
        <Tooltip label={t('development.database.shortcuts.show')}>
          <IconButton
            label={t('development.database.shortcuts.show')}
            size="sm"
            onClick={() => setShortcutsOpen(true)}
          >
            <Keyboard size={14} />
          </IconButton>
        </Tooltip>
        {!isSmall && selection && (
          <span className="max-w-48 truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {selection.kind === 'local' ? selection.name : activeSaved?.name}
          </span>
        )}
      </div>

      <Menu
        anchor={menuAnchor}
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        label={t('development.database.app.new_tab')}
        items={[
          { id: 'query', label: t('development.database.app.new_query'), icon: <FileCode2 size={13} />, onSelect: () => openQueryTab() },
          { id: 'table', label: t('development.database.app.new_table'), icon: <Pencil size={13} />, disabled: !schema, onSelect: () => { setMenuOpen(false); openTab({ id: nextTabId(), kind: 'schema' }) } },
          { id: 'tools', label: t('development.database.app.mass_ops'), icon: <Trash2 size={13} />, disabled: !schema || schema.tables.length === 0, onSelect: openToolsTab },
          { id: 'erd', label: t('development.database.app.erd'), icon: <GitBranch size={13} />, disabled: !schema || schema.tables.length === 0, onSelect: openErdTab },
          { id: 'transfer', label: t('development.database.transfer.title'), icon: <ArrowRightLeft size={13} />, disabled: !schema || schema.tables.length === 0 || !driver || connections.length === 0, onSelect: () => { setMenuOpen(false); setTransferOpen(true) } },
          { id: 'compare', label: t('development.database.compare.title'), icon: <GitCompare size={13} />, disabled: !schema || schema.tables.length === 0 || !driver, onSelect: () => { setMenuOpen(false); setCompareOpen(true) } },
        ]}
      />

      <div className="min-h-0 flex-1">
        {!selection ? (
          <Empty
            art="select"
            title={t('development.database.app.connect')}
            description={t('development.database.app.connect_description')}
            action={
              <Button size="sm" onClick={() => { setEditingConnection(null); setDialogOpen(true) }}>
                <Plus size={14} />
                {t('development.database.app.new_connection')}
              </Button>
            }
          />
        ) : !driver || !activeTab ? (
          <div className="flex h-full items-center justify-center text-[length:var(--text-12)] text-[var(--text-tertiary)]">
            <Loader2 size={14} className="mr-2 animate-spin" />
            {t('development.database.app.connecting')}
          </div>
        ) : (
          tabs.map((tab) => {
            const active = tab.id === activeTabId
            const mounted = active || visitedTabIds.has(tab.id)
            return (
              <div
                key={tab.id}
                id={`${studioId}-panel-${tab.id}`}
                role="tabpanel"
                aria-labelledby={`${studioId}-tab-${tab.id}`}
                className={active ? 'h-full min-h-0' : 'hidden'}
              >
                {mounted && renderTabContent(tab, active)}
              </div>
            )
          })
        )}
      </div>
    </div>
  )

  return (
    <div
      data-testid="studio-app-root"
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--bg-base)] [&_button]:min-h-11 [&_button]:min-w-11 [&_input]:min-h-11 [&_input]:min-w-11 md:[&_button]:min-h-0 md:[&_button]:min-w-0 md:[&_input]:min-h-0 md:[&_input]:min-w-0"
    >
      {isSmall ? (
        <>
          <header className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-2">
            <Tooltip label={t('development.database.app.sidebar')}>
              <IconButton label={t('development.database.app.sidebar')} size="sm" onClick={() => setMobileSidebarOpen(true)}>
                <MenuIcon size={16} />
              </IconButton>
            </Tooltip>
            <Database size={16} className="shrink-0 text-[var(--accent)]" />
            <span className="min-w-0 flex-1 truncate text-[length:var(--text-14)] font-medium text-[var(--text-primary)]">
              {selection ? (selection.kind === 'local' ? selection.name : activeSaved?.name) : t('development.database.app.title')}
            </span>
            <Tooltip label={t('development.database.app.new_connection')}>
              <IconButton label={t('development.database.app.new_connection')} size="sm" onClick={() => { setEditingConnection(null); setDialogOpen(true) }}>
                <Plus size={16} />
              </IconButton>
            </Tooltip>
          </header>
          <section aria-label={t('development.database.app.title')} className="min-h-0 flex-1">{main}</section>
          {assistantDockOpen && !IS_DEMO_MODE && (
            <AssistantDock surface="database" database={databaseContext} />
          )}
          <Drawer
            open={mobileSidebarOpen}
            onClose={() => setMobileSidebarOpen(false)}
            side="left"
            width={Math.min(380, Math.max(280, sidebarWidth))}
            title={t('development.database.app.title')}
          >
            {sidebar}
          </Drawer>
        </>
      ) : (
        <div className="flex min-h-0 flex-1">
          <div
            className="shrink-0 overflow-hidden transition-[width] duration-[var(--dur-slow)] ease-[var(--ease-out)]"
            style={{ width: sidebarCollapsed ? STUDIO_SIDEBAR_WIDTH.collapsed : sidebarWidth }}
          >
            {sidebar}
          </div>
          {!sidebarCollapsed && (
            <Resizer
              label={t('development.database.app.resize_sidebar')}
              value={sidebarWidth}
              min={STUDIO_SIDEBAR_WIDTH.min}
              max={STUDIO_SIDEBAR_WIDTH.max}
              onChange={(width) => { autoWidth.current = false; setSidebarWidth(width) }}
              onReset={() => { autoWidth.current = false; setSidebarWidth(STUDIO_SIDEBAR_WIDTH.default) }}
            />
          )}
          <section aria-label={t('development.database.app.title')} className="min-h-0 min-w-0 flex-1">{main}</section>
          {assistantDockOpen && !IS_DEMO_MODE && (
            <AssistantDock surface="database" database={databaseContext} />
          )}
        </div>
      )}

      {driver && (
        <DatabaseDumpDialog
          open={dumpOpen}
          driver={driver}
          schema={schema ?? EMPTY_SCHEMA}
          connectionName={activeSaved?.name ?? localFile?.name ?? 'database'}
          onClose={() => setDumpOpen(false)}
          onError={notifyError}
        />
      )}

      {driver && (
        <CompareDialog
          open={compareOpen}
          sourceDriver={driver}
          sourceLabel={activeSaved?.name ?? localFile?.name ?? ''}
          {...(selection?.kind === 'saved' ? { sourceConnectionId: selection.id } : {})}
          sourceSchema={schema ?? EMPTY_SCHEMA}
          connections={connections}
          onClose={() => setCompareOpen(false)}
          onError={notifyError}
        />
      )}

      {driver && (
        <DataTransferDialog
          open={transferOpen}
          sourceDriver={driver}
          sourceLabel={activeSaved?.name ?? localFile?.name ?? ''}
          {...(selection?.kind === 'saved' ? { sourceConnectionId: selection.id } : {})}
          schema={schema ?? EMPTY_SCHEMA}
          connections={connections}
          onClose={() => setTransferOpen(false)}
          onError={notifyError}
        />
      )}

      {driver && (
        <DatabaseSearchPanel
          open={searchOpen}
          tables={schema?.tables ?? []}
          driver={driver}
          onClose={() => setSearchOpen(false)}
          onOpenTable={openDataTab}
          onError={notifyError}
        />
      )}

      <StudioCommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        connections={connections}
        hasLocal={Boolean(localFile)}
        schema={schema}
        onSelectSaved={(id) => {
          void (async () => {
            if (!(await confirmDiscardLocal())) return
            setSelection((current) => current?.kind === 'saved' && current.id === id ? current : { kind: 'saved', id })
          })()
        }}
        onSelectLocal={() => {
          void (async () => {
            if (!localFile || !(await confirmDiscardLocal())) return
            setSelection((current) => current?.kind === 'local'
              ? current
              : { kind: 'local', name: localFile.name, file: localFile.file })
          })()
        }}
        onOpenData={openDataTab}
        onOpenSchema={openSchemaTab}
        onViewSql={(definition) => { setSqlViewOpen(definition); setSqlDraft(definition.sql) }}
        onNewQuery={() => openQueryTab()}
        onExportSchema={handleExportSchema}
        onRefreshSchema={() => { if (driver) void reloadSchema(driver) }}
        onShowShortcuts={() => setShortcutsOpen(true)}
      />

      <ShortcutHelpDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />

      <ConnectionDialog
        open={dialogOpen}
        onOpenChange={setDialogOpen}
        editing={editingConnection}
        onSaved={handleSaved}
        onLocalFile={handleLocalFile}
        onError={notifyError}
        recentLocalFiles={recentLocalFiles}
        onOpenRecentLocal={handleRecentLocal}
      />

      <Modal
        open={sqlViewOpen !== null}
        onClose={() => setSqlViewOpen(null)}
        title={t('development.database.app.sql_definition')}
        description={sqlViewOpen ? t('development.database.app.definition_hint', { name: sqlViewOpen.name }) : undefined}
        width={720}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => setSqlViewOpen(null)}>{t('development.database.common.cancel')}</Button>
            <Button variant="secondary" size="sm" onClick={() => { if (sqlDraft) void copyText(sqlDraft).then((ok) => notify(ok ? t('development.database.common.copied') : t('development.database.common.copy_failed'), undefined, ok ? 'success' : 'danger')) }}>
              <Code2 size={14} />
              {t('development.database.common.copy')}
            </Button>
            <Button size="sm" disabled={definitionSaving} onClick={() => void saveDefinition()}>
              {definitionSaving && <Loader2 size={13} className="animate-spin" />}
              {t('development.database.app.definition_save')}
            </Button>
          </>
        }
      >
        <textarea
          value={sqlDraft}
          onChange={(event) => setSqlDraft(event.target.value)}
          spellCheck={false}
          aria-label={t('development.database.app.sql_definition')}
          className="h-[50vh] w-full resize-none rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-inset)] p-3 font-mono text-[length:var(--text-11)] leading-relaxed text-[var(--text-primary)] outline-none"
        />
      </Modal>

      <Modal
        open={unlockAsk !== null}
        onClose={() => finishUnlock(null)}
        title={t('development.database.guard.unlock_title')}
        description={t('development.database.guard.unlock_description')}
        width={440}
        footer={
          <>
            <Button variant="ghost" size="sm" onClick={() => finishUnlock(null)}>{t('development.database.common.cancel')}</Button>
            <Button variant="secondary" size="sm" onClick={() => finishUnlock(1)}>{t('development.database.guard.unlock_minutes', { minutes: 1 })}</Button>
            <Button size="sm" onClick={() => finishUnlock(5)}>{t('development.database.guard.unlock_minutes', { minutes: 5 })}</Button>
          </>
        }
      >
        <div />
      </Modal>
    </div>
  )
}
