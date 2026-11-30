import { createPortal } from 'react-dom'
import { useShallow } from 'zustand/react/shallow'
import {
  Fragment,
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useId,
  type ChangeEvent,
  type CSSProperties,
  type DragEvent as ReactDragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react'
import {
  AlertTriangle,
  ArrowLeft,
  ArrowUpDown,
  ChevronRight,
  Columns3,
  Database,
  FolderOpen,
  FolderPlus,
  FolderSearch,
  FolderUp,
  FilePlus,
  GalleryHorizontal,
  Globe,
  LayoutGrid,
  Link2,
  List,
  MoreHorizontal,
  PanelRight,
  Replace,
  Search,
  Sparkles,
  Upload,
  X,
} from 'lucide-react'
import { formatBytes } from '@shared/byte-format'
import type { AssistantPageContext } from '@shared/assistant'
import {
  CLOUDDRIVE_SORT_KEYS,
  CLOUDDRIVE_LIST_COLUMNS,
  CLOUDDRIVE_UPLOAD_CONFLICTS,
  parentPathOf,
  type CloudDriveEntry,
  type CloudDriveListColumn,
  type CloudDriveSortDirection,
  type CloudDriveSortKey,
  type CloudDriveUploadConflict,
} from '@shared/clouddrive/model'
import type { MessageKey } from '@shared/locales/en-US'
import { t } from '../../../lib/i18n'
import { isImeComposing, isEnterKey } from '../../../lib/ime'
import { IS_DEMO_MODE } from '../../../lib/runtime'
import { useUi } from '../../../store/ui'
import { AssistantDock } from '../../chat'
import { Button, IconButton, Spinner } from '../../../components/primitives'
import { Field, Input, Segmented } from '../../../components/form'
import { Menu, MenuSubmenuList, Modal, type MenuItem } from '../../../components/overlay'
import { clouddriveApi, cloudDriveErrorKey } from '../api'
import { cloudDriveCssVars } from '../prefs'
import { useCloudDriveStore } from '../store'
import { createFolderTree, planFolderUpload } from '../transfers/folder-upload'
import { FileList } from './FileList'
import { FileGrid } from './FileGrid'
import { FileGallery } from './FileGallery'
import { ContextMenu, type ContextMenuTarget } from './ContextMenu'
import { BatchRenameDialog, ConfirmDeleteDialog, CrossMountDialog, MoveDialog, NameDialog, RenameDialog } from './Dialogs'
import { Inspector } from './Inspector'
import { SelectionBar } from './SelectionBar'
import { RemoteUploadDialog } from './RemoteUploadDialog'
import { ShareDialog } from './ShareDialog'
import { VersionsDialog } from './VersionsDialog'
import { useFileActions, type FileListChange, type ShareOptions } from './useFileActions'
import { useEntryIndicators } from './useEntryIndicators'
import { useFileListing } from './useFileListing'
import { useFileSelection } from './useFileSelection'
import { useTouchDrag } from './useTouchDrag'
import type { FileClipboard } from './types'
import { totalEntryBytes } from './format'
import './files.css'

/**
 * The folder note is rendered with the Markdown stack, which drags the whole note renderer in.
 * Most folders have no note at all, so the module is fetched when a note exists rather than when the
 * drive opens.
 */
const MarkdownBody = lazy(() => import('../../preview/MarkdownBody').then((module) => ({ default: module.MarkdownBody })))

/** The private `dataTransfer` type that marks an in-app move, as opposed to a file dropped from the OS. */
const DRAG_MIME = 'application/x-inkstone-clouddrive'
/** The chip a long-press drag carries: a name that fits, and how many more rows ride with it. */
const DRAG_LABEL_MAX = 28

export interface PreviewContext {
  entries: CloudDriveEntry[]
  index: number
}

export interface FilesPageProps {
  mountId: string
  mountName?: string
  path: string
  onNavigate(path: string): void
  onNavigateMount?(mountId: string, path: string): void
  readOnly?: boolean
  external?: boolean
  folderSummary?: boolean
  /** Opens the preview/Quick Look surface. The shell owns the renderer. */
  onPreview?(entry: CloudDriveEntry, context?: PreviewContext): void
}

type ViewMode = 'icon' | 'list' | 'gallery'

type DialogState =
  | { kind: 'mkdir' }
  | { kind: 'createFile' }
  | { kind: 'rename'; entry: CloudDriveEntry }
  | { kind: 'renameBatch' }
  | { kind: 'move'; ids: string[]; initialPath: string; entries: CloudDriveEntry[] }
  | { kind: 'transfer'; mode: 'copy' | 'move'; ids: string[]; initialPath: string; entries: CloudDriveEntry[] }
  | { kind: 'delete'; ids: string[]; entries: CloudDriveEntry[] }
  | { kind: 'share'; entries: CloudDriveEntry[] }
  | { kind: 'versions'; entry: CloudDriveEntry }
  | { kind: 'remoteUpload' }
  | null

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
  /** The browser still delivers a click after a handled tap; that click would select instead of open. */
  const swallowTapClick = useRef(false)
  const swallowTapClickTimer = useRef<number | null>(null)

  const { ghost: touchGhost, onPointerDownEntry } = useTouchDrag({
    entryOf: entryOfId,
    payloadFor,
    accepts,
    onDrop: completeMove,
    onTap: (entry) => {
      // Establish the row as the preview's return caret before the overlay takes focus. The one-shot
      // capture below then discards only the browser's matching synthetic click, not a later real tap.
      swallowTapClick.current = true
      if (swallowTapClickTimer.current !== null) window.clearTimeout(swallowTapClickTimer.current)
      swallowTapClickTimer.current = window.setTimeout(() => {
        swallowTapClick.current = false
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
    window.open(clouddriveApi.contentUrl(entry.id), '_blank', 'noopener,noreferrer')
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

  const handleKeyCommand = useCallback((event: ReactKeyboardEvent<HTMLElement>, entry: CloudDriveEntry): boolean => {
    if (isImeComposing(event)) return false
    const target = event.target as HTMLElement
    const onCheckbox = target instanceof HTMLInputElement && target.type === 'checkbox'
    if (onCheckbox && (event.key === ' ' || event.key === 'Enter')) return false
    if ((event.metaKey || event.ctrlKey) && event.key.toLocaleLowerCase() === 'a') {
      event.preventDefault()
      selectAll()
      return true
    }
    if (event.key === 'Escape') {
      if (selected.size > 0) {
        event.preventDefault()
        clearSelection()
      }
      return true
    }
    if (event.key === ' ') {
      event.preventDefault()
      selectEntry(entry, 'toggle')
      return true
    }
    if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.toLocaleLowerCase() === 'p') {
      event.preventDefault()
      previewEntry(entry)
      return true
    }
    if (event.key === 'Enter') {
      event.preventDefault()
      openEntry(entry)
      return true
    }
    if (event.key === 'F2') {
      if (isMutable(entry)) {
        event.preventDefault()
        setDialog({ kind: 'rename', entry })
        return true
      }
      return false
    }
    if (event.key === 'Delete') {
      if (isMutable(entry)) {
        event.preventDefault()
        requestDelete(targetsFor(entry))
        return true
      }
      return false
    }
    if (event.shiftKey && event.key === 'F10') {
      event.preventDefault()
      const rect = event.currentTarget.getBoundingClientRect()
      setSelected((current) => (current.has(entry.id) ? current : new Set([entry.id])))
      setAnchorId((current) => (selected.has(entry.id) ? current : entry.id))
      setFocusedId(entry.id)
      setMenuTarget({ entry, point: { x: rect.left + 8, y: rect.bottom } })
      return true
    }
    return false
  }, [clearSelection, isMutable, openEntry, previewEntry, requestDelete, selectAll, selectEntry, selected, targetsFor])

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
        description: error instanceof Error ? error.message : String(error),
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
    if (!(event.metaKey || event.ctrlKey) || event.key.toLocaleLowerCase() !== 'i') return
    const target = event.target as HTMLElement
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target.isContentEditable) return
    event.preventDefault()
    setPrefs({ inspectorVisible: !prefs.inspectorVisible })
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

  return (
    <div
      ref={rootRef}
      data-clouddrive-files=""
      className="flex h-full min-h-0 min-w-0 flex-col bg-[var(--bg-base)]"
      style={cloudDriveCssVars(prefs) as CSSProperties}
      onKeyDown={handleRootKeyDown}
      onClickCapture={(event) => {
        if (!swallowTapClick.current) return
        swallowTapClick.current = false
        if (swallowTapClickTimer.current !== null) {
          window.clearTimeout(swallowTapClickTimer.current)
          swallowTapClickTimer.current = null
        }
        event.preventDefault()
        event.stopPropagation()
      }}
    >
      <header className="flex shrink-0 flex-nowrap items-center gap-1.5 overflow-x-auto border-b border-[var(--border-subtle)] px-2 py-1.5">
        <div
          role="group"
          aria-label={t('clouddrive.toolbar.group_navigation')}
          className="flex min-w-[200px] flex-1 items-center gap-1.5 sm:max-w-[440px]"
        >
          <IconButton
            ref={backButtonRef}
            label={t('clouddrive.toolbar.back')}
            className={toolbarIconClass}
            onClick={() => onNavigate(parentPathOf(path))}
            disabled={path === '/'}
          >
            <ArrowLeft size={15} />
          </IconButton>
          <div className="min-w-0 flex-1">
            <Input
              ref={searchInputRef}
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder={t('clouddrive.toolbar.search')}
              aria-label={t(query.length > 0 ? 'clouddrive.search.filter' : 'clouddrive.toolbar.search')}
              aria-describedby={query.length > 0 ? searchSummaryId : undefined}
              leading={<Search size={13} />}
              trailing={search
                ? (
                  <IconButton label={t('clouddrive.search.clear')} size="xs" onClick={clearSearch} className="size-9 md:size-9">
                    <X size={12} />
                  </IconButton>
                )
                : undefined}
              className="h-9 md:h-9"
            />
          </div>
          {query.length > 0 && !external && (
            <Segmented<'folder' | 'drive' | 'all'>
              value={searchScope}
              size="sm"
              label={t('clouddrive.search.scope')}
              className="h-9 [&_button]:h-8 md:h-9 [&_button]:md:h-8"
              options={[
                { value: 'folder', label: <FolderSearch size={14} />, title: t('clouddrive.search.scope_folder') },
                { value: 'drive', label: <Globe size={14} />, title: t('clouddrive.search.scope_drive') },
                { value: 'all', label: <Database size={14} />, title: t('clouddrive.search.scope_all') },
              ]}
              onChange={(scope) => setSearchScope(scope)}
            />
          )}
        </div>
        <div
          role="group"
          aria-label={t('clouddrive.toolbar.group_display')}
          className="hidden shrink-0 items-center gap-1 border-l border-[var(--border-subtle)] pl-2 md:flex"
        >
          <Segmented<ViewMode>
            value={viewMode}
            size="sm"
            label={t('clouddrive.toolbar.view')}
            className="h-9 [&_button]:h-8 md:h-9 [&_button]:md:h-8"
            options={[
              { value: 'icon', label: <LayoutGrid size={14} />, title: t('clouddrive.toolbar.view_icon') },
              { value: 'list', label: <List size={14} />, title: t('clouddrive.toolbar.view_list') },
              { value: 'gallery', label: <GalleryHorizontal size={14} />, title: t('clouddrive.toolbar.view_gallery') },
            ]}
            onChange={(mode) => setPrefs({ viewMode: mode })}
          />
          <Button
            ref={sortButtonRef}
            size="sm"
            variant="secondary"
            className={`${toolbarControlClass} min-w-9`}
            icon={<ArrowUpDown size={13} />}
            aria-label={t('clouddrive.toolbar.sort')}
            aria-haspopup="menu"
            aria-expanded={sortOpen}
            onClick={() => setSortOpen((open) => !open)}
          >
            <span className="hidden sm:inline">{t('clouddrive.toolbar.sort')}</span>
          </Button>
          <Button
            ref={columnsButtonRef}
            size="sm"
            variant="secondary"
            className={toolbarControlClass}
            icon={<Columns3 size={13} />}
            aria-label={t('clouddrive.toolbar.columns')}
            aria-haspopup="menu"
            aria-expanded={columnsOpen}
            onClick={() => setColumnsOpen((open) => !open)}
          >
            <span className="hidden lg:inline">{t('clouddrive.toolbar.columns')}</span>
          </Button>
        </div>
        <div
          role="group"
          aria-label={t('clouddrive.toolbar.group_actions')}
          className="hidden shrink-0 items-center gap-1 border-l border-[var(--border-subtle)] pl-2 md:flex"
        >
          <Button
            size="sm"
            variant="secondary"
            className={toolbarControlClass}
            icon={<Upload size={13} />}
            aria-label={t('clouddrive.toolbar.upload')}
            disabled={!writable || actions.busy}
            onClick={() => fileInputRef.current?.click()}
          >
            <span className="hidden sm:inline">{t('clouddrive.toolbar.upload')}</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className={toolbarControlClass}
            icon={<Link2 size={13} />}
            aria-label={t('clouddrive.toolbar.upload_url')}
            disabled={!writable || actions.busy}
            onClick={() => setDialog({ kind: 'remoteUpload' })}
          >
            <span className="hidden sm:inline">{t('clouddrive.toolbar.upload_url')}</span>
          </Button>
          <Button
            ref={conflictButtonRef}
            size="sm"
            variant="secondary"
            className={toolbarControlClass}
            icon={<Replace size={13} />}
            aria-label={t('clouddrive.upload.conflict_policy')}
            aria-haspopup="menu"
            aria-expanded={conflictOpen}
            onClick={() => setConflictOpen((open) => !open)}
          >
            <span className="hidden lg:inline">{t('clouddrive.upload.conflict_policy')}</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className={toolbarControlClass}
            icon={<FolderPlus size={13} />}
            aria-label={t('clouddrive.toolbar.new_folder')}
            disabled={!writable || actions.busy}
            onClick={() => setDialog({ kind: 'mkdir' })}
          >
            <span className="hidden sm:inline">{t('clouddrive.toolbar.new_folder')}</span>
          </Button>
          <Button
            size="sm"
            variant="secondary"
            className={toolbarControlClass}
            icon={<FilePlus size={13} />}
            aria-label={t('clouddrive.toolbar.new_file')}
            disabled={!writable || actions.busy}
            onClick={() => setDialog({ kind: 'createFile' })}
          >
            <span className="hidden sm:inline">{t('clouddrive.toolbar.new_file')}</span>
          </Button>
          {!external && (
            <Button
              size="sm"
              variant="secondary"
              className={toolbarControlClass}
              icon={<FolderUp size={13} />}
              aria-label={t('clouddrive.toolbar.upload_folder')}
              disabled={!writable || actions.busy}
              onClick={() => folderInputRef.current?.click()}
            >
              <span className="hidden sm:inline">{t('clouddrive.toolbar.upload_folder')}</span>
            </Button>
          )}
        </div>
        <div
          role="group"
          aria-label={t('clouddrive.toolbar.group_utilities')}
          className="cd-toolbar-group cd-toolbar-group--bounded ml-auto shrink-0"
        >
          <IconButton
            ref={inspectorButtonRef}
            label={t('clouddrive.toolbar.inspector')}
            className={toolbarIconClass}
            active={prefs.inspectorVisible}
            onClick={() => setPrefs({ inspectorVisible: !prefs.inspectorVisible })}
          >
            <PanelRight size={15} />
          </IconButton>
          <IconButton
            label={t('clouddrive.toolbar.assistant')}
            className={toolbarIconClass}
            active={assistantDockOpen}
            onClick={() => toggleAssistantDock()}
          >
            <Sparkles size={15} />
          </IconButton>
        </div>
        <div className="shrink-0 md:hidden">
          <IconButton
            ref={toolbarOverflowRef}
            label={t('common.more_actions')}
            className={toolbarIconClass}
            aria-haspopup="menu"
            aria-expanded={toolbarOverflowOpen}
            onClick={() => setToolbarOverflowOpen(true)}
          >
            <MoreHorizontal size={15} />
          </IconButton>
          <Menu anchor={toolbarOverflowRef} open={toolbarOverflowOpen} onClose={() => setToolbarOverflowOpen(false)} items={toolbarOverflowItems} align="end" label={t('common.more_actions')} />
        </div>
        <input ref={fileInputRef} type="file" multiple hidden onChange={(event) => void handleUploadPicked(event)} />
        {!external && (
          <input
            ref={folderInputRef}
            type="file"
            hidden
            // The directory attribute is non-standard but universal; TS does not name it.
            {...{ webkitdirectory: '', directory: '' }}
            onChange={(event) => void handleFolderPicked(event)}
          />
        )}
      </header>

      {query.length > 0 && (
        <div className="cd-search-strip">
          <span className="cd-search-chip">
            <span className="cd-search-chip-icon"><Search size={12} aria-hidden="true" /></span>
            <span>{query}</span>
            <IconButton label={t('clouddrive.search.clear')} size="xs" onClick={() => { setSearch(''); setQuery('') }}>
              <X size={12} />
            </IconButton>
          </span>
          <span id={searchSummaryId} role="status" aria-live="polite">{searchSummary}</span>
        </div>
      )}

      <nav
        aria-label={t('clouddrive.path.label')}
        className="flex h-7 shrink-0 items-center gap-0.5 overflow-x-auto border-b border-[var(--border-subtle)] px-2 text-[length:var(--text-11)] text-[var(--text-tertiary)]"
      >
        <button
          type="button"
          aria-current={path === '/' ? 'page' : undefined}
          onClick={() => onNavigate('/')}
          data-cd-crumb='/'
          className={`shrink-0 rounded-[var(--r-sm)] px-1.5 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)]${crumbDrop === '/' ? ' cd-drop-target' : ''}`}
          onDragOver={(event) => setCrumbDrop(dragOverTarget('/', event) ? '/' : null)}
          onDragLeave={() => setCrumbDrop((current) => (current === '/' ? null : current))}
          onDrop={(event) => {
            setCrumbDrop(null)
            dropOnTarget('/', event)
          }}
        >
          {mountName ?? t('clouddrive.sidebar.primary')}
        </button>
        {pathSegments.map((segment, index) => {
          const target = `/${pathSegments.slice(0, index + 1).join('/')}`
          const last = index === pathSegments.length - 1
          return (
            <Fragment key={target}>
              <ChevronRight size={12} className="shrink-0 opacity-60" aria-hidden />
              <button
                type="button"
                aria-current={last ? 'page' : undefined}
                onClick={() => onNavigate(target)}
                data-cd-crumb={target}
                className={`max-w-[220px] shrink-0 truncate rounded-[var(--r-sm)] px-1.5 py-0.5 hover:bg-[var(--bg-hover)] hover:text-[var(--text-secondary)] aria-[current=page]:font-medium aria-[current=page]:text-[var(--text-primary)]${crumbDrop === target ? ' cd-drop-target' : ''}`}
                onDragOver={(event) => setCrumbDrop(dragOverTarget(target, event) ? target : null)}
                onDragLeave={() => setCrumbDrop((current) => (current === target ? null : current))}
                onDrop={(event) => {
                  setCrumbDrop(null)
                  dropOnTarget(target, event)
                }}
              >
                {segment}
              </button>
            </Fragment>
          )
        })}
      </nav>

      {readOnly && (
        <div role="note" className="mx-2 mt-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-1.5 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          {t('clouddrive.readonly.banner')}
        </div>
      )}

      <Menu
        anchor={conflictButtonRef}
        open={conflictOpen}
        onClose={() => setConflictOpen(false)}
        items={conflictItems}
        align="end"
        width={248}
      />

      <Menu
        anchor={sortButtonRef}
        open={sortOpen}
        onClose={() => setSortOpen(false)}
        items={sortItems}
        align="end"
        width={224}
      />

      <Menu
        anchor={columnsButtonRef}
        open={columnsOpen}
        onClose={() => setColumnsOpen(false)}
        items={columnItems}
        align="end"
        width={224}
        label={t('clouddrive.toolbar.columns')}
      />

      <div className="flex min-h-0 min-w-0 flex-1">
        <div
          role="region"
          tabIndex={-1}
          aria-label={t('clouddrive.nav.files')}
          aria-busy={status === 'loading'}
          className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-auto"
          onDragOver={(event) => {
            if (!writable || event.dataTransfer.types.includes(DRAG_MIME)) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'copy'
          }}
          onDrop={(event) => {
            if (!writable || event.dataTransfer.types.includes(DRAG_MIME)) return
            event.preventDefault()
            const files = Array.from(event.dataTransfer.files)
            if (files.length > 0) void actions.upload(files, path)
          }}
        >
          {listing?.note && (
            <div className="cd-meta-note mx-2 mt-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-2 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-secondary)]">
              <Suspense fallback={null}><MarkdownBody source={listing.note} /></Suspense>
            </div>
          )}
          {status === 'loading' && !listing && <LoadingSkeleton />}
          {status === 'error' && !listing && (
            <ErrorState message={error} onRetry={() => void load()} />
          )}
          {listing && entries.length === 0 && (
            <EmptyState
              emptyRef={emptyStateRef}
              searching={query.length > 0}
              writable={writable}
              onClearSearch={() => { setSearch(''); setQuery('') }}
              onUpload={() => fileInputRef.current?.click()}
            />
          )}
          {listing && entries.length > 0 && (
            <>
              {viewMode === 'list' && (
                <FileList
                  entries={entries}
                  selected={selected}
                  focusedId={focusedId}
                  showCheckboxes={prefs.showCheckboxes}
                  indicators={entryIndicators}
                  readOnly={readOnly}
                  sortKey={driveSearch ? null : prefs.sortKey}
                  sortDir={prefs.sortDir}
                  onSort={driveSearch ? undefined : sortBy}
                  showPath={driveSearch}
                  columns={prefs.listColumns}
                  onFocusEntry={setFocusedId}
                  onSelect={selectEntry}
                  onOpen={openEntry}
                  onPreview={previewEntry}
                  onSelectAll={selectAll}
                  onClearSelection={clearSelection}
                  onContextMenu={handleContextMenu}
                  onKeyCommand={handleKeyCommand}
                  onDragStartEntry={startDrag}
                  onPointerDownEntry={onPointerDownEntry}
                  onDragOverTarget={(entry, event) => dragOverTarget(entry.path, event)}
                  onDropTarget={(entry, event) => dropOnTarget(entry.path, event)}
                />
              )}
              {viewMode === 'icon' && (
                <FileGrid
                  entries={entries}
                  selected={selected}
                  focusedId={focusedId}
                  showCheckboxes={prefs.showCheckboxes}
                  showBadges={prefs.listColumns.includes('status')}
                  indicators={entryIndicators}
                  readOnly={readOnly}
                  onFocusEntry={setFocusedId}
                  onSelect={selectEntry}
                  onOpen={openEntry}
                  onPreview={previewEntry}
                  onSelectAll={selectAll}
                  onClearSelection={clearSelection}
                  onContextMenu={handleContextMenu}
                  onKeyCommand={handleKeyCommand}
                  onDragStartEntry={startDrag}
                  onPointerDownEntry={onPointerDownEntry}
                  onDragOverTarget={(entry, event) => dragOverTarget(entry.path, event)}
                  onDropTarget={(entry, event) => dropOnTarget(entry.path, event)}
                />
              )}
              {viewMode === 'gallery' && (
                <FileGallery
                  entries={entries}
                  selected={selected}
                  focusedId={focusedId}
                  showCheckboxes={prefs.showCheckboxes}
                  showBadges={prefs.listColumns.includes('status')}
                  indicators={entryIndicators}
                  readOnly={readOnly}
                  onFocusEntry={setFocusedId}
                  onSelect={selectEntry}
                  onOpen={openEntry}
                  onPreview={previewEntry}
                  onSelectAll={selectAll}
                  onClearSelection={clearSelection}
                  onContextMenu={handleContextMenu}
                  onKeyCommand={handleKeyCommand}
                />
              )}
              {nextCursor && (
                <div className="flex justify-center py-2">
                  <Button size="sm" variant="secondary" loading={more === 'loading'} onClick={() => void load('more')}>
                    {t(more === 'error' ? 'clouddrive.search.load_more_failed' : 'clouddrive.search.load_more')}
                  </Button>
                </div>
              )}
              {status === 'loading' && (
                <div className="pointer-events-none absolute inset-x-0 top-0 flex justify-center py-1">
                  <Spinner size={12} />
                </div>
              )}
            </>
          )}
          {listing?.footer && (
            <div className="cd-meta-note mx-2 my-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-3 py-2 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-secondary)]">
              <Suspense fallback={null}><MarkdownBody source={listing.footer} /></Suspense>
            </div>
          )}
        </div>
        <Inspector
          open={prefs.inspectorVisible}
          entries={selectedEntries}
          readOnly={readOnly}
          folderSummary={folderSummary}
          busy={actions.busy}
          onClose={() => setPrefs({ inspectorVisible: false })}
          onOpen={openEntry}
          onShare={requestShare}
          onColor={(entry, color) => void actions.setColor(entry, color)}
          onAddTag={(entry, tag, color) => void actions.addTag(entry, tag, color)}
          onRemoveTag={(entry, tag) => void actions.removeTag(entry, tag)}
          onSaveMeta={(entry, note, patterns) => void actions.setFolderMeta(entry, note, patterns)}
        />
        {assistantDockOpen && !IS_DEMO_MODE && (
          <AssistantDock surface="clouddrive" pageContext={pageContext} />
        )}
      </div>

      <SelectionBar
        count={selected.size}
        totalBytes={totalEntryBytes(selectedEntries)}
        busy={actions.busy}
        writable={writableSelection}
        external={external}
        canDownload={!external || !selectedEntries.some((entry) => entry.kind === 'folder')}
        onDownload={() => actions.download(selectedEntries)}
        onShare={() => requestShare(selectedEntries)}
        onCopy={() => rememberClipboard('copy', selectedEntries.map((entry) => entry.id))}
        onCopyTo={() => setDialog({ kind: 'transfer', mode: 'copy', ids: selectedEntries.map((entry) => entry.id), initialPath: path, entries: selectedEntries })}
        onCut={() => rememberClipboard('cut', selectedEntries.map((entry) => entry.id))}
        onMove={() => setDialog(external
          ? { kind: 'move', ids: selectedEntries.map((entry) => entry.id), initialPath: path, entries: selectedEntries }
          : { kind: 'transfer', mode: 'move', ids: selectedEntries.map((entry) => entry.id), initialPath: path, entries: selectedEntries })}
        onRenameBatch={() => setDialog({ kind: 'renameBatch' })}
        onStar={() => void actions.setStarred(selectedEntries, !selectedEntries.every((entry) => Boolean(entry.starredAt)))}
        onDelete={() => requestDelete(selectedEntries)}
        onClear={() => {
          clearSelection()
          focusFirstEntry()
        }}
      />

      <div className="flex h-6 shrink-0 items-center gap-3 border-t border-[var(--border-subtle)] px-3 text-[length:var(--text-10)] text-[var(--text-tertiary)]">
        <span>{t('clouddrive.status.items', { count: entries.length })}</span>
        {listing?.total !== null && listing?.total !== undefined && listing.total > entries.length && (
          <span>{t('clouddrive.status.total', { count: listing.total })}</span>
        )}
        {listing?.foldersTruncated && <span>{t('clouddrive.status.folders_truncated')}</span>}
        {selected.size > 0 && (
          <span className="tabular">{t('clouddrive.selection.count', { count: selected.size })} · {formatBytes(totalEntryBytes(selectedEntries))}</span>
        )}
        {status === 'loading' && <span className="ml-auto">{t('clouddrive.loading')}</span>}
      </div>

      <ContextMenu
        target={contextTarget}
        targets={menuTargets}
        readOnly={readOnly}
        external={external}
        showCheckboxes={prefs.showCheckboxes}
        canPaste={canPaste}
        busy={actions.busy}
        onClose={() => setMenuTarget(null)}
        onOpen={openEntry}
        onPreview={previewEntry}
        onDownload={actions.download}
        onOffline={(entry) => void actions.offline(entry)}
        onStar={(targets, starred) => void actions.setStarred(targets, starred)}
        onShare={requestShare}
        onVersions={(entry) => setDialog({ kind: 'versions', entry })}
        onCopy={(targets) => rememberClipboard('copy', targets.map((entry) => entry.id))}
        onCut={(targets) => rememberClipboard('cut', targets.map((entry) => entry.id))}
        onPaste={() => void pasteClipboard()}
        onRename={(entry) => setDialog({ kind: 'rename', entry })}
        onMove={(targets) => setDialog(external
          ? { kind: 'move', ids: targets.map((entry) => entry.id), initialPath: path, entries: targets }
          : { kind: 'transfer', mode: 'move', ids: targets.map((entry) => entry.id), initialPath: path, entries: targets })}
        onDelete={requestDelete}
        onColor={(entry, color) => void actions.setColor(entry, color)}
        onAddTag={(entry, tag, color) => void actions.addTag(entry, tag, color)}
        onRemoveTag={(entry, tag) => void actions.removeTag(entry, tag)}
        onToggleCheckboxes={() => setPrefs({ showCheckboxes: !prefs.showCheckboxes })}
      />

      <NameDialog
        open={dialog?.kind === 'mkdir'}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={(name) => actions.mkdir(path, name)}
      />
      <NameDialog
        title={t('clouddrive.dialog.new_file')}
        open={dialog?.kind === 'createFile'}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={(name) => actions.createFile(path, name)}
      />
      <RenameDialog
        open={dialog?.kind === 'rename'}
        entry={dialog?.kind === 'rename' ? dialog.entry : null}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={(name) => (dialog?.kind === 'rename' ? actions.rename(dialog.entry, name) : Promise.resolve(false))}
      />
      <BatchRenameDialog
        open={dialog?.kind === 'renameBatch'}
        entries={selectedEntries}
        staying={entries.filter((one) => !selected.has(one.id))}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={(items) => actions.renameBatch(items)}
      />
      <CrossMountDialog
        open={dialog?.kind === 'transfer'}
        mode={dialog?.kind === 'transfer' ? dialog.mode : 'move'}
        count={dialog?.kind === 'transfer' ? dialog.ids.length : 0}
        mounts={primaryMounts.map((mount) => ({ id: mount.id, name: mount.name }))}
        initialMountId={mountId}
        initialPath={dialog?.kind === 'transfer' ? dialog.initialPath : path}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={(toMountId, destination) => {
          if (dialog?.kind !== 'transfer') return Promise.resolve(false)
          const run = dialog.mode === 'copy'
            ? actions.copy(dialog.ids, destination, toMountId, dialog.entries)
            : actions.move(dialog.ids, destination, dialog.entries, toMountId)
          return run.then((ok) => {
            if (ok && dialog.mode === 'move' && toMountId === mountId) focusFirstEntry()
            return ok
          })
        }}
      />
      <MoveDialog
        open={dialog?.kind === 'move'}
        count={dialog?.kind === 'move' ? dialog.ids.length : 0}
        initialPath={dialog?.kind === 'move' ? dialog.initialPath : path}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={(destination) => {
          if (dialog?.kind !== 'move') return Promise.resolve(false)
          return actions.move(dialog.ids, destination, dialog.entries).then((ok) => {
            if (ok) focusFirstEntry()
            return ok
          })
        }}
      />
      <VersionsDialog
        open={dialog?.kind === 'versions'}
        entry={dialog?.kind === 'versions' ? dialog.entry : null}
        onClose={() => {
          if (dialog?.kind === 'versions') refreshVersions([dialog.entry.id])
          setDialog(null)
        }}
        onRestored={(entry) => applyLocalChange({ type: 'replace', entry })}
      />
      <RemoteUploadDialog
        open={dialog?.kind === 'remoteUpload'}
        path={path}
        conflict={prefs.uploadConflict}
        onClose={() => setDialog(null)}
        onStarted={() => useCloudDriveStore.getState().bumpRefresh()}
      />
      <ShareDialog
        open={dialog?.kind === 'share'}
        entries={dialog?.kind === 'share' ? dialog.entries : []}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onSubmit={shareTargets}
      />
      <ConfirmDeleteDialog
        open={dialog?.kind === 'delete'}
        count={dialog?.kind === 'delete' ? dialog.ids.length : 0}
        external={external}
        busy={actions.busy}
        onClose={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.kind !== 'delete') return Promise.resolve(false)
          return actions.trash(dialog.ids, dialog.entries).then((ok) => {
            if (ok) focusFirstEntry()
            return ok
          })
        }}
      />

      <Modal
        open={lockPath !== null}
        onClose={() => { setLockPath(null); setLockPassword('') }}
        title={t('clouddrive.meta.locked_title')}
        width={420}
        footer={<><Button variant="ghost" onClick={() => { setLockPath(null); setLockPassword('') }}>{t('clouddrive.dialog.cancel')}</Button><Button variant="primary" loading={lockBusy} onClick={() => void unlockFolder()}>{t('clouddrive.meta.unlock')}</Button></>}
      >
        <p className="mb-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">{t('clouddrive.meta.locked_body')}</p>
        <Field label={t('clouddrive.meta.password')}>
          <Input type="password" value={lockPassword} autoFocus onChange={(event) => setLockPassword(event.target.value)} onKeyDown={(event) => { if (isEnterKey(event) && !isImeComposing(event)) void unlockFolder() }} />
        </Field>
      </Modal>

      {/* The chip rides the finger. It leaves the page's own stacking contexts by going to the body.
      */}
      {touchGhost && createPortal(
        <div
          className='cd-drag-ghost'
          style={{ left: touchGhost.x, top: touchGhost.y }}
        >
          {touchGhost.label}
        </div>,
        document.body,
      )}

      <p className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</p>
    </div>
  )
}

function LoadingSkeleton() {
  return (
    <div role="status" aria-live="polite" className="flex flex-col gap-1 p-3">
      <span className="sr-only">{t('clouddrive.loading')}</span>
      {Array.from({ length: 8 }, (_, index) => (
        <div key={index} className="flex items-center gap-3 rounded-[var(--r-sm)] px-2" style={{ height: 'var(--cd-row-height)' }}>
          <span className="size-4 animate-pulse rounded-[var(--r-sm)] bg-[var(--bg-hover)]" />
          <span className="h-3 w-1/3 animate-pulse rounded-full bg-[var(--bg-hover)]" />
          <span className="ml-auto h-3 w-16 animate-pulse rounded-full bg-[var(--bg-hover)]" />
        </div>
      ))}
    </div>
  )
}

function ErrorState({ message, onRetry }: { message: string | null; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <AlertTriangle size={24} className="text-[var(--danger)]" aria-hidden="true" />
      <p className="text-[length:var(--text-13)] text-[var(--text-secondary)]">{t('clouddrive.failed')}</p>
      {message && <p className="max-w-[420px] text-[length:var(--text-11)] text-[var(--text-tertiary)]">{message}</p>}
      <Button variant="secondary" onClick={onRetry}>{t('clouddrive.retry')}</Button>
    </div>
  )
}

function EmptyState({
  emptyRef,
  searching,
  writable,
  onClearSearch,
  onUpload,
}: {
  emptyRef?: RefObject<HTMLDivElement | null>
  searching: boolean
  writable: boolean
  onClearSearch: () => void
  onUpload: () => void
}) {
  return (
    <div ref={emptyRef} tabIndex={-1} className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      <FolderOpen size={26} className="text-[var(--text-tertiary)]" aria-hidden="true" />
      <p className="text-[length:var(--text-13)] text-[var(--text-secondary)]">
        {searching ? t('clouddrive.empty.search') : t('clouddrive.empty.folder')}
      </p>
      {searching
        ? <Button size="sm" variant="secondary" onClick={onClearSearch}>{t('clouddrive.search.clear')}</Button>
        : writable && (
          <>
            <p className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">{t('clouddrive.empty.upload_hint')}</p>
            <Button size="sm" variant="secondary" icon={<Upload size={13} />} onClick={onUpload}>{t('clouddrive.toolbar.upload')}</Button>
          </>
        )}
    </div>
  )
}
