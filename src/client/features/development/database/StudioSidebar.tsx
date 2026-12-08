import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import {
  ChevronDown,
  Clock,
  ChevronRight,
  Cloud,
  Code2,
  Database,
  Download,
  FileCode2,
  FilePlus2,
  FileText,
  GripVertical,
  Info,
  KeyRound,
  Loader2,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  Pencil,
  Pin,
  Plus,
  Save,
  Search,
  Settings2,
  Star,
  Table2,
  Trash2,
  X,
  Zap,
} from 'lucide-react'
import type { DatabaseConnectionView, SchemaModel } from '@shared/development/database/types'
import { TURSO_PLATFORM_CAPABILITIES } from '@shared/development/database/types'
import { D1_PLATFORM_LABEL } from '@shared/development/database/types'
import { cn } from '../../../lib/cn'
import { isImeComposing } from '../../../lib/ime'
import { t } from '../../../lib/i18n'
import { Button, IconButton } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { Modal, Menu, Tooltip } from '../../../components/overlay'
import { GuardPanel } from './GuardPanel'
import { getDatabaseCapabilities, type LocalSqliteRecent } from './drivers'
import { databaseCapabilitySummary } from './capability-text'
import { readJsonPreference, writeJsonPreference } from './preferences'
import type { ConnectionGuard } from './guards'
import { consumePendingStudioObjectLocation, STUDIO_OBJECT_LOCATION_EVENT, type StudioObjectLocation, type StudioSelection } from './types'

export type ConnectionFilter = 'all' | 'pinned' | 'favorite'

export interface StudioSidebarProps {
  collapsed?: boolean
  connections: DatabaseConnectionView[]
  loading: boolean
  connectionsError?: string | null
  onRetryConnections?: () => void
  selection: StudioSelection | null
  localName?: string
  localDirty?: boolean
  localRecentId?: string
  recentLocalFiles?: LocalSqliteRecent[]
  recentLocalLoading?: boolean
  recentLocalError?: string | null
  onRetryRecentLocal?: () => void
  onSelectRecentLocal?: (id: string) => void
  onRemoveRecentLocal?: (id: string) => void
  onSaveLocal?: () => void
  localSaving?: boolean
  schema: SchemaModel | null
  schemaError?: string | null
  schemaLoading: boolean
  onRetrySchema?: () => void
  tableSearch: string
  onTableSearch: (value: string) => void
  connSearch: string
  onConnSearch: (value: string) => void
  connFilter: ConnectionFilter
  onConnFilter: (value: ConnectionFilter) => void
  onSelectSaved: (id: string) => void
  onSelectLocal: () => void
  onNewLocal: () => void
  onDownloadLocal?: () => void
  onNew: () => void
  onEdit: (connection: DatabaseConnectionView) => void
  onDelete: (connection: DatabaseConnectionView) => void
  onToggleFavorite: (connection: DatabaseConnectionView) => void
  onTogglePinned: (connection: DatabaseConnectionView) => void
  onReorder: (sourceId: string, targetId: string) => void
  onMove: (id: string, direction: 'up' | 'down') => void
  onOpenData: (table: string) => void
  onOpenSchema: (table: string) => void
  guard?: ConnectionGuard
  unlockedUntil?: number
  onGuardChange?: (patch: Partial<ConnectionGuard>) => void
  onLockNow?: () => void
  onExportSchema?: () => void
  onExportDoc?: () => void
  onSearchData?: () => void
  onExportDatabase?: () => void
  onViewSql: (definition: { kind: 'view' | 'trigger'; name: string; sql: string }) => void
  onCollapse?: () => void
  onExpand?: () => void
  collapsible?: boolean
}

const CONNECTION_METADATA_STORAGE_KEY = 'inkstone.development.database.connection-metadata.v1'
const CONNECTION_COLORS = ['accent', 'success', 'warning', 'danger'] as const
const CONNECTION_COLOR_LABEL = {
  accent: 'development.database.connection.color_accent',
  success: 'development.database.connection.color_success',
  warning: 'development.database.connection.color_warning',
  danger: 'development.database.connection.color_danger',
} as const
const CONNECTION_GROUP_MAX_CHARS = 80
const CONNECTION_ENVIRONMENT_MAX_CHARS = 40
const SIDEBAR_OBJECT_LIMIT = 60

type ConnectionColor = (typeof CONNECTION_COLORS)[number]

interface ConnectionMetadata {
  group: string
  color: ConnectionColor
  environment: string
  lastUsedAt: number
}

type ConnectionMetadataMap = Record<string, ConnectionMetadata>

