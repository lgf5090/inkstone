import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { AlarmClock, ChevronsUpDown, Clock, Flag, PanelLeft, PanelLeftClose, PenLine, Plus, Search } from 'lucide-react'
import type { EmailFolder, EmailSystemFolder, EmailTag } from '@shared/email/model'
import { EMAIL_SIDEBAR_FOLDERS, isEmailSystemFolder } from '@shared/email/model'
import type { EmailSavedSearch } from '@shared/email/searches'
import {
  emailFolderDescendantIds,
  emailFolderMoveAllowed,
  emailFolderTree,
  type EmailFolderNode,
} from '@shared/email/folders'
import { cn } from '../../lib/cn'
import { t } from '../../lib/i18n'
import { isImeComposing } from '../../lib/ime'
import { Button, IconButton, SectionLabel } from '../../components/primitives'
import { FilterInput } from '../../components/FilterInput'
import { Tooltip, confirm, prompt } from '../../components/overlay'
import { compileQuery, queryKeeps, type Query } from '../../lib/query-match'
import { usePinyinVersion } from '../../lib/pinyin'
import { useExpandedSet, type MoveMenuFolder } from '../../lib/tree'
import { useUi } from '../../store/ui'
import { reportEmailFailure } from './email-org'
import { EmailTagSidebar } from './EmailTagSidebar'
import { EMAIL_SIDEBAR_PANEL_ID, EmailSidebarTabs, emailSidebarTabId, type EmailSidebarTab } from './EmailSidebarTabs'
import { FolderBranch, FOLDER_ICONS, type FolderTreeActions } from './FolderBranch'
import { SavedSearchList } from './SavedSearchList'
import { SYSTEM_FOLDER_LABEL_KEYS } from './format'
import type { EmailLoadStatus } from './store'

function placeholderSystemNode(id: EmailSystemFolder): EmailFolderNode {
  return {
    folder: { id, name: id, isDeletable: false, unreadCount: 0, totalCount: 0, parentId: null, color: null, sortOrder: 0 },
    depth: 0,
    children: [],
  }
}

function toMoveMenuTree(nodes: readonly EmailFolderNode[]): MoveMenuFolder[] {
  return nodes.map((node) => ({
    id: node.folder.id,
    name: node.folder.name,
    children: toMoveMenuTree(node.children),
    directNotes: 0,
    color: node.folder.color,
  }))
}

function folderLabel(folder: EmailFolder): string {
  return isEmailSystemFolder(folder.id) ? t(SYSTEM_FOLDER_LABEL_KEYS[folder.id]) : folder.name
}

function filterFolderNodes(nodes: readonly EmailFolderNode[], query: Query): EmailFolderNode[] {
  return nodes.flatMap((node) => {
    const children = filterFolderNodes(node.children, query)
    if (queryKeeps(query, folderLabel(node.folder))) return [node]
    return children.length ? [{ ...node, children }] : []
  })
}

function collectParentFolderIds(nodes: readonly EmailFolderNode[]): string[] {
  return nodes.flatMap((node) => node.children.length ? [node.folder.id, ...collectParentFolderIds(node.children)] : [])
}

export type EmailSystemSearch = 'important' | 'followup' | 'snoozed'

