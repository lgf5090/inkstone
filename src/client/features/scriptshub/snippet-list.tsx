/**
 * The snippet list between the rail and the editor.
 *
 * Every row carries what a reader decides with: the language, a line of the code itself, its tags,
 * how much there is and when it last moved. Search settles after a pause because every keystroke is
 * a server query; the density switch is the list's own, kept per device. The row menu is the same
 * `Menu` the notebook uses, so arrows, Enter, Esc and Shift+F10 behave identically.
 */
import { useEffect, useMemo, useState, type RefObject } from 'react'
import { Download, LayoutGrid, List, Plus, Rows3, Rows4, Search, Trash2, X } from 'lucide-react'

import { cn } from '../../lib/cn'

import { t } from '../../lib/i18n'

import { Button, IconButton } from '../../components/primitives'
import { Checkbox, Input } from '../../components/form'
import { Empty, NoteListSkeleton } from '../../components/feedback'
import { Menu, Tooltip, confirm, useContextMenu } from '../../components/overlay'
import { FolderPicker } from "@/features/folders/FolderPicker"
import { SelectMenu } from '../../components/select-menu'
import { useUi } from '../../store/ui'
import { useScriptsHub, folderPathOf } from './store'

import { TagPickerDialog } from './tag-picker'
import { asNotebookFolders } from './sidebar'

import type { ScriptSnippetInput, ScriptSnippetSummary } from '@shared/scriptshub/types'

import { scriptshubApi } from './api'
import { downloadJson, type Density, type Layout, type PanelKind } from './snippet-list-support'
import { SnippetRows } from './snippet-list-rows'
const SEARCH_DELAY_MS = 260

const DENSITY_KEY = 'scriptshub:row-density'
const LAYOUT_KEY = 'scriptshub:row-layout'

function readPreference<T extends string>(key: string, fallback: T, allowed: readonly T[]): T {
  try {
    const value = window.localStorage.getItem(key)
    return value && allowed.includes(value as T) ? value as T : fallback
  } catch {
    return fallback
  }
}

function writePreference(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value)
  } catch {
    // A blocked storage area only costs the preference, not the action that set it.
  }
}

