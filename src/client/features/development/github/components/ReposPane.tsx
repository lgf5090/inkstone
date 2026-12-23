import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { GithubPrefs, GithubRepo, GithubViewId, SavedGithubRepo } from '@shared/development/github/types'
import { GITHUB_ALL_VIEW, GITHUB_COLLECTION_VIEW_PREFIX, GITHUB_EXPLORE_VIEW, GITHUB_PER_PAGE } from '@shared/development/github/types'
import { t } from '../../../../lib/i18n'
import { navigateToAddress } from '../../../../lib/app-history'
import { confirm } from '../../../../components/overlay'
import { useUi } from '../../../../store/ui'
import { githubApi } from '../api'
import { collectionAddress, repoAddress, tabAddress, tagAddress } from '../routes'
import { useGithubSearch } from '../cache'
import { useGithubStore } from '../store'
import { loadRepoPrefs, loadSearchHistory, saveRepoPrefs, saveSearchHistory, loadRecentRepos, recordRecentRepo, clearRecentRepos, loadSavedRepoFilters, saveSavedRepoFilters } from '../prefs'
import { sortSavedRepos, filterRepos } from '../lib/filters'
import { matchesRepoRules, type RepoFilterRule, type SavedRepoFilter } from '../lib/saved-filters'
import { RepoSavedFilterBar } from './RepoSavedFilterBar'
import { countAvailableUpdates } from '../lib/apps'
import { syncStarredRepositories } from '../lib/star-sync'
import { buildRepoCsv } from '../lib/csv'
import { GithubPanes } from '../GithubPanes'
import { ModuleTabs, type GithubTab } from './ModuleTabs'
import { RepoSidebar } from './RepoSidebar'
import { RepoList } from './RepoList'
import { RepoDetail } from './RepoDetail'
import { TagManager } from './TagManager'
import { SidebarFooter } from './SidebarFooter'
import { RepoImportDialog } from './RepoImportDialog'
import { planLibraryImport, type LibraryBackup, type LibraryImportMode } from '../lib/library-backup'
import { CollectionManager } from './CollectionManager'

