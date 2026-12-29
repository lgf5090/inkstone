import { useRef, useState, type DragEvent as ReactDragEvent, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react'
import { Archive, ChevronRight, FileText, FolderClosed, FolderPlus, Inbox, MoreHorizontal, Palette, Pencil, Send, Trash2 } from 'lucide-react'
import type { EmailFolder, EmailSystemFolder } from '@shared/email/model'
import { isEmailSystemFolder } from '@shared/email/model'
import { emailFolderDepthAllowed, emailFolderMoveAllowed, type EmailFolderNode } from '@shared/email/folders'
import { cn } from '../../lib/cn'
import { t } from '../../lib/i18n'
import { IconButton } from '../../components/primitives'
import { Menu, useContextMenu, type MenuItem } from '../../components/overlay'
import { treeIndent, treeItemProps, useTreeKeyboard, type MoveMenuFolder } from '../../lib/tree'
import { useDropState } from '../../lib/drop-state'
import { FolderColorMenu } from "@/features/folders/FolderAppearanceMenus"
import { FolderMoveMenu } from "@/features/folders/FolderMoveMenu"
import {
  dragLeftTarget,
  emailDragBlocked,
  hasEmailDrag,
  hasEmailFolderDrag,
  readEmailDrag,
  readEmailFolderDrag,
  setEmailDragImage,
  writeEmailFolderDrag,
} from './email-drag'
import { SYSTEM_FOLDER_LABEL_KEYS } from './format'

export const FOLDER_MENU_WIDTH = 184

export const FOLDER_ICONS: Record<EmailSystemFolder, typeof Inbox> = {
  inbox: Inbox,
  sent: Send,
  draft: FileText,
  archive: Archive,
  trash: Trash2,
  spam: Trash2,
}

export interface FolderTreeActions {
  folders: readonly EmailFolder[]
  activeFolderId: string | null
  expanded: ReadonlySet<string>
  forceOpen: boolean
  moveTree: MoveMenuFolder[]
  onToggle: (folderId: string) => void
  onSelect: (folderId: string) => void
  onNewChild: (folder: EmailFolder, label: string) => void
  onRename: (folder: EmailFolder) => void
  onColor: (folder: EmailFolder, color: string | null) => void
  onMove: (folder: EmailFolder, parentId: string | null) => void
  onDelete: (folder: EmailFolder) => void
  onDropMessages: (folderId: string, emailIds: string[]) => void
  onDropFolder: (folderId: string, parentId: string) => void
}

function moveExclusions(folders: readonly EmailFolder[], folderId: string): Set<string> {
  return new Set(
    folders
      .filter((candidate) => !emailFolderMoveAllowed(folders, folderId, candidate.id))
      .map((candidate) => candidate.id),
  )
}

export function FolderBranch({
  node,
  setSize,
  posInSet,
  actions,
}: {
  node: EmailFolderNode
  setSize: number
  posInSet: number
  actions: FolderTreeActions
}) {
  const menu = useContextMenu()
  const moreRef = useRef<HTMLButtonElement>(null)
  const [menuOpen, setMenuOpen] = useState(false)
  const [dropping, setDropping] = useDropState(false)
  const treeKeyDown = useTreeKeyboard()
  const folder = node.folder
  const systemId = isEmailSystemFolder(folder.id) ? folder.id : null
  const Icon = systemId ? FOLDER_ICONS[systemId] : FolderClosed
  const label = systemId ? t(SYSTEM_FOLDER_LABEL_KEYS[systemId]) : folder.name
  const hasChildren = node.children.length > 0
  const open = actions.forceOpen || actions.expanded.has(folder.id)
  const active = actions.activeFolderId === folder.id
  const childrenId = `email-folder-children-${folder.id}`
  const canCreateChild = emailFolderDepthAllowed(actions.folders, folder.id)
  const openMenuFromKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'ContextMenu' && !(event.key === 'F10' && event.shiftKey)) return
    event.preventDefault()
    setMenuOpen(false)
    const rect = event.currentTarget.getBoundingClientRect()
    menu.openAt({ x: rect.left + 12, y: rect.top + Math.min(rect.height / 2, 16) })
  }
  const openContextMenu = (event: ReactMouseEvent): void => {
    setMenuOpen(false)
    menu.onContextMenu(event)
  }
  const dragOver = (event: ReactDragEvent<HTMLDivElement>): void => {
    const acceptsMessages = hasEmailDrag(event.dataTransfer)
    const acceptsFolder = !systemId && hasEmailFolderDrag(event.dataTransfer)
    if (!acceptsMessages && !acceptsFolder) return
    event.preventDefault()
    event.stopPropagation()
    event.dataTransfer.dropEffect = 'move'
    setDropping(true)
  }
  const dragLeave = (event: ReactDragEvent<HTMLDivElement>): void => {
    if (dragLeftTarget(event.currentTarget, event.relatedTarget)) setDropping(false)
  }
  const drop = (event: ReactDragEvent<HTMLDivElement>): void => {
    const emailIds = readEmailDrag(event.dataTransfer)
    if (emailIds.length > 0) {
      event.preventDefault()
      event.stopPropagation()
      setDropping(false)
      actions.onDropMessages(folder.id, emailIds)
      return
    }
    const draggedId = readEmailFolderDrag(event.dataTransfer)
    if (!draggedId) return
    event.preventDefault()
    event.stopPropagation()
    setDropping(false)
    if (systemId || draggedId === folder.id) return
    actions.onDropFolder(draggedId, folder.id)
  }
  const startDrag = (event: ReactDragEvent<HTMLButtonElement>): void => {
    if (systemId || emailDragBlocked()) {
      event.preventDefault()
      return
    }
    writeEmailFolderDrag(event.dataTransfer, folder.id)
    setEmailDragImage(event.dataTransfer, event.currentTarget)
  }
  const items: MenuItem[] = [
    {
      id: 'new-child',
      label: t('email.folder.new_child'),
      icon: <FolderPlus size={13} />,
      disabled: !canCreateChild,
      onSelect: () => actions.onNewChild(folder, label),
    },
  ]
  if (!systemId) {
    items.push(
      { id: 'rename', label: t('email.folder.rename'), icon: <Pencil size={13} />, onSelect: () => actions.onRename(folder) },
      {
        id: 'color',
        label: t('folders.color'),
        icon: <Palette size={13} />,
        submenu: ({ closeMenu }) => (
          <FolderColorMenu
            color={folder.color}
            onSelectColor={(color) => {
              actions.onColor(folder, color)
              closeMenu()
            }}
          />
        ),
      },
      {
        id: 'move',
        label: t('email.folder.move'),
        icon: <FolderClosed size={13} />,
        submenu: ({ closeMenu }) => (
          <FolderMoveMenu
            tree={actions.moveTree}
            subject={{ id: folder.id, name: folder.name, children: [], directNotes: 0, color: folder.color }}
            currentParentId={folder.parentId}
            excludedIds={moveExclusions(actions.folders, folder.id)}
            rootLabel={t('email.folder.top_level')}
            onSelect={(parentId) => {
              actions.onMove(folder, parentId)
              closeMenu()
            }}
          />
        ),
      },
      { id: 'delete', label: t('email.folder.delete'), icon: <Trash2 size={13} />, tone: 'danger', separatorBefore: true, onSelect: () => actions.onDelete(folder) },
    )
  }
  return (
    <div
      {...treeItemProps({ level: node.depth + 1, expanded: hasChildren ? open : undefined, selected: active, setSize, posInSet })}
      onContextMenu={openContextMenu}
      onKeyDown={openMenuFromKeyboard}
    >
      <div
        className={cn(
          'group flex min-h-8 items-center gap-0.5 pr-0.5',
          dropping && 'ring-1 ring-[var(--accent)]',
        )}
        style={{ paddingLeft: treeIndent(node.depth) }}
        onDragOver={dragOver}
        onDragLeave={dragLeave}
        onDrop={drop}
      >
        {hasChildren ? (
          <button
            type="button"
            data-tree-toggle
            aria-expanded={open}
            aria-controls={childrenId}
            aria-label={t(open ? 'email.folder.collapse' : 'email.folder.expand', { name: label })}
            onClick={() => actions.onToggle(folder.id)}
            className="flex size-4 shrink-0 items-center justify-center rounded-[var(--r-xs)] text-[var(--text-quaternary)] hover:bg-[var(--bg-hover)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
          >
            <ChevronRight size={12} className={open ? 'rotate-90 transition-transform duration-[var(--dur-fast)]' : 'transition-transform duration-[var(--dur-fast)]'} />
          </button>
        ) : (
          <span aria-hidden="true" className="size-4 shrink-0" />
        )}
        <button
          type="button"
          data-tree-row
          data-email-folder-row={folder.id}
          draggable={!systemId}
          onDragStart={startDrag}
          onKeyDown={treeKeyDown}
          onClick={() => actions.onSelect(folder.id)}
          aria-current={active ? 'page' : undefined}
          className={cn(
            'flex min-h-8 min-w-0 flex-1 items-center gap-2 rounded-[var(--r-md)] px-2 text-left text-[length:var(--text-12-5)]',
            active
              ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
          )}
        >
          <span
            className="flex size-4 shrink-0 items-center justify-center"
            style={folder.color && !systemId ? { color: folder.color } : undefined}
          >
            <Icon size={systemId ? 14 : 13} aria-hidden="true" />
          </span>
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {(folder.unreadCount > 0 || folder.totalCount > 0) && (
            <span
              className={cn(
                'shrink-0 text-[length:var(--text-10-5)] tabular-nums',
                folder.unreadCount > 0 ? 'font-medium text-[var(--accent)]' : 'text-[var(--text-quaternary)]',
              )}
              aria-label={folder.unreadCount > 0
                ? t('email.folder.counts_unread', { total: folder.totalCount, unread: folder.unreadCount })
                : t('email.folder.counts_total', { total: folder.totalCount })}
            >
              {folder.unreadCount > 0 ? `${folder.unreadCount}/${folder.totalCount}` : folder.totalCount}
            </span>
          )}
        </button>
        <IconButton
          label={t('email.folder.more', { name: label })}
          size="xs"
          active={menuOpen}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={(event) => {
            menu.close()
            moreRef.current = event.currentTarget
            setMenuOpen(!menuOpen)
          }}
        >
          <MoreHorizontal size={12} />
        </IconButton>
      </div>
      <div id={childrenId} role={open ? 'group' : undefined}>
        {open && node.children.map((child, index) => (
          <FolderBranch
            key={child.folder.id}
            node={child}
            setSize={node.children.length}
            posInSet={index + 1}
            actions={actions}
          />
        ))}
      </div>
      <Menu anchor={moreRef} open={menuOpen} onClose={() => setMenuOpen(false)} items={items} width={FOLDER_MENU_WIDTH} label={t('email.folder.more_actions')} />
      {menu.point && <Menu anchor={menu.point} open onClose={menu.close} items={items} width={FOLDER_MENU_WIDTH} label={t('email.folder.more_actions')} />}
    </div>
  )
}