export function SnippetList({ searchRef, onOpenPanel, onSelectRow, onCreate, onDuplicate, expanded = false }: {
  searchRef: RefObject<HTMLInputElement | null>
  onOpenPanel?: (id: string, panel: PanelKind) => void
  onSelectRow?: (id: string) => Promise<void>
  onCreate?: (input: ScriptSnippetInput) => Promise<void>
  onDuplicate?: (id: string) => Promise<void>
  expanded?: boolean
}) {
  const snippets = useScriptsHub((state) => state.snippets)
  const total = useScriptsHub((state) => state.total)
  const loading = useScriptsHub((state) => state.listLoading)
  const error = useScriptsHub((state) => state.listError)
  const query = useScriptsHub((state) => state.query)
  const selectedId = useScriptsHub((state) => state.selectedId)
  const overview = useScriptsHub((state) => state.overview)
  const select = useScriptsHub((state) => state.select)
  const loadList = useScriptsHub((state) => state.loadList)
  const emptyTrash = useScriptsHub((state) => state.emptyTrash)
  const batch = useScriptsHub((state) => state.batch)
  const createTag = useScriptsHub((state) => state.createTag)
  const toast = useUi((state) => state.toast)
  const reportError = (error: unknown) => toast({
    title: t('scriptshub.toast.action_failed'),
    description: error instanceof Error ? error.message : String(error),
    tone: 'danger',
  })
  const blankMenu = useContextMenu()
  const [search, setSearch] = useState(query.search ?? '')
  const [chosen, setChosen] = useState<Set<string>>(new Set())
  const [tagOpen, setTagOpen] = useState(false)
  const [moveOpen, setMoveOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [density, setDensity] = useState<Density>(() => readPreference(DENSITY_KEY, 'comfortable', ['comfortable', 'compact'] as const))
  const [layout, setLayout] = useState<Layout>(() => readPreference(LAYOUT_KEY, 'list', ['list', 'grid'] as const))
  const folders = useMemo(() => asNotebookFolders(overview?.folders ?? []), [overview?.folders])
  const tags = overview?.tags ?? []
  const selectedRows = snippets.filter((snippet) => chosen.has(snippet.id))
  const allChosen = snippets.length > 0 && selectedRows.length === snippets.length

  useEffect(() => {
    const delayed = window.setTimeout(() => {
      const current = useScriptsHub.getState().query.search ?? ''
      if (search !== current) void loadList({ search, offset: 0 })
    }, SEARCH_DELAY_MS)
    return () => window.clearTimeout(delayed)
  }, [search, loadList])

  useEffect(() => {
    setChosen((current) => {
      const live = new Set(snippets.map((snippet) => snippet.id))
      const next = new Set([...current].filter((id) => live.has(id)))
      return next.size === current.size ? current : next
    })
  }, [snippets])

  const chooseDensity = (next: Density) => {
    setDensity(next)
    writePreference(DENSITY_KEY, next)
  }
  const chooseLayout = (next: Layout) => {
    setLayout(next)
    writePreference(LAYOUT_KEY, next)
  }

  const toggle = (id: string) => {
    setChosen((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  const open = (snippet: ScriptSnippetSummary) => {
    if (onSelectRow) {
      void onSelectRow(snippet.id)
      return
    }
    void select(snippet.id)
  }

  const runBatch = async (
    action: 'favorite' | 'pin' | 'deprecate',
    value: boolean,
  ) => {
    if (!selectedRows.length) return
    setBusy(true)
    try {
      await batch({ action, ids: selectedRows.map((snippet) => snippet.id), value })
      setChosen(new Set())
    } catch (error) {
      reportError(error)
    } finally {
      setBusy(false)
    }
  }

  const exportChosen = async () => {
    if (!selectedRows.length) return
    setBusy(true)
    try {
      const text = await scriptshubApi.exportEntries('generic', selectedRows.map((snippet) => snippet.id))
      downloadJson(text, 'scriptshub-selection.json')
      toast({ title: t('scriptshub.export.done'), tone: 'success' })
    } catch (error) {
      reportError(error)
    } finally {
      setBusy(false)
    }
  }

  const removeChosen = async () => {
    if (!selectedRows.length) return
    const agreed = await confirm({
      title: t('scriptshub.confirm.delete_snippets_title', { count: selectedRows.length }),
      description: t('scriptshub.confirm.delete_snippets_body'),
      confirmLabel: t('scriptshub.common.delete'),
      tone: 'danger',
    })
    if (!agreed) return
    setBusy(true)
    try {
      await batch({ action: 'delete', ids: selectedRows.map((snippet) => snippet.id) })
      setChosen(new Set())
    } catch (error) {
      reportError(error)
    } finally {
      setBusy(false)
    }
  }

  const emptyTrashAll = async () => {
    const count = overview?.counts.trash ?? total
    const agreed = await confirm({
      title: t('scriptshub.trash.empty_title', { count }),
      description: t('scriptshub.trash.empty_body'),
      confirmLabel: t('scriptshub.trash.empty'),
      tone: 'danger',
    })
    if (!agreed) return
    setBusy(true)
    try {
      const purged = await emptyTrash()
      setChosen(new Set())
      toast({ title: t('scriptshub.trash.emptied', { count: purged }), tone: 'success' })
    } catch (error) {
      reportError(error)
    } finally {
      setBusy(false)
    }
  }

  const newSnippet = () => {
    const input = {
      title: t('scriptshub.defaults.new_title'),
      folderId: useScriptsHub.getState().query.folderId,
      language: 'shell' as const,
    }
    if (onCreate) {
      void onCreate(input).catch(reportError)
      return
    }
    void useScriptsHub.getState().create(input).then((detail) => {
      void select(detail.id)
    }).catch(reportError)
  }

  return (
    <section className={cn(
      "flex h-full min-h-0 w-full shrink-0 flex-col border-r border-[var(--border-subtle)] bg-[var(--bg-base)]",
      "transition-[width] duration-[var(--dur-base)] ease-[var(--ease-out)] motion-reduce:transition-none",
      expanded ? "md:w-[420px]" : "md:w-[340px]",
    )}>
      <div className="space-y-2 border-b border-[var(--border-subtle)] px-3 py-2.5">
        <div className="flex items-center gap-1.5">
          <div className="min-w-0 flex-1">
            <Input
              ref={searchRef}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              leading={<Search size={13} aria-hidden="true" />}
              trailing={search ? (
                <IconButton label={t('scriptshub.list.clear_search')} size="xs" onClick={() => setSearch('')}>
                  <X size={11} aria-hidden="true" />
                </IconButton>
              ) : undefined}
              aria-label={t('scriptshub.list.search_label')}
              placeholder={t('scriptshub.list.search')}
            />
          </div>
          <IconButton label={t('scriptshub.sidebar.new_snippet')} variant="primary" onClick={newSnippet}>
            <Plus size={14} aria-hidden="true" />
          </IconButton>
        </div>
        <div className="flex items-center justify-between gap-2">
          <p className="min-w-0 truncate text-[length:var(--text-11)] text-[var(--text-quaternary)]">
            {t('scriptshub.list.count', { count: total })}
          </p>
          <div className="flex shrink-0 items-center gap-0.5">
            <Tooltip label={layout === 'list' ? t('scriptshub.list.show_grid') : t('scriptshub.list.show_list')} side="bottom">
              <IconButton
                label={layout === 'list' ? t('scriptshub.list.show_grid') : t('scriptshub.list.show_list')}
                size="sm"
                onClick={() => chooseLayout(layout === 'list' ? 'grid' : 'list')}
              >
                {layout === 'list' ? <LayoutGrid size={13} aria-hidden="true" /> : <List size={13} aria-hidden="true" />}
              </IconButton>
            </Tooltip>
            {layout === 'list' && (
              <Tooltip label={density === 'compact' ? t('scriptshub.list.comfortable') : t('scriptshub.list.compact')} side="bottom">
                <IconButton
                  label={density === 'compact' ? t('scriptshub.list.comfortable') : t('scriptshub.list.compact')}
                  size="sm"
                  onClick={() => chooseDensity(density === 'compact' ? 'comfortable' : 'compact')}
                >
                  {density === 'compact' ? <Rows4 size={13} aria-hidden="true" /> : <Rows3 size={13} aria-hidden="true" />}
                </IconButton>
              </Tooltip>
            )}
            <SelectMenu
              size="sm"
              width={168}
              label={t('scriptshub.list.sort_label')}
              value={query.sort ?? 'updated'}
              onChange={(value) => void loadList({ sort: value as typeof query.sort, offset: 0 })}
              options={[
                { value: 'updated', label: t('scriptshub.list.sort_updated') },
                { value: 'created', label: t('scriptshub.list.sort_created') },
                { value: 'title', label: t('scriptshub.list.sort_title') },
                { value: 'uses', label: t('scriptshub.list.sort_uses') },
              ]}
              className="w-[124px]"
            />
          </div>
        </div>
        {query.quick === 'trash' && total > 0 && (
          <Button
            size="sm"
            variant="ghost"
            block
            className="justify-center text-[var(--danger)]"
            icon={<Trash2 size={11} aria-hidden="true" />}
            disabled={busy}
            onClick={() => void emptyTrashAll()}
          >
            {t('scriptshub.trash.empty')}
          </Button>
        )}
        {selectedRows.length > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 rounded-[var(--r-md)] bg-[var(--bg-raised)] p-1.5">
            <span className="px-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('scriptshub.list.selected', { count: selectedRows.length })}
            </span>
            <Button size="sm" variant="ghost" onClick={() => setTagOpen(true)} disabled={busy}>
              {t('scriptshub.list.batch_tag')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setMoveOpen(true)} disabled={busy}>
              {t('scriptshub.list.batch_move')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void runBatch('favorite', !selectedRows.every((snippet) => snippet.isFavorite))}
            >
              {t(selectedRows.every((snippet) => snippet.isFavorite) ? 'scriptshub.menu.unfavorite' : 'scriptshub.menu.favorite')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void runBatch('pin', !selectedRows.every((snippet) => snippet.isPinned))}
            >
              {t(selectedRows.every((snippet) => snippet.isPinned) ? 'scriptshub.menu.unpin' : 'scriptshub.menu.pin')}
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={busy}
              onClick={() => void runBatch('deprecate', !selectedRows.every((snippet) => snippet.isDeprecated))}
            >
              {t(selectedRows.every((snippet) => snippet.isDeprecated) ? 'scriptshub.menu.undeprecate' : 'scriptshub.menu.deprecate')}
            </Button>
            <Button size="sm" variant="ghost" icon={<Download size={11} aria-hidden="true" />} onClick={() => void exportChosen()} disabled={busy}>
              {t('scriptshub.list.batch_export')}
            </Button>
            <Button size="sm" variant="ghost" className="text-[var(--danger)]" onClick={() => void removeChosen()} disabled={busy}>
              {t('scriptshub.common.delete')}
            </Button>
            <IconButton label={t('scriptshub.list.clear_selection')} size="xs" onClick={() => setChosen(new Set())}>
              <X size={11} aria-hidden="true" />
            </IconButton>
          </div>
        )}
      </div>

      <div
        className="min-h-0 flex-1 overflow-y-auto"
        onContextMenu={(event) => {
          event.preventDefault()
          blankMenu.onContextMenu(event)
        }}
      >
        {blankMenu.point && (
          <Menu
            anchor={blankMenu.point}
            open
            onClose={blankMenu.close}
            width={200}
            items={[
              { id: "blank-new", label: t("scriptshub.list.blank_new"), onSelect: newSnippet },
              { id: "blank-refresh", label: t("scriptshub.list.blank_refresh"), onSelect: () => void loadList() },
              { id: "blank-select", label: allChosen ? t("scriptshub.list.clear_selection") : t("scriptshub.list.select_all"), separatorBefore: true, onSelect: () => setChosen(allChosen ? new Set() : new Set(snippets.map((snippet) => snippet.id))) },
              { id: "blank-layout", label: layout === "list" ? t("scriptshub.list.show_grid") : t("scriptshub.list.show_list"), separatorBefore: true, onSelect: () => chooseLayout(layout === "list" ? "grid" : "list") },
              { id: "blank-density", label: density === "compact" ? t("scriptshub.list.comfortable") : t("scriptshub.list.compact"), disabled: layout === "grid", reason: layout === "grid" ? t("scriptshub.list.reason_grid_density") : undefined, onSelect: () => chooseDensity(density === "compact" ? "comfortable" : "compact") },
            ]}
          />
        )}
        {loading && snippets.length === 0 && <NoteListSkeleton count={8} />}
        {!loading && error && (
          <div className="p-6 text-center text-[length:var(--text-12)] text-[var(--danger)]">
            <p>{error}</p>
            <Button size="sm" variant="secondary" className="mt-3" onClick={() => void loadList()}>
              {t('scriptshub.common.retry')}
            </Button>
          </div>
        )}
        {!loading && !error && snippets.length === 0 && (
          <Empty
            art={query.search ? 'search' : 'folder'}
            title={query.search ? t('scriptshub.list.empty_search') : t('scriptshub.list.empty')}
            description={query.search ? t('scriptshub.list.empty_search_hint') : t('scriptshub.list.empty_hint')}
            compact
            action={!query.search && (
              <Button variant="primary" icon={<Plus size={13} aria-hidden="true" />} onClick={newSnippet}>
                {t('scriptshub.sidebar.new_snippet')}
              </Button>
            )}
          />
        )}
        {snippets.length > 0 && (
          <>
            {layout === 'list' && (
              <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-3 py-1.5">
                <Checkbox
                  checked={allChosen}
                  ariaLabel={t('scriptshub.list.select_all')}
                  onChange={(next) => setChosen(next ? new Set(snippets.map((snippet) => snippet.id)) : new Set())}
                />
                <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('scriptshub.list.select_all')}</span>
              </div>
            )}
            <SnippetRows
              snippets={snippets}
              layout={layout}
              density={density}
              chosen={chosen}
              selectedId={selectedId}
              onDuplicate={onDuplicate}
              folders={overview?.folders ?? []}
              tags={tags}
              onOpen={open}
              onToggle={toggle}
              onOpenPanel={onOpenPanel}
              onListChanged={() => {
                void loadList()
                void useScriptsHub.getState().refreshOverview()
              }}
            />
            {total > snippets.length && (
              <div className="p-3 text-center">
                <Button size="sm" variant="ghost" onClick={() => void loadList({ offset: snippets.length })}>
                  {t('scriptshub.list.load_more')}
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      {query.folderId && (
        <div className="border-t border-[var(--border-subtle)] px-3 py-1.5 text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
          {folderPathOf(overview?.folders ?? [], query.folderId).map((folder) => folder.name).join(' / ')}
        </div>
      )}

      <TagPickerDialog
        open={tagOpen}
        tags={tags}
        selected={[]}
        title={t('scriptshub.list.batch_tag')}
        onClose={() => setTagOpen(false)}
        onCreate={(name) => createTag({ name })}
        onConfirm={async (ids) => {
          if (!ids.length) return
          try {
            await batch({ action: 'tag', ids: selectedRows.map((snippet) => snippet.id), tagIds: ids })
            setChosen(new Set())
          } catch (error) {
            reportError(error)
          }
        }}
      />
      <FolderPicker
        open={moveOpen}
        title={t('scriptshub.list.batch_move')}
        folders={folders}
        allowRoot
        rootLabel={t('scriptshub.sidebar.unfiled')}
        onSelect={(folderId) => {
          void batch({ action: 'move', ids: selectedRows.map((snippet) => snippet.id), folderId })
            .then(() => setChosen(new Set()))
            .catch(reportError)
          setMoveOpen(false)
        }}
        onClose={() => setMoveOpen(false)}
      />
    </section>
  )
}

