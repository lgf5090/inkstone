/**
 * Alist mounts and the folder browser behind the cloud page's third source.
 *
 * The panel owns only its own server selection and the two calls the browser makes; the parent owns
 * the mount list so creating or deleting one can refresh every source. A token is collected once and
 * never shown again: the server returns whether one is stored, not what it is.
 */
import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactElement } from 'react'
import { ChevronLeft, Folder, FolderInput, Plus, Search, Trash2, Upload } from 'lucide-react'
import type { MusicMount, MusicTrack } from '@shared/music/model'
import { parseMusicAlistProviderId } from '@shared/music/model'
import {
  MUSIC_DRIVE_IMPORT_MAX_PATHS,
  type MusicAlistEntry,
  type MusicDriveSkipReason,
} from '@shared/music/api'
import { MUSIC_ALL_FORMATS } from '@shared/music/constants'
import { Badge, Button } from '../../../components/primitives'
import { Input, Select } from '../../../components/form'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { Modal, confirm } from '../../../components/overlay'
import { useUi } from '../../../store/ui'
import { musicApi } from '../api'
import { enrichImportedTracks } from '../cloud-metadata'
import { moveCloudTrack } from '../cloud-drive-moves'
import { CloudTrackMoveDialog } from './CloudTrackMoveDialog'
import { BatchReportDialog, UploadPreflightDialog, type BatchReport } from './CloudBatchDialogs'
import { CloudMetadataScrapeBar } from './CloudMetadataScrapeBar'
import type { UploadConflictStrategy } from '../upload-preflight'
import { useMusicQuery } from '../query'
import { useMusicLibrary } from '../store/library'
import { useMusicCloudUploads } from '../store/cloud-uploads'
import { musicText, type MusicMessageKey } from './labels'
import { PageError } from '../pages/parts/PageState'
import { EntryList, MountDialog } from './AlistPanelParts'

const UPLOAD_ACCEPT = MUSIC_ALL_FORMATS.map((format) => `.${format}`).join(',')

function parentOf(path: string): string {
  return path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''
}

function skipReasonKey(reason: MusicDriveSkipReason): MusicMessageKey {
  return `music.cloud.skip.${reason}`
}


