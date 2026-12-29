import { useState } from 'react'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronRight, Copy, CornerUpLeft, FilePlus2, FolderClosed, FolderInput, FolderPlus, Hash, MoreHorizontal, Palette, Pencil, Plus, Smile, SortAsc, Tag, Trash2 } from 'lucide-react'
import { cn } from '../../lib/cn'
import { t } from '../../lib/i18n'

import { IconButton, Button } from '../../components/primitives'
import { Input, commitOnEnter } from '../../components/form'
import { ColorWellField } from '../../components/color-field'
import { Swatch } from '../../components/color-swatch'
import { Menu, MenuSubmenuList, Modal, useContextMenu, type MenuItem } from '../../components/overlay'

import { treeIndent, type MoveMenuFolder } from '../../lib/tree'
import { FolderColorMenu, FolderIconMenu } from "@/features/folders/FolderAppearanceMenus"
import { FolderMoveMenu } from "@/features/folders/FolderMoveMenu"
import { folderMoveExclusions } from '../../lib/folders'
import { ORGANIZER_COLORS, organizerColorLabel } from '@shared/organizer-colors'
import { LIMITS } from '@shared/constants'
import { copyText } from '../../lib/clipboard'
import { useUi } from '../../store/ui'
import type { ScriptFolder, ScriptTag } from '@shared/scriptshub/types'
import { TagColorMenu } from './tag-color-menu'
import type { NameDialogState } from './sidebar-shared'
import { SNIPPET_DRAG, FOLDER_DRAG } from './sidebar-shared'

export function toggleSet(current: Set<string>, id: string): Set<string> {
  const next = new Set(current)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  return next
}

export interface FolderTreeNode {
  folder: ScriptFolder
  children: FolderTreeNode[]
}

export function buildFolderTree(folders: readonly ScriptFolder[]): FolderTreeNode[] {
  const byParent = new Map<string | null, ScriptFolder[]>()
  for (const folder of folders) {
    const siblings = byParent.get(folder.parentId) ?? []
    siblings.push(folder)
    byParent.set(folder.parentId, siblings)
  }
  const build = (parentId: string | null): FolderTreeNode[] => (byParent.get(parentId) ?? [])
    .map((folder) => ({ folder, children: build(folder.id) }))
  return build(null)
}

