/**
 * My cloud drive: R2 objects, the WebDAV folder the backup settings hold, and Alist mounts.
 *
 * All three sources follow the same gestures — drag files in, tick rows, import or delete them in a
 * batch — while keeping their different contracts: an R2 delete removes bytes and the track row that
 * names them, a WebDAV delete leaves the imported reference behind, and an Alist delete never touches
 * the library. Importing still never moves audio.
 */
import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactElement } from 'react'
import { MUSIC_DRIVE_IMPORT_MAX_PATHS, type MusicDriveR2Entry, type MusicDriveR2Impact, type MusicDriveSkipReason } from '@shared/music/api'
import type { MusicTrack } from '@shared/music/model'
import { confirm } from '../../../components/overlay'
import { navigateToAddress, useSearch } from '../../../lib/app-history'
import { useUi } from '../../../store/ui'
import { musicApi, type MusicCloudEntry } from '../api'
import { enrichImportedTracks } from '../cloud-metadata'
import { musicPathFor } from '../music-address'
import { useMusicQuery } from '../query'
import { EditTrackDialog } from '../components/EditTrackDialog'
import { musicText } from '../components/labels'
import { useMusicLibrary } from '../store/library'
import { useMusicPlayer } from '../store/player'
import { r2TrashApi } from '../r2-trash-api'
import { toastFailure } from './parts/P2QueryState'
import { MusicPageBody } from './parts/PageState'
import { CloudDriveHeader, CloudDriveSearch, UploadProgress, type CloudSource } from './parts/CloudDriveToolbar'
import { CloudDriveQueryState } from './parts/CloudDriveQueryState'
import { R2DrivePane } from './parts/CloudDriveR2Pane'
import { WebdavDrivePane } from './parts/CloudDriveWebdavPane'
import { AlistDrivePane } from './parts/CloudDriveAlistPane'
import { chunks, uploadR2Files, uploadWebdavFiles, type CloudUploadRuntime } from './cloud-drive-transfers'
import { filterCloudEntries, filterCloudTracks, filterR2Entries, toggle, toggleAll } from './cloud-drive-selection'

const LIBRARY_ADDRESS = musicPathFor({ kind: 'favorites' })
const R2_DELETE_BATCH = 100

/** The preview is advisory: a failed lookup falls back to the generic confirmation copy. */
async function readR2Impact(keys: readonly string[], action: 'trash' | 'purge'): Promise<MusicDriveR2Impact | null> {
  try {
    return await r2TrashApi.impact(keys, action)
  } catch {
    // Confirmation still works without the summary; the delete route re-checks every reference.
    return null
  }
}

function trashConfirmBody(count: number, impact: MusicDriveR2Impact | null): string {
  if (impact && impact.tracksAffected > 0) {
    return musicText('music.cloud.trash_confirm_impact', {
      tracks: impact.tracksAffected,
      playlists: impact.playlistsAffected,
      favorites: impact.favoritesAffected,
    })
  }
  return musicText('music.cloud.trash_confirm_body', { count })
}

function purgeConfirmBody(count: number, impact: MusicDriveR2Impact | null): string {
  const base = impact && impact.tracksAffected > 0
    ? musicText('music.cloud.purge_confirm_impact', {
        count,
        tracks: impact.tracksAffected,
        playlists: impact.playlistsAffected,
        favorites: impact.favoritesAffected,
      })
    : musicText('music.cloud.purge_confirm_body', { count })
  if (impact && impact.sharedObjectsSkipped > 0) {
    return `${base} ${musicText('music.cloud.purge_confirm_shared', { shared: impact.sharedObjectsSkipped })}`
  }
  return base
}

interface CloudUploadTask {
  label: string
  target: string
  cancelled: boolean
  controller: AbortController | null
  uploadId: string | null
}

function skipReasonKey(reason: MusicDriveSkipReason): string {
  return `music.cloud.skip.${reason}`
}

function toastImported(count: number): void {
  useUi.getState().toast({
    title: musicText('music.cloud.imported', { count }),
    tone: 'success',
    action: {
      label: musicText('music.cloud.go_library'),
      run: () => navigateToAddress(LIBRARY_ADDRESS),
    },
  })
}

