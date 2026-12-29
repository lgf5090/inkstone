import { useEffect, useId, useRef, useState, type HTMLAttributes, type KeyboardEvent, type ReactElement, type RefObject } from 'react'
import { Cloud, Download, Folder, FolderMinus, FolderPlus, HardDrive, Image as ImageIcon, ListPlus, MoreHorizontal, Music, Pencil, PencilLine, Play, RotateCcw, Trash2 } from 'lucide-react'
import type { MusicDriveR2Entry, MusicDriveR2QuotaBreakdown } from '@shared/music/api'
import type { MusicTrack } from '@shared/music/model'
import { formatBytes } from '@shared/music/format'
import { Button, IconButton } from '../../../../components/primitives'
import { Checkbox, Select } from '../../../../components/form'
import { Menu, type MenuItem } from '../../../../components/overlay'
import { Empty } from '../../../../components/feedback'
import { musicText } from '../../components/labels'
import { CloudPane, DropOverlay, ImportedTracks, SelectionBar } from './CloudDriveParts'
import { UploadButton, UploadInput } from './CloudDriveUpload'
import { R2TextDialog } from './CloudDriveR2Dialogs'

type R2DialogState =
  | { kind: 'folder' }
  | { kind: 'rename'; entry: MusicDriveR2Entry }
  | { kind: 'move' }
  | null

export type R2SortField = 'created' | 'name' | 'size'
export type R2SortOrder = 'asc' | 'desc'

const INTERACTIVE_KEY_TARGET = 'button, a, input, select, textarea, [role="button"], [role="checkbox"], [role="menu"], [role="menuitem"], [role="dialog"], [contenteditable="true"], [contenteditable=""]'

