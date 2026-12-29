/**
 * My cloud drive: R2 objects, the WebDAV folder the backup settings hold, and Alist mounts.
 *
 * All three sources follow the same gestures — drag files in, tick rows, import or delete them in a
 * batch — while keeping their different contracts: an R2 delete removes bytes and the track row that
 * names them, a WebDAV delete leaves the imported reference behind, and an Alist delete never touches
 * the library. Importing still never moves audio.
 */
import { useCallback, useEffect, useRef, useState, type DragEvent, type ReactElement } from 'react'
import { MUSIC_DRIVE_IMPORT_MAX_PATHS, type MusicDriveR2Entry, type MusicDriveSkipReason } from '@shared/music/api'
import type { MusicTrack } from '@shared/music/model'
import { Button } from '../../../components/primitives'
import { Input } from '../../../components/form'
import { ApiError } from '../../../lib/api'
import { confirm, Modal } from '../../../components/overlay'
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
import { downloadR2EntryBatch, playR2EntryBatch, playR2EntryOrThrow, purgeConfirmBody, readR2Impact, trashConfirmBody } from '../cloud-drive-r2-actions'
import { toastFailure } from './parts/P2QueryState'
import { MusicPageBody } from './parts/PageState'
import { CloudDriveHeader, CloudDriveSearch, type CloudSource } from './parts/CloudDriveToolbar'
import { CloudDriveQueryState } from './parts/CloudDriveQueryState'
import { R2DrivePane, type R2SortField, type R2SortOrder } from './parts/CloudDriveR2Pane'
import { BatchReportDialog, PlaylistPickerDialog, UploadPreflightDialog, type BatchReport, type BatchReportItem } from '../components/CloudBatchDialogs'
import type { UploadConflictStrategy } from '../upload-preflight'
import { WebdavDrivePane } from './parts/CloudDriveWebdavPane'
import { AlistDrivePane } from './parts/CloudDriveAlistPane'
import { chunks } from './cloud-drive-transfers'
import { useMusicCloudUploads } from '../store/cloud-uploads'
import { filterCloudEntries, filterCloudTracks, filterR2Entries, toggle, toggleAll } from './cloud-drive-selection'

const LIBRARY_ADDRESS = musicPathFor({ kind: 'favorites' })
const R2_DELETE_BATCH = 100

function skipReasonKey(reason: MusicDriveSkipReason): string {
  return `music.cloud.skip.${reason}`
}

function batchSkipLabel(reason: string): string {
  if (reason === 'missing' || reason === 'referenced' || reason === 'failed') return musicText(`music.cloud.skip.${reason}`)
  if (reason === 'conflict') return musicText('music.cloud.move_skip.conflict')
  return musicText('music.cloud.move_skip.failed')
}

