import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { ChevronRight, Folder, FolderOpen, Globe, GripVertical, Radio, Star, Webhook } from 'lucide-react'
import type { CollectionNode, HttpMethod, RequestKind } from '@shared/development/api-tester/types'
import { Menu, useContextMenu } from '../../../../components/overlay'
import { Checkbox } from '../../../../components/form'
import { IconButton } from '../../../../components/primitives'
import { Input } from '../../../../components/form'
import { t } from '../../../../lib/i18n'
import { cn } from '../../../../lib/cn'
import { treeIndent } from '../../../../lib/tree/indent'
import { StatusPill } from './StatusPill'
import { statusTone } from '../lib/status-tone'
import { treeItemKeyDown } from '../lib/tree-keyboard'
import { isImeComposing, isEnterKey } from '../../../../lib/ime'
import { childrenOf, indexedChildren, subtreeIds, type ChildrenIndex } from '../lib/tree'
import { collectionMenuItems } from '../lib/collection-menu'
import { useCollectionDrag, type CollectionDragState } from '../lib/collection-drag'

export interface CollectionFolderOption {
  id: string
  label: string
}

const METHOD_ICON_COLOR: Record<HttpMethod, string> = {
  GET: 'var(--success)',
  POST: 'var(--warning)',
  PUT: 'var(--accent)',
  PATCH: 'var(--accent)',
  DELETE: 'var(--danger)',
  HEAD: 'var(--text-tertiary)',
  OPTIONS: 'var(--text-tertiary)',
}

