/**
 * The ScriptsHub rail: the saved views, the folder tree and the tag tree.
 *
 * The tree shapes are the notebook's own: `treeItemProps` carries the roving path and depth, and the
 * drag payload is a private MIME type so a note dragged from the notebook can never land in a script
 * folder by accident. Nothing here owns data; it reads the store and asks it to filter.
 */
import { useMemo, useState } from 'react'
import { BarChart3, FolderPlus, Plus, Radio } from 'lucide-react'
import { cn } from '../../lib/cn'
import { t } from '../../lib/i18n'
import { Z_INDEX } from '../../lib/z-index'

import { navigateToPath } from '../../lib/app-history'
import { IconButton, Button, Spinner } from '../../components/primitives'

import { Drawer, confirm } from '../../components/overlay'
import { FolderPicker } from "@/features/folders/FolderPicker"
import { useScriptsHub, folderPathOf } from './store'

import { copyText } from '../../lib/clipboard'
import { useUi } from '../../store/ui'
import type { ScriptFolder, ScriptSnippetInput, ScriptTag } from '@shared/scriptshub/types'

/** The payload a snippet row writes and a folder row accepts; the two modules share this name. */
import type { FilterId, NameDialogState } from './sidebar-shared'
import { SNIPPET_DRAG, FOLDER_DRAG, FILTERS } from './sidebar-shared'