export function FolderNode({
  node, depth, siblings, index, parent, expanded, moveTree, notebookFolders,
  onToggle, activeId, onChoose, onNew, onRename, onStyle, onDelete, onMove, onArrange, onNewSnippet, onCopyPath, onDropSnippet,
}: {
  node: FolderTreeNode
  depth: number
  siblings: readonly ScriptFolder[]
  index: number
  parent: FolderTreeNode | null
  expanded: Set<string>
  moveTree: readonly MoveMenuFolder[]
  notebookFolders: ReturnType<typeof asNotebookFolders>
  onToggle: (id: string) => void
  activeId: string | null
  onChoose: (id: string | null) => void
  onNew: (parentId: string) => void
  onRename: (folder: ScriptFolder) => void
  onStyle: (folder: ScriptFolder, patch: { color?: string | null; icon?: string | null }) => void
  onDelete: (folder: ScriptFolder, childCount?: number) => void
  onMove: (folderId: string, parentId: string | null, position?: number) => Promise<void>
  onArrange: (orderedIds: readonly string[]) => Promise<void>
  onNewSnippet: (folderId: string) => void
  onCopyPath: (folder: ScriptFolder) => void
  onDropSnippet: (snippetId: string, folderId: string) => Promise<void>
}) {
  const menu = useContextMenu()
  const [over, setOver] = useState(false)
  const anchorLabel = t('scriptshub.common.more')
  const isOpen = expanded.has(node.folder.id)
  const hasChildren = node.children.length > 0
  const canCreateChild = depth + 1 < LIMITS.folderDepthMax
  const orderedIds = siblings.map((folder) => folder.id)
  const sortByName = () => siblings.toSorted((left, right) => left.name.localeCompare(right.name))
    .map((folder) => folder.id)
  const swap = (from: number, to: number) => {
    const next = [...orderedIds]
    const [moving] = next.splice(from, 1)
    if (!moving) return next
    next.splice(to, 0, moving)
    return next
  }
  const items: MenuItem[] = [
    { id: 'rename', label: t('scriptshub.common.rename'), icon: <Pencil size={13} aria-hidden="true" />, combo: 'F2', onSelect: () => onRename(node.folder) },
    { id: 'new-snippet', label: t('scriptshub.menu.new_snippet'), icon: <FilePlus2 size={13} aria-hidden="true" />, onSelect: () => onNewSnippet(node.folder.id) },
    {
      id: 'new',
      label: t('scriptshub.sidebar.new_subfolder'),
      icon: <FolderPlus size={13} aria-hidden="true" />,
      disabled: !canCreateChild,
      reason: canCreateChild ? undefined : t('scriptshub.sidebar.reason_depth'),
      onSelect: () => onNew(node.folder.id),
    },
    {
      id: 'color',
      label: t('folders.color'),
      icon: <Palette size={13} aria-hidden="true" />,
      separatorBefore: true,
      submenu: ({ closeMenu }) => (
        <FolderColorMenu color={node.folder.color} onSelectColor={(color) => {
          onStyle(node.folder, { color })
          closeMenu()
        }} />
      ),
    },
    {
      id: 'icon',
      label: t('folders.icon'),
      icon: <Smile size={13} aria-hidden="true" />,
      submenu: ({ closeMenu }) => (
        <FolderIconMenu icon={node.folder.icon} onSelectIcon={(icon) => {
          onStyle(node.folder, { icon })
          closeMenu()
        }} />
      ),
    },
    {
      id: 'move-to',
      label: t('folders.move_to'),
      icon: <FolderInput size={13} aria-hidden="true" />,
      separatorBefore: true,
      submenu: ({ closeMenu }) => (
        <FolderMoveMenu
          tree={moveTree}
          subject={toMoveFolder(node)}
          currentParentId={node.folder.parentId}
          excludedIds={folderMoveExclusions(notebookFolders, node.folder.id)}
          onSelect={(parentId) => {
            void onMove(node.folder.id, parentId)
            closeMenu()
          }}
        />
      ),
    },
    {
      id: 'arrange',
      label: t('folders.group_arrange'),
      icon: <ArrowUpDown size={13} aria-hidden="true" />,
      separatorBefore: true,
      submenu: ({ closeMenu }) => (
        <MenuSubmenuList label={t('folders.group_arrange')} items={[
          {
            id: 'move-earlier',
            label: t('sidebar.move_earlier'),
            icon: <ArrowUp size={13} aria-hidden="true" />,
            disabled: index <= 0,
            reason: index <= 0 ? t('scriptshub.sidebar.reason_first') : undefined,
            onSelect: () => { void onArrange(swap(index, index - 1)); closeMenu() },
          },
          {
            id: 'move-later',
            label: t('sidebar.move_later'),
            icon: <ArrowDown size={13} aria-hidden="true" />,
            disabled: index >= siblings.length - 1,
            reason: index >= siblings.length - 1 ? t('scriptshub.sidebar.reason_last') : undefined,
            onSelect: () => { void onArrange(swap(index, index + 1)); closeMenu() },
          },
          {
            id: 'move-out',
            label: t('sidebar.move_out_one_level'),
            icon: <CornerUpLeft size={13} aria-hidden="true" />,
            disabled: !parent,
            reason: parent ? undefined : t('scriptshub.sidebar.reason_top_level'),
            onSelect: () => {
              if (parent) void onMove(node.folder.id, parent.folder.parentId, parent.folder.position + 1)
              closeMenu()
            },
          },
          {
            id: 'sort',
            label: t('folders.sort_by_name'),
            icon: <SortAsc size={13} aria-hidden="true" />,
            separatorBefore: true,
            disabled: siblings.length < 2,
            reason: siblings.length < 2 ? t('scriptshub.sidebar.reason_only_sibling') : undefined,
            onSelect: () => { void onArrange(sortByName()); closeMenu() },
          },
        ]} />
      ),
    },
    { id: 'copy-path', label: t('scriptshub.menu.copy_folder_path'), icon: <Copy size={13} aria-hidden="true" />, separatorBefore: true, onSelect: () => onCopyPath(node.folder) },
    {
      id: 'delete',
      label: t('scriptshub.common.delete'),
      icon: <Trash2 size={13} aria-hidden="true" />,
      tone: 'danger',
      separatorBefore: true,
      onSelect: () => onDelete(node.folder, node.children.length),
    },
  ]
  return (
    <div>
      <div
        data-scriptshub-folder-row
        draggable
        onDragStart={(event) => {
          if (!(event.target as HTMLElement).closest('[data-scriptshub-snippet-drag]')) {
            event.dataTransfer.setData(FOLDER_DRAG, node.folder.id)
            event.dataTransfer.effectAllowed = 'move'
          }
        }}
        onDragOver={(event) => {
          if (!event.dataTransfer.types.includes(FOLDER_DRAG) && !event.dataTransfer.types.includes(SNIPPET_DRAG)) return
          event.preventDefault()
          event.stopPropagation()
          event.dataTransfer.dropEffect = 'move'
          setOver(true)
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false)
        }}
        onDrop={(event) => {
          event.preventDefault()
          event.stopPropagation()
          setOver(false)
          const folderId = event.dataTransfer.getData(FOLDER_DRAG)
          if (folderId) {
            if (folderId !== node.folder.id) void onMove(folderId, node.folder.id)
            return
          }
          const snippetId = event.dataTransfer.getData(SNIPPET_DRAG)
          if (snippetId) void onDropSnippet(snippetId, node.folder.id)
        }}
        className={cn(
          'group relative flex h-10 items-center gap-1 rounded-[var(--r-md)] pr-1 md:h-[28px]',
          activeId === node.folder.id ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
          over && 'ring-1 ring-[var(--accent)] bg-[var(--accent-soft)]',
        )}
        style={{ paddingLeft: treeIndent(depth) }}
      >
        <button
          type="button"
          aria-label={isOpen ? t('scriptshub.sidebar.collapse') : t('scriptshub.sidebar.expand')}
          aria-expanded={hasChildren ? isOpen : undefined}
          disabled={!hasChildren}
          onClick={(event) => {
            event.stopPropagation()
            onToggle(node.folder.id)
          }}
          className={cn('flex size-6 shrink-0 items-center justify-center text-[var(--text-quaternary)]', isOpen && 'rotate-90', !hasChildren && 'invisible')}
        >
          <ChevronRight size={11} aria-hidden="true" />
        </button>
        {node.folder.icon
          ? <span aria-hidden="true" className="flex size-4 shrink-0 items-center justify-center text-[length:var(--text-13)] leading-none" style={{ color: node.folder.color ?? undefined }}>{node.folder.icon}</span>
          : <FolderClosed size={13} aria-hidden="true" style={{ color: node.folder.color ?? 'var(--text-tertiary)' }} />}
        <button
          type="button"
          onClick={() => onChoose(node.folder.id)}
          onDoubleClick={() => onRename(node.folder)}
          onContextMenu={(event) => {
            event.preventDefault()
            menu.onContextMenu(event)
          }}
          onKeyDown={(event) => {
            if (event.key === 'F2') {
              event.preventDefault()
              onRename(node.folder)
            }
            if (event.key === 'Delete') {
              event.preventDefault()
              onDelete(node.folder, node.children.length)
            }
          }}
          className="min-w-0 flex-1 truncate py-1 text-left text-[length:var(--text-12)] font-medium"
        >
          {node.folder.name}
        </button>
        {node.folder.snippetCount > 0 && (
          <span className="tabular shrink-0 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{node.folder.snippetCount}</span>
        )}
        <IconButton
          label={anchorLabel}
          size="xs"
          onClick={(event) => {
            event.stopPropagation()
            menu.close()
            menu.onContextMenu(event)
          }}
          className="opacity-100 md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
        >
          <MoreHorizontal size={12} aria-hidden="true" />
        </IconButton>
      </div>
      {isOpen && node.children.map((child, childIndex) => (
        <FolderNode
          key={child.folder.id}
          node={child}
          depth={depth + 1}
          siblings={node.children.map((entry) => entry.folder)}
          index={childIndex}
          parent={node}
          expanded={expanded}
          moveTree={moveTree}
          notebookFolders={notebookFolders}
          onToggle={onToggle}
          activeId={activeId}
          onChoose={onChoose}
          onNew={onNew}
          onRename={onRename}
          onStyle={onStyle}
          onDelete={onDelete}
          onMove={onMove}
          onArrange={onArrange}
          onNewSnippet={onNewSnippet}
          onCopyPath={onCopyPath}
          onDropSnippet={onDropSnippet}
        />
      ))}
      {menu.point && <Menu anchor={menu.point} open onClose={menu.close} items={items} />}
    </div>
  )
}

