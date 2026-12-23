/** SQL query tab snippet dialog, history, and saved query panels. */
import type { RefObject } from 'react'
import { Bookmark, Download, FolderPen, Settings, Star, Trash2, Upload } from 'lucide-react'
import { t } from '../../../lib/i18n'
import { cn } from '../../../lib/cn'
import { Modal, confirm } from '../../../components/overlay'
import { Button, IconButton } from '../../../components/primitives'
import { Field, Input } from '../../../components/form'
import { ToolbarPanel } from './ToolbarPanel'
import { SQL_SNIPPETS } from './snippets'
import { clearHistory } from './api'
import { writeJsonPreference } from './preferences'
import { formatByteSize } from './query-stats'
import type { QueryHistoryEntry, SavedQuery } from '@shared/development/database/types'
import { LOCAL_HISTORY_PREFIX, SAVED_QUERY_NAMESPACE_MAX_CHARS, SAVED_QUERY_NAME_MAX_CHARS, SAVED_QUERY_PARAMETER_MAX_CHARS } from './query-tab-support'

interface SnippetsDialogProps {
  open: boolean
  onClose: () => void
  onPick: (sql: string) => void
}

export function QuerySnippetsDialog({ open, onClose, onPick }: SnippetsDialogProps) {
  return (
      <Modal
        open={open}
        onClose={onClose}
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
                onClick={() => onPick(snippet.sql)}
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
  )
}

interface QueryHistoryPanelProps {
  open: boolean
  onClose: () => void
  anchor: RefObject<HTMLElement | null>
  suspended: boolean
  historySearch: string
  setHistorySearch: (value: string) => void
  history: QueryHistoryEntry[]
  filteredHistory: QueryHistoryEntry[]
  isLocal: boolean
  connectionId: string
  onError: (message: string) => void
  setHistory: (value: QueryHistoryEntry[]) => void
  setSql: (value: string) => void
  onOpenSettings: () => void
}

