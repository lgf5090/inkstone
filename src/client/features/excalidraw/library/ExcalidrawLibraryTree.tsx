import React, { useEffect, useMemo, useRef, useState } from 'react'

import { usePinyinVersion } from '../../../lib/pinyin'
import { Check, ChevronsDownUp, ChevronsUpDown, Download, Edit2, FolderPlus, Globe, Layers, MoreHorizontal, Plus, Search, SortAsc, Sparkles, Trash2, Upload, X } from 'lucide-react'
import { FilterInput } from '../../../components/FilterInput'
import { Menu, MenuSubmenuList, useContextMenu } from '../../../components/overlay'
import type { MenuItem } from '../../../components/overlay'
import { compileQuery, queryKeepsRows, queryMatches } from '../../../lib/query-match'
import { leftDropTarget } from '../../../lib/note-drag'
import { useDropState } from '../../../lib/drop-state'
import { useMediaQuery } from '../../../lib/hooks'
import { cn } from '../../../lib/cn'
import { isImeComposing, isEnterKey } from '../../../lib/ime'

import { t } from '../../../lib/i18n'
import { toast } from './toast'
import {
  buildLibraryTree,
  extractItemName,
  useExcalidrawLibraryStore,
} from './library-store'
import { LibraryFolderRow, toMoveTree } from './LibraryFolderRow'
import type { LibraryFolderRowContext } from './LibraryFolderRow'
import { currentFolderDrag, endFolderDrag, isFolderDrag, resolveFolderDrop } from './library-folder-drag'
import { ExcalidrawOfficialLibraryModal } from './ExcalidrawOfficialLibraryModal'
import { loadExcalidrawLib } from '../../../lib/markdown/excalidraw/loader'
import type { LibraryFolderNode } from './types'

import type { ExcalidrawLibraryTreeProps } from './excalidraw-library-tree-helpers'
import { StencilItemPreview, insertItemToCanvas, itemMatchesQuery } from './excalidraw-library-tree-helpers'
export { ExcalidrawLibraryPortal } from './ExcalidrawLibraryPortal'