export function CollectionRow({
  node,
  depth,
  nodes,
  allNodes,
  folderOptions,
  activeId,
  expanded,
  compact,
  filtering,
  renameTarget,
  dragState,
  onSelect,
  onToggle,
  onRename,
  onRenameDone,
  onAdd,
  onDelete,
  onDuplicate,
  onMove,
  onReorder,
  onRunCollection,
  onExportCurl,
  onToggleFavorite,
  onFolderSettings,
  selectable = false,
  selectedIds,
  childIndex,
  onToggleSelected,
  tabbableId,
}: {
  node: CollectionNode
  depth: number
  /** The filtered tree the row is drawn from. */
  nodes: readonly CollectionNode[]
  /** The complete tree, used for moves and reordering that must see hidden siblings. */
  allNodes: readonly CollectionNode[]
  folderOptions: readonly CollectionFolderOption[]
  activeId: string | null
  expanded: ReadonlySet<string>
  compact: boolean
  filtering: boolean
  renameTarget: string | null
  dragState: RefObject<CollectionDragState>
  onSelect: (id: string) => void
  onToggle: (id: string) => void
  onRename: (id: string, name: string) => void
  onRenameDone: (id: string) => void
  onAdd: (kind: RequestKind | 'folder', parentId: string | null) => void
  onDelete: (id: string) => void
  onDuplicate: (id: string) => void
  onMove: (id: string, parentId: string | null) => void
  onReorder: (parentId: string | null, orderedIds: string[]) => void
  onRunCollection: (folder: CollectionNode) => void
  onExportCurl: (folder: CollectionNode) => void
  onToggleFavorite: (id: string) => void
  onFolderSettings: (folder: CollectionNode) => void
  /** Batch selection: rows grow a checkbox and the panel owns the chosen set. */
  selectable?: boolean
  selectedIds?: ReadonlySet<string>
  onToggleSelected?: (id: string) => void
  /** The one row in the tree that answers to Tab; the rest are reached with the arrow keys. */
  tabbableId: string | null
  /** Prebuilt parentId → sorted children maps shared by every row in the tree. */
  childIndex?: { visible: ChildrenIndex; all: ChildrenIndex }
}) {
  const isFolder = node.type === 'folder'
  const active = activeId === node.id
  const open = expanded.has(node.id)
  const kids = childIndex ? indexedChildren(childIndex.visible, node.id) : childrenOf(nodes, node.id)
  const visibleSiblings = childIndex ? indexedChildren(childIndex.visible, node.parentId) : childrenOf(nodes, node.parentId)
  const position = visibleSiblings.findIndex((entry) => entry.id === node.id) + 1

  const moreRef = useRef<HTMLButtonElement>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const contextMenu = useContextMenu()
  const [renaming, setRenaming] = useState(false)
  const [name, setName] = useState(node.name)
  const renameInputRef = useRef<HTMLInputElement>(null)
  const renameDoneRef = useRef(false)

  const { dropPosition, dragHandlers } = useCollectionDrag({ node, allNodes, dragState, onReorder, onMove })

  useEffect(() => {
    if (renameTarget !== node.id) return
    renameDoneRef.current = false
    setName(node.name)
    setRenaming(true)
  }, [renameTarget, node.id, node.name])

  useEffect(() => {
    if (!renaming) return
    const input = renameInputRef.current
    if (!input) return
    input.focus()
    input.select()
  }, [renaming])

  const startRename = () => {
    renameDoneRef.current = false
    setName(node.name)
    setRenaming(true)
  }

  const finishRename = (commit: boolean) => {
    if (renameDoneRef.current) return
    renameDoneRef.current = true
    const next = name.trim()
    setRenaming(false)
    onRenameDone(node.id)
    if (commit && next && next !== node.name) onRename(node.id, next)
  }

  const excludedIds = useMemo(() => subtreeIds(allNodes, node.id), [allNodes, node.id])
  const siblings = useMemo(
    () => (childIndex ? indexedChildren(childIndex.all, node.parentId) : childrenOf(allNodes, node.parentId)),
    [allNodes, childIndex, node.parentId],
  )
  const siblingIndex = siblings.findIndex((entry) => entry.id === node.id)
  const moveTargets = useMemo(
    () => folderOptions.filter((option) => !excludedIds.has(option.id)),
    [folderOptions, excludedIds],
  )

  const menuItems = collectionMenuItems({
    node,
    isFolder,
    siblings,
    siblingIndex,
    moveTargets,
    onStartRename: startRename,
    onAdd,
    onDuplicate,
    onDelete,
    onMove,
    onReorder,
    onRunCollection,
    onExportCurl,
    onToggleFavorite,
    onFolderSettings,
  })

  const openContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    setMoreOpen(false)
    contextMenu.onContextMenu(event)
  }

  const method = node.request?.method ?? 'GET'

  return (
    <div
      data-node-id={node.id}
      role="treeitem"
      aria-level={depth + 1}
      aria-setsize={visibleSiblings.length}
      aria-posinset={position}
      aria-selected={isFolder ? undefined : active}
      aria-expanded={isFolder ? open : undefined}
      tabIndex={tabbableId === node.id ? 0 : -1}
      aria-keyshortcuts="F2"
      className="rounded-[var(--r-sm)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--accent)]"
      onKeyDown={(event) => {
        if (event.target === event.currentTarget && event.key === 'F2' && !renaming) {
          event.preventDefault()
          startRename()
          return
        }
        treeItemKeyDown(event, {
          isFolder,
          expanded: open,
          toggle: () => onToggle(node.id),
          activate: () => (isFolder ? onToggle(node.id) : onSelect(node.id)),
        })
      }}
    >
      <div
        draggable={!renaming && !filtering}
        data-drag-row={node.id}
        {...dragHandlers}
        onContextMenu={openContextMenu}
        onClick={renaming ? undefined : () => (isFolder ? onToggle(node.id) : onSelect(node.id))}
        onDoubleClick={renaming ? undefined : startRename}
        data-drop-position={dropPosition ?? undefined}
        className={cn(
          'group flex cursor-pointer items-center gap-1 rounded-[var(--r-sm)] pr-1 text-[length:var(--text-12)]',
          compact ? 'min-h-11' : 'min-h-7',
          active ? 'bg-[var(--accent-soft)] text-[var(--text-primary)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
          dropPosition === 'before' && 'shadow-[inset_0_2px_0_0_var(--accent)]',
          dropPosition === 'after' && 'shadow-[inset_0_-2px_0_0_var(--accent)]',
          dropPosition === 'into' && 'ring-1 ring-[var(--accent)] ring-inset',
        )}
        style={{ paddingLeft: treeIndent(depth) + 2 }}
      >
        {selectable && (
          <span className="shrink-0" onClick={(event) => event.stopPropagation()}>
            <Checkbox
              checked={selectedIds?.has(node.id) ?? false}
              ariaLabel={`${t('development.apitester.select')} ${node.name}`}
              onChange={() => onToggleSelected?.(node.id)}
            />
          </span>
        )}
        <span
          className={cn(
            'flex size-4 shrink-0 cursor-grab items-center justify-center text-[var(--text-quaternary)] active:cursor-grabbing',
            compact ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
          )}
          aria-hidden="true"
          title={t('development.apitester.drag_to_sort')}
        >
          <GripVertical size={12} />
        </span>

        {isFolder ? (
          <span
            data-action="toggle-folder"
            aria-hidden="true"
            className="flex size-4 shrink-0 items-center justify-center text-[var(--text-quaternary)]"
          >
            <ChevronRight size={12} className={cn('transition-transform', open && 'rotate-90')} />
          </span>
        ) : (
          <span className="size-4 shrink-0" aria-hidden="true" />
        )}

        {isFolder ? (
          open ? (
            <FolderOpen size={13} className="shrink-0 text-[var(--warning)]" aria-hidden="true" />
          ) : (
            <Folder size={13} className="shrink-0 text-[var(--warning)]" aria-hidden="true" />
          )
        ) : node.kind === 'graphql' ? (
          <Webhook size={12} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
        ) : node.kind === 'websocket' ? (
          <Radio size={12} className="shrink-0 text-[var(--accent)]" aria-hidden="true" />
        ) : (
          <Globe size={12} className="shrink-0" style={{ color: METHOD_ICON_COLOR[method] }} aria-hidden="true" />
        )}

        {renaming ? (
          <Input
            ref={renameInputRef}
            value={name}
            aria-label={t('development.apitester.rename')}
            data-action="rename-input"
            onChange={(event) => setName(event.target.value)}
            onBlur={() => finishRename(true)}
            onFocus={(event) => event.target.select()}
            onKeyDown={(event) => {
              if (isImeComposing(event)) return
              if (isEnterKey(event)) {
                event.preventDefault()
                finishRename(true)
              } else if (event.key === 'Escape') {
                event.preventDefault()
                finishRename(false)
              }
            }}
            density="sm"
            className="min-w-0 flex-1 px-1 text-[length:var(--text-11)]"
          />
        ) : (
          <span
            data-action={isFolder ? 'toggle-folder-name' : 'select-request'}
            data-favorite={node.favorite ? 'true' : undefined}
            title={node.name}
            className="flex min-w-0 flex-1 items-center gap-1.5 truncate text-left"
          >
            {node.favorite && (
              <Star size={11} aria-hidden="true" className="shrink-0 fill-current text-[var(--warning)]" />
            )}
            {!isFolder && (node.kind ?? 'rest') === 'rest' && (
              <span className="shrink-0 font-mono text-[length:var(--text-9)] font-semibold text-[var(--text-secondary)]">{method}</span>
            )}
            <span className="truncate">{node.name}</span>
          </span>
        )}

        {!isFolder && typeof node.lastStatus === 'number' && node.lastStatus > 0 && (
          <StatusPill tone={statusTone(node.lastStatus)} className="px-1 text-[length:var(--text-9)]">
            {node.lastStatus}
          </StatusPill>
        )}

        <span
          className={cn(
            'shrink-0',
            compact ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100',
          )}
        >
          <IconButton
            ref={moreRef}
            size="xs"
            label={t('development.apitester.more_actions')}
            aria-haspopup="menu"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen((value) => !value)}
          >
            <ChevronRight size={12} className="rotate-90" />
          </IconButton>
        </span>

        <Menu
          anchor={moreRef}
          open={moreOpen}
          onClose={() => setMoreOpen(false)}
          items={menuItems}
          align="end"
          width={200}
          label={t('development.apitester.more_actions')}
        />
        <Menu
          anchor={contextMenu.point ?? { x: 0, y: 0 }}
          open={Boolean(contextMenu.point)}
          onClose={contextMenu.close}
          items={menuItems}
          width={200}
          label={t('development.apitester.more_actions')}
        />
      </div>

      {isFolder && open && (
        <div role="group" id={`apitester-children-${node.id}`}>
          {kids.length === 0 && !filtering && (
            <p
              className="py-1 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]"
              style={{ paddingLeft: treeIndent(depth) + 40 }}
            >
              {t('development.apitester.empty_folder')}
            </p>
          )}
          {kids.map((child) => (
            <CollectionRow
              key={child.id}
              node={child}
              depth={depth + 1}
              nodes={nodes}
              allNodes={allNodes}
              folderOptions={folderOptions}
              activeId={activeId}
              expanded={expanded}
              compact={compact}
              filtering={filtering}
              renameTarget={renameTarget}
              dragState={dragState}
              onSelect={onSelect}
              onToggle={onToggle}
              onRename={onRename}
              onRenameDone={onRenameDone}
              onAdd={onAdd}
              onDelete={onDelete}
              onDuplicate={onDuplicate}
              onMove={onMove}
              onReorder={onReorder}
              onRunCollection={onRunCollection}
              onExportCurl={onExportCurl}
              onToggleFavorite={onToggleFavorite}
              onFolderSettings={onFolderSettings}
              selectable={selectable}
              selectedIds={selectedIds}
              onToggleSelected={onToggleSelected}
              tabbableId={tabbableId}
              childIndex={childIndex}
            />
          ))}
        </div>
      )}
    </div>
  )
}