export function R2DrivePane({
  data,
  tracks,
  entries,
  selectedKeys,
  selectedCount,
  selectedVisibleCount,
  filtered,
  uploadTask,
  dragging,
  dropProps,
  inputRef,
  folderInputRef,
  onUpload,
  onUploadFolder,
  sort,
  sortOrder,
  onSortChange,
  onSelectAll,
  onToggle,
  onEdit,
  onDelete,
  onTrashEntry,
  onPlayEntry,
  onDownloadEntry,
  onPlaySelected,
  onDownloadSelected,
  onAddToPlaylist,
  dir,
  folders,
  onNavigate,
  onCreateFolder,
  onDeleteFolder,
  onRename,
  onMoveSelected,
  onClear,
  onEditTrack,
  onRemoveTrack,
  onPage,
  loading,
  trashOpen,
  trashEntries,
  trashLoading,
  trashPage,
  trashTruncated,
  trashSelected,
  onTrashPage,
  onToggleTrash,
  onToggleAllTrash,
  onOpenTrash,
  onCloseTrash,
  onRestore,
  onPurge,
  onBatchRestore,
  onBatchPurge,
}: {
  data: { drive: { r2: { bytes: number; objects: number; breakdown?: MusicDriveR2QuotaBreakdown } }; entries: readonly MusicDriveR2Entry[]; page: number; truncated: boolean; dir?: string; folders?: readonly string[] }
  tracks: readonly MusicTrack[]
  entries: readonly MusicDriveR2Entry[]
  selectedKeys: ReadonlySet<string>
  selectedCount: number
  selectedVisibleCount: number
  filtered: boolean
  uploadTask: unknown
  dragging: boolean
  dropProps: HTMLAttributes<HTMLElement>
  inputRef: RefObject<HTMLInputElement | null>
  folderInputRef: RefObject<HTMLInputElement | null>
  onUpload: (files: readonly File[]) => void
  onUploadFolder: (files: readonly File[]) => void
  sort: R2SortField
  sortOrder: R2SortOrder
  onSortChange: (sort: R2SortField, order: R2SortOrder) => void
  onSelectAll: () => void
  onToggle: (key: string) => void
  onEdit: (entry: MusicDriveR2Entry) => void
  onDelete: () => void
  onTrashEntry: (entry: MusicDriveR2Entry) => void
  onPlayEntry: (entry: MusicDriveR2Entry) => void
  onDownloadEntry: (entry: MusicDriveR2Entry) => void
  onPlaySelected: () => void
  onDownloadSelected: () => void
  onAddToPlaylist: (keys: readonly string[]) => void
  dir: string
  folders: readonly string[]
  onNavigate: (dir: string) => void
  onCreateFolder: (name: string) => void | Promise<void | boolean>
  onDeleteFolder: (path: string) => void
  onRename: (entry: MusicDriveR2Entry, name: string) => void
  onMoveSelected: (targetDir: string) => void
  onClear: () => void
  onEditTrack: (track: MusicTrack) => void
  onRemoveTrack: () => void
  onPage: (page: number) => void
  loading: boolean
  trashOpen: boolean
  trashEntries: readonly MusicDriveR2Entry[]
  trashLoading: boolean
  trashPage: number
  trashTruncated: boolean
  trashSelected: ReadonlySet<string>
  onTrashPage: (page: number) => void
  onToggleTrash: (key: string) => void
  onToggleAllTrash: (checked: boolean) => void
  onOpenTrash: () => void
  onCloseTrash: () => void
  onRestore: (entry: MusicDriveR2Entry) => void
  onPurge: (entry: MusicDriveR2Entry) => void
  onBatchRestore: (entries: readonly MusicDriveR2Entry[]) => void
  onBatchPurge: (entries: readonly MusicDriveR2Entry[]) => void
}): ReactElement {
  const [dialog, setDialog] = useState<R2DialogState>(null)
  const [importedOpen, setImportedOpen] = useState(false)
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const [rowMenu, setRowMenu] = useState<{ entry: MusicDriveR2Entry; x: number; y: number } | null>(null)
  const [announcement, setAnnouncement] = useState('')
  const keyboardHintId = useId()
  const rowRefs = useRef(new Map<string, HTMLLIElement>())
  const filteredOut = filtered && data.entries.length > 0
  const uploading = uploadTask !== null
  const dirs = data.dir ?? dir
  const childFolders = folders
    .filter((path) => (dirs ? path.startsWith(`${dirs}/`) : true))
    .map((path) => ({ path, name: dirs ? path.slice(dirs.length + 1) : path }))
    .filter((item) => item.name.length > 0 && !item.name.includes('/'))
  const crumbs = dirs ? dirs.split('/') : []
  const breakdown = data.drive.r2.breakdown
  const nearQuota = breakdown != null && breakdown.quotaBytes > 0
    && data.drive.r2.bytes >= breakdown.quotaBytes * 0.8

  useEffect(() => {
    if (!entries.some((entry) => entry.key === activeKey)) setActiveKey(entries[0]?.key ?? null)
  }, [entries, activeKey])

  const focusRow = (key: string): void => {
    setActiveKey(key)
    rowRefs.current.get(key)?.focus()
  }

  const rowMenuItems = (entry: MusicDriveR2Entry): MenuItem[] => {
    const editable = Boolean(entry.trackId) && entry.format !== 'cover'
    const items: MenuItem[] = []
    if (editable) {
      items.push(
        { id: 'play', label: musicText('music.common.play'), icon: <Play size={14} />, onSelect: () => onPlayEntry(entry) },
        { id: 'download', label: musicText('music.cloud.download_file'), icon: <Download size={14} />, onSelect: () => onDownloadEntry(entry) },
        { id: 'playlist', label: musicText('music.cloud.add_to_playlist'), icon: <ListPlus size={14} />, onSelect: () => onAddToPlaylist([entry.key]) },
        { id: 'edit', label: musicText('music.cloud.edit_track'), icon: <Pencil size={14} />, onSelect: () => onEdit(entry) },
      )
    }
    items.push(
      { id: 'rename', label: musicText('music.cloud.rename_file'), icon: <PencilLine size={14} />, onSelect: () => setDialog({ kind: 'rename', entry }) },
      {
        id: 'trash',
        label: musicText('music.cloud.trash'),
        icon: <Trash2 size={14} />,
        tone: 'danger',
        separatorBefore: true,
        onSelect: () => onTrashEntry(entry),
      },
    )
    return items
  }

  const handleListKeyDown = (event: KeyboardEvent<HTMLUListElement>): void => {
    const target = event.target as HTMLElement | null
    if (event.defaultPrevented || !target || target.isContentEditable) return
    if (target !== event.currentTarget && target.closest(INTERACTIVE_KEY_TARGET)) return
    const currentIndex = entries.findIndex((entry) => entry.key === activeKey)
    if (event.key === 'ArrowDown' && entries.length > 0) {
      event.preventDefault()
      const next = entries[Math.min(entries.length - 1, Math.max(0, currentIndex + 1))]
      if (next) {
        focusRow(next.key)
        setAnnouncement(`${next.displayName || next.title} · ${musicText('music.cloud.selected', { count: selectedKeys.size })}`)
      }
    } else if (event.key === 'ArrowUp' && entries.length > 0) {
      event.preventDefault()
      const next = entries[Math.max(0, (currentIndex < 0 ? 1 : currentIndex) - 1)]
      if (next) {
        focusRow(next.key)
        setAnnouncement(`${next.displayName || next.title} · ${musicText('music.cloud.selected', { count: selectedKeys.size })}`)
      }
    } else if (event.key === 'Enter' && activeKey) {
      event.preventDefault()
      const entry = entries.find((item) => item.key === activeKey)
      if (!entry) return
      if (entry.trackId && entry.format !== 'cover') onPlayEntry(entry)
      else onRename(entry, entry.displayName || entry.title)
    } else if (event.key === 'Delete' && activeKey) {
      event.preventDefault()
      const entry = entries.find((item) => item.key === activeKey)
      if (entry) onTrashEntry(entry)
    } else if (event.key === 'Backspace') {
      event.preventDefault()
      onNavigate(dirs.includes('/') ? dirs.slice(0, dirs.lastIndexOf('/')) : '')
    } else if (event.key === 'Escape' && selectedKeys.size > 0) {
      event.preventDefault()
      onClear()
    }
  }

  if (trashOpen) {
    return (
      <section className="flex h-full min-h-0 flex-col gap-3" aria-label={musicText('music.cloud.trash')}>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          <Button size="sm" variant="secondary" icon={<RotateCcw size={14} />} onClick={onCloseTrash}>
            {musicText('music.cloud.trash_close')}
          </Button>
          <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.cloud.trash_confirm_body', { count: trashEntries.length })}</span>
        </div>
        <CloudPane title={musicText('music.cloud.trash')} count={trashEntries.length}>
          {trashLoading ? <Empty art="folder" compact title={musicText('common.loading')} /> : trashEntries.length > 0
            ? (
                <TrashList
                  entries={trashEntries}
                  selected={trashSelected}
                  onToggle={onToggleTrash}
                  onToggleAll={onToggleAllTrash}
                  onRestore={onRestore}
                  onPurge={onPurge}
                  onBatchRestore={onBatchRestore}
                  onBatchPurge={onBatchPurge}
                  page={trashPage}
                  truncated={trashTruncated}
                  onPage={onTrashPage}
                  loading={trashLoading}
                />
              )
            : <Empty art="folder" compact title={musicText('music.cloud.trash_empty')} />}
        </CloudPane>
      </section>
    )
  }
  return (
    <section {...dropProps} className="relative flex h-full min-h-0 flex-col gap-3" aria-label={musicText('music.cloud.source.r2')}>
      {dragging && <DropOverlay />}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
          <span className="flex items-center gap-1.5">
            <HardDrive size={15} className="text-[var(--text-tertiary)]" />
            <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.cloud.r2_usage')}</span>
            <span className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{formatBytes(data.drive.r2.bytes)}</span>
          </span>
          <span className="flex items-center gap-1.5">
            <Cloud size={15} className="text-[var(--text-tertiary)]" />
            <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.cloud.r2_objects')}</span>
            <span className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{data.drive.r2.objects}</span>
          </span>
          {breakdown && (
            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {musicText('music.cloud.r2_breakdown', {
                audio: formatBytes(breakdown.activeAudioBytes),
                cover: formatBytes(breakdown.coverBytes),
                trash: formatBytes(breakdown.trashBytes),
              })}
              {nearQuota && breakdown.trashBytes > 0 && (
                <span className="ml-2 text-[var(--warning)]">
                  {musicText('music.cloud.r2_breakdown_free', { bytes: formatBytes(breakdown.trashBytes) })}
                </span>
              )}
            </p>
          )}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="ghost" icon={<Folder size={14} />} onClick={() => setImportedOpen((open) => !open)} aria-expanded={importedOpen}>
            {musicText(importedOpen ? 'music.cloud.hide_imported' : 'music.cloud.show_imported')}
          </Button>
          <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={onOpenTrash}>
            {musicText('music.cloud.trash_open')}
          </Button>
          <UploadButton uploading={uploading} onClick={() => inputRef.current?.click()}>
            {musicText('music.cloud.upload_files')}
          </UploadButton>
          <Button size="sm" variant="secondary" disabled={uploading} icon={<Folder size={14} />} onClick={() => folderInputRef.current?.click()}>
            {musicText('music.cloud.upload_folder')}
          </Button>
          <UploadInput inputRef={inputRef} onUpload={onUpload} />
          <UploadInput inputRef={folderInputRef} onUpload={onUploadFolder} directory label={musicText('music.cloud.upload_folder')} />
        </div>
      </div>
      <p id={keyboardHintId} className="sr-only">{musicText('music.cloud.keyboard_hint')}</p>
      <div aria-live="polite" className="sr-only">{announcement}</div>
      <div className={importedOpen ? 'grid min-h-0 flex-1 grid-rows-1 gap-3 lg:grid-cols-[minmax(0,1.8fr)_minmax(260px,1fr)]' : 'grid min-h-0 flex-1 grid-rows-1 gap-3'}>
        {importedOpen && (
          <CloudPane title={musicText('music.cloud.imported_tracks')} count={tracks.length}>
            <ImportedTracks
              heading={false}
              tracks={tracks}
              emptyTitle={filtered
                ? musicText('music.cloud.no_match')
                : musicText('music.cloud.no_imported', { source: musicText('music.cloud.source.r2') })}
              emptyHint={filtered
                ? musicText('music.cloud.no_match_hint')
                : musicText('music.cloud.no_imported_hint', { source: musicText('music.cloud.source.r2') })}
              onEditTrack={onEditTrack}
              onRemoveTrack={onRemoveTrack}
            />
          </CloudPane>
        )}
        <CloudPane
          title={musicText('music.cloud.all_files')}
          count={entries.length}
          actions={(
            <>
              <Button size="sm" variant="ghost" icon={<FolderPlus size={14} />} onClick={() => setDialog({ kind: 'folder' })}>
                {musicText('music.cloud.new_folder')}
              </Button>
              {entries.length > 0 && (
                <Button size="sm" variant="ghost" onClick={onSelectAll}>
                  {selectedCount > 0 && selectedVisibleCount === entries.length
                    ? musicText('music.cloud.clear_selection')
                    : musicText('music.cloud.select_all')}
                </Button>
              )}
            </>
          )}
          toolbar={(
            <div className="flex flex-col gap-2">
              <div className="flex flex-wrap items-center gap-2">
                <nav aria-label={musicText('music.cloud.folder_path')} className="flex flex-wrap items-center gap-1 text-[length:var(--text-12)]">
                  <Button size="sm" variant="ghost" onClick={() => onNavigate('')}>
                    {musicText('music.cloud.r2_root')}
                  </Button>
                  {crumbs.map((crumb, index) => {
                    const target = crumbs.slice(0, index + 1).join('/')
                    return (
                      <span key={target} className="flex items-center gap-1">
                        <span aria-hidden="true" className="text-[var(--text-tertiary)]">/</span>
                        <Button size="sm" variant="ghost" onClick={() => onNavigate(target)}>
                          {crumb}
                        </Button>
                      </span>
                    )
                  })}
                </nav>
                <div className="ms-auto flex flex-wrap items-center gap-2">
                  <label className="flex items-center gap-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
                    {musicText('music.cloud.sort_label')}
                    <Select aria-label={musicText('music.cloud.sort_label')} value={sort} className="w-auto" onChange={(event) => onSortChange(event.target.value as R2SortField, sortOrder)}>
                      <option value="created">{musicText('music.cloud.sort_created')}</option>
                      <option value="name">{musicText('music.cloud.sort_name')}</option>
                      <option value="size">{musicText('music.cloud.sort_size')}</option>
                    </Select>
                  </label>
                  <Button size="sm" variant="ghost" onClick={() => onSortChange(sort, sortOrder === 'asc' ? 'desc' : 'asc')}>
                    {musicText(sortOrder === 'asc' ? 'music.cloud.sort_order_asc' : 'music.cloud.sort_order_desc')}
                  </Button>
                  {filtered && <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{musicText('music.cloud.search_matches', { count: entries.length })}</span>}
                </div>
              </div>
              {childFolders.length > 0 && (
                <ul aria-label={musicText('music.cloud.folders')} className="flex flex-wrap gap-2">
                  {childFolders.map((folder) => (
                    <li key={folder.path} className="flex items-center gap-1">
                      <Button size="sm" variant="secondary" icon={<Folder size={14} />} onClick={() => onNavigate(folder.path)}>
                        {folder.name}
                      </Button>
                      <IconButton label={`${musicText('music.cloud.delete_folder')} ${folder.name}`} size="sm" variant="ghost" onClick={() => onDeleteFolder(folder.path)}>
                        <FolderMinus size={14} />
                      </IconButton>
                    </li>
                  ))}
                </ul>
              )}
              {selectedCount > 0 && (
                <SelectionBar
                  count={selectedCount}
                  importable={0}
                  busy={uploading}
                  onImport={() => undefined}
                  onDelete={onDelete}
                  onClear={onClear}
                  deleteLabel={musicText('music.cloud.trash')}
                  extraActions={(
                    <>
                      <Button size="sm" variant="secondary" disabled={uploading} onClick={onPlaySelected}>
                        {musicText('music.cloud.batch_play')}
                      </Button>
                      <Button size="sm" variant="secondary" disabled={uploading} onClick={onDownloadSelected}>
                        {musicText('music.cloud.batch_download')}
                      </Button>
                      <Button size="sm" variant="secondary" disabled={uploading} onClick={() => onAddToPlaylist([...selectedKeys])}>
                        {musicText('music.cloud.add_to_playlist')}
                      </Button>
                      <Button size="sm" variant="secondary" disabled={uploading} onClick={() => setDialog({ kind: 'move' })}>
                        {musicText('music.cloud.move_to')}
                      </Button>
                    </>
                  )}
                />
              )}
            </div>
          )}
        >
          <div className="flex flex-col gap-2" aria-busy={loading}>
            {entries.length > 0
              ? (
                <>
                  <ul
                    tabIndex={0}
                    aria-label={musicText('music.cloud.r2_files')}
                    aria-describedby={keyboardHintId}
                    aria-busy={loading}
                    onKeyDown={handleListKeyDown}
                    className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                  >
                    {entries.map((entry) => {
                      const isCover = entry.format === 'cover'
                      const label = entry.displayName || entry.title
                      const editable = Boolean(entry.trackId) && !isCover
                      const moreLabel = `${musicText('music.cloud.row_actions')}: ${label}`
                      return (
                        <li
                          key={entry.key}
                          tabIndex={-1}
                          ref={(node) => { if (node) rowRefs.current.set(entry.key, node); else rowRefs.current.delete(entry.key) }}
                          onFocus={() => setActiveKey(entry.key)}
                          className="flex min-w-0 items-center gap-2 px-3 py-1.5 focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
                        >
                          <Checkbox
                            checked={selectedKeys.has(entry.key)}
                            label={<span className="sr-only">{musicText('music.cloud.select_file', { name: label })}</span>}
                            className="w-10 shrink-0 justify-center"
                            onChange={() => onToggle(entry.key)}
                          />
                          {isCover
                            ? <ImageIcon size={15} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
                            : <Music size={15} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />}
                          <span className="flex min-w-0 flex-1 flex-col gap-px">
                            <span className="truncate text-[length:var(--text-12-5)] text-[var(--text-primary)]">{label}</span>
                            <span className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                              {[entry.artists.join(' / '), entry.format.toUpperCase(), formatBytes(entry.size)].filter(Boolean).join(' · ')}
                            </span>
                          </span>
                          <div className="flex shrink-0 items-center justify-end gap-1">
                            {editable && (
                              <IconButton className="hidden sm:inline-flex" label={musicText('music.common.play')} size="sm" variant="ghost" onClick={() => onPlayEntry(entry)}>
                                <Play size={14} />
                              </IconButton>
                            )}
                            <IconButton
                              label={moreLabel}
                              size="sm"
                              variant="ghost"
                              aria-haspopup="menu"
                              aria-expanded={rowMenu?.entry.key === entry.key}
                              onClick={(event) => {
                                const rect = event.currentTarget.getBoundingClientRect()
                                setRowMenu({ entry, x: rect.right, y: rect.bottom })
                              }}
                            >
                              <MoreHorizontal size={14} />
                            </IconButton>
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                  {(data.page > 1 || data.truncated) && (
                    <div className="flex items-center justify-between gap-[var(--sp-2)]">
                      <Button variant="ghost" size="sm" disabled={data.page <= 1 || loading} onClick={() => onPage(data.page - 1)}>
                        {musicText('music.pager.previous')}
                      </Button>
                      <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                        {musicText('music.pager.page', { page: data.page })}
                      </span>
                      <Button variant="ghost" size="sm" disabled={!data.truncated || loading} onClick={() => onPage(data.page + 1)}>
                        {musicText('music.pager.next')}
                      </Button>
                    </div>
                  )}
                </>
              )
              : (
                <Empty
                  art={filteredOut ? 'search' : 'folder'}
                  compact
                  title={filteredOut ? musicText('music.cloud.no_match') : musicText('music.cloud.r2_empty')}
                  description={filteredOut ? musicText('music.cloud.no_match_hint') : musicText('music.cloud.r2_empty_hint')}
                />
              )}
          </div>
        </CloudPane>
      </div>
      <R2TextDialog
        open={dialog?.kind === 'folder'}
        title={musicText('music.cloud.new_folder')}
        description={musicText('music.cloud.new_folder_prompt')}
        label={musicText('music.cloud.folder_name')}
        confirmLabel={musicText('music.cloud.new_folder')}
        onClose={() => setDialog(null)}
        onSubmit={onCreateFolder}
      />
      <R2TextDialog
        open={dialog?.kind === 'rename'}
        title={musicText('music.cloud.rename_file')}
        label={musicText('music.cloud.rename_prompt')}
        initialValue={dialog?.kind === 'rename' ? (dialog.entry.displayName || dialog.entry.title) : ''}
        confirmLabel={musicText('music.cloud.rename_file')}
        onClose={() => setDialog(null)}
        onSubmit={(value) => dialog?.kind === 'rename' ? onRename(dialog.entry, value) : false}
      />
      <R2TextDialog
        open={dialog?.kind === 'move'}
        title={musicText('music.cloud.move_to')}
        description={musicText('music.cloud.move_prompt')}
        label={musicText('music.cloud.folder_path')}
        initialValue={dirs}
        allowEmpty
        confirmLabel={musicText('music.cloud.move_to')}
        onClose={() => setDialog(null)}
        onSubmit={onMoveSelected}
      />
      {rowMenu && (
        <Menu
          anchor={{ x: rowMenu.x, y: rowMenu.y }}
          open
          onClose={() => setRowMenu(null)}
          items={rowMenuItems(rowMenu.entry)}
          align="end"
          label={`${musicText('music.cloud.row_actions')}: ${rowMenu.entry.displayName || rowMenu.entry.title}`}
        />
      )}
    </section>
  )
}

function TrashList({ entries, selected, onToggle, onToggleAll, onRestore, onPurge, onBatchRestore, onBatchPurge, page, truncated, onPage, loading }: {
  entries: readonly MusicDriveR2Entry[]
  selected: ReadonlySet<string>
  onToggle: (key: string) => void
  onToggleAll: (checked: boolean) => void
  onRestore: (entry: MusicDriveR2Entry) => void
  onPurge: (entry: MusicDriveR2Entry) => void
  onBatchRestore: (entries: readonly MusicDriveR2Entry[]) => void
  onBatchPurge: (entries: readonly MusicDriveR2Entry[]) => void
  page: number
  truncated: boolean
  onPage: (page: number) => void
  loading: boolean
}): ReactElement {
  const allSelected = entries.length > 0 && entries.every((entry) => selected.has(entry.key))
  const selectedEntries = entries.filter((entry) => selected.has(entry.key))
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2">
        <Checkbox checked={allSelected} indeterminate={selectedEntries.length > 0 && !allSelected} ariaLabel={musicText('music.cloud.trash.select_all')} onChange={(next) => onToggleAll(next)} />
        <span className="text-[length:var(--text-12)] text-[var(--text-secondary)]" aria-live="polite">
          {musicText('music.cloud.selected', { count: selectedEntries.length })}
        </span>
        <span className="flex-1" />
        <Button size="sm" variant="secondary" disabled={selectedEntries.length === 0 || loading} icon={<RotateCcw size={13} />} onClick={() => onBatchRestore(selectedEntries)}>
          {musicText('music.cloud.trash_restore_count', { count: selectedEntries.length })}
        </Button>
        <Button size="sm" variant="danger" disabled={selectedEntries.length === 0 || loading} icon={<Trash2 size={13} />} onClick={() => onBatchPurge(selectedEntries)}>
          {musicText('music.cloud.trash_purge_count', { count: selectedEntries.length })}
        </Button>
      </div>
      <ul className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
        {entries.map((entry) => (
          <li key={entry.key} className="flex min-w-0 flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center">
            <Checkbox
              checked={selected.has(entry.key)}
              label={<span className="sr-only">{musicText('music.cloud.select_file', { name: entry.title })}</span>}
              className="size-8 min-h-0 justify-center"
              onChange={() => onToggle(entry.key)}
            />
            <Music size={15} className="hidden shrink-0 text-[var(--text-tertiary)] sm:block" aria-hidden="true" />
            <span className="flex min-w-0 flex-1 flex-col gap-px">
              <span className="truncate text-[length:var(--text-12-5)] text-[var(--text-primary)]">{entry.title}</span>
              <span className="truncate text-[length:var(--text-11)] text-[var(--text-tertiary)]">
                {[entry.artists.join(' / '), entry.format.toUpperCase(), formatBytes(entry.size)].filter(Boolean).join(' · ')}
              </span>
            </span>
            <div className="flex shrink-0 items-center justify-end gap-2">
              <Button size="sm" variant="ghost" icon={<RotateCcw size={13} />} onClick={() => onRestore(entry)}>
                {musicText('music.cloud.restore')}
              </Button>
              <Button size="sm" variant="ghost" icon={<Trash2 size={13} />} onClick={() => onPurge(entry)}>
                {musicText('music.cloud.purge')}
              </Button>
            </div>
          </li>
        ))}
      </ul>
      {(page > 1 || truncated) && (
        <div className="flex items-center justify-between gap-[var(--sp-2)]">
          <Button variant="ghost" size="sm" disabled={page <= 1 || loading} onClick={() => onPage(page - 1)}>
            {musicText('music.pager.previous')}
          </Button>
          <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            {musicText('music.pager.page', { page })}
          </span>
          <Button variant="ghost" size="sm" disabled={!truncated || loading} onClick={() => onPage(page + 1)}>
            {musicText('music.pager.next')}
          </Button>
        </div>
      )}
    </div>
  )
}