function moveSkipLabel(reason: string): string {
  if (reason === 'missing' || reason === 'conflict' || reason === 'failed') return musicText(`music.cloud.move_skip.${reason}`)
  return musicText('music.cloud.move_skip.failed')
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
  const [r2Dir, setR2Dir] = useState('')
  const [r2Sort, setR2Sort] = useState<R2SortField>('created')
  const [r2SortOrder, setR2SortOrder] = useState<R2SortOrder>('desc')
  const [debouncedFilter, setDebouncedFilter] = useState('')
  const [trashOpen, setTrashOpen] = useState(() => new URLSearchParams(search).get('trash') === '1')
  const [trashPage, setTrashPage] = useState(1)
  const [trashSelected, setTrashSelected] = useState<ReadonlySet<string>>(new Set())
  const [batchReport, setBatchReport] = useState<BatchReport | null>(null)
  const [playlistKeys, setPlaylistKeys] = useState<string[] | null>(null)
  const [webdavBatchMoveOpen, setWebdavBatchMoveOpen] = useState(false)
  const [webdavBatchEntries, setWebdavBatchEntries] = useState<MusicCloudEntry[]>([])
  const [webdavBatchTarget, setWebdavBatchTarget] = useState('')
  const [webdavBatchBusy, setWebdavBatchBusy] = useState(false)
  const [preflight, setPreflight] = useState<{ files: File[]; kind: 'r2' | 'webdav'; initialDir: string } | null>(null)
  const [pendingPath, setPendingPath] = useState<string | null>(null)
  const cloudRevision = useMusicCloudUploads((state) => state.revision)
  const cloudUploading = useMusicCloudUploads((state) => state.tasks.some((task) => task.status === 'queued' || task.status === 'uploading'))
  const uploadTask = cloudUploading ? true : null
  const [selectedPaths, setSelectedPaths] = useState<ReadonlySet<string>>(new Set())
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(new Set())
  const [editingTrack, setEditingTrack] = useState<MusicTrack | null>(null)
  const [dragging, setDragging] = useState(false)
  const [filter, setFilter] = useState('')
  const [alistFileMatches, setAlistFileMatches] = useState(0)
  const webdavInput = useRef<HTMLInputElement>(null)
  const r2Input = useRef<HTMLInputElement>(null)
  const r2FolderInput = useRef<HTMLInputElement>(null)
  const webdavFolderInput = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedFilter(filter.trim())
      setR2Page(1)
      setTrashPage(1)
    }, 300)
    return () => window.clearTimeout(timer)
  }, [filter])

  const goToPath = useCallback((next: string): void => {
    setPath(next)
  }, [])

  // One source, one loader. A WebDAV server that is slow or offline must not hold the R2 tab on a
  // spinner, so each tab only asks for what it is about to show.
  const r2Query = useMusicQuery(async () => {
    const [drive, r2, uploads] = await Promise.all([
      musicApi.drive(),
      musicApi.driveR2(r2Page, r2Dir, { q: debouncedFilter, sort: r2Sort, order: r2SortOrder }),
      musicApi.tracks('upload'),
    ])
    return {
      drive,
      entries: r2.entries,
      dir: r2.dir ?? '',
      folders: r2.folders ?? [],
      truncated: r2.truncated,
      page: r2.page,
      tracks: uploads.items,
    }
  }, [r2Page, r2Dir, debouncedFilter, r2Sort, r2SortOrder], { enabled: source === 'r2' })
  const trashQuery = useMusicQuery(() => r2TrashApi.list(trashPage, debouncedFilter), [trashPage, debouncedFilter], { enabled: source === 'r2' && trashOpen })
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
    setTrashSelected(new Set())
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
    const skippedItems: Array<{ path: string; reasonLabel: string }> = []
    try {
      for (const batch of chunks(paths, MUSIC_DRIVE_IMPORT_MAX_PATHS)) {
        const result = await musicApi.driveWebdavImport(batch)
        imported += result.tracks.length
        importedTracks.push(...result.tracks)
        for (const skip of result.skipped) {
          skippedItems.push({ path: skip.path, reasonLabel: musicText(skipReasonKey(skip.reason as MusicDriveSkipReason)) })
        }
      }
      if (skippedItems.length > 0) {
        setBatchReport({ title: musicText('music.cloud.import'), succeeded: imported, items: skippedItems })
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
      } else if (skippedItems.length === 0) {
        useUi.getState().toast({ title: musicText('music.cloud.import_none'), tone: 'warning' })
      }
    } catch (error) {
      toastFailure(musicText('music.cloud.import_failed'), error)
      if (imported > 0) webdavQuery.reload()
    } finally {
      setPendingPath(null)
    }
  }

  const uploadWebdav = (files: readonly File[]): void => {
    if (files.length === 0) return
    setPreflight({ files: [...files], kind: 'webdav', initialDir: path })
  }

  const uploadR2 = (files: readonly File[]): void => {
    if (files.length === 0) return
    setPreflight({ files: [...files], kind: 'r2', initialDir: r2Dir })
  }

  useEffect(() => {
    if (cloudRevision === 0) return
    if (source === 'r2') r2Query.reload()
    else if (source === 'webdav') webdavQuery.reload()
    else alistQuery.reload()
    void useMusicLibrary.getState().load()
  }, [cloudRevision, source, r2Query.reload, webdavQuery.reload, alistQuery.reload])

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
    const skippedItems: Array<{ path: string; reasonLabel: string }> = []
    try {
      for (const batch of chunks(paths, MUSIC_DRIVE_IMPORT_MAX_PATHS)) {
        const result = await musicApi.driveWebdavDeleteMany(batch)
        removed += result.removed.length
        for (const skip of result.skipped) skippedItems.push({ path: skip.path, reasonLabel: batchSkipLabel(skip.reason) })
      }
      useUi.getState().toast({
        title: musicText('music.cloud.deleted_selected', { count: removed }),
        description: skippedItems.length > 0 ? musicText('music.cloud.delete_skipped', { count: skippedItems.length }) : undefined,
        tone: skippedItems.length > 0 ? 'warning' : 'success',
      })
      if (skippedItems.length > 0) {
        setBatchReport({ title: musicText('music.cloud.delete_selected'), succeeded: removed, items: skippedItems })
      }
      setSelectedPaths(new Set())
      webdavQuery.reload()
    } catch (error) {
      toastFailure(musicText('music.cloud.delete_selected_failed'), error)
      if (removed > 0) webdavQuery.reload()
    } finally {
      setPendingPath(null)
    }
  }

  const deleteR2Selection = async (requestedKeys?: readonly string[]): Promise<void> => {
    const keys = requestedKeys ? [...requestedKeys] : [...selectedKeys]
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
    const skippedItems: Array<{ path: string; reasonLabel: string }> = []
    const removedKeys = new Set<string>()
    try {
      for (const batch of chunks(keys, R2_DELETE_BATCH)) {
        const result = await r2TrashApi.trash(batch)
        removed += result.removed.length
        for (const skip of result.skipped) skippedItems.push({ path: skip.path, reasonLabel: batchSkipLabel(skip.reason) })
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
        description: skippedItems.length > 0 ? musicText('music.cloud.delete_skipped', { count: skippedItems.length }) : undefined,
        tone: skippedItems.length > 0 ? 'warning' : 'success',
      })
      if (skippedItems.length > 0) {
        setBatchReport({ title: musicText('music.cloud.trash'), succeeded: removed, items: skippedItems })
      }
      setSelectedKeys(new Set())
      r2Query.reload()
      trashQuery.reload()
      if (removed > 0) void useMusicLibrary.getState().load()
    } catch (error) {
      toastFailure(musicText('music.cloud.trash_failed'), error)
      if (removed > 0) r2Query.reload()
    }
  }

  const restoreR2Keys = async (keys: readonly string[]): Promise<void> => {
    if (keys.length === 0) return
    let restored = 0
    const skippedItems: Array<{ path: string; reasonLabel: string }> = []
    try {
      for (const batch of chunks([...keys], R2_DELETE_BATCH)) {
        const result = await r2TrashApi.restore(batch)
        restored += result.removed.length
        for (const skip of result.skipped) skippedItems.push({ path: skip.path, reasonLabel: batchSkipLabel(skip.reason) })
      }
      useUi.getState().toast({
        title: musicText('music.cloud.restored_selected', { count: restored }),
        description: skippedItems.length > 0 ? musicText('music.cloud.delete_skipped', { count: skippedItems.length }) : undefined,
        tone: skippedItems.length > 0 ? 'warning' : 'success',
      })
      if (skippedItems.length > 0) setBatchReport({ title: musicText('music.cloud.restore'), succeeded: restored, items: skippedItems })
      setTrashSelected(new Set())
      trashQuery.reload()
      r2Query.reload()
      void useMusicLibrary.getState().load()
    } catch (error) {
      toastFailure(musicText('music.cloud.trash_failed'), error)
    }
  }

  const purgeR2Keys = async (keys: readonly string[]): Promise<void> => {
    if (keys.length === 0) return
    const impact = await readR2Impact(keys, 'purge')
    const approved = await confirm({
      title: musicText('music.cloud.purge_confirm_title'),
      description: purgeConfirmBody(keys.length, impact),
      confirmLabel: musicText('music.cloud.purge'),
      tone: 'danger',
    })
    if (!approved) return
    try {
      let purged = 0
      const skippedItems: Array<{ path: string; reasonLabel: string }> = []
      for (const batch of chunks([...keys], R2_DELETE_BATCH)) {
        const result = await r2TrashApi.purge(batch)
        purged += result.removed.length
        for (const skip of result.skipped) skippedItems.push({ path: skip.path, reasonLabel: batchSkipLabel(skip.reason) })
      }
      useUi.getState().toast({
        title: musicText('music.cloud.purged_selected', { count: purged }),
        description: skippedItems.length > 0
          ? musicText('music.cloud.delete_skipped', { count: skippedItems.length })
          : undefined,
        tone: skippedItems.length > 0 ? 'warning' : 'success',
      })
      if (skippedItems.length > 0) setBatchReport({ title: musicText('music.cloud.purge'), succeeded: purged, items: skippedItems })
      setTrashSelected(new Set())
      trashQuery.reload()
      r2Query.reload()
      void useMusicLibrary.getState().load()
    } catch (error) {
      toastFailure(musicText('music.cloud.trash_failed'), error)
    }
  }

  const restoreR2Entry = async (entry: MusicDriveR2Entry): Promise<void> => restoreR2Keys([entry.key])
  const purgeR2Entry = async (entry: MusicDriveR2Entry): Promise<void> => purgeR2Keys([entry.key])

  const deleteR2Folder = async (path: string): Promise<void> => {
    const approved = await confirm({
      title: musicText('music.cloud.delete_folder_title'),
      description: musicText('music.cloud.delete_folder_body', { path }),
      confirmLabel: musicText('music.cloud.delete_folder'),
      tone: 'danger',
    })
    if (!approved) return
    try {
      await musicApi.driveR2DeleteFolder(path)
      useUi.getState().toast({ title: musicText('music.cloud.folder_created'), tone: 'success' })
      r2Query.reload()
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        useUi.getState().toast({ title: musicText('music.cloud.folder_not_empty'), tone: 'warning' })
      } else {
        toastFailure(musicText('music.cloud.folder_failed'), error)
      }
    }
  }

  const playR2Entry = async (entry: MusicDriveR2Entry): Promise<void> => {
    try {
      await playR2EntryOrThrow(entry)
    } catch (error) {
      toastFailure(musicText('music.cloud.track_load_failed'), error)
    }
  }

  const playR2Selection = async (): Promise<void> => {
    const count = await playR2EntryBatch(r2Selected)
    useUi.getState().toast({ title: musicText('music.cloud.selected', { count }), tone: count > 0 ? 'success' : 'warning' })
  }
  const addR2KeysToPlaylist = async (playlistId: string, keys: readonly string[]): Promise<void> => {
    const tracks: MusicTrack[] = []
    const failures: BatchReportItem[] = []
    const seenIds = new Set<string>()
    for (const entry of (r2Data?.entries ?? []).filter((item) => keys.includes(item.key))) {
      if (!entry.trackId || entry.format === 'cover' || seenIds.has(entry.trackId)) continue
      seenIds.add(entry.trackId)
      try {
        const { track } = await musicApi.track(entry.trackId)
        tracks.push(track)
      } catch {
        // A vanished track is reported per row so the reader can retry instead of guessing.
        failures.push({ path: entry.displayName || entry.key, reasonLabel: musicText('music.cloud.track_load_failed') })
      }
    }
    let added = 0
    for (const batch of chunks(tracks, 50)) {
      try {
        await musicApi.addPlaylistItems(playlistId, batch)
        added += batch.length
      } catch (error) {
        for (const track of batch) {
          failures.push({ path: track.title, reasonLabel: error instanceof Error ? error.message : musicText('music.song.action_failed') })
        }
      }
    }
    if (failures.length > 0) {
      setBatchReport({ title: musicText('music.cloud.add_to_playlist'), succeeded: added, failed: failures.length, items: failures })
      return
    }
    useUi.getState().toast({ title: musicText('music.cloud.add_to_playlist_done', { count: added }), tone: added > 0 ? 'success' : 'warning' })
  }

  const moveWebdavSelection = async (entries: readonly MusicCloudEntry[], targetDir: string): Promise<void> => {
    const paths = entries.map((entry) => entry.path)
    if (paths.length === 0) return
    setWebdavBatchBusy(true)
    const moved: string[] = []
    const skipped: Array<{ path: string; reasonLabel: string }> = []
    try {
      for (const batch of chunks(paths, MUSIC_DRIVE_IMPORT_MAX_PATHS)) {
        const result = await musicApi.driveWebdavMoveBatch(batch, targetDir)
        moved.push(...result.moved)
        for (const item of result.skipped) skipped.push({ path: item.path, reasonLabel: moveSkipLabel(item.reason) })
      }
      setSelectedPaths(new Set())
      setWebdavBatchMoveOpen(false)
      setWebdavBatchEntries([])
      webdavQuery.reload()
      if (skipped.length > 0) setBatchReport({ title: musicText('music.cloud.move_to_folder'), succeeded: moved.length, items: skipped })
      else useUi.getState().toast({ title: musicText('music.cloud.move_batch_done', { count: moved.length }), tone: 'success' })
    } catch (error) {
      toastFailure(musicText('music.cloud.move_failed'), error)
      if (moved.length > 0) webdavQuery.reload()
    } finally {
      setWebdavBatchBusy(false)
    }
  }

  const navigateR2Dir = (dir: string): void => {
    setR2Dir(dir)
    setR2Page(1)
    setSelectedKeys(new Set())
  }

  const renameR2Entry = async (entry: MusicDriveR2Entry, displayName: string): Promise<void> => {
    try {
      await musicApi.driveR2Rename(entry.key, displayName)
      useUi.getState().toast({ title: musicText('music.cloud.renamed'), tone: 'success' })
      r2Query.reload()
    } catch (error) {
      toastFailure(musicText('music.cloud.rename_failed'), error)
    }
  }

  const moveR2Entries = async (keys: readonly string[], targetDir: string): Promise<void> => {
    if (keys.length === 0) return
    try {
      const result = await musicApi.driveR2Move([...keys], targetDir)
      useUi.getState().toast({
        title: musicText('music.cloud.moved', { count: result.moved.length }),
        description: result.skipped.length > 0 ? musicText('music.cloud.move_skipped', { count: result.skipped.length }) : undefined,
        tone: result.skipped.length > 0 ? 'warning' : 'success',
      })
      setSelectedKeys(new Set())
      r2Query.reload()
    } catch (error) {
      toastFailure(musicText('music.cloud.move_failed'), error)
    }
  }

  const createR2Folder = async (path: string): Promise<void> => {
    try {
      await musicApi.driveR2CreateFolder(path)
      useUi.getState().toast({ title: musicText('music.cloud.folder_created'), tone: 'success' })
      r2Query.reload()
    } catch (error) {
      toastFailure(musicText('music.cloud.folder_failed'), error)
    }
  }

  const editR2Entry = async (entry: MusicDriveR2Entry): Promise<void> => {
    if (!entry.trackId || entry.format === 'cover') return
    try {
      const answer = await musicApi.track(entry.trackId)
      setEditingTrack(answer.track)
    } catch (error) {
      toastFailure(musicText('music.cloud.track_load_failed'), error)
    }
  }

  const dropProps = (upload: (files: readonly File[]) => void, enabled = true) => ({
    onDragOver: (event: DragEvent<HTMLElement>) => {
      if (!enabled || !event.dataTransfer.types.includes('Files')) return
      event.preventDefault()
      setDragging(true)
    },
    onDragLeave: (event: DragEvent<HTMLElement>) => {
      if (!enabled || event.currentTarget.contains(event.relatedTarget as Node | null)) return
      setDragging(false)
    },
    onDrop: (event: DragEvent<HTMLElement>) => {
      if (!enabled) return
      event.preventDefault()
      setDragging(false)
      const files = [...event.dataTransfer.files]
      if (files.length > 0) upload(files)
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
  const r2CapacityRemaining = r2Data?.drive.r2.breakdown
    ? Math.max(0, r2Data.drive.r2.breakdown.quotaBytes - (r2Data.drive.r2.breakdown.activeAudioBytes + r2Data.drive.r2.breakdown.coverBytes + r2Data.drive.r2.breakdown.trashBytes))
    : null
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
          setSource(next)
          setPath('')
        }}
      />
      <CloudDriveSearch filter={filter} searchCount={searchCount} onChange={setFilter} />

      <div role="tabpanel" id="music-cloud-panel" aria-labelledby={`music-cloud-tabs-tab-${source}`} className="min-h-0 flex-1">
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
          folderInputRef={r2FolderInput}
          onUpload={uploadR2}
          onUploadFolder={uploadR2}
          sort={r2Sort}
          sortOrder={r2SortOrder}
          onSortChange={(nextSort, nextOrder) => { setR2Sort(nextSort); setR2SortOrder(nextOrder); setR2Page(1) }}
          onSelectAll={() => setSelectedKeys(toggleAll(r2Entries.map((entry) => entry.key), selectedKeys))}
          onToggle={(key) => setSelectedKeys(toggle(selectedKeys, key))}
          onEdit={(entry) => { void editR2Entry(entry) }}
          onDelete={() => { void deleteR2Selection() }}
          onTrashEntry={(entry) => { void deleteR2Selection([entry.key]) }}
          onPlayEntry={(entry) => { void playR2Entry(entry) }}
          onDownloadEntry={(entry) => { downloadR2EntryBatch([entry]) }}
          onPlaySelected={() => { void playR2Selection() }}
          onDownloadSelected={() => { downloadR2EntryBatch(r2Selected) }}
          onAddToPlaylist={(keys) => setPlaylistKeys([...keys])}
          dir={r2Dir}
          folders={r2Data.folders}
          onNavigate={navigateR2Dir}
          onCreateFolder={(name) => { void createR2Folder(r2Dir ? `${r2Dir}/${name}` : name) }}
          onDeleteFolder={(path) => { void deleteR2Folder(path) }}
          onRename={(entry, name) => { void renameR2Entry(entry, name) }}
          onMoveSelected={(targetDir) => { void moveR2Entries([...selectedKeys], targetDir) }}
          onClear={() => setSelectedKeys(new Set())}
          onEditTrack={setEditingTrack}
          onRemoveTrack={() => { r2Query.reload(); void useMusicLibrary.getState().load() }}
          onPage={setR2Page}
          loading={r2Query.status === 'loading'}
          trashOpen={trashOpen}
          trashEntries={trashQuery.data?.entries ?? []}
          trashLoading={trashQuery.status === 'loading'}
          trashPage={trashQuery.data?.page ?? trashPage}
          trashTruncated={trashQuery.data?.truncated ?? false}
          trashSelected={trashSelected}
          onTrashPage={(next) => { setTrashPage(next); setTrashSelected(new Set()) }}
          onToggleTrash={(key) => setTrashSelected((current) => toggle(current, key))}
          onToggleAllTrash={(checked) => {
            const pageKeys = (trashQuery.data?.entries ?? []).map((item) => item.key)
            setTrashSelected((current) => {
              const next = new Set(current)
              for (const key of pageKeys) { if (checked) next.add(key); else next.delete(key) }
              return next
            })
          }}
          onOpenTrash={() => { setTrashPage(1); setTrashSelected(new Set()); setTrashOpen(true) }}
          onCloseTrash={() => { setTrashSelected(new Set()); setTrashOpen(false) }}
          onRestore={(entry) => { void restoreR2Entry(entry) }}
          onPurge={(entry) => { void purgeR2Entry(entry) }}
          onBatchRestore={(entries) => { void restoreR2Keys(entries.map((entry) => entry.key)) }}
          onBatchPurge={(entries) => { void purgeR2Keys(entries.map((entry) => entry.key)) }}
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
          folderInputRef={webdavFolderInput}
          onUpload={uploadWebdav}
          onUploadFolder={uploadWebdav}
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
          onBatchMove={(entries) => { setWebdavBatchEntries([...entries]); setWebdavBatchTarget(path); setWebdavBatchMoveOpen(true) }}
          onRemoteChanged={() => webdavQuery.reload()}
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

      <UploadPreflightDialog
        open={preflight !== null}
        files={preflight?.files ?? []}
        existingNames={preflight?.kind === 'r2'
          ? (r2Data?.entries ?? []).filter((entry) => (entry.folderPath ?? '') === (preflight?.initialDir ?? '')).flatMap((entry) => [entry.displayName || entry.title, entry.key.split('/').pop() ?? entry.key])
          : (webdavData?.listing.entries ?? []).filter((entry) => !entry.isDirectory).map((entry) => entry.name)}
        capacityRemainingBytes={preflight?.kind === 'r2' ? r2CapacityRemaining : null}
        initialTargetDir={preflight?.initialDir ?? ''}
        allowTargetDir
        onCancel={() => setPreflight(null)}
        onConfirm={(files, targetDir, strategy: UploadConflictStrategy) => {
          const pending = preflight
          setPreflight(null)
          if (!pending) return
          if (pending.kind === 'r2') {
            useMusicCloudUploads.getState().addFiles(files, { kind: 'r2', dir: targetDir || undefined }, { preserveRelativePath: true, conflictStrategy: strategy })
          } else {
            useMusicCloudUploads.getState().addFiles(files, { kind: 'webdav', dir: targetDir }, { preserveRelativePath: true, conflictStrategy: strategy })
          }
        }}
      />
      <PlaylistPickerDialog
        open={playlistKeys !== null}
        onClose={() => setPlaylistKeys(null)}
        onConfirm={(playlistId) => addR2KeysToPlaylist(playlistId, playlistKeys ?? [])}
      />
      <BatchReportDialog report={batchReport} onClose={() => setBatchReport(null)} />
      <Modal
        open={webdavBatchMoveOpen}
        onClose={() => { if (!webdavBatchBusy) setWebdavBatchMoveOpen(false) }}
        title={musicText('music.cloud.move_to_folder')}
        footer={(
          <>
            <Button variant="ghost" size="sm" disabled={webdavBatchBusy} onClick={() => setWebdavBatchMoveOpen(false)}>{musicText('common.cancel')}</Button>
            <Button variant="primary" size="sm" loading={webdavBatchBusy} onClick={() => { void moveWebdavSelection(webdavBatchEntries, webdavBatchTarget) }}>{musicText('music.cloud.move_submit')}</Button>
          </>
        )}
      >
        <label className="flex flex-col gap-2 text-sm">
          {musicText('music.cloud.folder_path')}
          <Input value={webdavBatchTarget} maxLength={1024} onChange={(event) => setWebdavBatchTarget(event.target.value)} />
        </label>
      </Modal>
    </MusicPageBody>
  )
}