export function FolderSidebar({
  accountId,
  folders,
  activeFolderId,
  activeSystemSearch,
  onSelectSystemSearch,
  onSelect,
  onCreate,
  onRename,
  onColor,
  onMove,
  onDelete,
  onDropMessages,
  onDropTagMessages,
  tags,
  tagsStatus,
  tagsError,
  activeTagName,
  onSelectTag,
  onReloadTags,
  searches,
  searchesStatus,
  searchesError,
  activeSearchQuery,
  onSelectSearch,
  onSaveCurrentSearch,
  onRenameSearch,
  onDeleteSearch,
  onReloadSearches,
  onCompose,
  onClose,
  onCollapse,
  accountSwitcher,
  favoritesTab,
  contactsTab,
  groupsTab,
  footer,
}: {
  accountId: string
  folders: readonly EmailFolder[]
  activeFolderId: string | null
  activeSystemSearch: EmailSystemSearch | null
  onSelectSystemSearch: (query: string) => void
  onSelect: (folderId: string) => void
  onCreate: (name: string, parentId: string | null) => Promise<void>
  onRename: (folderId: string, name: string) => Promise<void>
  onColor: (folderId: string, color: string | null) => Promise<void>
  onMove: (folderId: string, parentId: string | null) => Promise<void>
  onDelete: (folderId: string) => Promise<void>
  onDropMessages: (folderId: string, emailIds: string[]) => void
  onDropTagMessages: (tag: EmailTag, emailIds: string[]) => void
  tags: readonly EmailTag[]
  tagsStatus: EmailLoadStatus
  tagsError: string | null
  activeTagName: string | null
  onSelectTag: (name: string) => void
  onReloadTags: () => Promise<void>
  searches: readonly EmailSavedSearch[]
  searchesStatus: EmailLoadStatus
  searchesError: string | null
  activeSearchQuery: string | null
  onSelectSearch: (query: string) => void
  onSaveCurrentSearch: () => void
  onRenameSearch: (searchId: string, name: string) => Promise<void>
  onDeleteSearch: (searchId: string) => Promise<void>
  onReloadSearches: () => Promise<void>
  onCompose: () => void
  onClose?: () => void
  onCollapse?: () => void
  accountSwitcher?: ReactNode
  favoritesTab?: ReactNode
  contactsTab?: ReactNode
  groupsTab?: ReactNode
  footer?: ReactNode
}) {
  const { expanded, toggle, setMany, setExpanded } = useExpandedSet()
  const [tab, setTab] = useState<EmailSidebarTab>('folders')
  const [folderQuery, setFolderQuery] = useState('')
  const [folderFilterOpen, setFolderFilterOpen] = useState(false)
  const pinyinVersion = usePinyinVersion()
  const compiledFolderQuery = useMemo(() => compileQuery(folderQuery), [folderQuery])
  const searchingFolders = Boolean(folderQuery.trim()) && !compiledFolderQuery.error
  const tree = useMemo(() => emailFolderTree(folders), [folders])
  const systemNodes = useMemo(
    () => EMAIL_SIDEBAR_FOLDERS.map((id) => tree.find((node) => node.folder.id === id) ?? placeholderSystemNode(id)),
    [tree],
  )
  const customFolders = useMemo(() => folders.filter((folder) => !isEmailSystemFolder(folder.id)), [folders])
  const nestedUnderSystem = useMemo(() => {
    const ids = new Set<string>()
    for (const id of EMAIL_SIDEBAR_FOLDERS) {
      for (const child of emailFolderDescendantIds(folders, id)) ids.add(child)
    }
    return ids
  }, [folders])
  const customRoots = useMemo(
    () => customFolders.filter((folder) => !nestedUnderSystem.has(folder.id)),
    [customFolders, nestedUnderSystem],
  )
  const customTree = useMemo(() => emailFolderTree(customRoots), [customRoots])
  const moveTree = useMemo(() => toMoveMenuTree(emailFolderTree(customFolders)), [customFolders])
  const shownSystemNodes = systemNodes
  const shownCustomTree = customTree
  const shownSearchTree = useMemo(
    () => searchingFolders ? filterFolderNodes(tree, compiledFolderQuery) : [],
    [compiledFolderQuery, pinyinVersion, searchingFolders, tree],
  )
  const treeParentIds = useMemo(() => collectParentFolderIds(tree), [tree])
  const allParentsExpanded = treeParentIds.length > 0 && treeParentIds.every((id) => expanded.has(id))
  const noFolderMatches = searchingFolders && shownSearchTree.length === 0

  useEffect(() => {
    if (!activeFolderId) return
    const byId = new Map(folders.map((folder) => [folder.id, folder]))
    const seen = new Set<string>([activeFolderId])
    const ancestors: string[] = []
    let current = byId.get(activeFolderId)
    while (current?.parentId && !seen.has(current.parentId)) {
      seen.add(current.parentId)
      ancestors.push(current.parentId)
      current = byId.get(current.parentId)
    }
    if (!ancestors.length) return
    setExpanded((previous) =>
      ancestors.every((id) => previous.has(id)) ? previous : new Set([...previous, ...ancestors]),
    )
  }, [activeFolderId, folders, setExpanded])

  const choose = (folderId: string): void => {
    onSelect(folderId)
    onClose?.()
  }

  const createIn = async (parentId: string | null, parentLabel: string): Promise<void> => {
    const name = await prompt({
      title: parentId ? t('email.folder.new_child') : t('email.folder.new_title'),
      description: parentId
        ? t('email.folder.new_child_hint', { name: parentLabel })
        : t('email.folder.new_hint'),
      placeholder: t('email.folder.name_placeholder'),
      confirmLabel: t('email.folder.create'),
    })
    if (name === null) return
    const trimmed = name.trim()
    if (!trimmed) return
    try {
      await onCreate(trimmed, parentId)
      if (parentId) setMany([parentId], true)
    } catch (error) {
      reportEmailFailure(error)
    }
  }

  const rename = async (folder: EmailFolder): Promise<void> => {
    const name = await prompt({
      title: t('email.folder.rename_title', { name: folder.name }),
      placeholder: t('email.folder.name_placeholder'),
      defaultValue: folder.name,
      confirmLabel: t('email.folder.rename'),
    })
    if (name === null) return
    const trimmed = name.trim()
    if (!trimmed || trimmed === folder.name) return
    try {
      await onRename(folder.id, trimmed)
    } catch (error) {
      reportEmailFailure(error)
    }
  }

  const setColor = async (folder: EmailFolder, color: string | null): Promise<void> => {
    try {
      await onColor(folder.id, color)
    } catch (error) {
      reportEmailFailure(error)
    }
  }

  const move = async (folder: EmailFolder, parentId: string | null): Promise<void> => {
    try {
      await onMove(folder.id, parentId)
      if (parentId) setMany([parentId], true)
    } catch (error) {
      reportEmailFailure(error)
    }
  }

  const dropFolder = (draggedId: string, parentId: string): void => {
    if (draggedId === parentId || !emailFolderMoveAllowed(folders, draggedId, parentId)) {
      useUi.getState().toast({ title: t('email.drag.folder_invalid'), tone: 'danger' })
      return
    }
    const dragged = folders.find((folder) => folder.id === draggedId)
    if (!dragged) return
    void move(dragged, parentId)
  }

  const remove = async (folder: EmailFolder): Promise<void> => {
    const ok = await confirm({
      title: t('email.folder.delete_title', { name: folder.name }),
      description: t('email.folder.delete_hint'),
      confirmLabel: t('email.folder.delete'),
      tone: 'danger',
    })
    if (!ok) return
    try {
      await onDelete(folder.id)
    } catch (error) {
      reportEmailFailure(error)
    }
  }

  const actions: FolderTreeActions = {
    folders,
    activeFolderId,
    expanded,
    forceOpen: searchingFolders,
    moveTree,
    onToggle: toggle,
    onSelect: choose,
    onNewChild: (folder, label) => { void createIn(folder.id, label) },
    onRename: (folder) => { void rename(folder) },
    onColor: (folder, color) => { void setColor(folder, color) },
    onMove: (folder, parentId) => { void move(folder, parentId) },
    onDelete: (folder) => { void remove(folder) },
    onDropMessages,
    onDropFolder: dropFolder,
  }

  return (
    <div className="flex h-full min-h-0 w-full flex-col bg-[var(--bg-sunken)]">
      <header className="flex h-12 shrink-0 items-center gap-1 border-b border-[var(--border-subtle)] px-2">
        <div className="min-w-0 flex-1">{accountSwitcher}</div>
        {onCollapse && (
          <Tooltip label={t('sidebar.collapse_navigation')} side="right">
            <IconButton label={t('sidebar.collapse_navigation')} size="sm" onClick={onCollapse}>
              <PanelLeftClose size={14} aria-hidden="true" />
            </IconButton>
          </Tooltip>
        )}
      </header>
      <div className="shrink-0 px-2 pb-1.5">
        <Button
          size="sm"
          variant="primary"
          icon={<PenLine size={14} />}
          className="w-full justify-center"
          onClick={onCompose}
        >
          {t('email.compose.title_new')}
        </Button>
      </div>
      <EmailSidebarTabs active={tab} onSelect={setTab} />
      <div
        id={EMAIL_SIDEBAR_PANEL_ID}
        role="tabpanel"
        aria-labelledby={emailSidebarTabId(tab)}
        className="flex min-h-0 flex-1 flex-col"
      >
        {tab === 'folders' && (
          <div className="flex min-h-0 flex-1 flex-col">
            <div className="flex h-8 shrink-0 items-center justify-between gap-1 px-2">
              <Tooltip label={allParentsExpanded ? t('email.folder.collapse_all') : t('email.folder.expand_all')} side="bottom">
                <IconButton
                  label={allParentsExpanded ? t('email.folder.collapse_all') : t('email.folder.expand_all')}
                  size="xs"
                  disabled={treeParentIds.length === 0}
                  onClick={() => setExpanded(allParentsExpanded ? new Set() : new Set(treeParentIds))}
                >
                  <ChevronsUpDown size={13} className={cn('transition-transform', allParentsExpanded && 'rotate-180')} />
                </IconButton>
              </Tooltip>
              <IconButton
                label={t('email.sidebar.filter_folders')}
                size="xs"
                active={folderFilterOpen || Boolean(folderQuery)}
                aria-pressed={folderFilterOpen || Boolean(folderQuery)}
                onClick={() => setFolderFilterOpen((open) => !open)}
              >
                <Search size={13} />
              </IconButton>
              <IconButton label={t('email.folder.new')} size="xs" onClick={() => { void createIn(null, '') }}>
                <Plus size={13} />
              </IconButton>
            </div>
            {(folderFilterOpen || Boolean(folderQuery)) && (
              <div className="shrink-0 px-2 pb-1">
                <FilterInput
                  value={folderQuery}
                  onChange={setFolderQuery}
                  query={compiledFolderQuery}
                  label={t('email.a11y.folders')}
                  placeholder={t('email.sidebar.filter_folders')}
                  autoFocus
                  className="mt-0"
                  onKeyDown={(event) => {
                    if (isImeComposing(event)) return
                    if (event.key === 'Escape' && !folderQuery.trim()) setFolderFilterOpen(false)
                  }}
                />
              </div>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
              <nav aria-label={t('email.a11y.folders')} className="flex flex-col gap-3">
                {searchingFolders && (
                  <div role="tree" aria-label={t('email.a11y.folders')} className="flex flex-col gap-0.5">
                    {shownSearchTree.map((node, index) => (
                      <FolderBranch
                        key={node.folder.id}
                        node={node}
                        setSize={shownSearchTree.length}
                        posInSet={index + 1}
                        actions={actions}
                      />
                    ))}
                  </div>
                )}
                {!searchingFolders && (
                <div role="tree" aria-label={t('email.a11y.folders')} className="flex flex-col gap-0.5">
                  {shownSystemNodes.map((node, index) => (
                    <FolderBranch
                      key={node.folder.id}
                      node={node}
                      setSize={shownSystemNodes.length}
                      posInSet={index + 1}
                      actions={actions}
                    />
                  ))}
                </div>
                )}
                {!searchingFolders && (
                  <div className="flex flex-col gap-0.5">
                    <SectionLabel className="px-2 py-0">{t('email.folder.views')}</SectionLabel>
                    {([
                      { id: 'important', query: 'is:important', label: t('email.folder.important'), Icon: Flag },
                      { id: 'followup', query: 'is:followup', label: t('email.folder.follow_up'), Icon: AlarmClock },
                      { id: 'snoozed', query: 'is:snoozed', label: t('email.folder.snoozed'), Icon: Clock },
                    ] as const).map(({ id, query, label, Icon }) => {
                      const active = activeSystemSearch === id
                      return (
                        <button
                          key={id}
                          type="button"
                          data-email-view={id}
                          aria-current={active ? 'page' : undefined}
                          onClick={() => {
                            onSelectSystemSearch(query)
                            onClose?.()
                          }}
                          className={cn(
                            'flex min-h-8 items-center gap-2 rounded-[var(--r-md)] px-2 text-left text-[length:var(--text-12-5)]',
                            active
                              ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]'
                              : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]',
                          )}
                        >
                          <span className="flex size-4 shrink-0 items-center justify-center">
                            <Icon size={14} aria-hidden="true" />
                          </span>
                          <span className="min-w-0 flex-1 truncate">{label}</span>
                        </button>
                      )
                    })}
                  </div>
                )}
                {!searchingFolders && (
                <div className="flex flex-col gap-0.5">
                  <SectionLabel className="px-2 py-0">{t('email.folder.custom')}</SectionLabel>
                  {shownCustomTree.length > 0 && (
                    <div role="tree" aria-label={t('email.folder.custom')} className="flex flex-col gap-0.5">
                      {shownCustomTree.map((node, index) => (
                        <FolderBranch
                          key={node.folder.id}
                          node={node}
                          setSize={shownCustomTree.length}
                          posInSet={index + 1}
                          actions={actions}
                        />
                      ))}
                    </div>
                  )}
                  {!searchingFolders && shownCustomTree.length === 0 && (
                    <p className="m-0 px-2 py-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('email.folder.empty')}</p>
                  )}
                </div>
                )}
                {noFolderMatches && (
                  <p className="m-0 px-2 py-1 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('email.sidebar.no_matches')}</p>
                )}
              </nav>
            </div>
          </div>
        )}
        {tab === 'tags' && (
          <EmailTagSidebar
            accountId={accountId}
            tags={tags}
            status={tagsStatus}
            error={tagsError}
            activeTagName={activeTagName}
            onSelect={(name) => {
              onSelectTag(name)
              onClose?.()
            }}
            onReload={onReloadTags}
            onDropMessages={onDropTagMessages}
          />
        )}
        {tab === 'favorites' && favoritesTab}
        {tab === 'contacts' && contactsTab}
        {tab === 'groups' && groupsTab}
        {tab === 'searches' && (
          <SavedSearchList
            searches={searches}
            status={searchesStatus}
            error={searchesError}
            activeSearchQuery={activeSearchQuery}
            onSelect={(query) => {
              onSelectSearch(query)
              onClose?.()
            }}
            onSaveCurrent={onSaveCurrentSearch}
            onRename={onRenameSearch}
            onDelete={onDeleteSearch}
            onReload={onReloadSearches}
          />
        )}
      </div>
      {footer && (
        <div className="shrink-0 border-t border-[var(--border-subtle)] p-2">
          {footer}
        </div>
      )}
    </div>
  )
}