export function QueryHistoryPanel({
  open,
  onClose,
  anchor,
  suspended,
  historySearch,
  setHistorySearch,
  history,
  filteredHistory,
  isLocal,
  connectionId,
  onError,
  setHistory,
  setSql,
  onOpenSettings,
}: QueryHistoryPanelProps) {
  return (
    <ToolbarPanel open={open} onClose={onClose} anchor={anchor} label={t('development.database.query.history')} width={340} suspended={suspended}>
      <div className="mb-2 flex items-center gap-1.5">
        <Input value={historySearch} onChange={(event) => setHistorySearch(event.target.value)} placeholder={t('development.database.query.search_history')} className="h-8 text-[length:var(--text-11)]" />
        <IconButton label={t('development.database.query.history_settings')} size="sm" onClick={() => { onClose(); onOpenSettings() }}>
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
            onClick={() => { setSql(entry.query); onClose() }}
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
            {typeof entry.rows === 'number' && (
              <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">
                {t('development.database.query.history_metrics', {
                  rows: entry.rows,
                  bytes: formatByteSize(entry.bytes ?? 0),
                })}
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
  )
}

interface SavedQueriesPanelProps {
  open: boolean
  onClose: () => void
  anchor: RefObject<HTMLElement | null>
  suspended: boolean
  groups: ReadonlyArray<readonly [string, SavedQuery[]]>
  saved: SavedQuery[]
  libraryInput: RefObject<HTMLInputElement | null>
  onRenameGroup: (group: string) => void
  onDeleteGroup: (group: string) => void
  onOpenQuery: (item: SavedQuery) => void
  onToggleFavorite: (item: SavedQuery) => void
  onEditSaved: (item: SavedQuery) => void
  onRemoveSaved: (item: SavedQuery) => void
  onExport: () => void
  onImportFile: (file: File) => void
}

export function QuerySavedQueriesPanel({
  open,
  onClose,
  anchor,
  suspended,
  groups,
  saved,
  libraryInput,
  onRenameGroup,
  onDeleteGroup,
  onOpenQuery,
  onToggleFavorite,
  onEditSaved,
  onRemoveSaved,
  onExport,
  onImportFile,
}: SavedQueriesPanelProps) {
  return (
    <ToolbarPanel open={open} onClose={onClose} anchor={anchor} label={t('development.database.query.saved_queries')} width={360} suspended={suspended}>
      {groups.length === 0 ? (
        <div className="px-1 py-3 text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('development.database.query.no_saved')}</div>
      ) : groups.map(([group, items]) => (
        <div key={group} className="mb-2">
          <div className="flex items-center gap-1 px-1 py-1">
            <span data-saved-namespace={group} className="min-w-0 flex-1 truncate text-[length:var(--text-11)] font-semibold text-[var(--text-tertiary)]">{group} ({items.length})</span>
            <IconButton label={t('development.database.query.rename_group')} size="xs" onClick={() => onRenameGroup(group)}>
              <FolderPen size={12} />
            </IconButton>
            <IconButton label={t('development.database.query.delete_group')} size="xs" onClick={() => onDeleteGroup(group)}>
              <Trash2 size={12} />
            </IconButton>
          </div>
          {items.map((item) => (
            <div key={item.id} className="flex items-center gap-1">
              <button type="button" data-saved-query-name={item.name} onClick={() => onOpenQuery(item)} className="min-w-0 flex-1 truncate rounded px-1.5 py-1 text-left text-[length:var(--text-11)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]">
                {item.name}
              </button>
              <IconButton
                label={item.isFavorite ? t('development.database.app.unfavorite') : t('development.database.app.favorite')}
                size="xs"
                onClick={() => onToggleFavorite(item)}
                className={item.isFavorite ? 'text-[var(--warning)]' : undefined}
              >
                <Star size={12} />
              </IconButton>
              <IconButton label={t('development.database.query.update_saved')} size="xs" onClick={() => onEditSaved(item)}>
                <Bookmark size={12} />
              </IconButton>
              <IconButton label={t('development.database.query.delete_saved')} size="xs" onClick={() => onRemoveSaved(item)}>
                <Trash2 size={12} />
              </IconButton>
            </div>
          ))}
        </div>
      ))}
      <div className="mt-2 flex gap-1.5 border-t border-[var(--border-subtle)] pt-2">
        <Button variant="ghost" size="sm" disabled={saved.length === 0} onClick={onExport}>
          <Download size={13} />
          {t('development.database.query.library_export')}
        </Button>
        <Button variant="ghost" size="sm" onClick={() => libraryInput.current?.click()}>
          <Upload size={13} />
          {t('development.database.query.library_import')}
        </Button>
        <input ref={libraryInput} type="file" accept=".json" aria-label={t('development.database.query.library_import')} className="hidden" onChange={(event) => { const file = event.target.files?.[0]; event.target.value = ''; if (file) onImportFile(file) }} />
      </div>
    </ToolbarPanel>
  )
}

interface QueryLibraryDialogsProps {
  saveOpen: boolean
  setSaveOpen: (open: boolean) => void
  editingSaved: SavedQuery | null
  saveName: string
  setSaveName: (value: string) => void
  saveNamespace: string
  setSaveNamespace: (value: string) => void
  saveParameters: Record<string, string>
  setSaveParameters: (updater: (current: Record<string, string>) => Record<string, string>) => void
  placeholders: string[]
  sql: string
  saveQuery: () => Promise<void>
  renameNamespace: { old: string; value: string } | null
  setRenameNamespace: (updater: { old: string; value: string } | null | ((current: { old: string; value: string } | null) => { old: string; value: string } | null)) => void
  renameGroup: (oldName: string, nextName: string) => Promise<void>
  settingsOpen: boolean
  setSettingsOpen: (open: boolean) => void
  historyLimited: number
  setHistoryLimited: (value: number) => void
  saveHistoryLimit: () => Promise<void>
}

export function QueryLibraryDialogs({
  saveOpen,
  setSaveOpen,
  editingSaved,
  saveName,
  setSaveName,
  saveNamespace,
  setSaveNamespace,
  saveParameters,
  setSaveParameters,
  placeholders,
  sql,
  saveQuery,
  renameNamespace,
  setRenameNamespace,
  renameGroup,
  settingsOpen,
  setSettingsOpen,
  historyLimited,
  setHistoryLimited,
  saveHistoryLimit,
}: QueryLibraryDialogsProps) {
  return (
    <>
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
    </>
  )
}
