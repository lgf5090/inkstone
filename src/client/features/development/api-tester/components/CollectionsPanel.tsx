import { memo, useEffect, useMemo, useRef, useState } from 'react'
import { FolderPlus, Globe, Plus, Radio, Star, Tag as TagIcon, Webhook, X } from 'lucide-react'
import type { CollectionNode, RequestKind } from '@shared/development/api-tester/types'
import { newApiTesterId } from '@shared/development/api-tester/ids'
import { defaultRequest, defaultWs } from '@shared/development/api-tester/state'
import type { MenuItem } from '../../../../components/overlay'
import { Menu, confirm } from '../../../../components/overlay'
import { IconButton } from '../../../../components/primitives'
import { t } from '../../../../lib/i18n'
import { useApiTesterStore } from '../store'
import { childrenOf, collectionMatches, collectionNodesOf, filterByTag, filterFavorites, subtreeIds, tagCounts } from '../lib/tree'
import type { CollectionDragState } from '../lib/collection-drag'
import { activeVariables, tagPath } from '../lib/variables'
import { collectionCurlScript, curlExportFileName } from '../lib/curl-export'
import { downloadBlob } from '../lib/download'
import { CollectionRow, type CollectionFolderOption } from './CollectionRow'
import { CollectionsTagSection } from './CollectionsTagSection'
import { FolderSettingsDialog } from './FolderSettingsDialog'
import { SearchField } from './SearchField'
import { TagManagerDialog } from './TagManagerDialog'