export function FolderSidebarRail({
  folders,
  activeFolderId,
  onSelect,
  onExpand,
  accountSwitcher,
  footer,
}: {
  folders: readonly EmailFolder[]
  activeFolderId: string | null
  onSelect: (folderId: string) => void
  onExpand: () => void
  accountSwitcher?: ReactNode
  footer?: ReactNode
}) {
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  return (
    <nav aria-label={t('email.a11y.folders')} className="flex h-full min-h-0 w-full flex-col items-center gap-1 overflow-y-auto bg-[var(--bg-sunken)] py-2">
      {accountSwitcher}
      <Tooltip label={t('sidebar.expand_navigation')} side="right">
        <IconButton label={t('sidebar.expand_navigation')} onClick={onExpand}>
          <PanelLeft size={16} aria-hidden="true" />
        </IconButton>
      </Tooltip>
      <div aria-hidden="true" className="my-1 h-px w-6 shrink-0 bg-[var(--border-subtle)]" />
      {EMAIL_SIDEBAR_FOLDERS.map((id) => {
        const Icon = FOLDER_ICONS[id]
        const label = t(SYSTEM_FOLDER_LABEL_KEYS[id])
        const active = activeFolderId === id
        const unread = byId.get(id)?.unreadCount ?? 0
        return (
          <Tooltip key={id} label={unread > 0 ? `${label} · ${unread}` : label} side="right">
            <IconButton
              label={unread > 0 ? `${label} · ${unread}` : label}
              active={active}
              aria-current={active ? 'page' : undefined}
              onClick={() => onSelect(id)}
            >
              <Icon size={16} aria-hidden="true" />
            </IconButton>
          </Tooltip>
        )
      })}
      <span className="flex-1" />
      {footer && (
        <div className="flex w-full shrink-0 justify-center border-t border-[var(--border-subtle)] py-2">
          {footer}
        </div>
      )}
    </nav>
  )
}
