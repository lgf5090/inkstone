import { useState, type HTMLAttributes, type ReactElement, type RefObject } from 'react'
import { ChevronLeft, FileAudio, Folder, FolderInput, Trash2 } from 'lucide-react'
import type { MusicTrack } from '@shared/music/model'
import { parseMusicWebdavProviderId } from '@shared/music/model'
import { formatBytes } from '@shared/music/format'
import type { MusicCloudEntry, MusicWebdavListing } from '../../api'
import { Button, IconButton } from '../../../../components/primitives'
import { Checkbox } from '../../../../components/form'
import { Empty } from '../../../../components/feedback'
import { useUi } from '../../../../store/ui'
import { musicApi } from '../../api'
import { CloudTrackMoveDialog } from '../../components/CloudTrackMoveDialog'
import { moveCloudTrack } from '../../cloud-drive-moves'
import { musicText } from '../../components/labels'
import { CloudPane, DropOverlay, ImportedTracks, SelectionBar } from './CloudDriveParts'
import { UploadButton, UploadInput } from './CloudDriveUpload'

export function WebdavDrivePane({
  listing,
  path,
  tracks,
  entries,
  selectableEntries,
  selectedEntries,
  selectedCount,
  importableCount,
  filtered,
  pendingPath,
  uploadTask,
  dragging,
  dropProps,
  inputRef,
  folderInputRef,
  onUpload,
  onUploadFolder,
  onNavigate,
  onToggle,
  onSelectAll,
  onImport,
  onDelete,
  onClear,
  onImportEntry,
  onRemoveEntry,
  onEditTrack,
  onRemoveTrack,
  onMovedTrack,
  onBatchMove,
  onRemoteChanged,
}: {
  listing: MusicWebdavListing
  path: string
  tracks: readonly MusicTrack[]
  entries: readonly MusicCloudEntry[]
  selectableEntries: readonly MusicCloudEntry[]
  selectedEntries: readonly MusicCloudEntry[]
  selectedCount: number
  importableCount: number
  filtered: boolean
  pendingPath: string | null
  uploadTask: unknown
  dragging: boolean
  dropProps: HTMLAttributes<HTMLElement>
  inputRef: RefObject<HTMLInputElement | null>
  folderInputRef: RefObject<HTMLInputElement | null>
  onUpload: (files: readonly File[]) => void
  onUploadFolder: (files: readonly File[]) => void
  onNavigate: (path: string) => void
  onToggle: (path: string) => void
  onSelectAll: () => void
  onImport: () => void
  onDelete: () => void
  onClear: () => void
  onImportEntry: (entry: MusicCloudEntry) => void
  onRemoveEntry: (entry: MusicCloudEntry) => void
  onEditTrack: (track: MusicTrack) => void
  onRemoveTrack: () => void
  onMovedTrack: (track: MusicTrack) => void
  onBatchMove: (entries: readonly MusicCloudEntry[]) => void
  onRemoteChanged: () => void
}): ReactElement {
  const uploading = uploadTask !== null
  const [importedOpen, setImportedOpen] = useState(false)
  const [movingEntry, setMovingEntry] = useState<MusicCloudEntry | null>(null)
  const movingTrack = movingEntry
    ? tracks.find((track) => track.provider === 'webdav' && parseMusicWebdavProviderId(track.providerId)?.path === movingEntry.path) ?? null
    : null

  const moveEntry = async (toPath: string): Promise<void> => {
    if (!movingEntry) return
    if (movingTrack) {
      const { track } = await moveCloudTrack({ trackId: movingTrack.id, fromPath: movingEntry.path, toPath })
      onMovedTrack(track)
    } else {
      await musicApi.driveWebdavMove(movingEntry.path, toPath)
      onRemoteChanged()
    }
    useUi.getState().toast({ title: musicText('music.cloud.move_batch_done', { count: 1 }), tone: 'success' })
  }

  const filteredOut = filtered && listing.entries.length > 0
  return (
    <section {...dropProps} className="relative flex h-full min-h-0 flex-col gap-3" aria-label={musicText('music.cloud.source.webdav')}>
      {dragging && <DropOverlay />}
      {listing.configured && (
        <WebdavToolbar
          listing={listing}
          path={path}
          uploading={uploading}
          inputRef={inputRef}
          folderInputRef={folderInputRef}
          onUpload={onUpload}
          onUploadFolder={onUploadFolder}
          onNavigate={onNavigate}
          onToggleImported={() => setImportedOpen((open) => !open)}
          importedOpen={importedOpen}
        />
      )}
      <div className={importedOpen ? 'grid min-h-0 flex-1 grid-rows-1 gap-3 lg:grid-cols-[minmax(0,1.8fr)_minmax(260px,1fr)]' : 'grid min-h-0 flex-1 grid-rows-1 gap-3'}>
        {importedOpen && (
          <CloudPane title={musicText('music.cloud.imported_tracks')} count={tracks.length}>
            <ImportedTracks
              heading={false}
              tracks={tracks}
              emptyTitle={filtered
                ? musicText('music.cloud.no_match')
                : musicText('music.cloud.no_imported', { source: musicText('music.cloud.source.webdav') })}
              emptyHint={filtered
                ? musicText('music.cloud.no_match_hint')
                : musicText('music.cloud.no_imported_hint', { source: musicText('music.cloud.source.webdav') })}
              onEditTrack={onEditTrack}
              onRemoveTrack={onRemoveTrack}
            />
          </CloudPane>
        )}
        <CloudPane
          title={musicText('music.cloud.all_files')}
          count={listing.configured ? entries.length : undefined}
          toolbar={listing.configured && (selectableEntries.length > 0 || selectedCount > 0) ? (
            <div className="flex flex-col gap-2">
              {selectableEntries.length > 0 && (
                <div className="flex flex-wrap items-center gap-2">
                  <Button size="sm" variant="ghost" onClick={onSelectAll}>
                    {selectedEntries.length === selectableEntries.length
                      ? musicText('music.cloud.clear_selection')
                      : musicText('music.cloud.select_all')}
                  </Button>
                  <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{musicText('music.cloud.select_hint')}</span>
                </div>
              )}
              {selectedCount > 0 && (
                <SelectionBar
                  count={selectedCount}
                  importable={importableCount}
                  busy={pendingPath !== null}
                  onImport={onImport}
                  onDelete={onDelete}
                  onClear={onClear}
                  extraActions={(
                    <Button size="sm" variant="secondary" disabled={pendingPath !== null} onClick={() => onBatchMove(selectedEntries)}>
                      {musicText('music.cloud.move_to_folder')}
                    </Button>
                  )}
                />
              )}
            </div>
          ) : undefined}
        >
          {!listing.configured
            ? (
              <Empty
                art="folder"
                title={musicText('music.cloud.not_configured')}
                description={musicText('music.cloud.not_configured_hint')}
              />
            )
            : entries.length === 0
              ? (
                <Empty
                  art={filteredOut ? 'search' : 'folder'}
                  title={filteredOut ? musicText('music.cloud.no_match') : musicText('music.cloud.empty')}
                  description={filteredOut ? musicText('music.cloud.no_match_hint') : undefined}
                />
              )
              : (
                <div className="flex flex-col gap-2">
                  <ul className="flex flex-col divide-y divide-[var(--border-subtle)] rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                    {entries.map((entry) => (
                      <WebdavFileRow
                        key={entry.path}
                        entry={entry}
                        selected={selectedEntries.some((selected) => selected.path === entry.path)}
                        busy={pendingPath === entry.path}
                        onToggle={() => onToggle(entry.path)}
                        onNavigate={() => onNavigate(entry.path)}
                        onImport={() => onImportEntry(entry)}
                        onMove={() => setMovingEntry(entry)}
                        onRemove={() => onRemoveEntry(entry)}
                      />
                    ))}
                  </ul>
                  {listing.truncated && (
                    <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{musicText('music.cloud.truncated')}</p>
                  )}
                </div>
              )}
        </CloudPane>
      </div>
      <CloudTrackMoveDialog
        open={movingEntry !== null}
        currentPath={movingEntry?.path ?? ''}
        onClose={() => setMovingEntry(null)}
        onMove={moveEntry}
      />
    </section>
  )
}