function CollectionsPanelBase({
  compact,
  onOpenTagManager,
  onRunCollection,
  onRequestClose,
}: {
  compact: boolean
  onOpenTagManager: () => void
  onRunCollection: (folder: CollectionNode) => void
  onRequestClose?: () => void
}) {
  const nodes = useApiTesterStore((s) => collectionNodesOf(s.state.nodes))
  const tags = useApiTesterStore((s) => s.state.tags)
  const activeId = useApiTesterStore((s) => s.activeId)
  const openTab = useApiTesterStore((s) => s.openTab)
  const updateNode = useApiTesterStore((s) => s.updateNode)
  const addNode = useApiTesterStore((s) => s.addNode)
  const deleteNode = useApiTesterStore((s) => s.deleteNode)
  const duplicateNode = useApiTesterStore((s) => s.duplicateNode)
  const moveNode = useApiTesterStore((s) => s.moveNode)
  const reorderNodes = useApiTesterStore((s) => s.reorderNodes)
  const addTag = useApiTesterStore((s) => s.addTag)
  const updateTag = useApiTesterStore((s) => s.updateTag)
  const deleteTag = useApiTesterStore((s) => s.deleteTag)

  const [search, setSearch] = useState('')
  const [activeTagId, setActiveTagId] = useState<string | null>(null)
  const [favoritesOnly, setFavoritesOnly] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [renameTarget, setRenameTarget] = useState<string | null>(null)
  const [tagManagerOpen, setTagManagerOpen] = useState(false)
  const [settingsFolderId, setSettingsFolderId] = useState<string | null>(null)
  const [addOpen, setAddOpen] = useState(false)
  const addRef = useRef<HTMLButtonElement>(null)
  const dragState = useRef<CollectionDragState>({ sourceId: null, overId: null, position: 'after' })

  const matchedIds = useMemo(
    () => (search.trim() ? collectionMatches(nodes, search) : null),
    [nodes, search],
  )
  const tagFilter = useMemo(
    () => (activeTagId ? filterByTag(nodes, activeTagId, tags) : null),
    [nodes, activeTagId, tags],
  )
  const favoriteFilter = useMemo(
    () => (favoritesOnly ? filterFavorites(nodes) : null),
    [favoritesOnly, nodes],
  )
  const visibleNodes = useMemo(() => {
    let list: readonly CollectionNode[] = nodes
    if (tagFilter) list = tagFilter.visibleNodes
    if (favoriteFilter) {
      const keep = new Set(favoriteFilter.visibleNodes.map((node) => node.id))
      list = list.filter((node) => keep.has(node.id))
    }
    if (matchedIds) list = list.filter((node) => matchedIds.has(node.id))
    return list
  }, [nodes, matchedIds, tagFilter, favoriteFilter])
  const roots = useMemo(() => childrenOf(visibleNodes, null), [visibleNodes])
  // One row answers to Tab; the rest are reached with the arrow keys. The active request is the
  // natural one, and the first row actually drawn takes over when it is not — a row inside a collapsed
  // folder is in the tree but not on screen, so it cannot hold the caret.
  const drawnIds = useMemo(() => {
    const ids: string[] = []
    const walk = (parentId: string | null) => {
      for (const node of childrenOf(visibleNodes, parentId)) {
        ids.push(node.id)
        if (node.type === 'folder' && expanded.has(node.id)) walk(node.id)
      }
    }
    walk(null)
    return ids
  }, [visibleNodes, expanded])
  const tabbableId = activeId && drawnIds.includes(activeId) ? activeId : (drawnIds[0] ?? null)

  const autoExpandIds = useMemo(() => {
    const ids = new Set<string>()
    if (matchedIds) for (const id of matchedIds) ids.add(id)
    if (tagFilter) for (const id of tagFilter.autoExpandIds) ids.add(id)
    if (favoriteFilter) for (const id of favoriteFilter.autoExpandIds) ids.add(id)
    return ids
  }, [matchedIds, tagFilter, favoriteFilter])

  useEffect(() => {
    if (autoExpandIds.size === 0) return
    setExpanded((previous) => {
      let changed = false
      const next = new Set(previous)
      for (const id of autoExpandIds) {
        if (!next.has(id)) {
          next.add(id)
          changed = true
        }
      }
      return changed ? next : previous
    })
  }, [autoExpandIds])

  useEffect(() => {
    if (activeTagId && !tags.some((tag) => tag.id === activeTagId)) setActiveTagId(null)
  }, [activeTagId, tags])

  const counts = useMemo(() => tagCounts(tags, nodes), [tags, nodes])
  const folderOptions = useMemo(() => {
    const options: CollectionFolderOption[] = []
    const walk = (parentId: string | null, prefix: string) => {
      for (const node of childrenOf(nodes, parentId)) {
        if (node.type !== 'folder') continue
        const label = prefix ? `${prefix} / ${node.name}` : node.name
        options.push({ id: node.id, label })
        walk(node.id, label)
      }
    }
    walk(null, '')
    return options
  }, [nodes])

  const filtering = Boolean(search.trim() || activeTagId || favoritesOnly)
  const activeTag = activeTagId ? tags.find((tag) => tag.id === activeTagId) : undefined

  const toggle = (id: string) => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const selectRequest = (id: string) => {
    openTab(id)
    if (compact) onRequestClose?.()
  }

  const add = (kind: RequestKind | 'folder', parentId: string | null) => {
    const order = childrenOf(nodes, parentId).reduce((max, node) => Math.max(max, node.order), 0) + 1
    const id = newApiTesterId()
    const base = {
      id,
      name: t(
        kind === 'folder'
          ? 'development.apitester.new_folder_name'
          : kind === 'graphql'
            ? 'development.apitester.new_graphql_name'
            : kind === 'websocket'
              ? 'development.apitester.new_websocket_name'
              : 'development.apitester.new_request_name',
      ),
      parentId,
      order,
      tags: [],
      updatedAt: Date.now(),
    }
    if (kind === 'folder') {
      addNode({ ...base, type: 'folder' })
    } else if (kind === 'websocket') {
      addNode({ ...base, type: 'request', kind, ws: defaultWs() })
    } else {
      addNode({ ...base, type: 'request', kind, request: defaultRequest() })
    }
    setSearch('')
    setActiveTagId(null)
    if (parentId) setExpanded((previous) => new Set(previous).add(parentId))
    setRenameTarget(id)
  }

  const removeNode = async (id: string) => {
    const before = useApiTesterStore.getState().state.nodes
    const removed = subtreeIds(before, id)
    const ok = await confirm({
      title: t('development.apitester.delete_node_title'),
      description: t('development.apitester.delete_node_confirm', { count: removed.size }),
      tone: 'danger',
      confirmLabel: t('common.delete'),
      cancelLabel: t('common.cancel'),
    })
    if (!ok) return
    if (renameTarget === id) setRenameTarget(null)
    deleteNode(id)
  }

  const duplicate = (id: string) => duplicateNode(id, t('development.apitester.copy_suffix'))

  const exportCurl = (folder: CollectionNode) => {
    const snapshot = useApiTesterStore.getState()
    const script = collectionCurlScript(snapshot.state.nodes, folder, activeVariables(snapshot.state))
    downloadBlob(curlExportFileName(folder.name), new Blob([script], { type: 'text/x-shellscript' }))
  }

  const move = (id: string, parentId: string | null) => {
    moveNode(id, parentId)
    if (parentId) setExpanded((previous) => new Set(previous).add(parentId))
  }

  const openTagManager = () => {
    setTagManagerOpen(true)
    onOpenTagManager()
  }

  const addMenuItems: MenuItem[] = [
    { id: 'new-rest', label: t('development.apitester.new_rest'), icon: <Globe size={14} />, onSelect: () => add('rest', null) },
    { id: 'new-graphql', label: t('development.apitester.new_graphql'), icon: <Webhook size={14} />, onSelect: () => add('graphql', null) },
    { id: 'new-websocket', label: t('development.apitester.new_websocket'), icon: <Radio size={14} />, onSelect: () => add('websocket', null) },
    { id: 'new-folder', label: t('development.apitester.new_folder'), icon: <FolderPlus size={14} />, separatorBefore: true, onSelect: () => add('folder', null) },
  ]

  const emptyText = favoritesOnly
    ? t('development.apitester.no_favorites')
    : activeTagId
      ? t('development.apitester.no_requests_in_tag')
      : search.trim()
        ? t('development.apitester.no_match')
        : t('development.apitester.no_requests')

  return (
    <section className="flex h-full min-h-0 flex-col" aria-label={t('development.apitester.collections')} data-testid="collections-panel">
      <CollectionsTagSection
        tags={tags}
        counts={counts}
        activeTagId={activeTagId}
        onSelectTag={setActiveTagId}
        onOpenTagManager={openTagManager}
      />

      <div className="flex shrink-0 items-center gap-1 border-y border-[var(--border-subtle)] px-2 py-1.5">
        <Globe size={12} className="shrink-0 text-[var(--text-tertiary)]" aria-hidden="true" />
        <span className="min-w-0 flex-1 truncate text-[length:var(--text-11)] font-medium text-[var(--text-secondary)]">
          {t('development.apitester.collections')}
        </span>
        <IconButton
          size="xs"
          label={t('development.apitester.show_favorites')}
          aria-pressed={favoritesOnly}
          className={favoritesOnly ? 'text-[var(--warning)]' : undefined}
          onClick={() => setFavoritesOnly((value) => !value)}
        >
          <Star size={13} className={favoritesOnly ? 'fill-current' : undefined} />
        </IconButton>
        <IconButton
          ref={addRef}
          size="xs"
          label={t('development.apitester.new_request')}
          aria-haspopup="menu"
          aria-expanded={addOpen}
          onClick={() => setAddOpen((open) => !open)}
        >
          <Plus size={13} />
        </IconButton>
        <Menu
          anchor={addRef}
          open={addOpen}
          onClose={() => setAddOpen(false)}
          items={addMenuItems}
          align="end"
          width={190}
          label={t('development.apitester.new_request')}
        />
      </div>
      <div className="shrink-0 px-2 py-1">
        <SearchField value={search} onChange={setSearch} placeholder={t('development.apitester.search_requests')} />
        {activeTag && (
          <div className="flex items-center gap-1 pt-1 text-[length:var(--text-10-5)] text-[var(--text-tertiary)]">
            <TagIcon size={10} className="shrink-0" aria-hidden="true" />
            <span className="min-w-0 flex-1 truncate">{tagPath(tags, activeTag.id)}</span>
            <IconButton size="xs" label={t('development.apitester.clear')} onClick={() => setActiveTagId(null)}>
              <X size={10} />
            </IconButton>
          </div>
        )}
      </div>

      <div
        role="tree"
        aria-label={t('development.apitester.collections')}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1"
      >
        {roots.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-1.5 px-4 text-center text-[length:var(--text-11)] text-[var(--text-tertiary)]">
            <Globe size={26} className="opacity-30" aria-hidden="true" />
            <p>{emptyText}</p>
            <p className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('development.apitester.click_plus_to_create')}</p>
          </div>
        ) : (
          roots.map((node) => (
            <CollectionRow
              key={node.id}
              node={node}
              depth={0}
              nodes={visibleNodes}
              allNodes={nodes}
              folderOptions={folderOptions}
              activeId={activeId}
              expanded={expanded}
              compact={compact}
              filtering={filtering}
              renameTarget={renameTarget}
              dragState={dragState}
              onSelect={selectRequest}
              onToggle={toggle}
              onRename={(id, name) => updateNode(id, { name })}
              onRenameDone={(id) => setRenameTarget((current) => (current === id ? null : current))}
              onAdd={add}
              onDelete={removeNode}
              onDuplicate={duplicate}
              onMove={move}
              onReorder={(parentId, orderedIds) => reorderNodes(parentId, orderedIds)}
              onRunCollection={onRunCollection}
              onExportCurl={exportCurl}
              onToggleFavorite={(id) => updateNode(id, { favorite: !nodes.find((node) => node.id === id)?.favorite })}
              onFolderSettings={(folder) => setSettingsFolderId(folder.id)}
              tabbableId={tabbableId}
            />
          ))
        )}
      </div>

      <TagManagerDialog
        open={tagManagerOpen}
        onClose={() => setTagManagerOpen(false)}
        tags={tags}
        onAdd={addTag}
        onUpdate={updateTag}
        onDelete={deleteTag}
      />
      <FolderSettingsDialog folderId={settingsFolderId} onClose={() => setSettingsFolderId(null)} />
    </section>
  )
}

/**
 * The sidebar's callbacks only close/open panes; the panel's real data arrives through its own
 * store subscriptions. A parent re-render from typing in the request editor therefore must not
 * re-render the whole collection tree.
 */
export const CollectionsPanel = memo(CollectionsPanelBase, (previous, next) => previous.compact === next.compact)