interface ConnectionMetadataDraft {
  connection: DatabaseConnectionView
  group: string
  color: ConnectionColor
  environment: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function metadataText(value: unknown, max: number): string {
  return typeof value === 'string' ? value.trim().slice(0, max) : ''
}

function readConnectionMetadata(): ConnectionMetadataMap {
  const parsed = readJsonPreference<unknown>(CONNECTION_METADATA_STORAGE_KEY, {})
  if (!isRecord(parsed)) return {}
  const next: ConnectionMetadataMap = Object.create(null) as ConnectionMetadataMap
  for (const [id, value] of Object.entries(parsed)) {
    if (!id || id.length > 200 || !isRecord(value)) continue
    const color = CONNECTION_COLORS.find((candidate) => candidate === value.color) ?? 'accent'
    const lastUsedAt = typeof value.lastUsedAt === 'number' && Number.isFinite(value.lastUsedAt)
      ? Math.max(0, Math.floor(value.lastUsedAt))
      : 0
    next[id] = {
      group: metadataText(value.group, CONNECTION_GROUP_MAX_CHARS),
      color,
      environment: metadataText(value.environment, CONNECTION_ENVIRONMENT_MAX_CHARS),
      lastUsedAt,
    }
  }
  return next
}

function writeConnectionMetadata(metadata: ConnectionMetadataMap): void {
  writeJsonPreference(CONNECTION_METADATA_STORAGE_KEY, metadata)
}

/** Drops sidebar-only metadata when the server connection is deleted. */
export function forgetConnectionMetadata(id: string): void {
  const metadata = readConnectionMetadata()
  if (!(id in metadata)) return
  delete metadata[id]
  writeConnectionMetadata(metadata)
}

function metadataFor(connection: DatabaseConnectionView, metadata: ConnectionMetadataMap): ConnectionMetadata {
  const stored = metadata[connection.id]
  return {
    group: stored?.group ?? '',
    color: stored?.color ?? 'accent',
    environment: stored?.environment || (connection.production ? 'production' : 'development'),
    lastUsedAt: stored?.lastUsedAt ?? 0,
  }
}

function isStudioObjectLocation(value: unknown): value is StudioObjectLocation {
  if (!isRecord(value) || typeof value.name !== 'string' || !value.name || value.name.length > 512) return false
  if (value.kind === 'table' || value.kind === 'view' || value.kind === 'trigger') return true
  return value.kind === 'column' && typeof value.table === 'string' && Boolean(value.table) && value.table.length <= 512
}

function connectionSub(connection: DatabaseConnectionView): string {
  if (connection.type === 'd1') return connection.d1DatabaseName || 'D1'
  return connection.tursoUrl || 'Turso'
}

function ConnectionIcon({ type }: { type: DatabaseConnectionView['type'] }) {
  return type === 'd1'
    ? <Zap size={14} className="shrink-0" />
    : <Database size={14} className="shrink-0" />
}

function LocalFileItem({
  entry,
  active,
  dirty,
  saving,
  onSelect,
  onSave,
  onDownload,
  onRemove,
}: {
  entry: LocalSqliteRecent | { name: string }
  active: boolean
  dirty: boolean
  saving: boolean
  onSelect?: () => void
  onSave?: () => void
  onDownload?: () => void
  onRemove?: () => void
}) {
  const recent = 'updatedAt' in entry ? entry : null
  const removeAnchor = useRef<HTMLButtonElement>(null)
  const [removeOpen, setRemoveOpen] = useState(false)
  return (
    <div className="group flex items-center">
      <button
        type="button"
        onClick={onSelect}
        disabled={!onSelect}
        aria-current={active ? 'true' : undefined}
        className={cn(
          'flex min-h-9 min-w-0 flex-1 items-center gap-1.5 rounded-[var(--r-md)] px-1.5 py-1 text-left text-[length:var(--text-12)]',
          active ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : 'text-[var(--text-primary)] hover:bg-[var(--bg-hover)]',
        )}
      >
        <FileCode2 size={14} className="shrink-0 text-[var(--text-tertiary)]" />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{entry.name}</span>
          <span className="block truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {dirty
              ? t('development.database.app.local_dirty')
              : recent
                ? `${new Date(recent.updatedAt).toLocaleString()} · ${recent.storage === 'opfs' ? 'OPFS' : 'File System Access'}`
                : t('development.database.app.local_file_memory')}
          </span>
        </span>
      </button>
      {active && (onSave || onDownload) && (
        <div className="flex shrink-0 items-center opacity-0 focus-within:opacity-100 group-hover:opacity-100 max-sm:opacity-100">
          {onSave && (
            <Tooltip label={t('common.save')}>
              <IconButton label={t('common.save')} size="sm" onClick={onSave} disabled={saving}>
                {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
              </IconButton>
            </Tooltip>
          )}
          {onDownload && (
            <Tooltip label={t('development.database.app.download_sqlite')}>
              <IconButton
                label={t('development.database.app.download_sqlite')}
                size="sm"
                onClick={onDownload}
                disabled={saving}
              >
                <Download size={12} />
              </IconButton>
            </Tooltip>
          )}
        </div>
      )}
      {recent && onRemove && (
        <div className="flex shrink-0 items-center">
          <IconButton
            ref={removeAnchor}
            label={`${t('development.database.local.remove_recent')} · ${entry.name}`}
            size="sm"
            onClick={() => setRemoveOpen((open) => !open)}
            aria-haspopup="menu"
            aria-expanded={removeOpen}
          >
            <MoreHorizontal size={14} />
          </IconButton>
          <Menu
            anchor={removeAnchor}
            open={removeOpen}
            onClose={() => setRemoveOpen(false)}
            label={`${entry.name} ${t('development.database.local.remove_recent')}`}
            align="end"
            items={[{
              id: 'remove',
              label: t('development.database.local.remove_recent'),
              icon: <Trash2 size={13} />,
              tone: 'danger' as const,
              onSelect: () => {
                setRemoveOpen(false)
                onRemove()
              },
            }]}
          />
        </div>
      )}
    </div>
  )
}

function ConnectionItem({
  connection,
  metadata,
  active,
  onSelect,
  onCustomize,
  onEdit,
  onDelete,
  onToggleFavorite,
  onTogglePinned,
  onReorder,
  onMove,
}: {
  connection: DatabaseConnectionView
  metadata: ConnectionMetadata
  active: boolean
  onSelect: () => void
  onCustomize: () => void
  onEdit: () => void
  onDelete: () => void
  onToggleFavorite: () => void
  onTogglePinned: () => void
  onReorder: (sourceId: string, targetId: string) => void
  onMove: (direction: 'up' | 'down') => void
}) {
  const dragId = useRef<string | null>(null)
  const actionsAnchor = useRef<HTMLButtonElement>(null)
  const [actionsOpen, setActionsOpen] = useState(false)
  return (
    <div
      data-connection-id={connection.id}
      data-connection-color={metadata.color}
      className={cn('group flex items-center rounded-[var(--r-md)]', active && 'bg-[var(--accent-soft)]')}
      style={{ '--connection-color': `var(--${metadata.color})` } as CSSProperties}
      draggable
      onDragStart={(event) => {
        dragId.current = connection.id
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', connection.id)
      }}
      onDragOver={(event) => {
        if (dragId.current && dragId.current !== connection.id) event.preventDefault()
      }}
      onDrop={(event) => {
        event.preventDefault()
        const source = dragId.current ?? event.dataTransfer.getData('text/plain')
        dragId.current = null
        if (source && source !== connection.id) onReorder(source, connection.id)
      }}
      onDragEnd={() => {
        dragId.current = null
      }}
    >
      <button
        type="button"
        aria-label={t('development.database.app.drag_to_reorder')}
        title={t('development.database.app.drag_to_reorder')}
        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
        className="flex h-8 w-5 shrink-0 cursor-grab touch-none items-center justify-center text-[var(--text-quaternary)] opacity-0 focus-visible:opacity-100 group-hover:opacity-100 active:cursor-grabbing"
        onKeyDown={(event) => {
          if (!event.altKey) return
          if (event.key === 'ArrowUp') {
            event.preventDefault()
            onMove('up')
          }
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            onMove('down')
          }
        }}
      >
        <GripVertical size={12} />
      </button>
      <button
        type="button"
        onClick={onSelect}
        aria-current={active ? 'true' : undefined}
        className="flex min-h-9 min-w-0 flex-1 items-center gap-1.5 rounded-[var(--r-md)] px-1.5 py-1 text-left text-[length:var(--text-12)]"
      >
        <span className={cn('relative shrink-0', active ? 'text-[var(--accent)]' : 'text-[var(--text-tertiary)]')}>
          <ConnectionIcon type={connection.type} />
          <span aria-hidden="true" className="absolute -right-0.5 -bottom-0.5 size-1.5 rounded-full bg-[var(--connection-color)] ring-1 ring-[var(--bg-sunken)]" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-1">
            {connection.isPinned && <Pin size={10} className="shrink-0 fill-[var(--accent)] text-[var(--accent)]" />}
            {connection.isFavorite && <Star size={10} className="shrink-0 fill-[var(--warning)] text-[var(--warning)]" />}
            <span className={cn('block truncate', active ? 'font-medium text-[var(--accent-on-soft)]' : 'text-[var(--text-primary)]')} title={connection.name}>
              {connection.name}
            </span>
          </span>
          <span className="flex min-w-0 items-center gap-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            <span className="truncate">{connectionSub(connection)}</span>
            {metadata.environment && (
              <span className="max-w-20 shrink-0 truncate rounded bg-[var(--bg-inset)] px-1 text-[length:var(--text-10)] text-[var(--text-secondary)]" title={metadata.environment}>
                {metadata.environment}
              </span>
            )}
            {metadata.lastUsedAt > 0 && (
              <span className="shrink-0" title={new Date(metadata.lastUsedAt).toLocaleString()}>
                <Clock size={10} role="img" aria-label={new Date(metadata.lastUsedAt).toLocaleString()} />
              </span>
            )}
          </span>
        </span>
      </button>
      <div className="flex shrink-0 items-center">
        <Tooltip label={`${t('common.settings')} · ${connection.name}`}>
          <IconButton label={`${t('common.settings')} · ${connection.name}`} size="sm" onClick={onCustomize}>
            <Settings2 size={12} />
          </IconButton>
        </Tooltip>
        <IconButton
          ref={actionsAnchor}
          label={`${t('development.database.connection.actions')} · ${connection.name}`}
          size="sm"
          onClick={() => setActionsOpen((open) => !open)}
          aria-haspopup="menu"
          aria-expanded={actionsOpen}
        >
          <MoreHorizontal size={14} />
        </IconButton>
        <Menu
          anchor={actionsAnchor}
          open={actionsOpen}
          onClose={() => setActionsOpen(false)}
          label={`${connection.name} ${t('development.database.connection.actions')}`}
          align="end"
          items={[
            {
              id: 'favorite',
              label: connection.isFavorite ? t('development.database.app.unfavorite') : t('development.database.app.favorite'),
              icon: <Star size={13} />,
              onSelect: () => {
                setActionsOpen(false)
                onToggleFavorite()
              },
            },
            {
              id: 'pin',
              label: connection.isPinned ? t('development.database.app.unpin') : t('development.database.app.pin'),
              icon: <Pin size={13} />,
              onSelect: () => {
                setActionsOpen(false)
                onTogglePinned()
              },
            },
            ...(connection.type === 'turso' && TURSO_PLATFORM_CAPABILITIES.databaseManagement
              ? [{
                  id: 'platform',
                  label: t('development.database.platform.turso.title'),
                  icon: <Cloud size={13} />,
                  onSelect: () => {
                    setActionsOpen(false)
                    onEdit()
                  },
                }]
              : []),
            {
              id: 'edit',
              label: t('development.database.app.edit_connection'),
              icon: <Pencil size={13} />,
              separatorBefore: true,
              onSelect: () => {
                setActionsOpen(false)
                onEdit()
              },
            },
            {
              id: 'delete',
              label: t('development.database.app.delete_connection'),
              icon: <Trash2 size={13} />,
              tone: 'danger' as const,
              onSelect: () => {
                setActionsOpen(false)
                onDelete()
              },
            },
          ]}
        />
      </div>
    </div>
  )
}