function WebdavToolbar({ listing, path, uploading, inputRef, folderInputRef, onUpload, onUploadFolder, onNavigate, onToggleImported, importedOpen }: {
  listing: MusicWebdavListing
  path: string
  uploading: boolean
  inputRef: RefObject<HTMLInputElement | null>
  folderInputRef: RefObject<HTMLInputElement | null>
  onUpload: (files: readonly File[]) => void
  onUploadFolder: (files: readonly File[]) => void
  onNavigate: (path: string) => void
  onToggleImported: () => void
  importedOpen: boolean
}): ReactElement {
  return (
    <div className="flex shrink-0 flex-wrap items-center gap-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
      <button
        type="button"
        className="rounded-[var(--r-sm)] px-1.5 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
        onClick={() => onNavigate('')}
      >
        {listing.dir || '/'}
      </button>
      {path.split('/').filter(Boolean).map((segment, index, all) => {
        const target = all.slice(0, index + 1).join('/')
        return (
          <span key={target} className="flex items-center gap-1">
            <span aria-hidden>/</span>
            <button
              type="button"
              className="rounded-[var(--r-sm)] px-1.5 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
              onClick={() => onNavigate(target)}
            >
              {segment}
            </button>
          </span>
        )
      })}
      {path && (
        <Button size="sm" variant="ghost" icon={<ChevronLeft size={13} />} onClick={() => onNavigate(parentOf(path))}>
          {musicText('music.cloud.up')}
        </Button>
      )}
      <span className="flex-1" />
      <Button size="sm" variant="ghost" aria-expanded={importedOpen} onClick={onToggleImported}>
        {musicText(importedOpen ? 'music.cloud.hide_imported' : 'music.cloud.show_imported')}
      </Button>
      <UploadButton uploading={uploading} onClick={() => inputRef.current?.click()}>
        {musicText('music.cloud.upload')}
      </UploadButton>
      <Button size="sm" variant="secondary" disabled={uploading} icon={<Folder size={13} />} onClick={() => folderInputRef.current?.click()}>
        {musicText('music.cloud.upload_folder')}
      </Button>
      <UploadInput inputRef={inputRef} onUpload={onUpload} />
      <UploadInput inputRef={folderInputRef} onUpload={onUploadFolder} directory label={musicText('music.cloud.upload_folder')} />
    </div>
  )
}