export function toMoveFolder(node: FolderTreeNode): MoveMenuFolder {
  return {
    id: node.folder.id,
    name: node.folder.name,
    icon: node.folder.icon,
    color: node.folder.color,
    directNotes: node.folder.snippetCount,
    children: node.children.map(toMoveFolder),
  }
}

export interface TagTreeNode {
  tag: ScriptTag
  children: TagTreeNode[]
}

export function buildTagTree(tags: readonly ScriptTag[]): TagTreeNode[] {
  const byParent = new Map<string | null, ScriptTag[]>()
  for (const tag of tags) {
    const siblings = byParent.get(tag.parentId) ?? []
    siblings.push(tag)
    byParent.set(tag.parentId, siblings)
  }
  const build = (parentId: string | null): TagTreeNode[] => (byParent.get(parentId) ?? [])
    .map((tag) => ({ tag, children: build(tag.id) }))
  return build(null)
}

export function TagNode({
  node, depth = 0, expanded, onToggle, activeId, onChoose, onNew, onRename, onStyle, onMove, onDelete,
}: {
  node: TagTreeNode
  depth?: number
  expanded: Set<string>
  onToggle: (id: string) => void
  activeId: string | null
  onChoose: (id: string) => void
  onNew: (parentId: string) => void
  onRename: (tag: ScriptTag) => void
  onStyle: (tag: ScriptTag, patch: { color?: string | null }) => void
  onMove: (tag: ScriptTag) => void
  onDelete: (tag: ScriptTag) => void
}) {
  const menu = useContextMenu()
  const isOpen = expanded.has(node.tag.id)
  // The notebook's own order: rename, the child action, then the reading actions, the colour board,
  // and the destructive row behind a separator. What has no ScriptsHub counterpart — pinning a tag,
  // excluding it from search, removing it from one note, opening a tag page — has no field or surface
  // here, so it is left out rather than rendered dead.
  const items: MenuItem[] = [
    { id: 'rename', label: t('scriptshub.common.rename'), icon: <Pencil size={13} aria-hidden="true" />, combo: 'F2', onSelect: () => onRename(node.tag) },
    { id: 'new', label: t('scriptshub.sidebar.new_subtag'), icon: <Plus size={13} aria-hidden="true" />, onSelect: () => onNew(node.tag.id) },
    { id: 'move', label: t('scriptshub.menu.move_tag'), icon: <FolderInput size={13} aria-hidden="true" />, onSelect: () => onMove(node.tag) },
    { id: 'filter', label: t('scriptshub.tag.filter'), icon: <Tag size={13} aria-hidden="true" />, separatorBefore: true, onSelect: () => onChoose(node.tag.id) },
    { id: 'copy', label: t('scriptshub.tag.copy_name'), icon: <Copy size={13} aria-hidden="true" />, onSelect: () => {
      void copyText(`#${node.tag.name}`).then((ok) => {
        useUi.getState().toast({ title: ok ? t('scriptshub.tag.copied') : t('scriptshub.common.copy_failed'), tone: ok ? 'success' : 'danger' })
      })
    } },
    {
      id: 'color',
      label: t('scriptshub.tag.color'),
      icon: <Palette size={13} aria-hidden="true" />,
      separatorBefore: true,
      submenu: ({ closeMenu }) => (
        <TagColorMenu color={node.tag.color} onSelectColor={(color) => {
          onStyle(node.tag, { color })
          closeMenu()
        }} />
      ),
    },
    { id: 'delete', label: t('scriptshub.common.delete'), icon: <Trash2 size={13} aria-hidden="true" />, tone: 'danger', separatorBefore: true, onSelect: () => onDelete(node.tag) },
  ]
  return (
    <div>
      <div
        className={cn(
          'group flex h-9 items-center gap-1.5 rounded-[var(--r-md)] px-2 md:h-[26px]',
          activeId === node.tag.id ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
        )}
        style={{ paddingLeft: treeIndent(depth) }}
      >
        <button
          type="button"
          aria-label={isOpen ? t('scriptshub.sidebar.collapse') : t('scriptshub.sidebar.expand')}
          aria-expanded={node.children.length ? isOpen : undefined}
          disabled={node.children.length === 0}
          onClick={(event) => {
            event.stopPropagation()
            onToggle(node.tag.id)
          }}
          className={cn('flex size-6 shrink-0 items-center justify-center text-[var(--text-quaternary)]', isOpen && 'rotate-90', node.children.length === 0 && 'invisible')}
        >
          <ChevronRight size={10} aria-hidden="true" />
        </button>
        <Tag size={12} aria-hidden="true" style={{ color: node.tag.color ?? 'var(--text-tertiary)' }} />
        <button
          type="button"
          onClick={() => onChoose(node.tag.id)}
          onContextMenu={(event) => {
            event.preventDefault()
            menu.onContextMenu(event)
          }}
          onKeyDown={(event) => {
            if (event.key === 'F2') {
              event.preventDefault()
              onRename(node.tag)
            }
            if (event.key === 'Delete') {
              event.preventDefault()
              onDelete(node.tag)
            }
          }}
          className="min-w-0 flex-1 truncate text-left text-[length:var(--text-11-5)]"
        >
          {node.tag.name}
        </button>
        {node.tag.snippetCount > 0 && (
          <span className="tabular shrink-0 text-[length:var(--text-10)] text-[var(--text-quaternary)]">{node.tag.snippetCount}</span>
        )}
        <IconButton
          label={t('scriptshub.common.more')}
          size="xs"
          onClick={(event) => {
            event.stopPropagation()
            menu.close()
            menu.onContextMenu(event)
          }}
          className="opacity-100 md:opacity-0 md:group-hover:opacity-100"
        >
          <MoreHorizontal size={11} aria-hidden="true" />
        </IconButton>
      </div>
      {isOpen && node.children.map((child) => (
        <TagNode
          key={child.tag.id}
          node={child}
          depth={depth + 1}
          expanded={expanded}
          onToggle={onToggle}
          activeId={activeId}
          onChoose={onChoose}
          onNew={onNew}
          onRename={onRename}
          onStyle={onStyle}
          onMove={onMove}
          onDelete={onDelete}
        />
      ))}
      {menu.point && <Menu anchor={menu.point} open onClose={menu.close} items={items} />}
    </div>
  )
}

