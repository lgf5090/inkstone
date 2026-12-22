
import { useShallow } from 'zustand/react/shallow'
import { useCallback, useEffect, useMemo, useRef, useState, useId, type ChangeEvent, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { FolderPlus, FolderUp, FilePlus, GalleryHorizontal, LayoutGrid, Link2, List, Replace, Upload } from 'lucide-react'
import type { AssistantPageContext } from '@shared/assistant'
import { CLOUDDRIVE_SORT_KEYS, CLOUDDRIVE_LIST_COLUMNS, CLOUDDRIVE_UPLOAD_CONFLICTS, type CloudDriveEntry, type CloudDriveListColumn, type CloudDriveSortDirection, type CloudDriveSortKey, type CloudDriveUploadConflict } from '@shared/clouddrive/model'
import type { MessageKey } from '@shared/locales/en-US'
import { t } from '../../../lib/i18n'
import { useUi } from '../../../store/ui'
import { MenuSubmenuList, type MenuItem } from '../../../components/overlay'
import { clouddriveApi, cloudDriveErrorKey, contentUrlFor } from '../api'
import { useCloudDriveStore } from '../store'
import { createFolderTree, planFolderUpload } from '../transfers/folder-upload'
import { type ContextMenuTarget } from './ContextMenu'
import { useFileActions, type FileListChange, type ShareOptions } from './useFileActions'
import { useEntryIndicators } from './useEntryIndicators'
import { useFileListing } from './useFileListing'
import { useFileSelection } from './useFileSelection'
import { useTouchDrag } from './useTouchDrag'
import type { FileClipboard } from './types'
import './files.css'
import { DRAG_LABEL_MAX, DRAG_MIME } from './files-page-support'
import { handleInspectorShortcut, runFileEntryKeyCommand } from './files-page-keyboard'
import type { DialogState, FilesPageProps, SwallowedTapClick, ViewMode } from './files-page-support'
import { FilesPageView, type FilesPageViewProps } from './FilesPageView'
export function FilesPage({ mountId, mountName, path, onNavigate, onNavigateMount, readOnly = false, external = false, folderSummary = false, onPreview }: FilesPageProps) {
  const prefs = useCloudDriveStore((state) => state.prefs)
  const setPrefs = useCloudDriveStore((state) => state.setPrefs)
  const refreshKey = useCloudDriveStore((state) => state.refreshKey)
  const primaryMounts = useCloudDriveStore(useShallow((state) => state.bootstrap?.mounts.filter((mount) => mount.storageId === 'primary' && mount.enabled && !mount.readOnly) ?? []))

  const rootRef = useRef<HTMLDivElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const folderInputRef = useRef<HTMLInputElement>(null)
  const searchInputRef = useRef<HTMLInputElement>(null)
  const backButtonRef = useRef<HTMLButtonElement>(null)
  const emptyStateRef = useRef<HTMLDivElement>(null)
  const inspectorButtonRef = useRef<HTMLButtonElement>(null)
  const toolbarOverflowRef = useRef<HTMLButtonElement>(null)
  const sortButtonRef = useRef<HTMLButtonElement>(null)
  const columnsButtonRef = useRef<HTMLButtonElement>(null)
  const conflictButtonRef = useRef<HTMLButtonElement>(null)
  const dragRef = useRef<{ ids: string[]; paths: string[] } | null>(null)
  const searchSummaryId = useId()
  const {
    listing, setListing, status, error, nextCursor, more, searchScope, setSearchScope,
    search, setSearch, query, setQuery, load, lockPath, setLockPath, lockPassword, setLockPassword, lockBusy,
    unlockFolder, driveSearch,
  } = useFileListing({ mountId, path, external, sortKey: prefs.sortKey, sortDir: prefs.sortDir, refreshKey })
  const [clipboard, setClipboard] = useState<FileClipboard | null>(null)
  const [menuTarget, setMenuTarget] = useState<ContextMenuTarget | null>(null)
  const [dialog, setDialog] = useState<DialogState>(null)
  const [sortOpen, setSortOpen] = useState(false)
  const [columnsOpen, setColumnsOpen] = useState(false)
  const [conflictOpen, setConflictOpen] = useState(false)
  const [toolbarOverflowOpen, setToolbarOverflowOpen] = useState(false)
  const [crumbDrop, setCrumbDrop] = useState<string | null>(null)

  const writable = !readOnly
  const viewMode: ViewMode = prefs.viewMode === 'column' ? 'icon' : prefs.viewMode
  useEffect(() => () => {
    if (swallowTapClickTimer.current !== null) window.clearTimeout(swallowTapClickTimer.current)
    swallowTapClick.current = null
  }, [])
  useEffect(() => {
    setMenuTarget(null)
    setDialog(null)
    setCrumbDrop(null)
  }, [mountId, path])

  const assistantDockOpen = useUi((state) => state.assistantDockOpen)
  const toggleAssistantDock = useUi((state) => state.toggleAssistantDock)

  /**
   * What the dock is told about this screen: which drive, which folder, and how much is in it.
   *
   * The facts are the page's own words rather than a summary of the listing, so "move these into
   * Archive" can name the folder the reader is actually looking at. A search narrows the listing, and
   * saying so keeps the model from reporting the whole drive's contents as the screen's.
   */
  const pageContext = useMemo<AssistantPageContext>(() => {
    const folders = listing?.folders.length ?? 0
    const files = listing?.files.length ?? 0
    return {
      surface: 'clouddrive',
      label: `${mountName ?? t('clouddrive.sidebar.primary')} · ${path}`,
      facts: [
        `mount: ${mountName ?? mountId}`,
        `path: ${path}`,
        `items on screen: ${folders + files} (${folders} folders, ${files} files)`,
        ...(listing?.total !== null && listing?.total !== undefined ? [`total in folder: ${listing.total}`] : []),
        ...(query ? [`search: ${query}`] : []),
        ...(readOnly ? ['this folder is read-only'] : []),
        ...(external ? ['this is an external mount'] : []),
      ],
    }
  }, [external, listing, mountId, mountName, path, query, readOnly])

  useEffect(() => {
    let active = true
    void clouddriveApi.clipboard()
      .then(({ clipboard: saved }) => {
        if (!active || !saved || saved.ids.length === 0) return
        setClipboard({ mode: saved.mode, mountId: saved.mountId, sourcePath: saved.sourcePath, ids: saved.ids })
      })
      .catch((error) => {
        console.warn('[inkstone] CloudDrive clipboard could not be restored', error)
      })
    return () => { active = false }
  }, [])

  // The server answers with the two halves of a folder separately, each in its own order; which half
  // comes first in the browser is the reader's "folders first" choice.
  const entries = useMemo(
    () => (listing
      ? (prefs.foldersFirst ? [...listing.folders, ...listing.files] : [...listing.files, ...listing.folders])
      : []),
    [listing, prefs.foldersFirst],
  )
  const entryIndicators = useEntryIndicators(entries, external, refreshKey)
  const { reload: reloadIndicators, refreshVersions } = entryIndicators
  const searchSummary = query.length > 0
    ? (driveSearch
      ? t(searchScope === 'all' ? 'clouddrive.search.results_all' : 'clouddrive.search.results_drive', { count: listing?.total ?? entries.length })
      : t('clouddrive.search.results_folder', { path, count: listing?.total ?? entries.length }))
    : ''

  const {
    selected, setSelected, setAnchorId, focusedId, setFocusedId, selectedEntries,
    selectEntry, selectAll, clearSelection, focusFirstEntry, targetsFor,
  } = useFileSelection(entries, listing)

  const clearSearch = useCallback(() => {
    setSearch('')
    setQuery('')
    window.requestAnimationFrame(() => searchInputRef.current?.focus({ preventScroll: true }))
  }, [setQuery, setSearch])

  const previousLocation = useRef(`${mountId}\u0000${path}`)
  const navigationFocusPending = useRef(false)
  const inspectorWasOpen = useRef(prefs.inspectorVisible)
  useEffect(() => {
    const location = `${mountId}\u0000${path}`
    if (previousLocation.current === location) return
    previousLocation.current = location
    navigationFocusPending.current = true
  }, [mountId, path])
  useEffect(() => {
    if (!navigationFocusPending.current || status !== 'ready' || !listing
      || listing.mountId !== mountId || listing.path !== path) return
    navigationFocusPending.current = false
    const frame = window.requestAnimationFrame(() => {
      const first = rootRef.current?.querySelector<HTMLElement>('[data-cd-entry]')
      const target = entries.length > 0 ? first : emptyStateRef.current ?? backButtonRef.current
      target?.focus({ preventScroll: true })
    })
    return () => window.cancelAnimationFrame(frame)
  }, [entries.length, listing, mountId, path, status])
  useEffect(() => {
    const wasOpen = inspectorWasOpen.current
    inspectorWasOpen.current = prefs.inspectorVisible
    if (!wasOpen || prefs.inspectorVisible) return
    const frame = window.requestAnimationFrame(() => inspectorButtonRef.current?.focus({ preventScroll: true }))
    return () => window.cancelAnimationFrame(frame)
  }, [prefs.inspectorVisible])

  const pathSegments = useMemo(() => path.split('/').filter(Boolean), [path])

  const applyLocalChange = useCallback((change: FileListChange) => {
    setListing((current) => {
      if (!current) return current
      if (change.type === 'remove') {
        const dropped = new Set(change.ids)
        return {
          ...current,
          folders: current.folders.filter((entry) => !dropped.has(entry.id)),
          files: current.files.filter((entry) => !dropped.has(entry.id)),
        }
      }
      const replace = (list: CloudDriveEntry[]) => list.map((entry) => (entry.id === change.entry.id ? change.entry : entry))
      return { ...current, folders: replace(current.folders), files: replace(current.files) }
    })
  }, [])

  const actions = useFileActions({ mountId, refresh: load, external, onLocalChange: applyLocalChange })

  /**
   * Pointer drag moves rows into a folder. `dataTransfer` hides its payload until the drop, so the
   * page records what is in flight itself and every drop target consults that; the keyboard and
   * context-menu route to the same `actions.move` stays the way to do it without a pointer.
   */
  const payloadFor = useCallback((entry: CloudDriveEntry): { ids: string[]; paths: string[] } | null => {
    if (!writable || external) return null
    const ids = selected.has(entry.id)
      ? entries.filter((one) => selected.has(one.id)).map((one) => one.id)
      : [entry.id]
    return { ids, paths: entries.filter((one) => ids.includes(one.id)).map((one) => one.path) }
  }, [entries, external, selected, writable])

  const startDrag = useCallback((entry: CloudDriveEntry, event: ReactDragEvent<HTMLElement>) => {
    const payload = payloadFor(entry)
    if (!payload) return
    dragRef.current = payload
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(DRAG_MIME, payload.ids.join(','))
  }, [payloadFor])

  /** A folder accepts the drag unless it is where the rows already are, or is one of them, or is inside one. */
  const accepts = useCallback((payload: { ids: string[]; paths: string[] } | null, targetPath: string): boolean => {
    if (!payload || !writable || external) return false
    if (targetPath === path) return false
    return !payload.paths.some((one) => targetPath === one || targetPath.startsWith(`${one}/`))
  }, [external, path, writable])

  const dragOverTarget = useCallback((targetPath: string, event: ReactDragEvent<HTMLElement>): boolean => {
    if (!event.dataTransfer.types.includes(DRAG_MIME) || !accepts(dragRef.current, targetPath)) return false
    event.preventDefault()
    event.dataTransfer.dropEffect = 'move'
    return true
  }, [accepts])

  /** Both pointer routes agree on this: the rows leave the selection and one move is asked for. */
  const completeMove = useCallback((payload: { ids: string[]; paths: string[] }, targetPath: string) => {
    if (!accepts(payload, targetPath)) return
    const moved = entries.filter((one) => payload.ids.includes(one.id))
    setSelected(new Set())
    void actions.move(payload.ids, targetPath, moved)
  }, [accepts, actions, entries])

  const dropOnTarget = useCallback((targetPath: string, event: ReactDragEvent<HTMLElement>) => {
    if (!event.dataTransfer.types.includes(DRAG_MIME)) return
    event.preventDefault()
    const payload = dragRef.current
    dragRef.current = null
    if (!payload) return
    completeMove(payload, targetPath)
  }, [completeMove])

  const entryOfId = useCallback((id: string) => entries.find((one) => one.id === id), [entries])
  const labelOfDrag = useCallback((entry: CloudDriveEntry, count: number) => {
    const name = entry.name.length > DRAG_LABEL_MAX
      ? `${entry.name.slice(0, DRAG_LABEL_MAX - 1)}\u2026`
      : entry.name
    return count > 1 ? `${name} +${count - 1}` : name
  }, [])
  const swallowTapClick = useRef<SwallowedTapClick | null>(null)
  const swallowTapClickTimer = useRef<number | null>(null)

  const { ghost: touchGhost, onPointerDownEntry } = useTouchDrag({
    entryOf: entryOfId,
    payloadFor,
    accepts,
    onDrop: completeMove,
    onTap: (entry, pointer) => {
      // Establish the row as the preview's return caret before the overlay takes focus. The one-shot
      // capture below then discards only the browser's matching synthetic click, not a later real tap.
      swallowTapClick.current = {
        timeStamp: pointer.timeStamp,
        clientX: pointer.clientX,
        clientY: pointer.clientY,
        target: pointer.target,
      }
      if (swallowTapClickTimer.current !== null) window.clearTimeout(swallowTapClickTimer.current)
      swallowTapClickTimer.current = window.setTimeout(() => {
        swallowTapClick.current = null
        swallowTapClickTimer.current = null
      }, 600)
      setFocusedId(entry.id)
      const control = [...(rootRef.current?.querySelectorAll<HTMLElement>('[data-cd-entry]') ?? [])]
        .find((element) => element.dataset.cdEntry === entry.id)
      control?.focus({ preventScroll: true })
      previewEntry(entry)
    },
    labelFor: labelOfDrag,
  })

  const navigateEntry = useCallback((entry: CloudDriveEntry) => {
    if (entry.mountId !== mountId && onNavigateMount) onNavigateMount(entry.mountId, entry.path)
    else onNavigate(entry.path)
  }, [mountId, onNavigate, onNavigateMount])

  const previewEntry = useCallback((entry: CloudDriveEntry) => {
    if (entry.kind === 'folder') {
      navigateEntry(entry)
      return
    }
    actions.noteView(entry)
    if (onPreview) {
      const siblings = entries.filter((candidate) => candidate.kind === 'file')
      const index = siblings.findIndex((candidate) => candidate.id === entry.id)
      onPreview(entry, { entries: siblings, index: index >= 0 ? index : 0 })
      return
    }
    window.open(contentUrlFor(entry), '_blank', 'noopener,noreferrer')
  }, [actions, entries, navigateEntry, onPreview])

  const openEntry = useCallback((entry: CloudDriveEntry) => {
    if (entry.kind === 'folder') navigateEntry(entry)
    else previewEntry(entry)
  }, [navigateEntry, previewEntry])

  const isMutable = useCallback((entry: CloudDriveEntry) => writable && !entry.readOnly, [writable])

  const requestDelete = useCallback((targets: CloudDriveEntry[]) => {
    if (targets.length === 0) return
    setDialog({ kind: 'delete', ids: targets.map((entry) => entry.id), entries: targets })
  }, [])

  const requestShare = useCallback((targets: CloudDriveEntry[]) => {
    if (targets.length === 0) return
    setDialog({ kind: 'share', entries: targets })
  }, [])

  const shareTargets = useCallback(async (options: ShareOptions): Promise<boolean> => {
    if (dialog?.kind !== 'share') return false
    const ok = await actions.share(dialog.entries, options)
    if (ok) reloadIndicators()
    return ok
  }, [actions, dialog, reloadIndicators])

  const handleContextMenu = useCallback((entry: CloudDriveEntry, event: ReactMouseEvent<HTMLElement>) => {
    event.preventDefault()
    event.stopPropagation()
    event.currentTarget.focus({ preventScroll: true })
    setSelected((current) => (current.has(entry.id) ? current : new Set([entry.id])))
    setAnchorId((current) => (selected.has(entry.id) ? current : entry.id))
    setFocusedId(entry.id)
    setMenuTarget({ entry, point: { x: event.clientX, y: event.clientY } })
  }, [selected])

  const handleKeyCommand = useCallback((event: ReactKeyboardEvent<HTMLElement>, entry: CloudDriveEntry): boolean => runFileEntryKeyCommand(event, entry, {
    selected,
    clearSelection,
    selectAll,
    selectEntry,
    previewEntry,
    openEntry,
    isMutable,
    setDialog,
    requestDelete,
    targetsFor,
    setSelected,
    setAnchorId,
    setFocusedId,
    setMenuTarget,
  }), [clearSelection, isMutable, openEntry, previewEntry, requestDelete, selectAll, selectEntry, selected, targetsFor])

  const rememberClipboard = useCallback((mode: 'copy' | 'cut', ids: string[]) => {
    if (ids.length === 0) return
    const next: FileClipboard = { mode, mountId, sourcePath: path, ids }
    setClipboard(next)
    void clouddriveApi.setClipboard(next).catch((error) => {
      useUi.getState().toast({
        title: t(cloudDriveErrorKey(error) as MessageKey),
        description: t('clouddrive.clipboard.save_failed'),
        tone: 'danger',
      })
    })
  }, [mountId, path])

  const pasteClipboard = useCallback(async () => {
    if (!clipboard) return
    const ok = clipboard.mode === 'copy'
      ? await actions.copy(clipboard.ids, path, undefined, entries.filter((entry) => clipboard.ids.includes(entry.id)))
      : await actions.move(clipboard.ids, path)
    if (ok && clipboard.mode === 'cut') {
      setClipboard(null)
      void clouddriveApi.clearClipboard().catch((error) => {
        console.warn('[inkstone] CloudDrive clipboard could not be cleared', error)
      })
      focusFirstEntry()
    }
  }, [actions, clipboard, focusFirstEntry, path])

  const handleUploadPicked = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length > 0) await actions.upload(files, path)
  }, [actions, path])

  /**
   * A picked directory arrives as a flat list whose relative paths hold the shape. The folders are
   * created first — reusing the ones that already exist — and only then are the files queued into
   * the folder each one came from.
   */
  const handleFolderPicked = useCallback(async (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? [])
    event.target.value = ''
    if (files.length === 0) return
    const plan = planFolderUpload(files)
    const resolved = await createFolderTree(clouddriveApi, mountId, path, plan, (directory, error) => {
      useUi.getState().toast({
        title: t('clouddrive.transfers.folder_failed', { value0: directory }),
        description: t(cloudDriveErrorKey(error) as MessageKey),
        tone: 'danger',
      })
    })
    const groups = new Map<string, File[]>()
    for (const entry of plan.files) {
      const parent = resolved.get(entry.directory)
      if (!parent) continue
      const group = groups.get(parent) ?? []
      group.push(entry.file as File)
      groups.set(parent, group)
    }
    for (const [parent, group] of groups) await actions.upload(group, parent)
  }, [actions, mountId, path])

  const handleRootKeyDown = useCallback((event: ReactKeyboardEvent<HTMLDivElement>) => {
    handleInspectorShortcut(event, prefs.inspectorVisible, setPrefs)
  }, [prefs.inspectorVisible, setPrefs])

  /** Clicking the active column flips it; clicking another starts it ascending. */
  const sortBy = useCallback((key: CloudDriveSortKey) => {
    setPrefs(prefs.sortKey === key
      ? { sortKey: key, sortDir: prefs.sortDir === 'asc' ? 'desc' : 'asc' }
      : { sortKey: key, sortDir: 'asc' })
  }, [prefs.sortKey, prefs.sortDir, setPrefs])

  const toggleColumn = useCallback((column: CloudDriveListColumn) => {
    const visible = prefs.listColumns.includes(column)
    setPrefs({
      listColumns: CLOUDDRIVE_LIST_COLUMNS.filter((key) => (key === column ? !visible : prefs.listColumns.includes(key))),
    })
  }, [prefs.listColumns, setPrefs])

  /**
   * What an upload does when the folder already holds that name. The server has honoured all three
   * since the first day; the queue used to ask for `rename` and nothing else.
   */
  const conflictItems: MenuItem[] = CLOUDDRIVE_UPLOAD_CONFLICTS.map((key: CloudDriveUploadConflict): MenuItem => ({
    id: `conflict-${key}`,
    label: t(`clouddrive.upload.conflict_${key}` as MessageKey),
    checked: prefs.uploadConflict === key,
    onSelect: () => setPrefs({ uploadConflict: key }),
  }))

  const sortItems: MenuItem[] = [
    ...CLOUDDRIVE_SORT_KEYS.map((key: CloudDriveSortKey): MenuItem => ({
      id: `sort-${key}`,
      label: t(`clouddrive.sort.${key}` as MessageKey),
      checked: prefs.sortKey === key,
      onSelect: () => setPrefs({ sortKey: key }),
    })),
    ...(['asc', 'desc'] as CloudDriveSortDirection[]).map((dir): MenuItem => ({
      id: `dir-${dir}`,
      label: t(dir === 'asc' ? 'clouddrive.sort.asc' : 'clouddrive.sort.desc'),
      checked: prefs.sortDir === dir,
      separatorBefore: dir === 'asc',
      onSelect: () => setPrefs({ sortDir: dir }),
    })),
    {
      id: 'folders-first',
      label: t('clouddrive.sort.folders_first'),
      checked: prefs.foldersFirst,
      separatorBefore: true,
      onSelect: () => setPrefs({ foldersFirst: !prefs.foldersFirst }),
    },
  ]

  const columnItems: MenuItem[] = CLOUDDRIVE_LIST_COLUMNS.map((column): MenuItem => {
    const label: MessageKey = column === 'size'
      ? 'clouddrive.sort.size'
      : column === 'modified'
        ? 'clouddrive.sort.modified'
        : column === 'type'
          ? 'clouddrive.sort.type'
          : column === 'tags'
            ? 'clouddrive.action.tags'
            : 'clouddrive.column.status'
    return {
      id: `column-${column}`,
      label: t(label),
      checked: prefs.listColumns.includes(column),
      onSelect: () => toggleColumn(column),
    }
  })

  const toolbarControlClass = 'h-9 shrink-0 md:h-9'
  const toolbarIconClass = 'size-9 shrink-0 md:size-9'
  const toolbarOverflowItems: MenuItem[] = [
    { id: 'view-icon', label: t('clouddrive.toolbar.view_icon'), icon: <LayoutGrid size={13} />, onSelect: () => setPrefs({ viewMode: 'icon' }) },
    { id: 'view-list', label: t('clouddrive.toolbar.view_list'), icon: <List size={13} />, onSelect: () => setPrefs({ viewMode: 'list' }) },
    { id: 'view-gallery', label: t('clouddrive.toolbar.view_gallery'), icon: <GalleryHorizontal size={13} />, onSelect: () => setPrefs({ viewMode: 'gallery' }) },
    ...sortItems,
    ...columnItems,
    { id: 'upload', label: t('clouddrive.toolbar.upload'), icon: <Upload size={13} />, separatorBefore: true, disabled: !writable || actions.busy, onSelect: () => fileInputRef.current?.click() },
    { id: 'upload-url', label: t('clouddrive.toolbar.upload_url'), icon: <Link2 size={13} />, disabled: !writable || actions.busy, onSelect: () => setDialog({ kind: 'remoteUpload' }) },
    { id: 'conflict', label: t('clouddrive.upload.conflict_policy'), icon: <Replace size={13} />, submenu: <MenuSubmenuList label={t('clouddrive.upload.conflict_policy')} items={conflictItems} /> },
    { id: 'new-folder', label: t('clouddrive.toolbar.new_folder'), icon: <FolderPlus size={13} />, disabled: !writable || actions.busy, onSelect: () => setDialog({ kind: 'mkdir' }) },
    { id: 'new-file', label: t('clouddrive.toolbar.new_file'), icon: <FilePlus size={13} />, disabled: !writable || actions.busy, onSelect: () => setDialog({ kind: 'createFile' }) },
    ...(!external ? [{ id: 'upload-folder', label: t('clouddrive.toolbar.upload_folder'), icon: <FolderUp size={13} />, disabled: !writable || actions.busy, onSelect: () => folderInputRef.current?.click() }] : []),
  ]

  const menuEntry = menuTarget ? entries.find((entry) => entry.id === menuTarget.entry.id) ?? menuTarget.entry : null
  const menuTargets = menuEntry
    ? (selected.has(menuEntry.id) ? entries.filter((entry) => selected.has(entry.id)) : [menuEntry])
    : []
  const contextTarget = useMemo<ContextMenuTarget | null>(
    () => (menuTarget && menuEntry ? { entry: menuEntry, point: menuTarget.point } : null),
    [menuTarget, menuEntry],
  )
  const canPaste = clipboard !== null && clipboard.mountId === mountId
  const writableSelection = writable && selectedEntries.length > 0 && selectedEntries.every((entry) => !entry.readOnly)
  const announcement = `${t('clouddrive.status.items', { count: entries.length })}. ${selected.size > 0
    ? t('clouddrive.selection.count', { count: selected.size })
    : t('clouddrive.selection.none')}`

  const controller: FilesPageViewProps = {
    rootRef: rootRef,
    prefs: prefs,
    handleRootKeyDown: handleRootKeyDown,
    swallowTapClick: swallowTapClick,
    swallowTapClickTimer: swallowTapClickTimer,
    backButtonRef: backButtonRef,
    toolbarIconClass: toolbarIconClass,
    onNavigate: onNavigate,
    path: path,
    searchInputRef: searchInputRef,
    search: search,
    setSearch: setSearch,
    query: query,
    searchSummaryId: searchSummaryId,
    clearSearch: clearSearch,
    external: external,
    searchScope: searchScope,
    setSearchScope: setSearchScope,
    viewMode: viewMode,
    setPrefs: setPrefs,
    sortButtonRef: sortButtonRef,
    toolbarControlClass: toolbarControlClass,
    sortOpen: sortOpen,
    setSortOpen: setSortOpen,
    columnsButtonRef: columnsButtonRef,
    columnsOpen: columnsOpen,
    setColumnsOpen: setColumnsOpen,
    writable: writable,
    actions: actions,
    fileInputRef: fileInputRef,
    setDialog: setDialog,
    conflictButtonRef: conflictButtonRef,
    conflictOpen: conflictOpen,
    setConflictOpen: setConflictOpen,
    folderInputRef: folderInputRef,
    inspectorButtonRef: inspectorButtonRef,
    assistantDockOpen: assistantDockOpen,
    toggleAssistantDock: toggleAssistantDock,
    toolbarOverflowRef: toolbarOverflowRef,
    toolbarOverflowOpen: toolbarOverflowOpen,
    setToolbarOverflowOpen: setToolbarOverflowOpen,
    toolbarOverflowItems: toolbarOverflowItems,
    handleUploadPicked: handleUploadPicked,
    handleFolderPicked: handleFolderPicked,
    setQuery: setQuery,
    searchSummary: searchSummary,
    crumbDrop: crumbDrop,
    setCrumbDrop: setCrumbDrop,
    dragOverTarget: dragOverTarget,
    dropOnTarget: dropOnTarget,
    mountName: mountName,
    pathSegments: pathSegments,
    readOnly: readOnly,
    conflictItems: conflictItems,
    sortItems: sortItems,
    columnItems: columnItems,
    status: status,
    listing: listing,
    error: error,
    load: load,
    entries: entries,
    emptyStateRef: emptyStateRef,
    selected: selected,
    focusedId: focusedId,
    entryIndicators: entryIndicators,
    driveSearch: driveSearch,
    sortBy: sortBy,
    setFocusedId: setFocusedId,
    selectEntry: selectEntry,
    openEntry: openEntry,
    previewEntry: previewEntry,
    selectAll: selectAll,
    clearSelection: clearSelection,
    handleContextMenu: handleContextMenu,
    handleKeyCommand: handleKeyCommand,
    startDrag: startDrag,
    onPointerDownEntry: onPointerDownEntry,
    nextCursor: nextCursor,
    more: more,
    selectedEntries: selectedEntries,
    folderSummary: folderSummary,
    requestShare: requestShare,
    pageContext: pageContext,
    writableSelection: writableSelection,
    rememberClipboard: rememberClipboard,
    requestDelete: requestDelete,
    focusFirstEntry: focusFirstEntry,
    contextTarget: contextTarget,
    menuTargets: menuTargets,
    canPaste: canPaste,
    setMenuTarget: setMenuTarget,
    pasteClipboard: pasteClipboard,
    dialog: dialog,
    primaryMounts: primaryMounts,
    mountId: mountId,
    refreshVersions: refreshVersions,
    applyLocalChange: applyLocalChange,
    shareTargets: shareTargets,
    lockPath: lockPath,
    setLockPath: setLockPath,
    setLockPassword: setLockPassword,
    lockBusy: lockBusy,
    unlockFolder: unlockFolder,
    lockPassword: lockPassword,
    touchGhost: touchGhost,
    announcement: announcement,
  }
  return <FilesPageView controller={controller} />
}