function WebdavFileRow({ entry, selected, busy, onToggle, onNavigate, onImport, onMove, onRemove }: {
  entry: MusicCloudEntry
  selected: boolean
  busy: boolean
  onToggle: () => void
  onNavigate: () => void
  onImport: () => void
  onMove: () => void
  onRemove: () => void
}): ReactElement {
  return (
    <li className="flex min-w-0 items-center gap-2 px-3 py-1.5">
      {!entry.isDirectory && (
        <Checkbox
          checked={selected}
          label={<span className="sr-only">{musicText('music.cloud.select_file', { name: entry.name })}</span>}
          className="size-8 min-h-0 justify-center"
          onChange={onToggle}
        />
      )}
      {entry.isDirectory ? (
        <button
          type="button"
          onClick={onNavigate}
          className="flex min-w-0 flex-1 items-center gap-3 rounded-[var(--r-sm)] py-1 text-left transition-colors hover:text-[var(--text-primary)]"
        >
          <Folder size={15} className="shrink-0 text-[var(--text-tertiary)]" />
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)] text-[var(--text-primary)]">{entry.name}</span>
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-3 py-1">
          <FileAudio size={15} className="shrink-0 text-[var(--text-tertiary)]" />
          <span className="min-w-0 flex-1 truncate text-[length:var(--text-12-5)] text-[var(--text-primary)]">{entry.name}</span>
          <span className="shrink-0 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{formatBytes(entry.sizeBytes)}</span>
        </div>
      )}
      {!entry.isDirectory && entry.isMedia && (
        <Button size="sm" variant="ghost" loading={busy} onClick={onImport}>
          {musicText('music.cloud.import')}
        </Button>
      )}
      {!entry.isDirectory && (
        <IconButton label={musicText('music.cloud.move_title')} size="sm" disabled={busy} onClick={onMove}>
          <FolderInput size={14} />
        </IconButton>
      )}
      {!entry.isDirectory && (
        <IconButton label={musicText('music.cloud.delete_remote')} size="sm" disabled={busy} onClick={onRemove}>
          <Trash2 size={14} />
        </IconButton>
      )}
    </li>
  )
}

function parentOf(path: string): string {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
}
