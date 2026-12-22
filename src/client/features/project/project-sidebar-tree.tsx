import { memo, useId, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactElement } from 'react'
import { ChevronDown, ChevronRight, GripVertical, MoreHorizontal, Pin, SquareKanban, Star } from 'lucide-react'
import type { ProjectBoardSummary, ProjectCategoryBoard } from '@shared/project/model'
import { t } from '../../lib/i18n'
import { navigateToPath } from '../../lib/app-history'
import { IconButton } from '../../components/primitives'

import { Menu, type MenuItem } from '../../components/overlay'

import { type BandDragState } from './views/use-band-drag'

import type { CategoryTreeNode } from './ProjectSidebar'

export function CategoryTreeItem({
  node,
  collapsedMap,
  onToggleCollapse,
  buildCategoryMenu,
  onContextMenu,
  renderBoard,
  drag,
}: {
  node: CategoryTreeNode
  collapsedMap: Map<string, boolean>
  onToggleCollapse: (node: CategoryTreeNode) => void
  buildCategoryMenu: (node: CategoryTreeNode) => MenuItem[]
  onContextMenu: (event: ReactMouseEvent, node: CategoryTreeNode) => void
  renderBoard: (board: ProjectBoardSummary, edge: ProjectCategoryBoard | undefined) => ReactElement
  drag: BandDragState
}): ReactElement {
  const payload = node.category ? `category:${node.category.id}` : null
  const isCollapsed = node.category ? node.category.collapsed : (collapsedMap.get(node.id) ?? false)
  const indent = node.depth * 14
  const anchor = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)

  return (
    <section className="mb-1">
      <div
        className="group/cat flex items-center gap-1"
        style={{ paddingLeft: `${indent}px` }}
        data-sidebar-drop={payload ?? undefined}
        data-drop-target={payload !== null && drag.overId === payload && drag.draggingId !== payload}
        data-dragging={payload !== null && drag.draggingId === payload}
        onContextMenu={(event) => onContextMenu(event, node)}
      >
        {payload && (
          <button
            type="button"
            className="pv-side-grip"
            data-sidebar-grip={payload}
            aria-label={t('project.sidebar.drag_row', { title: node.name })}
            aria-pressed={drag.keyboardDragId === payload}
            onPointerDown={(event) => drag.start(event, payload)}
            onKeyDown={(event) => drag.onKeyDown(event, payload)}
          >
            <GripVertical size={12} aria-hidden="true" />
            <span className="sr-only">{t('project.view.keyboard_drag_help')}</span>
          </button>
        )}
        <button
          type="button"
          className="flex min-w-0 flex-1 items-center gap-1 rounded-[var(--r-sm)] px-1 py-1 text-left text-[length:var(--text-12)] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          onClick={() => onToggleCollapse(node)}
          aria-expanded={!isCollapsed}
        >
          {isCollapsed ? <ChevronRight size={14} className="shrink-0 text-[var(--text-tertiary)]" /> : <ChevronDown size={14} className="shrink-0 text-[var(--text-tertiary)]" />}
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
        </button>
        <IconButton
          ref={anchor}
          label={node.name}
          size="sm"
          className="opacity-0 group-hover/cat:opacity-100 focus-visible:opacity-100 transition-opacity" data-touch-reveal=""
          onClick={() => setMenuOpen(true)}
        >
          <MoreHorizontal size={14} />
        </IconButton>
        <Menu
          anchor={anchor}
          open={menuOpen}
          onClose={() => setMenuOpen(false)}
          items={menuOpen ? buildCategoryMenu(node) : []}
          label={node.name}
        />
      </div>
      {!isCollapsed && (
        <div className="mt-0.5 space-y-0.5">
          {/* A board sits one level deeper than the folder holding it, or the tree reads flat. */}
          <div className="space-y-0.5" style={{ paddingLeft: `${(node.depth + 1) * 14}px` }}>
            {node.boards.map(({ board, edge }) => renderBoard(board, edge))}
          </div>
          {node.children.map((child) => (
            <CategoryTreeItem
              key={child.id}
              node={child}
              collapsedMap={collapsedMap}
              onToggleCollapse={onToggleCollapse}
              buildCategoryMenu={buildCategoryMenu}
              onContextMenu={onContextMenu}
              renderBoard={renderBoard}
              drag={drag}
            />
          ))}
        </div>
      )}
    </section>
  )
}