function SchemaGroup({
  title,
  icon,
  items,
  kind,
  locatedName,
  onOpen,
}: {
  title: string
  icon: ReactNode
  items: Array<{ name: string; sql: string }>
  kind: 'view' | 'trigger'
  locatedName: string | null
  onOpen: (definition: { kind: 'view' | 'trigger'; name: string; sql: string }) => void
}) {
  return (
    <div>
      <div className="px-1.5 pb-0.5 text-[length:var(--text-11)] font-medium text-[var(--text-tertiary)]">{title}</div>
      <div className="space-y-0.5">
        {items.map((item) => (
          <button
            key={item.name}
            type="button"
            onClick={() => onOpen({ kind, name: item.name, sql: item.sql })}
            title={item.name}
            data-studio-object={kind}
            data-object-name={item.name}
            data-located={locatedName === item.name ? 'true' : undefined}
            className={cn(
              'flex min-h-8 w-full items-center gap-1.5 rounded-[var(--r-sm)] px-1.5 py-1 text-left text-[length:var(--text-12)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              locatedName === item.name && 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent-ring)]',
            )}
          >
            <span className="shrink-0 text-[var(--text-tertiary)]">{icon}</span>
            <span className="truncate">{item.name}</span>
          </button>
        ))}
      </div>
    </div>
  )
}