export function NameDialog({ state, saving, onChange, onClose, onSubmit }: {
  state: NameDialogState | null
  saving: boolean
  onChange: (state: NameDialogState | null) => void
  onClose: () => void
  onSubmit: () => void
}) {
  const title = state
    ? state.mode === 'create'
      ? state.kind === 'folder' ? t('scriptshub.dialog.new_folder') : t('scriptshub.dialog.new_tag')
      : state.kind === 'folder' ? t('scriptshub.dialog.rename_folder') : t('scriptshub.dialog.rename_tag')
    : ''
  const nameLabel = state?.kind === 'folder' ? t('scriptshub.dialog.folder_name') : t('scriptshub.dialog.tag_name')
  return (
    <Modal
      open={state !== null}
      onClose={onClose}
      title={title}
      width={420}
      footer={(
        <>
          <Button variant="ghost" onClick={onClose}>{t('scriptshub.common.cancel')}</Button>
          <Button variant="primary" loading={saving} disabled={!state?.name.trim()} onClick={onSubmit}>
            {t('scriptshub.common.save')}
          </Button>
        </>
      )}
    >
      {state && (
        <div className="space-y-3">
          <label className="block space-y-1.5">
            <span className="text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)]">{nameLabel}</span>
            <Input
              autoFocus
              value={state.name}
              onChange={(event) => onChange({ ...state, name: event.target.value })}
              onKeyDown={(event) => commitOnEnter(event, onSubmit)}
              placeholder={state.kind === 'folder' ? t('scriptshub.dialog.folder_placeholder') : t('scriptshub.dialog.tag_placeholder')}
            />
          </label>
          <div className="space-y-2">
            <p className="text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)]">{t('scriptshub.dialog.color')}</p>
            <div role="group" aria-label={t('scriptshub.dialog.color')} className="grid grid-cols-8 gap-1.5">
              <Swatch
                color={null}
                label={t('folders.no_color')}
                active={!state.color}
                onPick={() => onChange({ ...state, color: null })}
                icon={<Hash size={13} />}
              />
              {ORGANIZER_COLORS.map((value) => (
                <Swatch
                  key={value}
                  color={value}
                  label={organizerColorLabel(value, t)}
                  active={state.color === value}
                  background={value}
                  onPick={() => onChange({ ...state, color: value })}
                />
              ))}
            </div>
            <div className="flex items-center gap-2">
              <ColorWellField
                value={state.color}
                label={t('scriptshub.dialog.color')}
                onChange={(color) => onChange({ ...state, color })}
              />
              <span className="min-w-0 truncate text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">
                {state.color ? organizerColorLabel(state.color, t) : t('scriptshub.tag.color_auto')}
              </span>
            </div>
          </div>
        </div>
      )}
    </Modal>
  )
}

/**
 * A folder list in the notebook's own `Folder` shape, so the shared picker and the move menu accept
 * script folders without a second implementation of the path logic.
 */
export function asNotebookFolders(folders: readonly ScriptFolder[]) {
  return folders.map((folder) => ({
    id: folder.id,
    parentId: folder.parentId,
    name: folder.name,
    icon: folder.icon,
    color: folder.color,
    position: folder.position,
    createdAt: folder.createdAt,
    updatedAt: folder.updatedAt,
    noteCount: folder.snippetCount,
  }))
}