import { toggleSet, buildFolderTree, FolderNode, toMoveFolder, buildTagTree, TagNode, NameDialog, asNotebookFolders } from './sidebar-tree'
export { SNIPPET_DRAG, FOLDER_DRAG } from './sidebar-shared'
export { asNotebookFolders } from './sidebar-tree'
export function SnippetsSidebar({ mobile = false, open = true, onNavigate, onCreate, onBeforeStats }: {
  mobile?: boolean
  open?: boolean
  onNavigate?: () => void
  onCreate?: (input: ScriptSnippetInput) => Promise<void>
  onBeforeStats?: () => Promise<boolean>
}) {
  const overview = useScriptsHub((state) => state.overview)
  const overviewLoading = useScriptsHub((state) => state.overviewLoading)
  const overviewError = useScriptsHub((state) => state.overviewError)
  const refreshOverview = useScriptsHub((state) => state.refreshOverview)
  const query = useScriptsHub((state) => state.query)
  const loadList = useScriptsHub((state) => state.loadList)
  const toast = useUi((state) => state.toast)
  const reportError = (error: unknown) => toast({
    title: t('scriptshub.toast.action_failed'),
    description: error instanceof Error ? error.message : String(error),
    tone: 'danger',
  })
  const folders = overview?.folders ?? []
  const tags = overview?.tags ?? []
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set())
  const [expandedTags, setExpandedTags] = useState<Set<string>>(new Set())
  const [dialog, setDialog] = useState<NameDialogState | null>(null)
  const [movingTag, setMovingTag] = useState<ScriptTag | null>(null)
  const [saving, setSaving] = useState(false)

  const folderTree = useMemo(() => buildFolderTree(folders), [folders])
  const tagTree = useMemo(() => buildTagTree(tags), [tags])
  const notebookTags = useMemo(() => tags.map((tag, index) => ({
    id: tag.id,
    parentId: tag.parentId,
    name: tag.name,
    icon: null,
    color: tag.color,
    position: index,
    createdAt: tag.createdAt,
    updatedAt: tag.updatedAt,
    noteCount: tag.snippetCount,
  })), [tags])
  const tagExcludedIds = useMemo(() => {
    const excluded = new Set<string>()
    if (!movingTag) return excluded
    excluded.add(movingTag.id)
    let expanded = true
    while (expanded) {
      expanded = false
      for (const tag of tags) {
        if (tag.parentId && excluded.has(tag.parentId) && !excluded.has(tag.id)) {
          excluded.add(tag.id)
          expanded = true
        }
      }
    }
    return excluded
  }, [movingTag, tags])
  // The move menu and the exclusion rule are the notebook's own; feeding them the script folders in
  // that shape keeps one implementation of "which parents are legal" across both modules.
  const notebookFolders = useMemo(() => asNotebookFolders(folders), [folders])
  const moveTree = useMemo(() => folderTree.map(toMoveFolder), [folderTree])

  const moveSnippet = async (snippetId: string, folderId: string | null) => {
    try {
      await useScriptsHub.getState().patchSnippet(snippetId, { folderId })
      onNavigate?.()
    } catch (error) {
      reportError(error)
    }
  }
  const arrangeFolders = async (orderedIds: readonly string[]) => {
    try {
      await useScriptsHub.getState().arrangeFolderSiblings(orderedIds)
    } catch (error) {
      reportError(error)
    }
  }

  const chooseFilter = (id: FilterId) => {
    void loadList({ quick: id, folderId: null, tagId: null, offset: 0 })
    onNavigate?.()
  }
  const chooseFolder = (id: string | null) => {
    void loadList({ folderId: id, tagId: null, quick: 'all', offset: 0 })
    onNavigate?.()
  }
  const chooseTag = (id: string) => {
    void loadList({ tagId: id, folderId: null, quick: 'all', offset: 0 })
    onNavigate?.()
  }

  const submitDialog = async () => {
    if (!dialog) return
    setSaving(true)
    try {
      if (dialog.kind === 'folder') {
        if (dialog.mode === 'create') {
          await useScriptsHub.getState().createFolder({ name: dialog.name, parentId: dialog.parentId ?? null, color: dialog.color })
        } else if (dialog.id) {
          await useScriptsHub.getState().updateFolder(dialog.id, { name: dialog.name, color: dialog.color })
        }
      } else if (dialog.mode === 'create') {
        await useScriptsHub.getState().createTag({ name: dialog.name, parentId: dialog.parentId ?? null, color: dialog.color })
      } else if (dialog.id) {
        await useScriptsHub.getState().updateTag(dialog.id, { name: dialog.name, color: dialog.color })
      }
      setDialog(null)
    } catch (error) {
      reportError(error)
    } finally {
      setSaving(false)
    }
  }

  const deleteFolder = async (folder: ScriptFolder, childCount = 0) => {
    const agreed = await confirm({
      title: t('scriptshub.confirm.delete_folder_title', { name: folder.name }),
      description: t('scriptshub.confirm.delete_folder_counts', { snippets: folder.snippetCount, folders: childCount }),
      confirmLabel: t('scriptshub.common.delete'),
      tone: 'danger',
    })
    if (!agreed) return
    try {
      await useScriptsHub.getState().deleteFolder(folder.id)
    } catch (error) {
      reportError(error)
    }
  }

  const deleteTag = async (tag: ScriptTag) => {
    const agreed = await confirm({
      title: t('scriptshub.confirm.delete_tag_title', { name: tag.name }),
      description: t('scriptshub.confirm.delete_tag_counts', { snippets: tag.snippetCount }),
      confirmLabel: t('scriptshub.common.delete'),
      tone: 'danger',
    })
    if (!agreed) return
    try {
      await useScriptsHub.getState().deleteTag(tag.id)
    } catch (error) {
      reportError(error)
    }
  }

  const moveFolder = async (folderId: string, parentId: string | null, position?: number) => {
    const targetPath = folderPathOf(folders, parentId)
    if (targetPath.some((entry) => entry.id === folderId)) return
    try {
      await useScriptsHub.getState().updateFolder(folderId, { parentId, ...(position === undefined ? {} : { position }) })
    } catch (error) {
      reportError(error)
    }
  }

  const copyFolderPath = async (folder: ScriptFolder) => {
    const path = folderPathOf(folders, folder.id).map((entry) => entry.name).join('/')
    const ok = await copyText(path)
    toast({ title: ok ? t('scriptshub.toast.path_copied') : t('scriptshub.common.copy_failed'), tone: ok ? 'success' : 'danger' })
  }

  const createInFolder = async (folderId: string | null) => {
    try {
      if (onCreate) {
        await onCreate({
          title: t('scriptshub.defaults.new_title'),
          folderId,
          language: 'shell',
        })
      } else {
        const detail = await useScriptsHub.getState().create({
          title: t('scriptshub.defaults.new_title'),
          folderId,
          language: 'shell',
        })
        await useScriptsHub.getState().select(detail.id)
      }
      onNavigate?.()
    } catch (error) {
      reportError(error)
    }
  }

  const content = (
    <div className="flex h-full min-h-0 w-full flex-col">
      <nav aria-label={t('scriptshub.sidebar.views')} className="space-y-px px-2 pt-2">
        {FILTERS.map((filter) => {
          const Icon = filter.icon
          const active = query.quick === filter.id && !query.folderId && !query.tagId
          const count = filter.id === 'all'
            ? overview?.counts.snippets
            : filter.id === 'favorites'
              ? overview?.counts.favorites
              : filter.id === 'pinned'
                ? overview?.counts.pinned
                : filter.id === 'published'
                  ? overview?.counts.published
                  : filter.id === 'deprecated'
                    ? overview?.counts.deprecated
                    : overview?.counts.trash
          return (
            <button
              key={filter.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              onClick={() => chooseFilter(filter.id)}
              className={cn(
                'flex h-10 w-full items-center gap-2 rounded-[var(--r-md)] px-2.5 text-left text-[length:var(--text-12-5)] md:h-[30px]',
                active ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]',
              )}
            >
              <Icon size={14} aria-hidden="true" />
              <span className="min-w-0 flex-1 truncate">{t(filter.labelKey)}</span>
              {count !== undefined && count > 0 && (
                <span className="tabular shrink-0 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{count}</span>
              )}
            </button>
          )
        })}
        <button
          type="button"
          onClick={() => {
            if (onBeforeStats) {
              void onBeforeStats().then((allowed) => {
                if (!allowed) return
                navigateToPath('/scripts/stats')
                onNavigate?.()
              })
              return
            }
            navigateToPath('/scripts/stats')
            onNavigate?.()
          }}
          className="flex h-10 w-full items-center gap-2 rounded-[var(--r-md)] px-2.5 text-left text-[length:var(--text-12-5)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] md:h-[30px]"
        >
          <BarChart3 size={14} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{t('scriptshub.sidebar.stats')}</span>
        </button>
        <button
          type="button"
          onClick={() => {
            if (onBeforeStats) {
              void onBeforeStats().then((allowed) => {
                if (!allowed) return
                navigateToPath('/scripts/publications')
                onNavigate?.()
              })
              return
            }
            navigateToPath('/scripts/publications')
            onNavigate?.()
          }}
          className="flex h-10 w-full items-center gap-2 rounded-[var(--r-md)] px-2.5 text-left text-[length:var(--text-12-5)] text-[var(--text-secondary)] hover:bg-[var(--bg-hover)] md:h-[30px]"
        >
          <Radio size={14} aria-hidden="true" />
          <span className="min-w-0 flex-1 truncate">{t('scriptshub.sidebar.publications')}</span>
        </button>
      </nav>

      {overviewError && (
        <div role="alert" className="mx-2 mt-2 rounded-[var(--r-md)] border border-[var(--danger)]/40 bg-[var(--danger-soft)] p-2 text-[length:var(--text-11)] text-[var(--danger)]">
          <p>{t('scriptshub.sidebar.overview_error')}</p>
          <Button size="sm" variant="ghost" className="mt-1" onClick={() => void refreshOverview()}>{t('scriptshub.common.retry')}</Button>
        </div>
      )}

      <div className="mt-3 flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto px-2 pb-3">
        <section aria-labelledby="scriptshub-folders-heading">
          <div className="flex items-center gap-1 px-1.5">
            <p id="scriptshub-folders-heading" className="min-w-0 flex-1 text-[length:var(--text-10-5)] font-semibold tracking-wide text-[var(--text-quaternary)] uppercase">
              {t('scriptshub.sidebar.folders')}
            </p>
            <IconButton
              label={t('scriptshub.sidebar.new_folder')}
              size="xs"
              onClick={() => setDialog({ kind: 'folder', mode: 'create', parentId: null, name: '', color: null })}
            >
              <FolderPlus size={12} aria-hidden="true" />
            </IconButton>
          </div>
          <div role="group" aria-label={t('scriptshub.sidebar.folders')} className="mt-1 space-y-px">
            {overviewLoading && folderTree.length === 0 && (
              <div role="status" aria-label={t('common.loading')} className="flex px-2 py-2"><Spinner size={14} /></div>
            )}
            {!overviewLoading && folderTree.length === 0 && (
              <p className="px-2 py-2 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('scriptshub.sidebar.no_folders')}</p>
            )}
            {folderTree.map((node, index) => (
              <FolderNode
                key={node.folder.id}
                node={node}
                depth={0}
                siblings={folderTree.map((entry) => entry.folder)}
                index={index}
                parent={null}
                expanded={expandedFolders}
                moveTree={moveTree}
                notebookFolders={notebookFolders}
                onToggle={(id) => setExpandedFolders((current) => toggleSet(current, id))}
                activeId={query.folderId ?? null}
                onChoose={chooseFolder}
                onNew={(parentId) => setDialog({ kind: 'folder', mode: 'create', parentId, name: '', color: null })}
                onRename={(folder) => setDialog({ kind: 'folder', mode: 'rename', id: folder.id, name: folder.name, color: folder.color })}
                onStyle={(folder, patch) => void useScriptsHub.getState().updateFolder(folder.id, patch).catch(reportError)}
                onDelete={deleteFolder}
                onMove={moveFolder}
                onArrange={arrangeFolders}
                onNewSnippet={createInFolder}
                onCopyPath={copyFolderPath}
                onDropSnippet={moveSnippet}
              />
            ))}
            <div
              className="rounded-[var(--r-md)] px-2 py-1.5 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]"
              onDragOver={(event) => {
                if (!event.dataTransfer.types.includes(FOLDER_DRAG) && !event.dataTransfer.types.includes(SNIPPET_DRAG)) return
                event.preventDefault()
              }}
              onDrop={(event) => {
                const folderId = event.dataTransfer.getData(FOLDER_DRAG)
                if (folderId) {
                  void moveFolder(folderId, null)
                  return
                }
                const snippetId = event.dataTransfer.getData(SNIPPET_DRAG)
                if (snippetId) void moveSnippet(snippetId, null)
              }}
            >
              {t('scriptshub.sidebar.drop_root')}
            </div>
          </div>
        </section>

        <section aria-labelledby="scriptshub-tags-heading">
          <div className="flex items-center gap-1 px-1.5">
            <p id="scriptshub-tags-heading" className="min-w-0 flex-1 text-[length:var(--text-10-5)] font-semibold tracking-wide text-[var(--text-quaternary)] uppercase">
              {t('scriptshub.sidebar.tags')}
            </p>
            <IconButton
              label={t('scriptshub.sidebar.new_tag')}
              size="xs"
              onClick={() => setDialog({ kind: 'tag', mode: 'create', parentId: null, name: '', color: null })}
            >
              <Plus size={12} aria-hidden="true" />
            </IconButton>
          </div>
          <div role="group" aria-label={t('scriptshub.sidebar.tags')} className="mt-1 space-y-px">
            {overviewLoading && tagTree.length === 0 && (
              <div role="status" aria-label={t('common.loading')} className="flex px-2 py-2"><Spinner size={14} /></div>
            )}
            {!overviewLoading && tagTree.length === 0 && (
              <p className="px-2 py-2 text-[length:var(--text-11)] text-[var(--text-quaternary)]">{t('scriptshub.sidebar.no_tags')}</p>
            )}
            {tagTree.map((node) => (
              <TagNode
                key={node.tag.id}
                node={node}
                expanded={expandedTags}
                onToggle={(id) => setExpandedTags((current) => toggleSet(current, id))}
                activeId={query.tagId ?? null}
                onChoose={chooseTag}
                onNew={(parentId) => setDialog({ kind: 'tag', mode: 'create', parentId, name: '', color: null })}
                onRename={(tag) => setDialog({ kind: 'tag', mode: 'rename', id: tag.id, name: tag.name, color: tag.color })}
                onStyle={(tag, patch) => void useScriptsHub.getState().updateTag(tag.id, patch).catch(reportError)}
                onMove={setMovingTag}
                onDelete={deleteTag}
              />
            ))}
          </div>
        </section>
      </div>
    </div>
  )

  return (
    <>
      <aside
        id="scriptshub-sidebar"
        aria-hidden={!open}
        {...(open ? {} : { inert: true })}
        className={cn(
          'h-full min-h-0 shrink-0 overflow-hidden bg-[var(--bg-sunken)]',
          'transition-[width,border-color] duration-[var(--dur-base)] ease-[var(--ease-out)] motion-reduce:transition-none',
          mobile ? 'hidden' : 'hidden md:block',
          open ? 'w-[248px] border-r border-[var(--border-subtle)]' : 'w-0 border-r-0 border-transparent',
        )}
      >
        <div className="h-full w-[248px]">{content}</div>
      </aside>
      {mobile && (
        <Drawer open onClose={() => onNavigate?.()} side="left" width={286} title={t('scriptshub.sidebar.title')}>
          {content}
        </Drawer>
      )}
      <NameDialog
        state={dialog}
        saving={saving}
        onChange={setDialog}
        onClose={() => setDialog(null)}
        onSubmit={() => void submitDialog()}
      />
      <FolderPicker
        open={movingTag !== null}
        title={t('scriptshub.menu.move_tag')}
        folders={notebookTags}
        currentId={movingTag?.parentId ?? null}
        excludedIds={tagExcludedIds}
        allowRoot
        rootLabel={t('scriptshub.tag.top_level')}
        zIndex={Z_INDEX.workspace}
        onSelect={(parentId) => {
          if (!movingTag) return
          const target = movingTag
          setMovingTag(null)
          void useScriptsHub.getState().updateTag(target.id, { parentId })
            .then(() => toast({ title: t('scriptshub.toast.tag_moved'), tone: 'success' }))
            .catch(reportError)
        }}
        onClose={() => setMovingTag(null)}
      />
    </>
  )
}