export const BoardEntry = memo(function BoardEntry({
  board,
  edge,
  active,
  focused,
  searchResult,
  optionId,
  isPinned,
  isStarred,
  isDropTarget,
  isDragging,
  buildItems,
  onDragStart,
  onDragKey,
  keyboardDragId,
  onContextMenu,
}: {
  board: ProjectBoardSummary
  edge: ProjectCategoryBoard | undefined
  active: boolean
  focused: boolean
  searchResult: boolean
  optionId: string | undefined
  isPinned?: boolean
  isStarred?: boolean
  isDropTarget: boolean
  isDragging: boolean
  buildItems: (board: ProjectBoardSummary, edge: ProjectCategoryBoard | undefined) => MenuItem[]
  onDragStart: (event: React.PointerEvent, id: string) => void
  onDragKey: (event: React.KeyboardEvent, id: string) => void
  keyboardDragId: string | null
  onContextMenu: (event: ReactMouseEvent, board: ProjectBoardSummary, edge: ProjectCategoryBoard | undefined) => void
}): ReactElement {
  const payload = `board:${board.id}`
  const instanceId = useId()
  const anchor = useRef<HTMLButtonElement>(null)
  const [open, setOpen] = useState(false)
  const items = open ? buildItems(board, edge) : []
  return (
    <li
      role="none"
      className={`group/board flex items-center gap-1 ${edge?.hidden ? 'opacity-50' : ''}`}
      data-sidebar-board={board.id}
      data-sidebar-drop={payload}
      data-drop-target={isDropTarget}
      data-dragging={isDragging}
      onContextMenu={(event) => onContextMenu(event, board, edge)}
    >
      <button
        type="button"
        className="pv-side-grip"
        data-sidebar-grip={payload}
        aria-label={t('project.sidebar.drag_row', { title: board.title || t('project.boards.untitled') })}
        aria-pressed={keyboardDragId === payload}
        onPointerDown={(event) => onDragStart(event, payload)}
        onKeyDown={(event) => onDragKey(event, payload)}
      >
        <GripVertical size={12} aria-hidden="true" />
        <span className="sr-only">{t('project.view.keyboard_drag_help')}</span>
      </button>
      <button
        type="button"
        role={searchResult ? 'option' : undefined}
        id={searchResult ? optionId : instanceId}
        aria-selected={searchResult ? active : undefined}
        aria-current={active ? 'true' : undefined}
        className={`flex min-w-0 flex-1 items-center gap-1.5 rounded-[var(--r-sm)] px-1 py-1 text-left focus-visible:outline-2 focus-visible:outline-[var(--accent)] ${active ? 'bg-[var(--bg-hover)] font-semibold' : ''} ${focused ? 'ring-2 ring-[var(--accent)]' : ''}`}
        onClick={() => navigateToPath(`/project/boards/${board.id}`)}
      >
        <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center text-[length:var(--text-12)]">
          {board.icon || <SquareKanban size={13} className="text-[var(--text-quaternary)]" />}
        </span>
        <span className="min-w-0 flex-1 truncate text-[length:var(--text-12)] text-[var(--text-primary)]">
          {board.title || t('project.boards.untitled')}
        </span>
        {board.cardCount !== undefined && (
          <span className="shrink-0 tabular text-[length:var(--text-10)] text-[var(--text-quaternary)]" aria-label={t('project.board.cards_count', { count: board.cardCount })}>{board.cardCount}</span>
        )}
        {isPinned && <Pin size={11} className="shrink-0 text-[var(--accent)]" />}
        {isStarred && <Star size={11} className="shrink-0 fill-[var(--warning)] text-[var(--warning)]" />}
      </button>
      <IconButton ref={anchor} label={t('project.boards.menu_label')} size="sm" onClick={() => setOpen(true)}>
        <MoreHorizontal size={13} />
      </IconButton>
      <Menu anchor={anchor} open={open} onClose={() => setOpen(false)} items={items} label={t('project.boards.menu_label')} />
    </li>
  )
})
