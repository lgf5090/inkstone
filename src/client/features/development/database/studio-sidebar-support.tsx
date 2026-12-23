/** Database studio sidebar types, connection/file entries, and schema group components. */
import { useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Clock, Cloud, Database, Download, FileCode2, GripVertical, Loader2, MoreHorizontal, Pencil, Pin, Save, Settings2, Star, Trash2, Zap } from 'lucide-react'
import type { DatabaseConnectionView, SchemaModel } from '@shared/development/database/types'
import { TURSO_PLATFORM_CAPABILITIES } from '@shared/development/database/types'
import { cn } from '../../../lib/cn'
import { t } from '../../../lib/i18n'
import { Button, IconButton } from '../../../components/primitives'
import { Menu, Tooltip } from '../../../components/overlay'
import { type LocalSqliteRecent } from './drivers'
import { type ConnectionColor, type ConnectionMetadata } from './connection-metadata'
import type { ConnectionGuard } from './guards'
import { type StudioObjectLocation, type StudioSelection } from './types'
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

export const CONNECTION_COLOR_LABEL = {
  accent: 'development.database.connection.color_accent',
  success: 'development.database.connection.color_success',
  warning: 'development.database.connection.color_warning',
  danger: 'development.database.connection.color_danger',
} as const

export const SIDEBAR_OBJECT_LIMIT = 60

export interface ConnectionMetadataDraft {
  connection: DatabaseConnectionView
  group: string
  color: ConnectionColor
  environment: string
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export function isStudioObjectLocation(value: unknown): value is StudioObjectLocation {
  if (!isRecord(value) || typeof value.name !== 'string' || !value.name || value.name.length > 512) return false
  if (value.kind === 'table' || value.kind === 'view' || value.kind === 'trigger') return true
  return value.kind === 'column' && typeof value.table === 'string' && Boolean(value.table) && value.table.length <= 512
}

export function connectionSub(connection: DatabaseConnectionView): string {
  if (connection.type === 'd1') return connection.d1DatabaseName || 'D1'
  return connection.tursoUrl || 'Turso'
}

export function ConnectionIcon({ type }: { type: DatabaseConnectionView['type'] }) {
  return type === 'd1'
    ? <Zap size={14} className="shrink-0" />
    : <Database size={14} className="shrink-0" />
}

export function LocalFileItem({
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

export function ConnectionItem({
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
            {metadata.health && (
              <span
                className="flex shrink-0 items-center gap-0.5"
                title={t('development.database.connection.health_title', { time: new Date(metadata.health.at).toLocaleString() })}
              >
                <span
                  aria-hidden="true"
                  className={cn('size-1.5 rounded-full', metadata.health.ok ? 'bg-[var(--success)]' : 'bg-[var(--danger)]')}
                />
                <span className={cn('tabular-nums', metadata.health.ok ? 'text-[var(--text-tertiary)]' : 'text-[var(--danger)]')}>
                  {metadata.health.ok && metadata.health.latencyMs !== null
                    ? `${metadata.health.latencyMs}ms`
                    : t('development.database.connection.health_failed')}
                </span>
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

export function SidebarTruncatedHint({ shown, total, onShowAll }: { shown: number; total: number; onShowAll: () => void }) {
  return (
    <div className="flex items-center justify-between gap-1 px-1.5 py-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
      <span>{t('development.database.app.tables_truncated', { shown, total })}</span>
      <Button variant="ghost" size="sm" onClick={onShowAll}>{t('development.database.app.show_all_objects')}</Button>
    </div>
  )
}

export function SchemaGroup({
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