export function StudioSidebar(props: StudioSidebarProps) {
  const {
    collapsed = false,
    connections,
    loading,
    connectionsError,
    onRetryConnections,
    selection,
    localName,
    localDirty = false,
    localRecentId,
    recentLocalFiles = [],
    recentLocalLoading = false,
    recentLocalError,
    onRetryRecentLocal,
    onSelectRecentLocal,
    onRemoveRecentLocal,
    onSaveLocal,
    localSaving = false,
    schema,
    schemaError,
    schemaLoading,
    onRetrySchema,
    tableSearch,
    onTableSearch,
    connSearch,
    onConnSearch,
    connFilter,
    onConnFilter,
    onSelectSaved,
    onSelectLocal,
    onNewLocal,
    onDownloadLocal,
    onNew,
    onEdit,
    onDelete,
    onToggleFavorite,
    onTogglePinned,
    onReorder,
    onMove,
    onOpenData,
    onOpenSchema,
    guard,
    onGuardChange,
    onLockNow,
    unlockedUntil,
    onExportSchema,
    onExportDoc,
    onSearchData,
    onExportDatabase,
    onViewSql,
    onCollapse,
    onExpand,
    collapsible = true,
  } = props

  const activeSavedId = selection?.kind === 'saved' ? selection.id : null
  const localSelected = selection?.kind === 'local'
  const activeConnection = activeSavedId ? connections.find((connection) => connection.id === activeSavedId) : undefined
  const capabilities = localSelected
    ? getDatabaseCapabilities('sqlite')
    : activeConnection ? getDatabaseCapabilities(activeConnection.type) : null
  const [expandedTables, setExpandedTables] = useState<ReadonlySet<string>>(new Set())
  const [guardOpen, setGuardOpen] = useState(false)
  const [schemaActionsOpen, setSchemaActionsOpen] = useState(false)
  const schemaActionsAnchor = useRef<HTMLButtonElement>(null)
  const [connectionMetadata, setConnectionMetadata] = useState<ConnectionMetadataMap>(readConnectionMetadata)
  const [customizingConnection, setCustomizingConnection] = useState<ConnectionMetadataDraft | null>(null)
  const [locatedObject, setLocatedObject] = useState<StudioObjectLocation | null>(null)
  const asideRef = useRef<HTMLElement>(null)

  useEffect(() => {
    writeConnectionMetadata(connectionMetadata)
  }, [connectionMetadata])

  useEffect(() => {
    if (!activeConnection) return
    setConnectionMetadata((current) => ({
      ...current,
      [activeConnection.id]: {
        group: current[activeConnection.id]?.group ?? '',
        color: current[activeConnection.id]?.color ?? 'accent',
        environment: current[activeConnection.id]?.environment ?? '',
        lastUsedAt: Date.now(),
      },
    }))
  }, [activeConnection])

  useEffect(() => {
    if (loading || connectionsError) return
    setConnectionMetadata((current) => {
      const next = Object.fromEntries(Object.entries(current).filter(([id]) => connections.some((connection) => connection.id === id)))
      return Object.keys(next).length === Object.keys(current).length ? current : next
    })
  }, [connections, connectionsError, loading])

  useEffect(() => {
    const applyLocation = (location: StudioObjectLocation) => {
      if (collapsed) onExpand?.()
      setLocatedObject(location)
      if (location.kind === 'table' || location.kind === 'column') {
        const table = location.kind === 'table' ? location.name : location.table
        setExpandedTables((current) => current.has(table) ? current : new Set([...current, table]))
      }
    }
    const locate = (event: Event) => {
      const location = (event as CustomEvent<unknown>).detail
      if (!isStudioObjectLocation(location)) return
      consumePendingStudioObjectLocation()
      applyLocation(location)
    }
    window.addEventListener(STUDIO_OBJECT_LOCATION_EVENT, locate)
    const pending = consumePendingStudioObjectLocation()
    if (pending) applyLocation(pending)
    return () => window.removeEventListener(STUDIO_OBJECT_LOCATION_EVENT, locate)
  }, [collapsed, onExpand])

  const openConnectionMetadata = (connection: DatabaseConnectionView) => {
    const metadata = metadataFor(connection, connectionMetadata)
    setCustomizingConnection({ connection, group: metadata.group, color: metadata.color, environment: metadata.environment })
  }

  const saveConnectionMetadata = () => {
    if (!customizingConnection) return
    const { connection, group, color, environment } = customizingConnection
    setConnectionMetadata((current) => ({
      ...current,
      [connection.id]: {
        group: group.trim().slice(0, CONNECTION_GROUP_MAX_CHARS),
        color,
        environment: environment.trim().slice(0, CONNECTION_ENVIRONMENT_MAX_CHARS),
        lastUsedAt: current[connection.id]?.lastUsedAt ?? 0,
      },
    }))
    setCustomizingConnection(null)
  }

  const toggleTable = (name: string) => {
    setExpandedTables((current) => {
      const next = new Set(current)
      if (next.has(name)) next.delete(name)
      else next.add(name)
      return next
    })
  }
  const connectionQuery = connSearch.trim().toLowerCase()
  const visibleRecentLocalFiles = recentLocalFiles.filter((entry) => (
    !connectionQuery || entry.name.toLowerCase().includes(connectionQuery)
  ))
  const localInRecents = Boolean(localRecentId && recentLocalFiles.some((entry) => entry.id === localRecentId))
  const showMemoryLocal = Boolean(localName && !localInRecents && (!connectionQuery || localName.toLowerCase().includes(connectionQuery)))
  const counts = {
    all: connections.length + recentLocalFiles.length + (showMemoryLocal ? 1 : 0),
    pinned: connections.filter((connection) => connection.isPinned).length,
    favorite: connections.filter((connection) => connection.isFavorite).length,
  }
  const visible = connections.filter((connection) => {
    if (connFilter === 'pinned' && !connection.isPinned) return false
    if (connFilter === 'favorite' && !connection.isFavorite) return false
    if (!connectionQuery) return true
    return connection.name.toLowerCase().includes(connectionQuery)
  })
  const ungroupedLabel = t('development.database.app.filter_all')
  const connectionGroups = new Map<string, DatabaseConnectionView[]>()
  for (const connection of visible) {
    const group = metadataFor(connection, connectionMetadata).group
    connectionGroups.set(group, [...(connectionGroups.get(group) ?? []), connection])
  }
  const locatedTableName = locatedObject?.kind === 'table'
    ? locatedObject.name
    : locatedObject?.kind === 'column' ? locatedObject.table : null
  const tableQuery = tableSearch.trim().toLowerCase()
  const filteredTables = useMemo(
    () => (schema?.tables ?? []).filter((table) =>
      table.name === locatedTableName
      || (tableQuery
        ? table.name.toLowerCase().includes(tableQuery)
          || table.columns.some((column) => column.name.toLowerCase().includes(tableQuery))
        : true),
    ),
    [schema?.tables, locatedTableName, tableQuery],
  )
  const limitedTables = filteredTables.length > SIDEBAR_OBJECT_LIMIT && !tableQuery ? filteredTables.slice(0, SIDEBAR_OBJECT_LIMIT) : filteredTables
  const renderedTables = locatedTableName && !limitedTables.some((table) => table.name === locatedTableName)
    ? [...limitedTables, ...(schema?.tables ?? []).filter((table) => table.name === locatedTableName)]
    : limitedTables
  const limitedViews = (schema?.views.length ?? 0) > SIDEBAR_OBJECT_LIMIT
    ? (schema?.views ?? []).slice(0, SIDEBAR_OBJECT_LIMIT)
    : schema?.views ?? []
  const renderedViews = locatedObject?.kind === 'view' && !limitedViews.some((view) => view.name === locatedObject.name)
    ? [...limitedViews, ...(schema?.views ?? []).filter((view) => view.name === locatedObject.name)]
    : limitedViews
  const limitedTriggers = (schema?.triggers.length ?? 0) > SIDEBAR_OBJECT_LIMIT
    ? (schema?.triggers ?? []).slice(0, SIDEBAR_OBJECT_LIMIT)
    : schema?.triggers ?? []
  const renderedTriggers = locatedObject?.kind === 'trigger' && !limitedTriggers.some((trigger) => trigger.name === locatedObject.name)
    ? [...limitedTriggers, ...(schema?.triggers ?? []).filter((trigger) => trigger.name === locatedObject.name)]
    : limitedTriggers

  useEffect(() => {
    if (!locatedObject || collapsed) return
    const frame = requestAnimationFrame(() => {
      const nodes = asideRef.current?.querySelectorAll<HTMLElement>('[data-studio-object]')
      const target = nodes ? [...nodes].find((node) => (
        node.dataset.studioObject === locatedObject.kind
        && node.dataset.objectName === locatedObject.name
        && (locatedObject.kind !== 'column' || node.closest('[data-studio-table]')?.getAttribute('data-studio-table') === locatedObject.table)
      )) : null
      target?.scrollIntoView({ block: 'nearest' })
    })
    return () => cancelAnimationFrame(frame)
  }, [collapsed, expandedTables, locatedObject, schema, tableSearch])

  if (collapsed) {
    return (
      <aside
        ref={asideRef}
        aria-label={t('development.database.app.title')}
        className="flex h-full min-h-0 w-12 shrink-0 flex-col items-center border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)] max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11"
      >
        <div className="flex h-11 w-full items-center justify-center border-b border-[var(--border-subtle)]">
          <Tooltip label={t('development.database.app.expand_sidebar')} side="right">
            <IconButton label={t('development.database.app.expand_sidebar')} size="sm" onClick={onExpand}>
              <PanelLeftOpen size={16} />
            </IconButton>
          </Tooltip>
        </div>
        <div className="flex w-full flex-col items-center gap-1 overflow-y-auto py-2">
          {recentLocalFiles.map((entry) => (
            <Tooltip key={entry.id} label={entry.name} side="right">
              <IconButton
                label={entry.name}
                size="sm"
                active={localSelected && localRecentId === entry.id}
                disabled={!onSelectRecentLocal}
                onClick={() => onSelectRecentLocal?.(entry.id)}
              >
                <FileCode2 size={16} />
              </IconButton>
            </Tooltip>
          ))}
          {localName && !localInRecents && (
            <Tooltip label={localName} side="right">
              <IconButton label={localName} size="sm" active={localSelected} onClick={onSelectLocal}>
                <FileCode2 size={16} />
              </IconButton>
            </Tooltip>
          )}
          {connections.map((connection) => {
            const metadata = metadataFor(connection, connectionMetadata)
            return (
              <Tooltip key={connection.id} label={`${connection.name} · ${metadata.environment}`} side="right">
                <IconButton
                  label={connection.name}
                  size="sm"
                  active={activeSavedId === connection.id}
                  onClick={() => onSelectSaved(connection.id)}
                  className="relative"
                >
                  <ConnectionIcon type={connection.type} />
                  <span aria-hidden="true" className="absolute right-0 bottom-0 size-1.5 rounded-full bg-[var(--connection-color)] ring-1 ring-[var(--bg-sunken)]" style={{ '--connection-color': `var(--${metadata.color})` } as CSSProperties} />
                </IconButton>
              </Tooltip>
            )
          })}
          <Tooltip label={t('development.database.app.new_local')} side="right">
            <IconButton label={t('development.database.app.new_local')} size="sm" onClick={onNewLocal}>
              <FilePlus2 size={16} />
            </IconButton>
          </Tooltip>
          <Tooltip label={t('development.database.app.new_connection')} side="right">
            <IconButton label={t('development.database.app.new_connection')} size="sm" onClick={onNew}>
              <Plus size={16} />
            </IconButton>
          </Tooltip>
        </div>
      </aside>
    )
  }

  return (
    <>
    <aside
      ref={asideRef}
      aria-label={t('development.database.app.title')}
      className="flex h-full min-h-0 w-full flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)] max-sm:[&_button]:min-h-11 max-sm:[&_button]:min-w-11"
    >
      {collapsible && (
        <header className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--border-subtle)] px-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <Database size={16} className="shrink-0 text-[var(--accent)]" />
            <span className="truncate text-[length:var(--text-13)] font-semibold text-[var(--text-primary)]">
              {t('development.database.app.title')}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-0.5">
            {selection && capabilities && (
              <Tooltip label={databaseCapabilitySummary(localSelected ? 'sqlite' : activeConnection?.type ?? 'sqlite')}>
                <IconButton
                  label={t('development.database.app.capabilities')}
                  size="sm"
                  data-capability-summary={localSelected ? 'sqlite' : activeConnection?.type}
                >
                  <Info size={14} />
                </IconButton>
              </Tooltip>
            )}
            <Tooltip label={t('development.database.app.collapse_sidebar')}>
              <IconButton label={t('development.database.app.collapse_sidebar')} size="sm" onClick={onCollapse}>
                <PanelLeftClose size={15} />
              </IconButton>
            </Tooltip>
          </div>
        </header>
      )}

      <div className="flex max-h-[52%] shrink-0 flex-col border-b border-[var(--border-subtle)] p-2">
        <div className="mb-1.5 flex items-center justify-between px-1">
          <span className="text-[length:var(--text-11)] font-medium tracking-wide text-[var(--text-tertiary)] uppercase">
            {t('development.database.app.connections')}
          </span>
          <div className="flex items-center gap-0.5">
            {guard?.production && (
              <span className="rounded bg-[var(--warning-soft)] px-1 text-[length:var(--text-11)] font-semibold text-[var(--warning)]">{t('development.database.guard.prod_badge')}</span>
            )}
            {activeConnection?.type === 'd1' && (
              <Tooltip label={D1_PLATFORM_LABEL}>
                <IconButton label={D1_PLATFORM_LABEL} size="sm" onClick={() => onEdit(activeConnection)}>
                  <Cloud size={14} />
                </IconButton>
              </Tooltip>
            )}
            {guard && onGuardChange && onLockNow && (
              <GuardPanel
                open={guardOpen}
                onOpenChange={setGuardOpen}
                guard={guard}
                onChange={onGuardChange}
                unlockedUntil={unlockedUntil}
                onLockNow={onLockNow}
                disabled={!selection}
              />
            )}
            <Tooltip label={t('development.database.app.new_local')}>
              <IconButton label={t('development.database.app.new_local')} size="sm" onClick={onNewLocal}>
                <FilePlus2 size={14} />
              </IconButton>
            </Tooltip>
            <Tooltip label={t('development.database.app.new_connection')}>
              <IconButton label={t('development.database.app.new_connection')} size="sm" onClick={onNew}>
                <Plus size={14} />
              </IconButton>
            </Tooltip>
          </div>
        </div>

        <div className="relative mb-1.5 shrink-0">
          <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
          <Input
            value={connSearch}
            onChange={(event) => onConnSearch(event.target.value)}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return
              if (event.key === 'Escape') onConnSearch('')
            }}
            placeholder={t('development.database.app.search_connections')}
            aria-label={t('development.database.app.search_connections')}
            className="h-8 pl-7 pr-7 text-[length:var(--text-12)]"
          />
          {connSearch && (
            <button
              type="button"
              onClick={() => onConnSearch('')}
              aria-label={t('development.database.common.clear')}
              className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
            >
              <X size={12} />
            </button>
          )}
        </div>

        <div className="mb-1.5 flex shrink-0 items-center gap-1 px-0.5">
          {([
            ['all', t('development.database.app.filter_all'), counts.all],
            ['pinned', t('development.database.app.filter_pinned'), counts.pinned],
            ['favorite', t('development.database.app.filter_favorite'), counts.favorite],
          ] as const).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              aria-pressed={connFilter === id}
              onClick={() => onConnFilter(id)}
              className={cn(
                'flex h-7 flex-1 items-center justify-center gap-1 rounded-full px-1.5 text-[length:var(--text-11)] font-medium whitespace-nowrap transition-colors',
                connFilter === id
                  ? 'bg-[var(--accent)] text-[var(--accent-contrast)]'
                  : 'text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
              )}
            >
              {label}
              <span className={cn('text-[length:var(--text-11)] tabular-nums', connFilter === id ? 'opacity-80' : 'opacity-60')}>
                {count}
              </span>
            </button>
          ))}
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {connectionsError && (
            <div role="alert" className="mx-1 mb-2 rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--danger)]">
              <p className="break-words">{connectionsError}</p>
              {onRetryConnections && (
                <Button variant="secondary" size="sm" className="mt-2" onClick={onRetryConnections}>
                  {t('common.retry')}
                </Button>
              )}
            </div>
          )}
          {loading ? (
            <div className="flex justify-center py-3">
              <Loader2 size={15} className="animate-spin text-[var(--text-tertiary)]" />
            </div>
          ) : visible.length === 0 && !(connFilter === 'all' && (visibleRecentLocalFiles.length > 0 || showMemoryLocal)) ? (
            <div className="px-1.5 py-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              <p>
                {connections.length === 0 && recentLocalFiles.length === 0 && !localName
                  ? t('development.database.app.no_connections')
                  : t('development.database.app.no_matching_connections')}
              </p>
              {connections.length === 0 && recentLocalFiles.length === 0 && !localName && (
                <Button variant="secondary" size="sm" className="mt-2" onClick={onNewLocal}>
                  <FilePlus2 size={13} />
                  {t('development.database.app.new_local')}
                </Button>
              )}
            </div>
          ) : (
            <div className="space-y-0.5">
              {recentLocalLoading && (
                <div role="status" className="flex justify-center py-2">
                  <Loader2 size={14} className="animate-spin text-[var(--text-tertiary)]" />
                </div>
              )}
              {recentLocalError && (
                <div role="alert" className="mx-1 mb-2 rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] text-[var(--danger)]">
                  <p className="break-words">{recentLocalError}</p>
                  {onRetryRecentLocal && (
                    <Button variant="secondary" size="sm" className="mt-2" onClick={onRetryRecentLocal}>
                      {t('common.retry')}
                    </Button>
                  )}
                </div>
              )}
              {connFilter === 'all' && (
                <>
                  {visibleRecentLocalFiles.map((entry) => (
                    <LocalFileItem
                      key={entry.id}
                      entry={entry}
                      active={localSelected && localRecentId === entry.id}
                      dirty={localSelected && localRecentId === entry.id && localDirty}
                      saving={localSaving}
                      onSelect={onSelectRecentLocal ? () => onSelectRecentLocal(entry.id) : undefined}
                      onSave={onSaveLocal}
                      onDownload={onDownloadLocal}
                      onRemove={onRemoveRecentLocal ? () => onRemoveRecentLocal(entry.id) : undefined}
                    />
                  ))}
                  {showMemoryLocal && localName && (
                    <LocalFileItem
                      entry={{ name: localName }}
                      active={localSelected}
                      dirty={localDirty}
                      saving={localSaving}
                      onSelect={onSelectLocal}
                      onSave={onSaveLocal}
                      onDownload={onDownloadLocal}
                    />
                  )}
                </>
              )}
              {[...connectionGroups].map(([group, items]) => {
                const groupLabel = group || ungroupedLabel
                return (
                  <section key={group} aria-label={groupLabel} data-connection-group={groupLabel}>
                    <h3 className="px-1.5 pt-1 pb-0.5 text-[length:var(--text-11)] font-medium text-[var(--text-tertiary)]">{groupLabel}</h3>
                    {items.map((connection) => (
                      <ConnectionItem
                        key={connection.id}
                        connection={connection}
                        metadata={metadataFor(connection, connectionMetadata)}
                        active={activeSavedId === connection.id}
                        onSelect={() => onSelectSaved(connection.id)}
                        onCustomize={() => openConnectionMetadata(connection)}
                        onEdit={() => onEdit(connection)}
                        onDelete={() => onDelete(connection)}
                        onToggleFavorite={() => onToggleFavorite(connection)}
                        onTogglePinned={() => onTogglePinned(connection)}
                        onReorder={onReorder}
                        onMove={(direction) => onMove(connection.id, direction)}
                      />
                    ))}
                  </section>
                )
              })}
            </div>
          )}
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col p-2">
        <div className="mb-1.5 flex items-center justify-between px-1">
          <span className="text-[length:var(--text-11)] font-medium tracking-wide text-[var(--text-tertiary)] uppercase">
            {t('development.database.app.schema')}
          </span>
          {schema && (
            <span className="flex min-w-0 items-center gap-1">
              <span className="min-w-0 truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {tableSearch.trim()
                  ? t('development.database.app.table_count_filtered', { shown: filteredTables.length, total: schema.tables.length })
                  : t('development.database.app.table_count', { count: schema.tables.length })}
              </span>
              <span className="flex shrink-0 items-center gap-0.5">
                {onSearchData && schema.tables.length > 0 && (
                  <Tooltip label={t('development.database.search.title')}>
                    <IconButton label={t('development.database.search.title')} size="sm" onClick={onSearchData}>
                      <Search size={12} />
                    </IconButton>
                  </Tooltip>
                )}
                {(onExportSchema || onExportDoc || onExportDatabase) && (
                  <IconButton
                    ref={schemaActionsAnchor}
                    label={t('development.database.app.schema_actions')}
                    size="sm"
                    onClick={() => setSchemaActionsOpen((open) => !open)}
                    aria-haspopup="menu"
                    aria-expanded={schemaActionsOpen}
                  >
                    <MoreHorizontal size={14} />
                  </IconButton>
                )}
              </span>
              <Menu
                anchor={schemaActionsAnchor}
                open={schemaActionsOpen}
                onClose={() => setSchemaActionsOpen(false)}
                label={t('development.database.app.schema_actions')}
                align="end"
                items={[
                  ...(onExportSchema ? [{
                    id: 'schema',
                    label: t('development.database.app.export_schema'),
                    icon: <Download size={13} />,
                    disabled: schema.tables.length === 0 && schema.views.length === 0,
                    onSelect: () => {
                      setSchemaActionsOpen(false)
                      onExportSchema()
                    },
                  }] : []),
                  ...(onExportDoc ? [{
                    id: 'doc',
                    label: t('development.database.doc.export'),
                    icon: <FileText size={13} />,
                    disabled: schema.tables.length === 0,
                    onSelect: () => {
                      setSchemaActionsOpen(false)
                      onExportDoc()
                    },
                  }] : []),
                  ...(onExportDatabase ? [{
                    id: 'dump',
                    label: t('development.database.dump.title'),
                    icon: <Database size={13} />,
                    disabled: schema.tables.length === 0,
                    onSelect: () => {
                      setSchemaActionsOpen(false)
                      onExportDatabase()
                    },
                  }] : []),
                ]}
              />
            </span>
          )}
        </div>

        {schema && schema.tables.length > 0 && (
          <div className="relative mb-1.5 shrink-0">
            <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
            <Input
              value={tableSearch}
              onChange={(event) => onTableSearch(event.target.value)}
              onKeyDown={(event) => {
                if (isImeComposing(event)) return
                if (event.key === 'Escape') onTableSearch('')
              }}
              placeholder={t('development.database.app.search_tables')}
              aria-label={t('development.database.app.search_tables')}
              className="h-8 pl-7 pr-7 text-[length:var(--text-12)]"
            />
            {tableSearch && (
              <button
                type="button"
                onClick={() => onTableSearch('')}
                aria-label={t('development.database.common.clear')}
                className="absolute right-2 top-1/2 -translate-y-1/2 rounded p-0.5 text-[var(--text-tertiary)] hover:text-[var(--text-primary)]"
              >
                <X size={12} />
              </button>
            )}
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
          {schemaLoading ? (
            <div className="flex justify-center py-4">
              <Loader2 size={15} className="animate-spin text-[var(--text-tertiary)]" />
            </div>
          ) : !selection ? (
            <div className="px-1.5 py-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('development.database.app.select_connection')}
            </div>
          ) : schemaError ? (
            <div className="mx-1.5 rounded-[var(--r-md)] border border-[var(--danger)]/30 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--danger)]">
              <p className="break-words">{schemaError}</p>
              {onRetrySchema && (
                <Button variant="secondary" size="sm" className="mt-2" onClick={onRetrySchema}>
                  {t('common.retry')}
                </Button>
              )}
            </div>
          ) : schema ? (
            <div className="space-y-3">
              {schema.truncated && (
                <p role="status" className="mx-1.5 rounded-[var(--r-md)] border border-[var(--warning)]/30 bg-[var(--warning-soft)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--warning)]">
                  {t('development.database.app.schema_truncated')}
                </p>
              )}
              {(schema.unparsedTables?.length ?? 0) > 0 && (
                <p role="status" className="mx-1.5 rounded-[var(--r-md)] border border-[var(--warning)]/30 bg-[var(--warning-soft)] p-2 text-[length:var(--text-11)] leading-relaxed text-[var(--warning)]">
                  {t('development.database.app.schema_unparsed', {
                    count: schema.unparsedTables!.length,
                    names: schema.unparsedTables!.slice(0, 3).join(', '),
                  })}
                </p>
              )}
              {renderedTables.map((table) => {
                const expanded = expandedTables.has(table.name)
                const tableLocated = locatedObject?.kind === 'table' && locatedObject.name === table.name
                return (
                  <div
                    key={table.name}
                    className={cn('group rounded-[var(--r-sm)]', tableLocated && 'bg-[var(--accent-soft)] ring-1 ring-[var(--accent-ring)]')}
                    data-studio-table={table.name}
                    data-studio-object="table"
                    data-object-name={table.name}
                    data-located={tableLocated ? 'true' : undefined}
                  >
                    <div className="flex items-center">
                      <button
                        type="button"
                        aria-expanded={expanded}
                        aria-label={expanded ? t('development.database.app.collapse_columns') : t('development.database.app.expand_columns', { count: table.columns.length })}
                        onClick={() => toggleTable(table.name)}
                        className="flex size-6 shrink-0 items-center justify-center rounded-[var(--r-sm)] text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                      >
                        {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenData(table.name)}
                        title={table.name}
                        className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-[var(--r-sm)] px-1.5 py-1 text-left text-[length:var(--text-12)] text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                      >
                        <Table2 size={14} className="shrink-0 text-[var(--text-tertiary)]" />
                        <span className="truncate">{table.name}</span>
                        {tableQuery && !table.name.toLowerCase().includes(tableQuery) && (
                          <span className="shrink-0 rounded bg-[var(--accent-soft)] px-1 text-[length:var(--text-11)] text-[var(--accent)]">
                            {t('development.database.app.column_match')}
                          </span>
                        )}
                        <span className="ml-auto shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                          {table.columns.length ? t('development.database.app.column_count_short', { count: table.columns.length }) : '?'}
                        </span>
                      </button>
                      <Tooltip label={table.unparsed ? t('development.database.schema.unparsed_hint') : t('development.database.app.edit_schema')}>
                        <IconButton
                          label={t('development.database.app.edit_schema')}
                          size="sm"
                          disabled={table.unparsed === true}
                          onClick={() => onOpenSchema(table.name)}
                          className="opacity-0 focus-visible:opacity-100 group-hover:opacity-100 max-sm:opacity-100"
                        >
                          <Pencil size={12} />
                        </IconButton>
                      </Tooltip>
                    </div>
                    {expanded && (
                      <ul className="mt-0.5 mb-1 ml-[13px] space-y-0.5 border-l border-[var(--border-subtle)] pl-2.5">
                        {table.columns.map((column) => {
                          const columnLocated = locatedObject?.kind === 'column' && locatedObject.table === table.name && locatedObject.name === column.name
                          return (
                            <li
                              key={column.name}
                              data-studio-object="column"
                              data-object-name={column.name}
                              data-located={columnLocated ? 'true' : undefined}
                              className={cn('flex items-center gap-1.5 rounded-[var(--r-sm)] px-1 text-[length:var(--text-11)]', columnLocated && 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)] ring-1 ring-[var(--accent-ring)]')}
                            >
                              <span className="truncate font-mono text-[var(--text-secondary)]" title={column.name}>{column.name}</span>
                              {column.pk && (
                                <KeyRound size={9} role="img" className="shrink-0 text-[var(--warning)]" aria-label={t('development.database.app.primary_key')} />
                              )}
                              <span className="ml-auto shrink-0 font-mono text-[length:var(--text-11)] text-[var(--text-tertiary)]">{column.type || '—'}</span>
                            </li>
                          )
                        })}
                        {table.columns.length === 0 && (
                          <li className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.schema.no_columns')}</li>
                        )}
                      </ul>
                    )}
                  </div>
                )
              })}
              {renderedTables.length < filteredTables.length && (
                <div className="px-1.5 py-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.database.app.tables_truncated', { shown: renderedTables.length, total: filteredTables.length })}
                </div>
              )}
              {filteredTables.length === 0 && tableQuery && (
                <div className="px-1.5 py-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.database.app.no_matching_tables')}
                </div>
              )}
              {!tableSearch.trim() && schema.tables.length === 0 && schema.views.length === 0 && (
                <div className="px-1.5 py-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                  {t('development.database.app.no_objects')}
                </div>
              )}
              {schema.views.length > 0 && (
                <SchemaGroup
                  title={t('development.database.app.views', { count: schema.views.length })}
                  icon={<Code2 size={13} />}
                  items={renderedViews}
                  kind="view"
                  locatedName={locatedObject?.kind === 'view' ? locatedObject.name : null}
                  onOpen={onViewSql}
                />
              )}
              {schema.triggers.length > 0 && (
                <SchemaGroup
                  title={t('development.database.app.triggers', { count: schema.triggers.length })}
                  icon={<Zap size={13} />}
                  items={renderedTriggers}
                  kind="trigger"
                  locatedName={locatedObject?.kind === 'trigger' ? locatedObject.name : null}
                  onOpen={onViewSql}
                />
              )}
            </div>
          ) : null}
        </div>
      </div>
    </aside>
    <Modal
      open={customizingConnection !== null}
      onClose={() => setCustomizingConnection(null)}
      title={`${t('common.settings')} · ${customizingConnection?.connection.name ?? ''}`}
      width={420}
      footer={
        <>
          <Button variant="ghost" size="sm" onClick={() => setCustomizingConnection(null)}>{t('common.cancel')}</Button>
          <Button size="sm" onClick={saveConnectionMetadata}>{t('common.save')}</Button>
        </>
      }
    >
      <div className="space-y-3">
        <Field label={t('development.database.connection.group')} hint={t('development.database.connection.group_placeholder')}>
          <Input
            aria-label={t('development.database.connection.group')}
            value={customizingConnection?.group ?? ''}
            onChange={(event) => setCustomizingConnection((current) => current ? { ...current, group: event.target.value } : current)}
            maxLength={CONNECTION_GROUP_MAX_CHARS}
            placeholder={t('development.database.connection.group_placeholder')}
          />
        </Field>
        <Field label={t('development.database.connection.environment')} hint={t('development.database.connection.environment_placeholder')}>
          <Input
            aria-label={t('development.database.connection.environment')}
            value={customizingConnection?.environment ?? ''}
            onChange={(event) => setCustomizingConnection((current) => current ? { ...current, environment: event.target.value } : current)}
            maxLength={CONNECTION_ENVIRONMENT_MAX_CHARS}
            placeholder={t('development.database.connection.environment_placeholder')}
          />
        </Field>
        <div role="group" aria-label={t('development.database.connection.color')} className="flex items-center gap-2">
          {CONNECTION_COLORS.map((color) => (
            <button
              key={color}
              type="button"
              aria-label={t(CONNECTION_COLOR_LABEL[color])}
              aria-pressed={customizingConnection?.color === color}
              title={t(CONNECTION_COLOR_LABEL[color])}
              onClick={() => setCustomizingConnection((current) => current ? { ...current, color } : current)}
              className={cn(
                'size-8 rounded-full border-2 border-[var(--bg-overlay)] ring-1 ring-[var(--border-default)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]',
                customizingConnection?.color === color && 'ring-2 ring-[var(--accent)]',
              )}
              style={{ backgroundColor: `var(--${color})` }}
            />
          ))}
        </div>
      </div>
    </Modal>
    </>
  )
}
