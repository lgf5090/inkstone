import { useState, type HTMLAttributes, type ReactElement, type RefObject } from 'react'
import { Cloud, Folder, FolderPlus, HardDrive, Image as ImageIcon, Music, Pencil, RotateCcw, Trash2 } from 'lucide-react'
import type { MusicDriveR2Entry, MusicDriveR2QuotaBreakdown } from '@shared/music/api'
import type { MusicTrack } from '@shared/music/model'
import { formatBytes } from '@shared/music/format'
import { Button, IconButton } from '../../../../components/primitives'
import { Checkbox } from '../../../../components/form'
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
  onUpload,
  onSelectAll,
  onToggle,
  onEdit,
  onDelete,
  onTrashEntry,
  dir,
  folders,
  onNavigate,
  onCreateFolder,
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
  onOpenTrash,
  onCloseTrash,
  onRestore,
  onPurge,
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
  onUpload: (files: readonly File[]) => void
  onSelectAll: () => void
  onToggle: (key: string) => void
  onEdit: (entry: MusicDriveR2Entry) => void
  onDelete: () => void
  onTrashEntry: (entry: MusicDriveR2Entry) => void
  dir: string
  folders: readonly string[]
  onNavigate: (dir: string) => void
  onCreateFolder: (name: string) => void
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
  onOpenTrash: () => void
  onCloseTrash: () => void
  onRestore: (entry: MusicDriveR2Entry) => void
  onPurge: (entry: MusicDriveR2Entry) => void
}): ReactElement {
  const [dialog, setDialog] = useState<R2DialogState>(null)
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
  if (trashOpen) {
    return (
      <section className="flex h-full min-h-0 flex-col gap-3" aria-label={musicText('music.cloud.trash')}>
        <div className="flex shrink-0 items-center gap-2">
          <Button size="sm" variant="secondary" icon={<RotateCcw size={14} />} onClick={onCloseTrash}>
            {musicText('music.cloud.trash_close')}
          </Button>
          <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.cloud.trash_confirm_body', { count: trashEntries.length })}</span>
        </div>
        <CloudPane title={musicText('music.cloud.trash')} count={trashEntries.length}>
          {trashLoading ? <Empty art="folder" compact title={musicText('common.loading')} /> : trashEntries.length > 0
            ? <TrashList entries={trashEntries} onRestore={onRestore} onPurge={onPurge} />
            : <Empty art="folder" compact title={musicText('music.cloud.trash_empty')} />}
        </CloudPane>
      </section>
    )
  }
  return (
    <section {...dropProps} className="relative flex h-full min-h-0 flex-col gap-3" aria-label={musicText('music.cloud.source.r2')}>
      {dragging && <DropOverlay />}
      <div className="flex shrink-0 flex-wrap items-center gap-3">
        <div className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
          <HardDrive size={15} className="text-[var(--text-tertiary)]" />
          <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.cloud.r2_usage')}</span>
          <span className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{formatBytes(data.drive.r2.bytes)}</span>
        </div>
        <div className="flex items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2">
          <Cloud size={15} className="text-[var(--text-tertiary)]" />
          <span className="text-[length:var(--text-12)] text-[var(--text-tertiary)]">{musicText('music.cloud.r2_objects')}</span>
          <span className="text-[length:var(--text-13)] font-medium text-[var(--text-primary)]">{data.drive.r2.objects}</span>
        </div>
        {breakdown && (
          <p className="w-full text-[length:var(--text-11)] text-[var(--text-tertiary)]">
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
        <span className="flex-1" />
        <Button size="sm" variant="ghost" icon={<Trash2 size={14} />} onClick={onOpenTrash}>
          {musicText('music.cloud.trash_open')}
        </Button>
        <UploadButton uploading={uploading} onClick={() => inputRef.current?.click()}>
          {musicText('music.cloud.upload_files')}
        </UploadButton>
        <UploadInput inputRef={inputRef} onUpload={onUpload} />
      </div>
      <div className="grid min-h-0 flex-1 grid-rows-2 gap-3 lg:grid-cols-2 lg:grid-rows-1">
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
        >
          <div className="flex flex-col gap-3">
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
            <p className="text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{musicText('music.cloud.drag_hint')}</p>
            {childFolders.length > 0 && (
              <ul aria-label={musicText('music.cloud.folders')} className="flex flex-wrap gap-2">
                {childFolders.map((folder) => (
                  <li key={folder.path}>
                    <Button size="sm" variant="secondary" icon={<Folder size={14} />} onClick={() => onNavigate(folder.path)}>
                      {folder.name}
                    </Button>
                  </li>
                ))}
              </ul>
            )}
            {selectedCount > 0 && (
              <div className="flex flex-wrap items-center gap-2">
                <SelectionBar
                  count={selectedCount}
                  importable={0}
                  busy={uploading}
                  onImport={() => undefined}
                  onDelete={onDelete}
                  onClear={onClear}
                  deleteLabel={musicText('music.cloud.trash')}
                />
                <Button size="sm" variant="ghost" onClick={() => setDialog({ kind: 'move' })}>
                  {musicText('music.cloud.move_to')}
                </Button>
              </div>
            )}
            {entries.length > 0
              ? (
                <>
                  <R2List
                    entries={entries}
                    selected={selectedKeys}
                    onToggle={onToggle}
                    onEdit={onEdit}
                    onTrash={onTrashEntry}
                    onRename={(entry) => setDialog({ kind: 'rename', entry })}
                  />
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
        onSubmit={(value) => { if (dialog?.kind === 'rename') onRename(dialog.entry, value) }}
      />
      <R2TextDialog
        open={dialog?.kind === 'move'}
        title={musicText('music.cloud.move_to')}
        description={musicText('music.cloud.move_prompt')}
        label={musicText('music.cloud.folder_path')}
        initialValue={dirs}
        confirmLabel={musicText('music.cloud.move_to')}
        onClose={() => setDialog(null)}
        onSubmit={onMoveSelected}
      />
    </section>
  )
}

function TrashList({ entries, onRestore, onPurge }: {
  entries: readonly MusicDriveR2Entry[]
  onRestore: (entry: MusicDriveR2Entry) => void
  onPurge: (entry: MusicDriveR2Entry) => void
}): ReactElement {
  return (
    <ul className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
      {entries.map((entry) => (
        <li key={entry.key} className="flex min-w-0 flex-col gap-2 px-3 py-2 sm:flex-row sm:items-center">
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
  )
}

function R2List({ entries, selected, onToggle, onEdit, onRename, onTrash }: {
  entries: readonly MusicDriveR2Entry[]
  selected: ReadonlySet<string>
  onToggle: (key: string) => void
  onEdit: (entry: MusicDriveR2Entry) => void
  onRename: (entry: MusicDriveR2Entry) => void
  onTrash: (entry: MusicDriveR2Entry) => void
}): ReactElement {
  return (
    <ul
      aria-label={musicText('music.cloud.r2_files')}
      className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
    >
      {entries.map((entry) => {
        const isCover = entry.format === 'cover'
        const label = entry.displayName || entry.title
        const editable = Boolean(entry.trackId) && !isCover
        return (
          <li key={entry.key} className="flex min-w-0 items-center gap-2 px-3 py-1.5">
            <Checkbox
              checked={selected.has(entry.key)}
              label={<span className="sr-only">{musicText('music.cloud.select_file', { name: label })}</span>}
              className="size-8 min-h-0 justify-center"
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
            <div className="flex shrink-0 items-center gap-1">
              {editable && (
                <IconButton label={musicText('music.cloud.edit_track')} size="sm" onClick={() => onEdit(entry)}>
                  <Pencil size={14} />
                </IconButton>
              )}
              <IconButton label={musicText('music.cloud.rename_file')} size="sm" onClick={() => onRename(entry)}>
                <Pencil size={14} />
              </IconButton>
              <IconButton label={musicText('music.cloud.trash')} size="sm" onClick={() => onTrash(entry)}>
                <Trash2 size={14} />
              </IconButton>
            </div>
          </li>
        )
      })}
    </ul>
  )
}