export function CloudDrivePage(): ReactElement {
  const search = useSearch()
  const requested = new URLSearchParams(search).get('source')
  const requestedSource: CloudSource | null = requested === 'r2' || requested === 'webdav' || requested === 'alist'
    ? requested
    : null
  const [source, setSource] = useState<CloudSource>(requestedSource ?? 'r2')
  const [path, setPath] = useState('')
  const [r2Page, setR2Page] = useState(1)
  const [trashOpen, setTrashOpen] = useState(() => new URLSearchParams(search).get('trash') === '1')
  const [trashPage, setTrashPage] = useState(1)
  const [pendingPath, setPendingPath] = useState<string | null>(null)
  const [uploadTask, setUploadTask] = useState<CloudUploadTask | null>(null)
  const [selectedPaths, setSelectedPaths] = useState<ReadonlySet<string>>(new Set())
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(new Set())
  const [editingTrack, setEditingTrack] = useState<MusicTrack | null>(null)
  const [dragging, setDragging] = useState(false)
  const [filter, setFilter] = useState('')
  const [alistFileMatches, setAlistFileMatches] = useState(0)
  const webdavInput = useRef<HTMLInputElement>(null)
  const r2Input = useRef<HTMLInputElement>(null)
  const activeUpload = useRef<CloudUploadTask | null>(null)

  const cancelUpload = useCallback((): void => {
    const task = activeUpload.current
    if (!task) return
    task.cancelled = true
    task.controller?.abort()
    activeUpload.current = null
    setUploadTask(null)
  }, [])

  const startUpload = useCallback((label: string, target: string): CloudUploadTask => {
    cancelUpload()
    const task: CloudUploadTask = { label, target, cancelled: false, controller: null, uploadId: null }
    activeUpload.current = task
    setUploadTask({ ...task })
    return task
  }, [cancelUpload])

  const updateUpload = useCallback((task: CloudUploadTask, label: string): void => {
    task.label = label
    if (activeUpload.current === task) setUploadTask({ ...task })
  }, [])

  const finishUpload = useCallback((task: CloudUploadTask): void => {
    if (activeUpload.current !== task) return
    activeUpload.current = null
    setUploadTask(null)
  }, [])

  const isCurrentUpload = (task: CloudUploadTask): boolean => activeUpload.current === task && !task.cancelled

  const goToPath = useCallback((next: string): void => {
    cancelUpload()
    setPath(next)
  }, [cancelUpload])

  // A folder/source change invalidates the old target even when it was triggered by browser history or
  // a settings shortcut rather than one of the controls below.
  useEffect(() => {
    cancelUpload()
  }, [source, path, cancelUpload])

  useEffect(() => () => cancelUpload(), [cancelUpload])

  // One source, one loader. A WebDAV server that is slow or offline must not hold the R2 tab on a
  // spinner, so each tab only asks for what it is about to show.
  const r2Query = useMusicQuery(async () => {
    const [drive, r2, uploads] = await Promise.all([
      musicApi.drive(),
      musicApi.driveR2(r2Page),
      musicApi.tracks('upload'),
    ])
    return { drive, entries: r2.entries, truncated: r2.truncated, page: r2.page, tracks: uploads.items }
  }, [r2Page], { enabled: source === 'r2' })
  const trashQuery = useMusicQuery(() => r2TrashApi.list(trashPage), [trashPage], { enabled: source === 'r2' && trashOpen })
  const webdavQuery = useMusicQuery(async () => {
    const [tracks, listing] = await Promise.all([musicApi.tracks('webdav'), musicApi.driveWebdav(path)])
    return { tracks: tracks.items, listing }
  }, [path], { enabled: source === 'webdav' })
  const alistQuery = useMusicQuery(async () => {
    const [tracks, mounts] = await Promise.all([musicApi.tracks('alist'), musicApi.alistMounts()])
    return { tracks: tracks.items, mounts: mounts.mounts }
  }, [], { enabled: source === 'alist' })
  const r2Data = r2Query.data
  const webdavData = webdavQuery.data
  const alistData = alistQuery.data

  useEffect(() => {
    setSelectedPaths(new Set())
    setSelectedKeys(new Set())
    setFilter('')
    setAlistFileMatches(0)
  }, [source, path])

  // A settings shortcut can land on the tab it configures; later manual tab changes are not undone
  // because this effect only follows a change of the address's `source` value.
  useEffect(() => {
    if (requestedSource) setSource(requestedSource)
  }, [requestedSource])

  // Rows imported before metadata reading existed (or while the remote file was unreachable) repair
  // themselves when their tab is opened. The helper marks attempts, so a reload cannot loop.
  useEffect(() => {
    const tracks = source === 'webdav'
      ? webdavData?.tracks
      : source === 'alist'
        ? alistData?.tracks
        : undefined
    if (!tracks || tracks.length === 0) return
    // The reload callbacks belong to the app-level query hook, so finishing after navigation is safe.
    void enrichImportedTracks(tracks).then((enriched) => {
      if (enriched === 0) return
      if (source === 'webdav') webdavQuery.reload()
      else alistQuery.reload()
      void useMusicLibrary.getState().load()
    })
  }, [source, webdavData, alistData, webdavQuery.reload, alistQuery.reload])

  const importFiles = async (paths: string[]): Promise<void> => {
    if (!paths.length) return
    setPendingPath(paths[0] ?? null)
    let imported = 0
    const importedTracks: MusicTrack[] = []
    let firstReason: MusicDriveSkipReason | undefined
    try {
      for (const batch of chunks(paths, MUSIC_DRIVE_IMPORT_MAX_PATHS)) {
        const result = await musicApi.driveWebdavImport(batch)
        imported += result.tracks.length
        importedTracks.push(...result.tracks)
        firstReason ??= result.skipped[0]?.reason as MusicDriveSkipReason | undefined
      }
      if (imported > 0) {
        toastImported(imported)
        webdavQuery.reload()
        void enrichImportedTracks(importedTracks, { limit: 100 }).then((enriched) => {
          if (enriched === 0) return
          webdavQuery.reload()
          void useMusicLibrary.getState().load()
          useUi.getState().toast({
            title: musicText('music.cloud.metadata_enriched', { count: enriched }),
            tone: 'success',
          })
        })
      } else {
        useUi.getState().toast({
          title: musicText('music.cloud.import_none'),
          description: firstReason ? musicText(skipReasonKey(firstReason)) : undefined,
          tone: 'warning',
        })
      }
    } catch (error) {
      toastFailure(musicText('music.cloud.import_failed'), error)
      if (imported > 0) webdavQuery.reload()
    } finally {
      setPendingPath(null)
    }
  }

  const uploadRuntime = (): CloudUploadRuntime => {
    let task: CloudUploadTask | null = null
    return {
      start: (label, target) => { task = startUpload(label, target) },
      isCurrent: () => task !== null && isCurrentUpload(task),
      update: (label) => { if (task) updateUpload(task, label) },
      setController: (controller) => { if (task) task.controller = controller },
      setUploadId: (uploadId) => { if (task) task.uploadId = uploadId },
      finish: () => { if (task) finishUpload(task) },
    }
  }

  const uploadWebdav = async (files: readonly File[]): Promise<void> => {
    const completed = await uploadWebdavFiles(files, path, uploadRuntime())
    if (completed > 0) webdavQuery.reload()
  }

  const uploadR2 = async (files: readonly File[]): Promise<void> => {
    const completed = await uploadR2Files(files, uploadRuntime())
    if (completed > 0) r2Query.reload()
  }

  const removeRemote = async (entry: MusicCloudEntry): Promise<void> => {
    const approved = await confirm({
      title: musicText('music.cloud.delete_confirm_title'),
      description: musicText('music.cloud.delete_confirm_body', { name: entry.name }),
      confirmLabel: musicText('music.cloud.delete_remote'),
      tone: 'danger',
    })
    if (!approved) return
    setPendingPath(entry.path)
    try {
      const result = await musicApi.driveWebdavDelete(entry.path)
      useUi.getState().toast({
        title: musicText(result.removed ? 'music.cloud.deleted' : 'music.cloud.delete_missing', {
          name: entry.name,
        }),
        tone: 'success',
      })
      webdavQuery.reload()
    } catch (error) {
      toastFailure(musicText('music.cloud.delete_failed'), error)
    } finally {
      setPendingPath(null)
    }
  }

  const deleteWebdavSelection = async (entries: readonly MusicCloudEntry[]): Promise<void> => {
    const paths = entries.filter((entry) => !entry.isDirectory).map((entry) => entry.path)
    if (paths.length === 0) return
    const approved = await confirm({
      title: musicText('music.cloud.delete_selected_title'),
      description: musicText('music.cloud.delete_selected_body', { count: paths.length }),
      confirmLabel: musicText('music.cloud.delete_selected'),
      tone: 'danger',
    })
    if (!approved) return
    setPendingPath(paths[0] ?? null)
    let removed = 0
    let skipped = 0
    try {
      for (const batch of chunks(paths, MUSIC_DRIVE_IMPORT_MAX_PATHS)) {
        const result = await musicApi.driveWebdavDeleteMany(batch)
        removed += result.removed.length
        skipped += result.skipped.length
      }
      useUi.getState().toast({
        title: musicText('music.cloud.deleted_selected', { count: removed }),
        description: skipped > 0 ? musicText('music.cloud.delete_skipped', { count: skipped }) : undefined,
        tone: skipped > 0 ? 'warning' : 'success',
      })
      setSelectedPaths(new Set())
      webdavQuery.reload()
    } catch (error) {
      toastFailure(musicText('music.cloud.delete_selected_failed'), error)
      if (removed > 0) webdavQuery.reload()
    } finally {
      setPendingPath(null)
    }
  }

  const deleteR2Selection = async (): Promise<void> => {
    const keys = [...selectedKeys]
    if (keys.length === 0) return
    const impact = await readR2Impact(keys, 'trash')
    const approved = await confirm({
      title: musicText('music.cloud.trash_confirm_title'),
      description: trashConfirmBody(keys.length, impact),
      confirmLabel: musicText('music.cloud.trash'),
      tone: 'danger',
    })
    if (!approved) return
    let removed = 0
    let skipped = 0
    const removedKeys = new Set<string>()
    try {
      for (const batch of chunks(keys, R2_DELETE_BATCH)) {
        const result = await r2TrashApi.trash(batch)
        removed += result.removed.length
        skipped += result.skipped.length
        for (const key of result.removed) removedKeys.add(key)
      }
      // Only a primary audio entry hides its library track; trashing a cover keeps the song queued.
      const affectedTrackIds = (r2Data?.entries ?? [])
        .filter((entry) => removedKeys.has(entry.key) && entry.trackId && entry.format !== 'cover')
        .map((entry) => entry.trackId as string)
      if (affectedTrackIds.length > 0) {
        await useMusicPlayer.getState().removeTracksByIds(affectedTrackIds)
      }
      useUi.getState().toast({
        title: musicText('music.cloud.trashed_selected', { count: removed }),
        description: skipped > 0 ? musicText('music.cloud.delete_skipped', { count: skipped }) : undefined,
        tone: skipped > 0 ? 'warning' : 'success',
      })
      setSelectedKeys(new Set())
      r2Query.reload()
      trashQuery.reload()
      if (removed > 0) void useMusicLibrary.getState().load()
    } catch (error) {
      toastFailure(musicText('music.cloud.trash_failed'), error)
      if (removed > 0) r2Query.reload()
    }
  }

  const restoreR2Entry = async (entry: MusicDriveR2Entry): Promise<void> => {
    try {
      const result = await r2TrashApi.restore([entry.key])
      useUi.getState().toast({ title: musicText('music.cloud.restored_selected', { count: result.removed.length }), tone: 'success' })
      trashQuery.reload()
      r2Query.reload()
      void useMusicLibrary.getState().load()
    } catch (error) {
      toastFailure(musicText('music.cloud.trash_failed'), error)
    }
  }

  const purgeR2Entry = async (entry: MusicDriveR2Entry): Promise<void> => {
    const impact = await readR2Impact([entry.key], 'purge')
    const approved = await confirm({
      title: musicText('music.cloud.purge_confirm_title'),
      description: purgeConfirmBody(1, impact),
      confirmLabel: musicText('music.cloud.purge'),
      tone: 'danger',
    })
    if (!approved) return
    try {
      const result = await r2TrashApi.purge([entry.key])
      useUi.getState().toast({
        title: musicText('music.cloud.purged_selected', { count: result.removed.length }),
        description: result.skipped.length > 0
          ? musicText('music.cloud.delete_skipped', { count: result.skipped.length })
          : undefined,
        tone: result.skipped.length > 0 ? 'warning' : 'success',
      })
      trashQuery.reload()
      r2Query.reload()
      void useMusicLibrary.getState().load()
    } catch (error) {
      toastFailure(musicText('music.cloud.trash_failed'), error)
    }
  }

  const editR2Entry = async (entry: MusicDriveR2Entry): Promise<void> => {
    if (!entry.trackId) return
    try {
      const answer = await musicApi.track(entry.trackId)
      setEditingTrack(answer.track)
    } catch (error) {
      toastFailure(musicText('music.cloud.track_load_failed'), error)
    }
  }

  const dropProps = (upload: (files: readonly File[]) => Promise<void>, enabled = true) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!enabled || !event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      setDragging(true)
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
      setDragging(false)
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!enabled) return
      event.preventDefault()
      setDragging(false)
      const files = [...event.dataTransfer.files]
      if (files.length > 0) void upload(files)
    },
  })

  const normalizedFilter = filter.trim().toLowerCase()
  const r2Tracks = filterCloudTracks(r2Data?.tracks ?? [], normalizedFilter)
  const r2Entries = filterR2Entries(r2Data?.entries ?? [], normalizedFilter)
  const webdavTracks = filterCloudTracks(webdavData?.tracks ?? [], normalizedFilter)
  const webdavEntries = filterCloudEntries(webdavData?.listing.entries ?? [], normalizedFilter)
  const alistTracks = filterCloudTracks(alistData?.tracks ?? [], normalizedFilter)
  const webdavSelectable = webdavEntries.filter((entry) => !entry.isDirectory)
  const webdavSelectedEntries = webdavSelectable.filter((entry) => selectedPaths.has(entry.path))
  const webdavImportable = webdavSelectedEntries.filter((entry) => entry.isMedia).length
  const r2Selected = r2Entries.filter((entry) => selectedKeys.has(entry.key))
  const searchCount = source === 'r2'
    ? r2Tracks.length + r2Entries.length
    : source === 'webdav'
      ? webdavTracks.length + webdavEntries.length
      : alistTracks.length + alistFileMatches

  return (
    <MusicPageBody className="h-full min-h-0 overflow-hidden">
      <CloudDriveHeader
        source={source}
        onChange={(next) => {
          cancelUpload()
          setSource(next)
          setPath('')
        }}
      />
      <CloudDriveSearch filter={filter} searchCount={searchCount} onChange={setFilter} />

      {uploadTask && (
        <UploadProgress label={uploadTask.label} target={uploadTask.target} onCancel={cancelUpload} />
      )}

      <div className="min-h-0 flex-1">
        <CloudDriveQueryState active={source === 'r2'} status={r2Query.status} error={r2Query.error} hasData={r2Data !== null} onRetry={r2Query.reload} />

      {source === 'r2' && r2Data && (
        <R2DrivePane
          data={r2Data}
          tracks={r2Tracks}
          entries={r2Entries}
          selectedKeys={selectedKeys}
          selectedCount={selectedKeys.size}
          selectedVisibleCount={r2Selected.length}
          filtered={Boolean(normalizedFilter)}
          uploadTask={uploadTask}
          dragging={dragging}
          dropProps={dropProps(uploadR2)}
          inputRef={r2Input}
          onUpload={(files) => { void uploadR2(files) }}
          onSelectAll={() => setSelectedKeys(toggleAll(r2Entries.map((entry) => entry.key), selectedKeys))}
          onToggle={(key) => setSelectedKeys(toggle(selectedKeys, key))}
          onEdit={(entry) => { void editR2Entry(entry) }}
          onDelete={() => { void deleteR2Selection() }}
          onClear={() => setSelectedKeys(new Set())}
          onEditTrack={setEditingTrack}
          onRemoveTrack={() => { r2Query.reload(); void useMusicLibrary.getState().load() }}
          onPage={setR2Page}
          loading={r2Query.status === 'loading'}
          trashOpen={trashOpen}
          trashEntries={trashQuery.data?.entries ?? []}
          trashLoading={trashQuery.status === 'loading'}
          onOpenTrash={() => { setTrashPage(1); setTrashOpen(true) }}
          onCloseTrash={() => setTrashOpen(false)}
          onRestore={(entry) => { void restoreR2Entry(entry) }}
          onPurge={(entry) => { void purgeR2Entry(entry) }}
        />
      )}

        <CloudDriveQueryState active={source === 'webdav'} status={webdavQuery.status} error={webdavQuery.error} hasData={webdavData !== null} onRetry={webdavQuery.reload} />

      {webdavData && source === 'webdav' && (
        <WebdavDrivePane
          listing={webdavData.listing}
          path={path}
          tracks={webdavTracks}
          entries={webdavEntries}
          selectableEntries={webdavSelectable}
          selectedEntries={webdavSelectedEntries}
          selectedCount={selectedPaths.size}
          importableCount={webdavImportable}
          filtered={Boolean(normalizedFilter)}
          pendingPath={pendingPath}
          uploadTask={uploadTask}
          dragging={dragging}
          dropProps={dropProps(uploadWebdav, webdavData.listing.configured)}
          inputRef={webdavInput}
          onUpload={(files) => { void uploadWebdav(files) }}
          onNavigate={goToPath}
          onToggle={(next) => setSelectedPaths(toggle(selectedPaths, next))}
          onSelectAll={() => setSelectedPaths(toggleAll(webdavSelectable.map((entry) => entry.path), selectedPaths))}
          onImport={() => {
            const paths = webdavSelectedEntries.filter((entry) => entry.isMedia).map((entry) => entry.path)
            void importFiles(paths).then(() => setSelectedPaths(new Set()))
          }}
          onDelete={() => { void deleteWebdavSelection(webdavSelectedEntries) }}
          onClear={() => setSelectedPaths(new Set())}
          onImportEntry={(entry) => { void importFiles([entry.path]) }}
          onRemoveEntry={(entry) => { void removeRemote(entry) }}
          onEditTrack={setEditingTrack}
          onRemoveTrack={() => { webdavQuery.reload(); void useMusicLibrary.getState().load() }}
          onMovedTrack={(track) => {
            useMusicPlayer.getState().updateTrackSnapshot(track)
            webdavQuery.reload()
            void useMusicLibrary.getState().load()
          }}
        />
      )}

        <CloudDriveQueryState active={source === 'alist'} status={alistQuery.status} error={alistQuery.error} hasData={alistData !== null} onRetry={alistQuery.reload} />

      {alistData && source === 'alist' && (
        <AlistDrivePane
          mounts={alistData.mounts}
          tracks={alistTracks}
          filter={normalizedFilter}
          onChanged={alistQuery.reload}
          onMovedTrack={(track) => {
            useMusicPlayer.getState().updateTrackSnapshot(track)
            alistQuery.reload()
            void useMusicLibrary.getState().load()
          }}
          onMatchesChange={setAlistFileMatches}
          onEditTrack={setEditingTrack}
          onRemoveTrack={() => { alistQuery.reload(); void useMusicLibrary.getState().load() }}
        />
      )}
      </div>

      <EditTrackDialog
        track={editingTrack}
        open={editingTrack !== null}
        onClose={() => setEditingTrack(null)}
        onSaved={() => {
          setEditingTrack(null)
          r2Query.reload()
          webdavQuery.reload()
          alistQuery.reload()
          void useMusicLibrary.getState().load()
        }}
      />
    </MusicPageBody>
  )
}