export const ExcalidrawLibraryTree: React.FC<ExcalidrawLibraryTreeProps> = ({
  api,
  lib,
}) => {
  const [activeLib, setActiveLib] = useState<any>(
    lib || (typeof window !== 'undefined' ? (window as any).ExcalidrawLib : null),
  )

  useEffect(() => {
    if (lib) {
      setActiveLib(lib)
      return
    }
    loadExcalidrawLib()
      .then((l) => setActiveLib(l))
      // Best-effort vendor chunk. A null `activeLib` is the state this panel is already in while the chunk
      // is still on its way: the stencil preview returns without drawing and the add-to-library path skips
      // its SVG preview, both guarded on the same value. What the reader stored is the elements themselves,
      // which do not come from this bundle, so a failed load costs a picture and never an action.
      .catch(() => {})
  }, [lib])
  const folders = useExcalidrawLibraryStore((s) => s.folders)
  const items = useExcalidrawLibraryStore((s) => s.items)
  const activeFolderId = useExcalidrawLibraryStore((s) => s.activeFolderId)
  const expandedFolderIds = useExcalidrawLibraryStore((s) => s.expandedFolderIds)
  const init = useExcalidrawLibraryStore((s) => s.init)
  const loadOfficialCatalog = useExcalidrawLibraryStore((s) => s.loadOfficialCatalog)
  const setActiveFolderId = useExcalidrawLibraryStore((s) => s.setActiveFolderId)
  const toggleFolder = useExcalidrawLibraryStore((s) => s.toggleFolder)
  const createFolder = useExcalidrawLibraryStore((s) => s.createFolder)
  const renameFolder = useExcalidrawLibraryStore((s) => s.renameFolder)
  const addItem = useExcalidrawLibraryStore((s) => s.addItem)
  const deleteItem = useExcalidrawLibraryStore((s) => s.deleteItem)
  const renameItem = useExcalidrawLibraryStore((s) => s.renameItem)
  const exportFolder = useExcalidrawLibraryStore((s) => s.exportFolder)
  const exportAll = useExcalidrawLibraryStore((s) => s.exportAll)
  const importFromLibraryData = useExcalidrawLibraryStore((s) => s.importFromLibraryData)
  const moveFolder = useExcalidrawLibraryStore((s) => s.moveFolder)
  const sortFolders = useExcalidrawLibraryStore((s) => s.sortFolders)
  const expandAll = useExcalidrawLibraryStore((s) => s.expandAll)
  const collapseAll = useExcalidrawLibraryStore((s) => s.collapseAll)

  const [searchText, setSearchText] = useState('')
  const [modalOpen, setModalOpen] = useState(false)
  const [editingFolderId, setEditingFolderId] = useState<string | null>(null)
  const [editingFolderName, setEditingFolderName] = useState('')
  const [editingItemId, setEditingItemId] = useState<string | null>(null)
  const [editingItemName, setEditingItemName] = useState('')
  const [addingToFolderId, setAddingToFolderId] = useState<string | null>(null)
  const [newSubfolderName, setNewSubfolderName] = useState('')

  const fileInputRef = useRef<HTMLInputElement>(null)
  /** `undefined` follows the selected folder, `null` means the top level, an id means that folder. */
  const importTargetRef = useRef<string | null | undefined>(undefined)
  const [dragId, setDragId] = useState<string | null>(null)
  const [rootDropping, setRootDropping] = useDropState(false)
  const rootMenu = useContextMenu()
  const [rootMenuOpen, setRootMenuOpen] = useState(false)
  const rootRowRef = useRef<HTMLDivElement>(null)
  /**
   * Where a menu of this panel is portalled to.
   *
   * `document.body` will not do: the engine watches for a pointer outside its library panel and closes
   * the panel when it sees one, so a menu on the body was outside - the first click on a row tore the
   * panel, and with it the menu that was answering the click, out from under the user. The panel's own
   * root is inside the engine's element and is not one of the children this app's stylesheet hides.
   */
  const rootRef = useRef<HTMLDivElement>(null)
  const overlayContainer = rootRef.current
  const noHover = useMediaQuery('(hover: none)')

  useEffect(() => {
    void init()
    // The browser used to pay for a 100 kB catalog and a cold upstream on the click itself. Asking
    // while the reader is still looking at the panel means the official browser opens at once.
    // Best-effort warm-up: the modal that shows the catalog asks again on open and owns the failure —
    // it sets `catalogFailed` and says so on screen. This call only fills the store's cache.
    void loadOfficialCatalog().catch(() => {})
  }, [init, loadOfficialCatalog])

  const compiledQuery = useMemo(() => compileQuery(searchText), [searchText])
  const pinyinVersion = usePinyinVersion()
  const tree = useMemo(() => buildLibraryTree(folders, items), [folders, items])
  const moveTree = useMemo(() => toMoveTree(tree), [tree])

  const visibleFolders = useMemo(() => {
    if (queryKeepsRows(compiledQuery)) return tree
    function filterNode(node: LibraryFolderNode): LibraryFolderNode | null {
      const nameMatch = queryMatches(compiledQuery, node.name)
      const matchingChildren: LibraryFolderNode[] = []
      for (const child of node.children) {
        const filteredChild = filterNode(child)
        if (filteredChild) matchingChildren.push(filteredChild)
      }
      const hasMatchingItems = items.some(
        (it) => it.folderId === node.id && itemMatchesQuery(it, compiledQuery, folders),
      )
      if (nameMatch || matchingChildren.length > 0 || hasMatchingItems) {
        return {
          ...node,
          children: matchingChildren,
        }
      }
      return null
    }

    const res: LibraryFolderNode[] = []
    for (const root of tree) {
      const f = filterNode(root)
      if (f) res.push(f)
    }
    return res
  }, [tree, searchText, compiledQuery, items, folders, pinyinVersion])

  const displayedItems = useMemo(() => {
    let list = items
    if (activeFolderId) {
      list = list.filter((it) => it.folderId === activeFolderId)
    }
    if (searchText.trim()) {
      list = list.filter((it) => itemMatchesQuery(it, compiledQuery, folders))
    }
    return list
  }, [items, activeFolderId, searchText, compiledQuery, folders, pinyinVersion])

  const otherMatchesCount = useMemo(() => {
    if (!searchText.trim() || !activeFolderId) return 0
    return items.filter(
      (it) => it.folderId !== activeFolderId && itemMatchesQuery(it, compiledQuery, folders),
    ).length
  }, [items, activeFolderId, searchText, compiledQuery, folders, pinyinVersion])

  const handleCreateSubfolder = (parentId: string | null) => {
    const name = newSubfolderName.trim() || t('excalidraw.new_folder')
    createFolder(name, parentId)
    setAddingToFolderId(null)
    setNewSubfolderName('')
  }

  const handleAddSelectedToLibrary = async () => {
    if (!api) return
    const selected = api.getSelectedElements ? api.getSelectedElements() : []
    if (selected.length === 0) {
      toast({
        title: t('excalidraw.add_selected_to_library'),
        description: t('excalidraw.no_elements_warning'),
        tone: 'danger',
      })
      return
    }

    let svgPreview: string | undefined
    if (activeLib && typeof activeLib.exportToSvg === 'function') {
      try {
        const isDark = typeof document !== 'undefined' && document.documentElement.dataset.theme === 'dark'
        const restored = activeLib.restoreElements ? activeLib.restoreElements(selected, null) : selected
        const svg = await activeLib.exportToSvg({
          elements: restored,
          appState: {
            exportBackground: false,
            viewBackgroundColor: 'transparent',
            exportWithDarkMode: isDark,
          },
          files: api.getFiles ? api.getFiles() : {},
          skipInliningFonts: true,
        })
        if (svg) {
          svg.style.maxWidth = '100%'
          svg.style.maxHeight = '100%'
          svg.style.width = 'auto'
          svg.style.height = 'auto'
          svg.style.objectFit = 'contain'
          svgPreview = svg.outerHTML
        }
      } catch {
        // Only the tile's picture is at stake: the chosen shapes go into the library below regardless,
        // so an export that fails — no engine loaded, a selection the exporter cannot restore — leaves
        // a preview-less tile rather than a lost item.
      }
    }

    const target = activeFolderId || folders[0]?.id || null
    const item = addItem(target, selected, undefined, svgPreview)
    toast({
      title: t('excalidraw.imported'),
      description: item.name,
      tone: 'success',
    })
  }

  const openImport = (target: string | null | undefined) => {
    importTargetRef.current = target
    fileInputRef.current?.click()
  }

  const handleLocalFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    if (!file) return
    const requested = importTargetRef.current
    importTargetRef.current = undefined
    try {
      const text = await file.text()
      const parsed = JSON.parse(text)
      const count = await importFromLibraryData(parsed, requested === undefined ? activeFolderId : requested, file.name)
      toast({
        title: t('excalidraw.import_success', { value0: count }),
        tone: 'success',
      })
    } catch (err: any) {
      toast({
        title: t('excalidraw.import_failed'),
        description: err?.message || String(err),
        tone: 'danger',
      })
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = ''
    }
  }

  /** Everything a folder row needs beyond its own node, assembled once per panel render. */
  /**
   * Ask the engine to bring its library panel back.
   *
   * A confirmation dialog is portalled to the body, and the engine closes its sidebar on a pointer
   * down outside the panel - which is exactly what answering the dialog is. Without this the panel
   * vanishes behind the dialog and the user is left on a bare canvas having only meant to rename a
   * folder.
   */
  const restoreLibraryPanel = () => {
    if (!api || typeof api.getAppState !== 'function' || typeof api.updateScene !== 'function') return
    const current = api.getAppState()
    const open = Boolean(current?.openSidebar && (current.openSidebar.name === 'default' || current.openSidebar.name === 'customSidebar'))
    if (open) return
    api.updateScene({ appState: { openSidebar: { name: 'default', tab: 'library' } } })
  }

  const rowCtx: LibraryFolderRowContext = {
    folders,
    moveTree,
    expandedIds: expandedFolderIds,
    activeFolderId,
    query: searchText.trim() ? compiledQuery : null,
    dragId,
    overlayContainer,
    editingId: editingFolderId,
    editingName: editingFolderName,
    addingToId: addingToFolderId,
    addingName: newSubfolderName,
    setDragId,
    onSelect: setActiveFolderId,
    onToggle: toggleFolder,
    onRenameStart: (id, name) => {
      setEditingFolderId(id)
      setEditingFolderName(name)
    },
    onRenameChange: setEditingFolderName,
    onRenameCommit: (id) => {
      renameFolder(id, editingFolderName)
      setEditingFolderId(null)
    },
    onRenameCancel: () => setEditingFolderId(null),
    onAddChildStart: (id) => {
      setAddingToFolderId(id)
      setNewSubfolderName('')
    },
    onAddChildChange: setNewSubfolderName,
    onAddChildCommit: handleCreateSubfolder,
    onAddCancel: () => setAddingToFolderId(null),
    onExport: (id) => exportFolder(id),
    onImportInto: (id) => openImport(id),
    onDialogClosed: restoreLibraryPanel,
  }

  const dropAtTopLevel = (subjectId: string) => {
    const move = resolveFolderDrop({ folders, subjectId, targetId: null, placement: 'inside' })
    if (move?.changed) moveFolder(subjectId, move.parentId, move.beforeId)
  }

  const allExpanded = folders.length > 0 && folders.every((entry) => expandedFolderIds.includes(entry.id))
  const rootMenuItems: MenuItem[] = [
    {
      id: 'new-folder',
      label: t('excalidraw.new_folder'),
      icon: <FolderPlus size={13} />,
      onSelect: () => {
        setAddingToFolderId('root')
        setNewSubfolderName('')
      },
    },
    { id: 'import', label: t('excalidraw.import_from_file'), icon: <Upload size={13} />, separatorBefore: true, onSelect: () => openImport(null) },
    { id: 'export', label: t('excalidraw.export_library'), icon: <Download size={13} />, onSelect: () => exportAll() },
    {
      id: 'arrange',
      label: t('folders.group_arrange'),
      icon: <SortAsc size={13} />,
      separatorBefore: true,
      submenu: () => (
        <MenuSubmenuList
          label={t('folders.group_arrange')}
          items={[
            {
              id: 'expand-all',
              label: allExpanded ? t('folders.collapse_all') : t('folders.expand_all'),
              icon: allExpanded ? <ChevronsDownUp size={13} /> : <ChevronsUpDown size={13} />,
              disabled: tree.length === 0,
              onSelect: () => (allExpanded ? collapseAll() : expandAll()),
            },
            { id: 'sort', label: t('folders.sort_by_name'), icon: <SortAsc size={13} />, disabled: tree.length < 2, onSelect: () => sortFolders(null) },
          ]}
        />
      ),
    },
  ]

  return (
    <div ref={rootRef} className="flex flex-col h-full w-full bg-[var(--bg-surface)] text-[var(--text-primary)] overflow-hidden">
      <div className="flex flex-col gap-2 p-3 border-b border-[var(--border-subtle)] shrink-0">
        <FilterInput
          value={searchText}
          onChange={setSearchText}
          query={compiledQuery}
          label={t('excalidraw.library_search_placeholder')}
          placeholder={t('excalidraw.library_search_placeholder')}
          size="sidebar"
          className="w-full"
        />

        <div className="flex items-center justify-between gap-1 pt-1">
          <div className="flex items-center gap-1 min-w-0">
            <button
              type="button"
              onClick={() => {
                setAddingToFolderId('root')
                setNewSubfolderName('')
              }}
              title={t('excalidraw.new_folder')}
              className="flex items-center gap-1.5 h-7 px-2 rounded-md bg-[var(--bg-sunken)] hover:bg-[var(--bg-hover)] text-xs text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors border border-[var(--border-subtle)] shrink-0"
            >
              <FolderPlus size={13} className="text-[var(--accent)] shrink-0" />
              <span className="whitespace-nowrap">{t('excalidraw.new_folder')}</span>
            </button>
          </div>

          <div className="flex items-center gap-1 shrink-0">
            <button
              type="button"
              onClick={handleAddSelectedToLibrary}
              title={t('excalidraw.add_selected_to_library')}
              className="h-7 w-7 rounded-md bg-[var(--bg-sunken)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors border border-[var(--border-subtle)] flex items-center justify-center shrink-0"
            >
              <Plus size={14} />
            </button>

            <button
              type="button"
              onClick={() => setModalOpen(true)}
              title={t('excalidraw.browse_official_libraries')}
              className="h-7 w-7 rounded-md bg-[var(--bg-sunken)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--accent)] transition-colors border border-[var(--border-subtle)] flex items-center justify-center"
            >
              <Globe size={14} />
            </button>

            <button
              type="button"
              onClick={() => openImport(undefined)}
              title={t('excalidraw.import_from_file')}
              className="h-7 w-7 rounded-md bg-[var(--bg-sunken)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors border border-[var(--border-subtle)] flex items-center justify-center"
            >
              <Upload size={14} />
            </button>

            <button
              type="button"
              onClick={() => (activeFolderId ? exportFolder(activeFolderId) : exportAll())}
              title={activeFolderId ? t('excalidraw.export_folder') : t('excalidraw.export_library')}
              className="h-7 w-7 rounded-md bg-[var(--bg-sunken)] hover:bg-[var(--bg-hover)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] transition-colors border border-[var(--border-subtle)] flex items-center justify-center"
            >
              <Download size={14} />
            </button>

            <input
              ref={fileInputRef}
              type="file"
              accept=".excalidrawlib,.json"
              className="hidden"
              onChange={handleLocalFileChange}
            />
          </div>
        </div>

        {addingToFolderId === 'root' && (
          <div className="flex items-center gap-1 py-1 px-2 rounded-md bg-[var(--bg-sunken)] border border-[var(--border-default)]">
            <input
              type="text"
              autoFocus
              placeholder={t('excalidraw.new_folder')}
              value={newSubfolderName}
              onChange={(e) => setNewSubfolderName(e.target.value)}
              onKeyDown={(e) => {
                if (isImeComposing(e)) return
                if (isEnterKey(e)) handleCreateSubfolder(null)
                else if (e.key === 'Escape') setAddingToFolderId(null)
              }}
              className="h-6 flex-1 rounded border border-[var(--border-default)] bg-[var(--bg-surface)] px-1.5 text-xs text-[var(--text-primary)] focus:outline-none focus:border-[var(--accent)]"
            />
            <button
              type="button"
              aria-label={t('excalidraw.new_subfolder')}
              onClick={() => handleCreateSubfolder(null)}
              className="p-1 text-[var(--accent)]"
            >
              <Check size={13} />
            </button>
            <button
              type="button"
              aria-label={t('common.cancel')}
              onClick={() => setAddingToFolderId(null)}
              className="p-1 text-[var(--text-tertiary)]"
            >
              <X size={13} />
            </button>
          </div>
        )}
      </div>

      <div className="flex-1 min-h-0 flex flex-col overflow-hidden">
        <div
          data-library-folder-pane
          className={`p-2 border-b border-[var(--border-subtle)]/70 max-h-[40%] overflow-y-auto${rootDropping ? ' ring-1 ring-inset ring-[var(--accent)]' : ''}`}
          onDragOver={(event) => {
            if (!isFolderDrag(event.dataTransfer)) return
            event.preventDefault()
            event.dataTransfer.dropEffect = 'move'
            setRootDropping(true)
          }}
          onDragLeave={(event) => {
            if (leftDropTarget(event)) setRootDropping(false)
          }}
          onDrop={(event) => {
            const subjectId = currentFolderDrag()
            if (!subjectId) return
            event.preventDefault()
            event.stopPropagation()
            setRootDropping(false)
            endFolderDrag()
            setDragId(null)
            dropAtTopLevel(subjectId)
          }}
        >
          <div
            ref={rootRowRef}
            data-library-folder-root
            onClick={() => setActiveFolderId(null)}
            onContextMenu={(event) => {
              setRootMenuOpen(false)
              rootMenu.onContextMenu(event)
            }}
            onDragOver={(event) => {
              if (!isFolderDrag(event.dataTransfer)) return
              event.preventDefault()
              event.stopPropagation()
              event.dataTransfer.dropEffect = 'move'
              setRootDropping(true)
            }}
            onDrop={(event) => {
              const subjectId = currentFolderDrag()
              if (!subjectId) return
              event.preventDefault()
              event.stopPropagation()
              setRootDropping(false)
              endFolderDrag()
              setDragId(null)
              dropAtTopLevel(subjectId)
            }}
            className={`group flex h-8 items-center gap-2 rounded-md px-2 text-xs cursor-pointer transition-colors ${
              activeFolderId === null
                ? 'bg-[var(--accent)]/15 text-[var(--accent)] font-medium'
                : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]'
            }`}
          >
            <Layers size={15} />
            <span className="flex-1 min-w-0 truncate">{t('excalidraw.all_folders')}</span>
            <span className="shrink-0 text-[length:var(--text-10-5)] tabular-nums text-[var(--text-quaternary)] transition-opacity group-hover:opacity-0">
              {items.length}
            </span>
            <button
              type="button"
              title={t('common.more_actions')}
              aria-label={t('common.more_actions')}
              aria-haspopup="menu"
              aria-expanded={rootMenuOpen}
              onClick={(event) => {
                event.stopPropagation()
                rootMenu.close()
                setRootMenuOpen(true)
              }}
              className={cn(
                'shrink-0 rounded p-1 text-[var(--text-tertiary)] opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 hover:bg-black/5 hover:text-[var(--text-primary)] dark:hover:bg-white/5',
                noHover && 'opacity-100',
              )}
            >
              <MoreHorizontal size={12} />
            </button>
          </div>

          <Menu
            anchor={rootRowRef}
            open={rootMenuOpen}
            onClose={() => setRootMenuOpen(false)}
            items={rootMenuItems}
            container={overlayContainer}
            label={t('excalidraw.all_folders')}
          />
          {rootMenu.point && (
            <Menu anchor={rootMenu.point} open onClose={rootMenu.close} items={rootMenuItems} container={overlayContainer} label={t('excalidraw.all_folders')} />
          )}

          {/* Every LibraryFolderRow writes role="treeitem" and nests its children in a role="group".
              Those are only tree semantics when a tree owns them, so this wrapper is the tree; left
              dangling, a screen reader reads the rows as unrelated boxes and never reports the depth
              the indentation is already drawing. Selection is one folder at a time, which is ARIA's
              default for a tree, so aria-multiselectable stays unstated rather than repeated.
              With nothing to draw the tree itself goes: a role="tree" whose only child is prose is a
              structure that promises rows it does not have. */}
          {visibleFolders.length === 0 ? (
            // The item pane beside this one has always said why it is empty and offered a way out; the
            // folder pane answered with a blank panel, so a query that matched no folder read as a
            // broken library rather than as a filter.
            searchText.trim() ? (
              <div className="flex flex-col items-center justify-center gap-2 py-6 text-center text-xs text-[var(--text-secondary)] px-4">
                <Search size={20} className="opacity-50 text-[var(--accent)]" />
                <p className="font-medium text-[var(--text-primary)]">{t('excalidraw.no_match_stencils')}</p>
                <button
                  type="button"
                  onClick={() => setSearchText('')}
                  className="mt-1 inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[var(--bg-sunken)] border border-[var(--border-subtle)] text-xs text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] transition-colors"
                >
                  <X size={12} />
                  <span>{t('common.clear')}</span>
                </button>
              </div>
            ) : (
              <div className="flex flex-col items-center justify-center gap-2 py-6 text-center text-xs text-[var(--text-quaternary)] px-4">
                <FolderPlus size={22} className="opacity-40" />
                <p>{t('folders.no_folders')}</p>
                <button
                  type="button"
                  onClick={() => {
                    setAddingToFolderId('root')
                    setNewSubfolderName('')
                  }}
                  className="mt-1 inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[var(--accent)] text-white text-xs font-medium hover:opacity-90"
                >
                  <FolderPlus size={13} />
                  <span>{t('excalidraw.new_folder')}</span>
                </button>
              </div>
            )
          ) : (
            <div role="tree" aria-label={t('excalidraw.library_title')} className="mt-1 flex flex-col gap-0.5">
              {visibleFolders.map((folderNode) => (
                <LibraryFolderRow key={folderNode.id} node={folderNode} ctx={rowCtx} />
              ))}
            </div>
          )}
        </div>

        <div className="flex-1 min-h-0 flex flex-col overflow-hidden bg-[var(--bg-sunken)]/40 p-3">
          <div className="flex items-center justify-between pb-2 text-xs text-[var(--text-tertiary)]">
            <span>
              {activeFolderId
                ? folders.find((f) => f.id === activeFolderId)?.name || t('excalidraw.library_title')
                : t('excalidraw.all_folders')}
            </span>
            <span>{t('excalidraw.item_count', { value0: displayedItems.length })}</span>
          </div>

          <div className="flex-1 min-h-0 overflow-y-auto">
            {displayedItems.length === 0 ? (
              searchText.trim() ? (
                <div className="flex flex-col items-center justify-center h-44 text-center gap-2 text-xs text-[var(--text-secondary)] px-4">
                  <Search size={22} className="opacity-50 text-[var(--accent)] mb-1" />
                  <p className="font-medium text-[var(--text-primary)]">
                    {activeFolderId
                      ? t('excalidraw.no_match_in_current_folder')
                      : t('excalidraw.no_match_stencils')}
                  </p>
                  {otherMatchesCount > 0 && (
                    <button
                      type="button"
                      onClick={() => setActiveFolderId(null)}
                      className="mt-2 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md bg-[var(--accent)] text-white text-xs font-medium hover:opacity-90 transition-opacity cursor-pointer"
                    >
                      <Layers size={13} />
                      <span>{t('excalidraw.view_all_folder_results', { value0: otherMatchesCount })}</span>
                    </button>
                  )}
                </div>
              ) : (
                <div className="flex flex-col items-center justify-center h-40 text-center gap-2 text-xs text-[var(--text-quaternary)] px-4">
                  <Sparkles size={24} className="opacity-40" />
                  <p>{t('excalidraw.no_items_in_folder')}</p>
                  <button
                    type="button"
                    onClick={() => setModalOpen(true)}
                    className="mt-1 inline-flex items-center gap-1 px-3 py-1.5 rounded-md bg-[var(--accent)] text-white text-xs font-medium hover:opacity-90"
                  >
                    <Globe size={13} />
                    <span>{t('excalidraw.browse_official_libraries')}</span>
                  </button>
                </div>
              )
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
                {displayedItems.map((item, idx) => {
                  const isItemEditing = editingItemId === item.id
                  const itemTitle =
                    !item.name || /^(stencil|item)\s*\d+$/i.test(item.name.trim())
                      ? extractItemName(item, idx, item.name || 'Item')
                      : item.name
                  return (
                    // The card is a container: it is the drag source and the box the hover toolbar
                    // floats inside. Inserting is the button's own click, so the tile needs no
                    // `stopPropagation` guard under it any more - a press on the rename field or the
                    // toolbar cannot reach an ancestor that does nothing.
                    <div
                      key={item.id}
                      draggable
                      onDragStart={(e) => {
                        e.dataTransfer.setData(
                          'application/vnd.excalidrawlib.elements',
                          JSON.stringify(item.elements),
                        )
                      }}
                      className="group relative flex flex-col rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-2 hover:border-[var(--accent)] hover:shadow-xs transition-all gap-1.5"
                    >
                      <button
                        type="button"
                        onClick={() => insertItemToCanvas(item, api)}
                        title={t('excalidraw.click_to_insert')}
                        className="flex min-w-0 flex-col items-stretch gap-1.5 text-left cursor-pointer"
                      >
                        <div className="h-20 w-full flex items-center justify-center bg-[var(--bg-sunken)]/60 rounded overflow-hidden p-1">
                          <StencilItemPreview item={item} lib={activeLib} api={api} />
                        </div>

                        {!isItemEditing && (
                          <span
                            className="text-xs truncate text-[var(--text-secondary)] group-hover:text-[var(--text-primary)] font-medium"
                            title={itemTitle}
                          >
                            {itemTitle}
                          </span>
                        )}
                      </button>

                      {isItemEditing && (
                        <div className="flex items-center gap-1 pt-0.5">
                          <input
                            type="text"
                            autoFocus
                            value={editingItemName}
                            onChange={(e) => setEditingItemName(e.target.value)}
                            onKeyDown={(e) => {
                              if (isImeComposing(e)) return
                              if (isEnterKey(e)) {
                                renameItem(item.id, editingItemName)
                                setEditingItemId(null)
                              } else if (e.key === 'Escape') {
                                setEditingItemId(null)
                              }
                            }}
                            className="h-5 w-full rounded border border-[var(--accent)] bg-[var(--bg-surface)] px-1 text-[length:var(--text-11)] text-[var(--text-primary)] focus:outline-none"
                          />
                          <button
                            type="button"
                            aria-label={t('excalidraw.rename_item')}
                            onClick={() => {
                              renameItem(item.id, editingItemName)
                              setEditingItemId(null)
                            }}
                            className="text-[var(--accent)]"
                          >
                            <Check size={11} />
                          </button>
                        </div>
                      )}

                      <div className="absolute top-1.5 right-1.5 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity bg-[var(--bg-surface)] rounded shadow-xs p-0.5">
                        <button
                          type="button"
                          title={t('excalidraw.rename_item')}
                          onClick={() => {
                            setEditingItemId(item.id)
                            setEditingItemName(itemTitle)
                          }}
                          className="p-1 rounded text-[var(--text-tertiary)] hover:text-[var(--text-primary)] hover:bg-black/5"
                        >
                          <Edit2 size={11} />
                        </button>
                        <button
                          type="button"
                          title={t('excalidraw.delete_library_item')}
                          onClick={() => deleteItem(item.id)}
                          className="p-1 rounded text-[var(--text-tertiary)] hover:text-[var(--danger)] hover:bg-black/5"
                        >
                          <Trash2 size={11} />
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>
            )}
          </div>
        </div>
      </div>

      <ExcalidrawOfficialLibraryModal
        isOpen={modalOpen}
        onClose={() => setModalOpen(false)}
        targetFolderId={activeFolderId}
      />
    </div>
  )
}