export function AlistPanel({ mounts, tracks, onChanged, onMovedTrack, filter = '', onMatchesChange }: {
  mounts: MusicMount[]
  tracks: readonly MusicTrack[]
  onChanged: () => void
  onMovedTrack: (track: MusicTrack) => void
  filter?: string
  onMatchesChange?: (count: number) => void
}): ReactElement {
  const [addOpen, setAddOpen] = useState(false)
  const [selected, setSelected] = useState('')
  const [path, setPath] = useState('')
  const [keywords, setKeywords] = useState('')
  const [search, setSearch] = useState<MusicAlistEntry[] | null>(null)
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [importingPath, setImportingPath] = useState<string | null>(null)
  const [selectedPaths, setSelectedPaths] = useState<ReadonlySet<string>>(new Set())
  const [movingEntry, setMovingEntry] = useState<MusicAlistEntry | null>(null)
  const [batchMoveOpen, setBatchMoveOpen] = useState(false)
  const [batchTargetDir, setBatchTargetDir] = useState('')
  const [batchReport, setBatchReport] = useState<BatchReport | null>(null)
  const [preflightFiles, setPreflightFiles] = useState<File[] | null>(null)
  const folderUploadInput = useRef<HTMLInputElement>(null)
  const cloudRevision = useMusicCloudUploads((state) => state.revision)
  const cloudUploading = useMusicCloudUploads((state) => state.tasks.some((task) => task.status === 'queued' || task.status === 'uploading'))
  const [dragging, setDragging] = useState(false)
  const uploadInput = useRef<HTMLInputElement>(null)
  const searchToken = useRef(0)
  const active = mounts.find((mount) => mount.id === selected) ?? mounts[0] ?? null
  const movingTrack = movingEntry && active
    ? tracks.find((track) => {
      const identity = parseMusicAlistProviderId(track.providerId)
      return identity?.mountId === active.id && identity.path === movingEntry.path
    }) ?? null
    : null
  const moveEntry = async (toPath: string): Promise<void> => {
    if (!movingEntry || !active) return
    if (movingTrack) {
      const { track } = await moveCloudTrack({ trackId: movingTrack.id, fromPath: movingEntry.path, toPath })
      onMovedTrack(track)
    } else {
      await musicApi.alistMove(active.id, movingEntry.path, toPath)
    }
    query.reload()
    onChanged()
    useUi.getState().toast({ title: musicText('music.cloud.move_batch_done', { count: 1 }), tone: 'success' })
  }
  const query = useMusicQuery(async () => {
    if (!active) return null
    return await musicApi.alistList(active.id, path)
  }, [active?.id, path])

  const goToPath = useCallback((next: string): void => {
    setPath(next)
    setSearch(null)
  }, [])

  useEffect(() => {
    setSelectedPaths(new Set())
  }, [active?.id, path, search])

  useEffect(() => {
    if (cloudRevision === 0) return
    query.reload()
    onChanged()
  }, [cloudRevision, query.reload, onChanged])

  // A search that was in flight when the mount or folder changed must not overwrite the new view.
  useEffect(() => {
    searchToken.current += 1
    setSearching(false)
  }, [active?.id, path])

  const choose = (mount: MusicMount): void => {
    setSelected(mount.id)
    setPath('')
    setSearch(null)
    setKeywords('')
  }

  const runSearch = async (): Promise<void> => {
    if (!active || !keywords.trim()) return
    const token = ++searchToken.current
    setSearching(true)
    setSearchError(null)
    try {
      const answer = await musicApi.alistSearch(active.id, keywords.trim())
      if (token !== searchToken.current) return
      setSearch(answer.entries)
    } catch (reason) {
      if (token !== searchToken.current) return
      setSearchError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      if (token === searchToken.current) setSearching(false)
    }
  }

  const importPaths = async (paths: string[]): Promise<void> => {
    if (!active || paths.length === 0) return
    setImportingPath(paths[0] ?? null)
    let imported = 0
    let skipped = 0
    const importedTracks: MusicTrack[] = []
    let firstSkip: MusicDriveSkipReason | undefined
    try {
      // The route accepts fifty paths at a time; a directory may hold more.
      for (let start = 0; start < paths.length; start += 50) {
        const result = await musicApi.alistImport(active.id, paths.slice(start, start + 50))
        imported += result.tracks.length
        skipped += result.skipped.length
        importedTracks.push(...result.tracks)
        firstSkip ??= result.skipped[0]?.reason as MusicDriveSkipReason | undefined
      }
      if (imported > 0) {
        useUi.getState().toast({
          title: musicText('music.cloud.imported', { count: imported }),
          description: skipped > 0 && firstSkip
            ? musicText(skipReasonKey(firstSkip))
            : undefined,
          tone: skipped > 0 ? 'warning' : 'success',
        })
        onChanged()
        void enrichImportedTracks(importedTracks, {
          limit: 100,
          listing: search ?? query.data?.listing.entries ?? [],
        }).then((enriched) => {
          if (enriched === 0) return
          onChanged()
          void useMusicLibrary.getState().load()
          useUi.getState().toast({
            title: musicText('music.cloud.metadata_enriched', { count: enriched }),
            tone: 'success',
          })
        })
      } else {
        useUi.getState().toast({
          title: musicText('music.cloud.import_none'),
          description: firstSkip ? musicText(skipReasonKey(firstSkip)) : undefined,
          tone: 'warning',
        })
      }
    } catch (reason) {
      useUi.getState().toast({
        title: musicText('music.cloud.import_failed'),
        description: reason instanceof Error ? reason.message : String(reason),
        tone: 'danger',
      })
      if (imported > 0) onChanged()
    } finally {
      setImportingPath(null)
    }
  }

  const remove = async (mount: MusicMount): Promise<void> => {
    const approved = await confirm({
      title: musicText('music.cloud.alist.delete'),
      description: mount.name,
      confirmLabel: musicText('common.delete'),
      tone: 'danger',
    })
    if (!approved) return
    setBusy(true)
    try {
      await musicApi.deleteAlistMount(mount.id)
      if (selected === mount.id) setSelected('')
      onChanged()
    } catch (reason) {
      setSearchError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusy(false)
    }
  }

  const uploadFiles = async (files: readonly File[]): Promise<void> => {
    if (!active || search !== null || files.length === 0) return
    setPreflightFiles([...files])
  }

  const moveSelectedToFolder = async (targetDir: string): Promise<void> => {
    if (!active) return
    const moved: string[] = []
    const failed: Array<{ path: string; reasonLabel: string }> = []
    const cleanTarget = targetDir.trim().replace(/^\/+|\/+$/g, '')
    setBusy(true)
    try {
      for (const entry of selectedEntries) {
        const toPath = cleanTarget ? `${cleanTarget}/${entry.name}` : entry.name
        try {
          if (entry.path === toPath) {
            failed.push({ path: entry.path, reasonLabel: musicText('music.cloud.move_skip.conflict') })
            continue
          }
          const importedTrackId = movableImportedTrackId(entry.path)
          if (importedTrackId) {
            const { track } = await moveCloudTrack({ trackId: importedTrackId, fromPath: entry.path, toPath })
            onMovedTrack(track)
          } else {
            await musicApi.alistMove(active.id, entry.path, toPath)
          }
          moved.push(entry.path)
        } catch (reason) {
          failed.push({
            path: entry.path,
            reasonLabel: reason instanceof Error ? reason.message : musicText('music.cloud.move_skip.failed'),
          })
        }
      }
      setSelectedPaths(new Set())
      setBatchMoveOpen(false)
      query.reload()
      onChanged()
      if (failed.length > 0) setBatchReport({ title: musicText('music.cloud.move_to_folder'), succeeded: moved.length, items: failed })
      else useUi.getState().toast({ title: musicText('music.cloud.move_batch_done', { count: moved.length }), tone: 'success' })
    } finally {
      setBusy(false)
    }
  }

  const movableImportedTrackId = (entryPath: string): string | null => {
    if (!active) return null
    const found = tracks.find((track) => {
      const identity = parseMusicAlistProviderId(track.providerId)
      return identity?.mountId === active.id && identity.path === entryPath
    })
    return found?.id ?? null
  }

  const deleteSelected = async (): Promise<void> => {
    if (!active || selectedPaths.size === 0) return
    const paths = [...selectedPaths]
    const approved = await confirm({
      title: musicText('music.cloud.delete_selected_title'),
      description: musicText('music.cloud.delete_selected_body', { count: paths.length }),
      confirmLabel: musicText('music.cloud.delete_selected'),
      tone: 'danger',
    })
    if (!approved) return
    setBusy(true)
    let removed: string[] = []
    let skipped = 0
    try {
      for (let start = 0; start < paths.length; start += MUSIC_DRIVE_IMPORT_MAX_PATHS) {
        const result = await musicApi.alistDelete(active.id, paths.slice(start, start + MUSIC_DRIVE_IMPORT_MAX_PATHS))
        removed = [...removed, ...result.removed]
        skipped += result.skipped.length
      }
      useUi.getState().toast({
        title: musicText('music.cloud.deleted_selected', { count: removed.length }),
        description: skipped > 0 ? musicText('music.cloud.delete_skipped', { count: skipped }) : undefined,
        tone: skipped > 0 ? 'warning' : 'success',
      })
      setSelectedPaths(new Set())
      if (search !== null) {
        setSearch((current) => current?.filter((entry) => !removed.includes(entry.path)) ?? null)
      }
      query.reload()
    } catch (reason) {
      useUi.getState().toast({
        title: musicText('music.cloud.delete_selected_failed'),
        description: reason instanceof Error ? reason.message : String(reason),
        tone: 'danger',
      })
      if (removed.length > 0) query.reload()
    } finally {
      setBusy(false)
    }
  }

  const entries = search ?? query.data?.listing.entries ?? []
  const truncated = search ? false : query.data?.listing.truncated ?? false
  const normalizedFilter = filter.trim().toLowerCase()
  const visibleEntries = normalizedFilter
    ? entries.filter((entry) => [entry.name, entry.path].some((value) => value.toLowerCase().includes(normalizedFilter)))
    : entries
  const selectable = visibleEntries.filter((entry) => !entry.isDirectory)
  const selectedEntries = selectable.filter((entry) => selectedPaths.has(entry.path))
  const importablePaths = selectedEntries.filter((entry) => entry.isMedia).map((entry) => entry.path)
  const allSelected = selectable.length > 0 && selectable.every((entry) => selectedPaths.has(entry.path))

  useEffect(() => {
    onMatchesChange?.(visibleEntries.length)
  }, [onMatchesChange, visibleEntries.length])

  const toggle = (entryPath: string): void => {
    setSelectedPaths((current) => {
      const next = new Set(current)
      if (next.has(entryPath)) next.delete(entryPath)
      else next.add(entryPath)
      return next
    })
  }

  const toggleAll = (): void => {
    setSelectedPaths(allSelected ? new Set() : new Set(selectable.map((entry) => entry.path)))
  }

  const dropProps = {
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!active || search !== null || !event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      setDragging(true)
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
      setDragging(false)
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!active || search !== null) return
      event.preventDefault()
      setDragging(false)
      const files = [...event.dataTransfer.files]
      if (files.length > 0) void uploadFiles(files)
    },
  }

  return (
    <section
      {...dropProps}
      className="relative flex flex-col gap-3"
      aria-label={musicText('music.cloud.source.alist')}
    >
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-[var(--z-popover)] flex items-center justify-center rounded-[var(--r-lg)] border-2 border-dashed border-[var(--accent)] bg-[var(--bg-base)]">
          <span className="flex items-center gap-2 text-[length:var(--text-13)] font-medium text-[var(--accent)]">
            <Upload size={16} aria-hidden="true" />
            {musicText('music.cloud.drop_here')}
          </span>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <CloudMetadataScrapeBar
          tracks={tracks}
          listing={search ?? query.data?.listing.entries ?? []}
          onDone={() => {
            query.reload()
            onChanged()
            void useMusicLibrary.getState().load()
          }}
        />
        {mounts.length > 0 && (
          <Select
            aria-label={musicText('music.cloud.alist.mount')}
            value={active?.id ?? ''}
            onChange={(event) => {
              const mount = mounts.find((entry) => entry.id === event.target.value)
              if (mount) choose(mount)
            }}
            className="w-auto min-w-[140px]"
          >
            {mounts.map((mount) => <option key={mount.id} value={mount.id}>{mount.name}</option>)}
          </Select>
        )}
        <Button size="sm" variant="secondary" icon={<Plus size={13} />} onClick={() => setAddOpen(true)}>
          {musicText('music.cloud.alist.add')}
        </Button>
        {active && (
          <>
            <Button
              size="sm"
              variant="secondary"
              icon={<Upload size={13} />}
              loading={cloudUploading}
              disabled={search !== null}
              onClick={() => uploadInput.current?.click()}
            >
              {musicText('music.cloud.upload')}
            </Button>
            <input
              ref={uploadInput}
              type="file"
              hidden
              multiple
              accept={UPLOAD_ACCEPT}
              onChange={(event) => {
                const files = [...(event.target.files ?? [])]
                event.target.value = ''
                void uploadFiles(files)
              }}
            />
            <Button
              size="sm"
              variant="secondary"
              icon={<Folder size={13} />}
              loading={cloudUploading}
              disabled={search !== null}
              onClick={() => folderUploadInput.current?.click()}
            >
              {musicText('music.cloud.upload_folder')}
            </Button>
            <input
              ref={(node) => {
                folderUploadInput.current = node
                if (node) node.setAttribute('webkitdirectory', '')
              }}
              type="file"
              hidden
              multiple
              onChange={(event) => {
                const files = [...(event.target.files ?? [])]
                event.target.value = ''
                void uploadFiles(files)
              }}
            />
            <Button
              size="sm"
              variant="ghost"
              icon={<Trash2 size={13} />}
              disabled={busy}
              onClick={() => { void remove(active) }}
            >
              {musicText('music.cloud.alist.delete')}
            </Button>
          </>
        )}
      </div>

      {mounts.length === 0
        ? <Empty art="folder" title={musicText('music.cloud.alist_title')} description={musicText('music.cloud.alist_hint')} />
        : (
          <>
            <form
              role="search"
              className="flex min-w-0 flex-wrap items-center gap-2"
              onSubmit={(event) => { event.preventDefault(); void runSearch() }}
            >
              <Input
                value={keywords}
                onChange={(event) => setKeywords(event.target.value)}
                placeholder={musicText('music.cloud.alist.search')}
                aria-label={musicText('music.cloud.alist.search')}
                className="min-w-[180px] flex-1"
              />
              <Button size="sm" variant="secondary" icon={<Search size={13} />} loading={searching} type="submit">
                {musicText('music.cloud.alist.search_action')}
              </Button>
              {search !== null && (
                <Button size="sm" variant="ghost" onClick={() => { setSearch(null); setKeywords('') }}>
                  {musicText('common.clear')}
                </Button>
              )}
            </form>

            {active?.status === 'error' && (
              <Badge tone="warning">{musicText('music.cloud.alist.status_error')}</Badge>
            )}
            {searchError && <p role="alert" className="text-[length:var(--text-12)] text-[var(--danger)]">{searchError}</p>}

            {search === null && (
              <div className="flex flex-wrap items-center gap-1 text-[length:var(--text-12)] text-[var(--text-tertiary)]">
                <button type="button" className="rounded-[var(--r-sm)] px-1.5 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]" onClick={() => goToPath('')}>
                  {active?.name ?? musicText('music.cloud.source.alist')}
                </button>
                {path.split('/').filter(Boolean).map((segment, index, all) => {
                  const target = all.slice(0, index + 1).join('/')
                  return (
                    <span key={target} className="flex items-center gap-1">
                      <span aria-hidden>/</span>
                      <button type="button" className="rounded-[var(--r-sm)] px-1.5 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]" onClick={() => goToPath(target)}>
                        {segment}
                      </button>
                    </span>
                  )
                })}
                {path && (
                  <Button size="sm" variant="ghost" icon={<ChevronLeft size={13} />} onClick={() => goToPath(parentOf(path))}>
                    {musicText('music.cloud.up')}
                  </Button>
                )}
              </div>
            )}

            {search === null && query.status === 'loading' && <LoadingBlock label={musicText('music.cloud.loading')} />}
            {search === null && query.status === 'error' && <PageError error={query.error} onRetry={query.reload} compact />}
            {search === null && query.status === 'ready' && visibleEntries.length === 0 && (
              <Empty
                art={normalizedFilter && entries.length > 0 ? 'search' : 'folder'}
                title={normalizedFilter && entries.length > 0
                  ? musicText('music.cloud.no_match')
                  : musicText('music.cloud.empty')}
                description={normalizedFilter && entries.length > 0
                  ? musicText('music.cloud.no_match_hint')
                  : undefined}
              />
            )}
            {(visibleEntries.some((entry) => !entry.isDirectory) || selectedPaths.size > 0) && (
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" variant="ghost" onClick={toggleAll}>
                  {allSelected ? musicText('music.cloud.clear_selection') : musicText('music.cloud.select_all')}
                </Button>
                <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{musicText('music.cloud.select_hint')}</span>
                <span className="flex-1" />
                {search === null && visibleEntries.some((entry) => !entry.isDirectory && entry.isMedia) && (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={importingPath !== null}
                    onClick={() => {
                      void importPaths(visibleEntries.filter((entry) => !entry.isDirectory && entry.isMedia).map((entry) => entry.path))
                    }}
                  >
                    {musicText('music.cloud.alist.import_all')}
                  </Button>
                )}
              </div>
            )}
            {selectedPaths.size > 0 && (
              <div
                role="group"
                aria-label={musicText('music.cloud.selected', { count: selectedPaths.size })}
                className="flex flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] px-3 py-2"
              >
                <span className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">
                  {musicText('music.cloud.selected', { count: selectedPaths.size })}
                </span>
                <span className="flex-1" />
                {importablePaths.length > 0 && (
                  <Button
                    size="sm"
                    variant="secondary"
                    loading={importingPath !== null}
                    onClick={() => { void importPaths(importablePaths).then(() => setSelectedPaths(new Set())) }}
                  >
                    {musicText('music.cloud.import_selected')}
                  </Button>
                )}
                <Button size="sm" variant="secondary" disabled={busy} icon={<FolderInput size={13} />} onClick={() => { setBatchTargetDir(path); setBatchMoveOpen(true) }}>
                  {musicText('music.cloud.move_to_folder')}
                </Button>
                <Button size="sm" variant="secondary" loading={busy} onClick={() => { void deleteSelected() }}>
                  {musicText('music.cloud.delete_selected')}
                </Button>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setSelectedPaths(new Set())}>
                  {musicText('music.cloud.clear_selection')}
                </Button>
              </div>
            )}
            {visibleEntries.length > 0 && (
              <EntryList
                entries={visibleEntries}
                importingPath={importingPath}
                selected={selectedPaths}
                onToggle={toggle}
                onMove={setMovingEntry}
                onImport={(entry) => { void importPaths([entry.path]) }}
                onOpen={(entry) => {
                  if (entry.isDirectory) goToPath(entry.path)
                }}
              />
            )}
            {truncated && <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{musicText('music.cloud.truncated')}</p>}
          </>
        )}

      <CloudTrackMoveDialog
        open={movingEntry !== null}
        currentPath={movingEntry?.path ?? ''}
        onClose={() => setMovingEntry(null)}
        onMove={moveEntry}
      />
      <Modal
        open={batchMoveOpen}
        onClose={() => { if (!busy) setBatchMoveOpen(false) }}
        title={musicText('music.cloud.move_to_folder')}
        footer={(
          <>
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => setBatchMoveOpen(false)}>{musicText('common.cancel')}</Button>
            <Button variant="primary" size="sm" loading={busy} onClick={() => { void moveSelectedToFolder(batchTargetDir) }}>{musicText('music.cloud.move_submit')}</Button>
          </>
        )}
      >
        <label className="flex flex-col gap-2 text-sm">
          {musicText('music.cloud.folder_path')}
          <Input value={batchTargetDir} maxLength={1024} onChange={(event) => setBatchTargetDir(event.target.value)} />
        </label>
      </Modal>
      <UploadPreflightDialog
        open={preflightFiles !== null}
        files={preflightFiles ?? []}
        existingNames={(query.data?.listing.entries ?? []).filter((entry) => !entry.isDirectory).map((entry) => entry.name)}
        initialTargetDir={path}
        allowTargetDir
        onCancel={() => setPreflightFiles(null)}
        onConfirm={(files: File[], targetDir: string, strategy: UploadConflictStrategy, sidecars) => {
          setPreflightFiles(null)
          if (!active || files.length === 0) return
          useMusicCloudUploads.getState().addFiles(files, { kind: 'alist', mountId: active.id, dir: targetDir || path }, {
            preserveRelativePath: true,
            conflictStrategy: strategy,
            sidecars,
          })
        }}
      />
      <BatchReportDialog report={batchReport} onClose={() => setBatchReport(null)} />
      <MountDialog
        open={addOpen}
        onClose={() => setAddOpen(false)}
        onCreated={(mount) => {
          choose(mount)
          onChanged()
        }}
      />
    </section>
  )
}
