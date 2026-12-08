import {
  ArrowDown,
  ArrowUp,
  Copy,
  CornerDownRight,
  FolderPlus,
  Globe,
  Pencil,
  Play,
  Radio,
  Settings2,
  Star,
  Terminal,
  Trash2,
  Webhook,
} from 'lucide-react'
import type { CollectionNode, RequestKind } from '@shared/development/api-tester/types'
import { MenuSubmenuList, type MenuItem, type MenuSubmenuContext } from '../../../../components/overlay'
import { t } from '../../../../lib/i18n'

/** The folder targets a row may be moved into; the caller filters out its own subtree. */
interface MoveTarget {
  id: string
  label: string
}

/**
 * The row's "more actions" menu, built from the row's data rather than held in its state.
 *
 * It is a function instead of a component because both the kebab button and the context menu render
 * the same list; the row keeps one copy and hands it to both.
 */
export function collectionMenuItems({
  node,
  isFolder,
  siblings,
  siblingIndex,
  moveTargets,
  onStartRename,
  onAdd,
  onDuplicate,
  onDelete,
  onMove,
  onReorder,
  onRunCollection,
  onExportCurl,
  onToggleFavorite,
  onFolderSettings,
}: {
  node: CollectionNode
  isFolder: boolean
  /** The node's siblings in the complete tree, so moves see rows a filter hides. */
  siblings: readonly CollectionNode[]
  siblingIndex: number
  moveTargets: readonly MoveTarget[]
  onStartRename: () => void
  onAdd: (kind: RequestKind | 'folder', parentId: string | null) => void
  onDuplicate: (id: string) => void
  onDelete: (id: string) => void
  onMove: (id: string, parentId: string | null) => void
  onReorder: (parentId: string | null, orderedIds: string[]) => void
  onRunCollection: (folder: CollectionNode) => void
  onExportCurl: (folder: CollectionNode) => void
  onToggleFavorite: (id: string) => void
  onFolderSettings: (folder: CollectionNode) => void
}): MenuItem[] {
  const moveSibling = (delta: -1 | 1) => {
    const target = siblings[siblingIndex + delta]
    if (!target) return
    const ids = siblings.map((entry) => entry.id)
    const [moving] = ids.splice(siblingIndex, 1)
    ids.splice(siblingIndex + delta, 0, moving!)
    onReorder(node.parentId, ids)
  }

  const moveSubmenu = ({ closeMenu }: MenuSubmenuContext) => {
    const items: MenuItem[] = [
      {
        id: 'move-root',
        label: t('development.apitester.root'),
        onSelect: () => {
          onMove(node.id, null)
          closeMenu()
        },
      },
      ...moveTargets.map((target) => ({
        id: `move-${target.id}`,
        label: target.label,
        onSelect: () => {
          onMove(node.id, target.id)
          closeMenu()
        },
      })),
    ]
    return <MenuSubmenuList label={t('development.apitester.move_to')} items={items} />
  }

  const items: MenuItem[] = []
  if (isFolder) {
    items.push(
      { id: 'add-rest', label: t('development.apitester.new_rest'), icon: <Globe size={14} />, onSelect: () => onAdd('rest', node.id) },
      { id: 'add-graphql', label: t('development.apitester.new_graphql'), icon: <Webhook size={14} />, onSelect: () => onAdd('graphql', node.id) },
      { id: 'add-websocket', label: t('development.apitester.new_websocket'), icon: <Radio size={14} />, onSelect: () => onAdd('websocket', node.id) },
      { id: 'add-folder', label: t('development.apitester.new_folder'), icon: <FolderPlus size={14} />, onSelect: () => onAdd('folder', node.id) },
      { id: 'run', label: t('development.apitester.run_collection'), icon: <Play size={14} />, separatorBefore: true, onSelect: () => onRunCollection(node) },
      { id: 'export-curl', label: t('development.apitester.export_curl'), icon: <Terminal size={14} />, onSelect: () => onExportCurl(node) },
      { id: 'folder-settings', label: t('development.apitester.folder_settings'), icon: <Settings2 size={14} />, onSelect: () => onFolderSettings(node) },
    )
  }
  items.push({
    id: 'rename',
    label: t('development.apitester.rename'),
    icon: <Pencil size={14} />,
    separatorBefore: isFolder,
    onSelect: onStartRename,
  })
  items.push({
    id: 'favorite',
    label: node.favorite
      ? t('development.apitester.unfavorite')
      : t('development.apitester.favorite'),
    icon: <Star size={14} className={node.favorite ? 'fill-current' : undefined} />,
    onSelect: () => onToggleFavorite(node.id),
  })
  items.push({
    id: 'duplicate',
    label: t('development.apitester.duplicate'),
    icon: <Copy size={14} />,
    onSelect: () => onDuplicate(node.id),
  })
  items.push(
    {
      id: 'move-up',
      label: t('development.apitester.move_up'),
      icon: <ArrowUp size={14} />,
      disabled: siblingIndex <= 0,
      onSelect: () => moveSibling(-1),
    },
    {
      id: 'move-down',
      label: t('development.apitester.move_down'),
      icon: <ArrowDown size={14} />,
      disabled: siblingIndex < 0 || siblingIndex >= siblings.length - 1,
      onSelect: () => moveSibling(1),
    },
  )
  items.push({
    id: 'move',
    label: t('development.apitester.move_to'),
    icon: <CornerDownRight size={14} />,
    submenu: moveSubmenu,
  })
  items.push({
    id: 'delete',
    label: t('development.apitester.delete'),
    icon: <Trash2 size={14} />,
    tone: 'danger',
    separatorBefore: true,
    onSelect: () => onDelete(node.id),
  })
  return items
}