function tagId(): string {
  return `gtag-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

export function ReposPane({
  tab,
  onTabChange,
  onOpenAccounts,
  onOpenMirrors,
  currentMirrorId,
  onCurrentMirrorChange,
  deepLinkRepo,
  deepLinkView,
  active,
}: {
  tab: GithubTab
  onTabChange: (tab: GithubTab) => void
  onOpenAccounts: () => void
  onOpenMirrors: () => void
  currentMirrorId: string
  onCurrentMirrorChange: (id: string) => void
  deepLinkRepo: string | null
  deepLinkView: GithubViewId | null
  active: boolean
}) {
  const tags = useGithubStore((state) => state.tags)
  const repos = useGithubStore((state) => state.repos)
  const appUpdates = useGithubStore((state) => state.apps)
  const collections = useGithubStore((state) => state.collections)
  const mirrors = useGithubStore((state) => state.mirrors)
  const upsertRepo = useGithubStore((state) => state.upsertRepo)
  const upsertTag = useGithubStore((state) => state.upsertTag)
  const deleteTag = useGithubStore((state) => state.deleteTag)
  const deleteRepo = useGithubStore((state) => state.deleteRepo)
  const batchDeleteRepos = useGithubStore((state) => state.batchDeleteRepos)
  const batchUpsertRepos = useGithubStore((state) => state.batchUpsertRepos)
  const batchUpdateRepos = useGithubStore((state) => state.batchUpdateRepos)
  const upsertCollection = useGithubStore((state) => state.upsertCollection)
  const deleteCollection = useGithubStore((state) => state.deleteCollection)
  const toast = useUi((state) => state.toast)
  const refresh = useGithubStore((state) => state.refresh)
  const loadAllRepos = useGithubStore((state) => state.loadAllRepos)
  const repoTotal = useGithubStore((state) => state.repoTotal)
  const truncatedRepos = useGithubStore((state) => state.truncatedRepos)
  const [prefs, setPrefs] = useState(loadRepoPrefs)
  const [savedFilters, setSavedFilters] = useState<SavedRepoFilter[]>(loadSavedRepoFilters)
  const [activeFilterId, setActiveFilterId] = useState<string | null>(null)
  const [refreshing, setRefreshing] = useState(false)
  const [selectedView, setSelectedView] = useState<GithubViewId>(() => deepLinkView ?? GITHUB_EXPLORE_VIEW)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selectedRepoId, setSelectedRepoId] = useState<string | null>(null)
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [query, setQuery] = useState('')
  const [committedQuery, setCommittedQuery] = useState('')
  const [page, setPage] = useState(1)
  const [tagManagerOpen, setTagManagerOpen] = useState(false)
  const [collectionManagerOpen, setCollectionManagerOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [syncingStars, setSyncingStars] = useState(false)
  const [searchHistory, setSearchHistory] = useState(loadSearchHistory)
  const [extraRepo, setExtraRepo] = useState<GithubRepo | null>(null)
  const [recentRepos, setRecentRepos] = useState(loadRecentRepos)
  const lookupSequenceRef = useRef(0)
  const previousDeepLinkRef = useRef<string | null>(null)
  const previousDeepLinkViewRef = useRef<GithubViewId | null>(deepLinkView)
  const searchRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (!active) return
    if (typeof window === 'undefined' || window.matchMedia('(pointer: coarse)').matches) return
    const focused = document.activeElement
    if (focused instanceof HTMLElement) {
      const tag = focused.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA' || focused.isContentEditable) return
    }
    searchRef.current?.focus()
  }, [active])

  const isExplore = selectedView === GITHUB_EXPLORE_VIEW
  const searchParams = useMemo(() => ({
    q: committedQuery,
    range: prefs.range,
    sort: prefs.sort,
    order: prefs.order,
    language: prefs.language,
    perPage: GITHUB_PER_PAGE,
    page,
  }), [committedQuery, prefs, page])
  const search = useGithubSearch(searchParams, isExplore && active)

  const selectedRepo = useMemo<GithubRepo | null>(() => {
    if (!selectedRepoId) return null
    const fromSearch = (search.data?.items ?? []).find((repo) => String(repo.id) === selectedRepoId)
    if (fromSearch) return fromSearch
    const saved = repos.find((repo) => repo.id === selectedRepoId)?.data
    if (saved) return saved
    if (extraRepo && String(extraRepo.id) === selectedRepoId) return extraRepo
    return null
  }, [selectedRepoId, search.data, repos, extraRepo])

  const selectedCollection = useMemo(() => (
    selectedView.startsWith(GITHUB_COLLECTION_VIEW_PREFIX)
      ? collections.find((collection) => `${GITHUB_COLLECTION_VIEW_PREFIX}${collection.id}` === selectedView) ?? null
      : null
  ), [collections, selectedView])

  const activeFilter = useMemo(() => savedFilters.find((filter) => filter.id === activeFilterId) ?? null, [activeFilterId, savedFilters])
  const listItems = useMemo<GithubRepo[]>(() => {
    if (isExplore) return search.data?.items ?? []
    const saved = selectedCollection ? repos : sortSavedRepos(repos)
    const matching = filterRepos(saved, selectedView, query, collections, tags)
    const filtered = activeFilter && activeFilter.rules.length > 0
      ? matching.filter((repo) => matchesRepoRules(repo, activeFilter.rules, tags))
      : matching
    const ordered = selectedCollection && query.trim() ? sortSavedRepos(filtered) : filtered
    return ordered.map((repo) => repo.data)
  }, [isExplore, search.data, repos, selectedView, query, collections, selectedCollection, tags, activeFilter])

  const totalCount = isExplore ? (search.data?.total ?? 0) : listItems.length
  const repoMap = useMemo(() => new Map(repos.map((repo) => [repo.id, repo])), [repos])
  const currentMirror = mirrors.find((mirror) => mirror.id === currentMirrorId) ?? mirrors[0]

  const rememberSearch = useCallback((value: string) => {
    const trimmed = value.trim()
    if (!trimmed) return
    setSearchHistory((previous) => {
      const next = [trimmed, ...previous.filter((entry) => entry !== trimmed)].slice(0, 8)
      saveSearchHistory(next)
      return next
    })
  }, [])

  const updatePrefs = useCallback((patch: Partial<GithubPrefs>, nextQuery?: string) => {
    setPrefs((previous) => {
      const next = { ...previous, ...patch }
      saveRepoPrefs(next)
      return next
    })
    const queryValue = (nextQuery ?? query).trim()
    setCommittedQuery(queryValue)
    setPage(1)
  }, [query])

  const viewAddress = useCallback((view: GithubViewId) => view.startsWith('tag:')
    ? tagAddress(view.slice(4))
    : view.startsWith(GITHUB_COLLECTION_VIEW_PREFIX)
      ? collectionAddress(view.slice(GITHUB_COLLECTION_VIEW_PREFIX.length))
      : tabAddress('repos'), [])

  const selectView = useCallback((view: GithubViewId) => {
    setSelectedView(view)
    setSelectedRepoId(null)
    setSelectedIds(new Set())
    setActiveFilterId(null)
    setPage(1)
    navigateToAddress(viewAddress(view))
  }, [viewAddress])

  const applySavedFilter = useCallback((filter: SavedRepoFilter) => {
    setActiveFilterId(filter.id)
    setQuery(filter.query)
    setCommittedQuery(filter.query)
    setPage(1)
    if (filter.view) {
      setSelectedView(filter.view)
      setSelectedRepoId(null)
      setSelectedIds(new Set())
      navigateToAddress(viewAddress(filter.view))
    }
  }, [viewAddress])

  const deleteSavedFilter = useCallback((id: string) => {
    setSavedFilters((previous) => {
      const next = previous.filter((filter) => filter.id !== id)
      saveSavedRepoFilters(next)
      return next
    })
    setActiveFilterId((current) => (current === id ? null : current))
  }, [])

  const saveCurrentFilter = useCallback((name: string, rules: RepoFilterRule[]) => {
    const next: SavedRepoFilter = {
      id: `gfilter-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name,
      query,
      view: selectedView,
      rules,
      createdAt: Date.now(),
    }
    setSavedFilters((previous) => {
      const updated = [...previous, next].slice(-30)
      saveSavedRepoFilters(updated)
      return updated
    })
    setActiveFilterId(next.id)
    toast({ title: t('development.github.repos.saved_filter.saved', { name }), tone: 'success' })
  }, [query, selectedView, toast])

  useEffect(() => {
    setSelectedIds((previous) => (previous.size === 0 ? previous : new Set()))
  }, [query, committedQuery, selectedView, page])

  useEffect(() => {
    if (previousDeepLinkViewRef.current === deepLinkView) return
    previousDeepLinkViewRef.current = deepLinkView
    if (deepLinkView) setSelectedView(deepLinkView)
    setSelectedRepoId(null)
  }, [deepLinkView])

  useEffect(() => {
    if (selectedRepoId && !selectedRepo) setSelectedRepoId(null)
  }, [selectedRepo, selectedRepoId])

  useEffect(() => {
    setSelectedIds((previous) => {
      if (previous.size === 0) return previous
      const present = new Set(repos.map((repo) => repo.id))
      let changed = false
      const next = new Set<string>()
      for (const id of previous) {
        if (present.has(id)) next.add(id)
        else changed = true
      }
      return changed ? next : previous
    })
  }, [repos])

  const toggleExpand = useCallback((id: string) => {
    setExpanded((previous) => {
      const next = new Set(previous)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }, [])

  const saveRepo = useCallback((repo: GithubRepo, patch: Partial<SavedGithubRepo>) => {
    const id = String(repo.id)
    const existing = useGithubStore.getState().repos.find((entry) => entry.id === id)
    const now = Date.now()
    const next: SavedGithubRepo = existing
      ? { ...existing, ...patch, updatedAt: now }
      : { id, fullName: repo.fullName, url: repo.url, data: repo, tagIds: [], pinned: false, favorited: false, notes: '', createdAt: now, updatedAt: now, ...patch }
    return upsertRepo(next)
  }, [upsertRepo])

  const togglePin = useCallback((repo: GithubRepo) => {
    const existing = useGithubStore.getState().repos.find((entry) => entry.id === String(repo.id))
    saveRepo(repo, { pinned: !existing?.pinned })
  }, [saveRepo])

  const toggleFav = useCallback((repo: GithubRepo) => {
    const existing = useGithubStore.getState().repos.find((entry) => entry.id === String(repo.id))
    saveRepo(repo, { favorited: !existing?.favorited })
  }, [saveRepo])

  const toggleTag = useCallback((repo: GithubRepo, tag: string) => {
    const existing = useGithubStore.getState().repos.find((entry) => entry.id === String(repo.id))
    const tagIds = existing?.tagIds ?? []
    saveRepo(repo, { tagIds: tagIds.includes(tag) ? tagIds.filter((id) => id !== tag) : [...tagIds, tag] })
  }, [saveRepo])

  const removeRepo = useCallback(async (repo: GithubRepo) => {
    const saved = useGithubStore.getState().repos.find((entry) => entry.id === String(repo.id))
    if (!saved) return
    const ok = await confirm({
      title: t('development.github.repos.remove_saved_title'),
      description: t('development.github.repos.remove_saved_desc', { name: repo.fullName }),
      confirmLabel: t('development.github.repos.remove_saved'),
      tone: 'danger',
    })
    if (!ok) return
    void deleteRepo(saved.id)
    setSelectedRepoId((current) => (current === saved.id ? null : current))
    setSelectedIds((previous) => {
      if (!previous.has(saved.id)) return previous
      const next = new Set(previous)
      next.delete(saved.id)
      return next
    })
  }, [deleteRepo])

  const checkRepo = useCallback((id: string, checked: boolean) => {
    setSelectedIds((previous) => {
      const next = new Set(previous)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const selectAllRepos = useCallback(() => {
    setSelectedIds((previous) => {
      const all = listItems.length > 0 && listItems.every((repo) => previous.has(String(repo.id)))
      const next = new Set(previous)
      for (const repo of listItems) {
        const id = String(repo.id)
        if (all) next.delete(id)
        else next.add(id)
      }
      return next
    })
  }, [listItems])

  const batchPin = useCallback((pinned: boolean) => {
    if (selectedIds.size > 0) void batchUpdateRepos(Array.from(selectedIds), { pinned })
  }, [batchUpdateRepos, selectedIds])

  const batchFav = useCallback((favorited: boolean) => {
    if (selectedIds.size > 0) void batchUpdateRepos(Array.from(selectedIds), { favorited })
  }, [batchUpdateRepos, selectedIds])

  const batchTag = useCallback((tagId: string, action: 'add' | 'remove') => {
    if (selectedIds.size > 0) {
      void batchUpdateRepos(Array.from(selectedIds), action === 'add' ? { addTagIds: [tagId] } : { removeTagIds: [tagId] })
    }
  }, [batchUpdateRepos, selectedIds])

  const batchRemove = useCallback(async () => {
    if (selectedIds.size === 0) return
    const ok = await confirm({
      title: t('development.github.repos.remove_batch_title', { count: selectedIds.size }),
      description: t('development.github.repos.remove_batch_desc', { count: selectedIds.size }),
      confirmLabel: t('development.github.repos.remove_saved'),
      tone: 'danger',
    })
    if (!ok) return
    const removed = new Set(selectedIds)
    void batchDeleteRepos(Array.from(removed))
    setSelectedIds(new Set())
    setSelectedRepoId((current) => (current && removed.has(current) ? null : current))
  }, [batchDeleteRepos, selectedIds])

  const selectRepo = useCallback((repo: GithubRepo) => {
    setSelectedRepoId(String(repo.id))
    setRecentRepos(recordRecentRepo(repo.fullName, repo.owner.avatarUrl))
    navigateToAddress(repoAddress(repo.fullName))
  }, [])

  const openRecent = useCallback((fullName: string) => {
    navigateToAddress(repoAddress(fullName))
  }, [])

  const selectedFullName = selectedRepo?.fullName ?? null
  useEffect(() => {
    const sequence = ++lookupSequenceRef.current
    const previous = previousDeepLinkRef.current
    previousDeepLinkRef.current = deepLinkRepo
    if (!deepLinkRepo) {
      if (previous) {
        setSelectedRepoId(null)
        setExtraRepo(null)
      }
      return
    }
    const normalized = deepLinkRepo.toLowerCase()
    if (selectedFullName?.toLowerCase() === normalized) return
    const saved = repos.find((repo) => repo.fullName.toLowerCase() === normalized)
    if (saved) {
      setSelectedView(GITHUB_ALL_VIEW)
      setSelectedRepoId(saved.id)
      return
    }
    const controller = new AbortController()
    void githubApi.repoLookup(deepLinkRepo, controller.signal)
      .then((repo) => {
        if (controller.signal.aborted || sequence !== lookupSequenceRef.current) return
        setSelectedView(GITHUB_ALL_VIEW)
        setExtraRepo(repo)
        setSelectedRepoId(String(repo.id))
      })
      .catch((error) => {
        if (controller.signal.aborted || sequence !== lookupSequenceRef.current) return
        toast({ title: t('development.github.repos.deep_link_missing'), description: error instanceof Error ? error.message : undefined, tone: 'danger' })
      })
    return () => controller.abort()
  }, [deepLinkRepo, repos, selectedFullName, toast])

  const addTag = useCallback((name: string, color: string, parentId: string | null) => {
    const now = Date.now()
    void upsertTag({ id: tagId(), name, color, parentId, sortOrder: tags.filter((tag) => tag.parentId === parentId).length, createdAt: now, updatedAt: now })
  }, [tags, upsertTag])

  const updateTag = useCallback((id: string, patch: { name: string; color: string; parentId: string | null }) => {
    const existing = tags.find((tag) => tag.id === id)
    if (!existing) return
    void upsertTag({ ...existing, ...patch, updatedAt: Date.now() })
  }, [tags, upsertTag])

  const refreshLocal = useCallback(async () => {
    setRefreshing(true)
    try {
      await refresh()
    } finally {
      setRefreshing(false)
    }
  }, [refresh])

  const syncStars = useCallback(async () => {
    if (syncingStars) return
    setSyncingStars(true)
    try {
      const existing = new Set(useGithubStore.getState().repos.map((repo) => repo.id))
      let added = 0
      const result = await syncStarredRepositories(existing, (repo) => saveRepo(repo, {}), undefined, async (repos) => {
        const now = Date.now()
        const saved: SavedGithubRepo[] = repos.map((repo) => ({
          id: String(repo.id),
          fullName: repo.fullName,
          url: repo.url,
          data: repo,
          tagIds: [],
          pinned: false,
          favorited: false,
          notes: '',
          createdAt: now,
          updatedAt: now,
        }))
        const outcome = await batchUpsertRepos(saved)
        added += outcome.saved
        return outcome
      })
      const totalAdded = result.added + added
      toast({
        title: result.failed > 0
          ? t('development.github.repos.stars_synced_with_failures', { added: totalAdded, failed: result.failed })
          : result.truncated
            ? t('development.github.repos.stars_synced_partial', { added: totalAdded, total: result.scanned, pages: result.pages })
            : t('development.github.repos.stars_synced', { added: totalAdded, total: result.scanned }),
        tone: result.failed > 0 || result.truncated ? 'warning' : 'success',
      })
    } catch (error) {
      toast({ title: t('development.github.repos.stars_sync_failed'), description: error instanceof Error ? error.message : undefined, tone: 'danger' })
    } finally {
      setSyncingStars(false)
    }
  }, [batchUpsertRepos, saveRepo, syncingStars, toast])

  const addCollection = useCallback((name: string, description: string, parentId: string | null = null) => {
    const now = Date.now()
    void upsertCollection({
      id: `gh-collection-${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`,
      name,
      description,
      parentId,
      repoIds: [],
      createdAt: now,
      updatedAt: now,
    })
  }, [upsertCollection])

  const updateCollection = useCallback((id: string, patch: { name: string; description: string; parentId: string | null }) => {
    const existing = collections.find((collection) => collection.id === id)
    if (existing) void upsertCollection({ ...existing, ...patch, updatedAt: Date.now() })
  }, [collections, upsertCollection])

  const removeCollection = useCallback((id: string) => {
    void deleteCollection(id)
    if (selectedView === `${GITHUB_COLLECTION_VIEW_PREFIX}${id}`) selectView(GITHUB_ALL_VIEW)
  }, [deleteCollection, selectedView, selectView])

  const toggleCollectionRepo = useCallback((repoId: string, checked: boolean) => {
    if (!selectedCollection) return
    const repoIds = checked
      ? [...selectedCollection.repoIds.filter((id) => id !== repoId), repoId]
      : selectedCollection.repoIds.filter((id) => id !== repoId)
    void upsertCollection({ ...selectedCollection, repoIds, updatedAt: Date.now() })
  }, [selectedCollection, upsertCollection])

  const importBackup = useCallback(async (backup: LibraryBackup, mode: LibraryImportMode): Promise<boolean> => {
    const state = useGithubStore.getState()
    const plan = planLibraryImport(backup, { tags: state.tags, repos: state.repos, collections: state.collections }, mode)
    if (mode === 'replace') {
      for (const id of plan.removeCollectionIds) {
        if (!(await state.deleteCollection(id))) return false
      }
      if (plan.removeRepoIds.length > 0 && !(await state.batchDeleteRepos(plan.removeRepoIds))) return false
      const removing = new Set(plan.removeTagIds)
      const roots = state.tags.filter((tag) => removing.has(tag.id) && (!tag.parentId || !removing.has(tag.parentId)))
      for (const root of roots) {
        if (!(await state.deleteTag(root.id))) return false
      }
    }
    for (const tag of plan.tags) {
      if (!(await state.upsertTag(tag))) return false
    }
    if (plan.repos.length > 0) {
      const outcome = await state.batchUpsertRepos(plan.repos)
      if (outcome.failed > 0) return false
    }
    for (const collection of plan.collections) {
      if (!(await state.upsertCollection(collection))) return false
    }
    toast({
      title: t('development.github.repos.backup_done', {
        repos: plan.repos.length,
        tags: plan.tags.length,
        collections: plan.collections.length,
      }),
      tone: 'success',
    })
    return true
  }, [toast])

  const exportLibrary = useCallback(() => {
    const payload = {
      version: 2,
      exportedAt: new Date().toISOString(),
      tags,
      repos,
      collections,
    }
    const url = URL.createObjectURL(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `github-repos-${new Date().toISOString().slice(0, 10)}.json`
    anchor.rel = 'noopener'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast({ title: t('development.github.repos.export_done'), tone: 'success' })
  }, [tags, repos, collections, toast])

  const exportRepoCsv = useCallback(() => {
    if (repos.length === 0) {
      toast({ title: t('development.github.repos.no_repos'), tone: 'warning' })
      return
    }
    const url = URL.createObjectURL(new Blob(['\uFEFF', buildRepoCsv(repos, tags)], { type: 'text/csv;charset=utf-8' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `github-repos-${new Date().toISOString().slice(0, 10)}.csv`
    anchor.rel = 'noopener'
    document.body.appendChild(anchor)
    anchor.click()
    anchor.remove()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
    toast({ title: t('development.github.repos.export_csv_done'), tone: 'success' })
  }, [tags, repos, toast])

  const sidebar = ({ closeSidebar }: { closeSidebar: () => void }) => (
    <RepoSidebar
      tags={tags}
      collections={collections}
      savedRepos={repos}
      repoTotal={repoTotal}
      selectedView={selectedView}
      onSelect={(view) => { selectView(view); closeSidebar() }}
      expanded={expanded}
      onToggleExpand={toggleExpand}
      onManageTags={() => { setTagManagerOpen(true); closeSidebar() }}
      onManageCollections={() => { setCollectionManagerOpen(true); closeSidebar() }}
      onImportRepo={() => { setImportOpen(true); closeSidebar() }}
      onAddTag={addTag}
      onUpdateTag={updateTag}
      onDeleteTags={(id) => void deleteTag(id)}
      onSaveCollection={(collection) => void upsertCollection(collection)}
      onDeleteCollection={removeCollection}
      recentRepos={recentRepos}
      onOpenRecent={(fullName) => { openRecent(fullName); closeSidebar() }}
      onClearRecent={() => setRecentRepos(clearRecentRepos())}
    />
  )

  return (
    <>
      <GithubPanes
        title={t('development.github.repos.title')}
        detailTitle={selectedRepo?.fullName ?? t('development.github.repos.title')}
        sidebarHeader={<ModuleTabs value={tab} onChange={onTabChange} updateCount={countAvailableUpdates(appUpdates)} />}
        sidebarFooter={<SidebarFooter onOpenAccounts={onOpenAccounts} onOpenMirrors={onOpenMirrors} currentMirrorName={currentMirror?.name} />}
        detailDisabled={!selectedRepo}
        detailKey={selectedRepoId}
        active={active}
        sidebar={sidebar}
        list={({ toggleSidebar, toggleDetail, detailDisabled }) => (
          <RepoList
            filterBar={(
              <RepoSavedFilterBar
                filters={savedFilters}
                activeId={activeFilterId}
                tags={tags}
                onApply={applySavedFilter}
                onDeactivate={() => setActiveFilterId(null)}
                onDelete={deleteSavedFilter}
                onSave={saveCurrentFilter}
              />
            )}
            isExplore={isExplore}
            query={query}
            onQueryChange={setQuery}
            searchRef={searchRef}
            onCommitSearch={(value) => { const trimmed = value.trim(); setQuery(trimmed); setCommittedQuery(trimmed); setPage(1); rememberSearch(trimmed) }}
            onClear={() => { setQuery(''); setCommittedQuery(''); setPage(1) }}
            searchHistory={searchHistory}
            onPickSearchHistory={(value) => { const trimmed = value.trim(); setQuery(trimmed); setCommittedQuery(trimmed); setPage(1) }}
            onGoDiscover={() => selectView(GITHUB_EXPLORE_VIEW)}
            loading={search.loading || refreshing}
            error={search.error instanceof Error ? search.error.message : null}
            prefs={prefs}
            onUpdatePrefs={updatePrefs}
            mirrors={mirrors}
            currentMirrorId={currentMirrorId}
            onCurrentMirrorChange={onCurrentMirrorChange}
            onManageMirrors={onOpenMirrors}
            onRefresh={() => { if (isExplore) void search.refetch(); else void refreshLocal() }}
            items={listItems}
            totalCount={totalCount}
            incomplete={Boolean(search.data?.incomplete)}
            savedTotal={repoTotal}
            savedTruncated={truncatedRepos}
            onLoadAllSaved={() => void loadAllRepos()}
            page={page}
            onPageChange={setPage}
            repoMap={repoMap}
            tags={tags}
            collection={selectedCollection}
            onToggleCollectionRepo={toggleCollectionRepo}
            selectedRepoId={selectedRepoId}
            selectedIds={selectedIds}
            onCheckRepo={checkRepo}
            onSelectAllRepos={selectAllRepos}
            onBatchPin={batchPin}
            onBatchFav={batchFav}
            onBatchTag={batchTag}
            onBatchRemove={batchRemove}
            onSelectRepo={selectRepo}
            onTogglePin={togglePin}
            onToggleFav={toggleFav}
            onToggleTag={toggleTag}
            onRemoveRepo={removeRepo}
            onSyncStars={() => void syncStars()}
            syncingStars={syncingStars}
            onExportLibrary={exportLibrary}
            onExportCsv={exportRepoCsv}
            toggleSidebar={toggleSidebar}
            toggleDetail={toggleDetail}
            detailDisabled={detailDisabled}
          />
        )}
        detail={<RepoDetail repo={selectedRepo} mirror={currentMirror} notes={selectedRepo ? repos.find((entry) => entry.id === String(selectedRepo.id))?.notes ?? '' : ''} onUpdateNotes={selectedRepo && repos.some((entry) => entry.id === String(selectedRepo.id)) ? (notes) => saveRepo(selectedRepo, { notes }) : undefined} onOpenRepo={(next) => { setExtraRepo(next); setSelectedRepoId(String(next.id)); setRecentRepos(recordRecentRepo(next.fullName, next.owner.avatarUrl)); navigateToAddress(repoAddress(next.fullName)) }} />}
      />
      <TagManager
        open={tagManagerOpen}
        onClose={() => setTagManagerOpen(false)}
        tags={tags}
        title={t('development.github.tags.manage_title')}
        description={t('development.github.tags.manage_desc')}
        onAdd={addTag}
        onUpdate={updateTag}
        onDelete={(id) => void deleteTag(id)}
      />
      <CollectionManager
        open={collectionManagerOpen}
        onClose={() => setCollectionManagerOpen(false)}
        collections={collections}
        onAdd={addCollection}
        onUpdate={updateCollection}
        onDelete={removeCollection}
      />
      <RepoImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        onImport={async (repo) => {
          const saved = await saveRepo(repo, {})
          if (!saved) return false
          setSelectedView(GITHUB_ALL_VIEW)
          setSelectedRepoId(String(repo.id))
          navigateToAddress(repoAddress(repo.fullName))
          toast({ title: t('development.github.repos.import_done', { name: repo.fullName }), tone: 'success' })
          return true
        }}
        onImportBackup={importBackup}
      />
    </>
  )
}
