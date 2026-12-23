import { useEffect, useMemo, useRef, useState } from 'react'
import type { GistFilesPatch, GistItem, GistPrefs, GistViewId, SavedGist } from '@shared/development/github/types'
import { GIST_ALL_VIEW, GIST_MY_GITHUB_VIEW, GIST_EXPLORE_VIEW, extractUsernameFromView, isRemoteView } from '@shared/development/github/types'
import { MAX_GIST_DATA_BYTES } from '@shared/development/github/limits'
import { utf8ByteLength } from '@shared/text-utils'
import { t } from '../../../../lib/i18n'
import { navigateToAddress } from '../../../../lib/app-history'
import { useGithubStore } from '../store'
import { loadGistPrefs, loadGistViewMode, saveGistPrefs, saveGistViewMode } from '../prefs'
import { useGistDetailRemote, useRemoteGists } from '../cache'
import { githubApi } from '../api'
import { gistAddress, gistListSearch } from '../routes'
import { filterGists, sortGists } from '../lib/filters'
import { countAvailableUpdates } from '../lib/apps'
import { buildGistFilesPatch } from '../lib/gist-files'
import { GithubPanes } from '../GithubPanes'
import { ModuleTabs, type GithubTab } from './ModuleTabs'
import { GistSidebar } from './GistSidebar'
import { GistList } from './GistList'
import { GistDetail } from './GistDetail'
import { TagManager } from './TagManager'
import { SidebarFooter } from './SidebarFooter'
import { GistCreateDialog, GistImportDialog } from './GistDialogs'
import { ExportHistoryDialog } from './ExportHistoryDialog'
import { GistHistoryDialog } from './GistHistoryDialog'
import { confirm } from '../../../../components/overlay'
import { Button, Spinner } from '../../../../components/primitives'
import { useUi } from '../../../../store/ui'

function causeText(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function tagId(): string {
  return `gist-tag-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`
}

function wrapRemote(gist: GistItem, local: SavedGist | undefined): SavedGist {
  if (local) return { ...local, data: gist }
  return { id: gist.id, description: gist.description, url: gist.url, data: gist, tagIds: [], pinned: false, favorited: false, notes: '', createdAt: Date.parse(gist.createdAt) || 0, updatedAt: Date.parse(gist.updatedAt) || 0 }
}

export function GistsPane({
  tab,
  onTabChange,
  onOpenAccounts,
  onOpenMirrors,
  currentMirrorId,
  deepLinkGistId,
  initialView,
  initialPage,
  active,
}: {
  tab: GithubTab
  onTabChange: (tab: GithubTab) => void
  onOpenAccounts: () => void
  onOpenMirrors: () => void
  currentMirrorId: string
  deepLinkGistId: string | null
  initialView?: GistViewId
  initialPage?: number
  active: boolean
}) {
  const gistTags = useGithubStore((state) => state.gistTags)
  const gists = useGithubStore((state) => state.gists)
  const accounts = useGithubStore((state) => state.accounts)
  const appUpdates = useGithubStore((state) => state.apps)
  const appUpdates = useGithubStore((state) => state.apps)
  const activeAccountId = useGithubStore((state) => state.activeAccountId)
  const exportsEnabled = useGithubStore((state) => state.capabilities.exports)
  const mirrors = useGithubStore((state) => state.mirrors)
  const upsertGist = useGithubStore((state) => state.upsertGist)
  const patchGist = useGithubStore((state) => state.patchGist)
  const deleteGist = useGithubStore((state) => state.deleteGist)
  const batchDelete = useGithubStore((state) => state.batchDeleteGists)
  const batchUpdate = useGithubStore((state) => state.batchUpdateGists)
  const upsertGistTag = useGithubStore((state) => state.upsertGistTag)
  const deleteGistTag = useGithubStore((state) => state.deleteGistTag)
  const refresh = useGithubStore((state) => state.refresh)
  const loadAllGists = useGithubStore((state) => state.loadAllGists)
  const gistTotal = useGithubStore((state) => state.gistTotal)
  const truncatedGists = useGithubStore((state) => state.truncatedGists)
  const toast = useUi((state) => state.toast)
  const [prefs, setPrefs] = useState(loadGistPrefs)
  const [refreshing, setRefreshing] = useState(false)
  const [viewMode, setViewMode] = useState<'list' | 'card'>(loadGistViewMode)
  const [selectedView, setSelectedView] = useState<GistViewId>(initialView ?? GIST_ALL_VIEW)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [selectedGistId, setSelectedGistId] = useState<string | null>(null)
  const [selectedRemoteId, setSelectedRemoteId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set())
  const [remotePage, setRemotePage] = useState(initialPage ?? 1)
  const [tagManagerOpen, setTagManagerOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [createOpen, setCreateOpen] = useState(false)
  const [exportHistoryOpen, setExportHistoryOpen] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [searchIds, setSearchIds] = useState<Set<string> | null>(null)
  const [searchLoading, setSearchLoading] = useState(false)
  const [fullGists, setFullGists] = useState<Map<string, SavedGist>>(new Map())
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState<string | null>(null)
  const [deepLinkGist, setDeepLinkGist] = useState<GistItem | null>(null)
  const lookupSequenceRef = useRef(0)
  const previousDeepLinkRef = useRef<string | null>(null)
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

  const remote = isRemoteView(selectedView)
  const remoteUsername = extractUsernameFromView(selectedView)
  const remoteType = selectedView === GIST_EXPLORE_VIEW ? 'public' : selectedView === GIST_MY_GITHUB_VIEW ? 'mine' : 'user'
  const remoteAccountId = selectedView === GIST_MY_GITHUB_VIEW
    ? activeAccountId
    : accounts.find((account) => account.username.toLowerCase() === remoteUsername?.toLowerCase())?.id ?? null
  const remoteQuery = useRemoteGists(
    remoteType,
    remoteUsername,
    remotePage,
    remote && active,
    remoteAccountId,
  )
  const remoteDetail = useGistDetailRemote(remote && active ? selectedRemoteId : null, remoteAccountId)
  const remoteItems = useMemo(() => (remoteQuery.data?.items ?? []).map((gist) => wrapRemote(gist, gists.find((local) => local.id === gist.id))), [remoteQuery.data, gists])
  const filteredRemote = useMemo(() => {
    const needle = query.trim().toLowerCase()
    return needle ? remoteItems.filter((gist) => gist.description.toLowerCase().includes(needle) || gist.data.files.some((file) => file.filename.toLowerCase().includes(needle))) : remoteItems
  }, [remoteItems, query])
  const filteredLocal = useMemo(() => {
    const inView = filterGists(gists, selectedView, '', gistTags)
    const needle = query.trim().toLowerCase()
    const list = !needle
      ? inView
      : searchIds
        ? inView.filter((gist) => searchIds.has(gist.id))
        : filterGists(inView, selectedView, needle, gistTags)
    return sortGists(list, prefs)
  }, [gists, gistTags, selectedView, query, prefs, searchIds])
  const items = remote ? filteredRemote : filteredLocal
  const selectedLocal = gists.find((gist) => gist.id === selectedGistId) ?? null
  const selectedRemote = remote ? remoteItems.find((gist) => gist.id === selectedRemoteId) ?? null : null
  const needsFull = Boolean(selectedLocal?.data.files.some((file) => file.truncated))
  const localDetail = selectedLocal
    ? needsFull
      ? fullGists.get(selectedLocal.id)?.data ?? null
      : selectedLocal.data
    : null
  const linkedGist = !remote && deepLinkGist?.id === selectedGistId ? deepLinkGist : null
  const detailGist = remote ? remoteDetail.data ?? selectedRemote?.data ?? null : linkedGist ?? localDetail
  const ownUsernames = useMemo(() => new Set(accounts.map((account) => account.username)), [accounts])
  const canEditRemote = Boolean(detailGist?.owner && ownUsernames.has(detailGist.owner.login))
  const canPushLocal = Boolean(!remote && selectedLocal && detailGist?.owner && ownUsernames.has(detailGist.owner.login))
  const savedRemoteIds = useMemo(() => new Set(gists.map((gist) => gist.id)), [gists])
  const currentMirror = mirrors.find((mirror) => mirror.id === currentMirrorId) ?? mirrors[0]
  const activeAccount = accounts.find((account) => account.id === activeAccountId) ?? accounts[0] ?? null

  useEffect(() => {
    setSelectedView(initialView ?? GIST_ALL_VIEW)
    setRemotePage(initialPage ?? 1)
  }, [initialView, initialPage])

  useEffect(() => {
    setSelectedIds((previous) => (previous.size === 0 ? previous : new Set()))
  }, [query, selectedView, remotePage])

  useEffect(() => {
    if (selectedRemoteId && remote && !selectedRemote) setSelectedRemoteId(null)
  }, [selectedRemoteId, selectedRemote, remote])

  useEffect(() => {
    if (selectedGistId && !selectedLocal && deepLinkGist?.id !== selectedGistId) setSelectedGistId(null)
  }, [selectedGistId, selectedLocal, deepLinkGist?.id])

  useEffect(() => {
    const sequence = ++lookupSequenceRef.current
    const previous = previousDeepLinkRef.current
    previousDeepLinkRef.current = deepLinkGistId
    if (!deepLinkGistId) {
      if (previous) {
        setSelectedGistId(null)
        setSelectedRemoteId(null)
        setDeepLinkGist(null)
      }
      return
    }
    const local = gists.find((gist) => gist.id === deepLinkGistId)
    if (local) {
      if (selectedGistId !== local.id) {
        setSelectedView(GIST_ALL_VIEW)
        setSelectedGistId(local.id)
      }
      return
    }
    if (deepLinkGist?.id === deepLinkGistId) return
    const controller = new AbortController()
    void githubApi.gistDetail(deepLinkGistId, activeAccountId, controller.signal)
      .then((gist) => {
        if (controller.signal.aborted || sequence !== lookupSequenceRef.current) return
        setSelectedView(GIST_ALL_VIEW)
        setDeepLinkGist(gist)
        setSelectedGistId(gist.id)
      })
      .catch((error) => {
        if (controller.signal.aborted || sequence !== lookupSequenceRef.current) return
        toast({ title: t('development.github.gists.deep_link_missing'), description: causeText(error), tone: 'danger' })
      })
    return () => controller.abort()
  }, [deepLinkGistId, gists, selectedGistId, deepLinkGist?.id, activeAccountId, toast])

  const needle = query.trim()
  useEffect(() => {
    if (remote || !needle || !active) {
      setSearchIds(null)
      setSearchLoading(false)
      return
    }
    let cancelled = false
    const controller = new AbortController()
    const timer = window.setTimeout(() => {
      setSearchLoading(true)
      githubApi.searchSavedGists(needle, controller.signal)
        .then((ids) => { if (!cancelled) setSearchIds(new Set(ids)) })
        .catch((error) => {
          if (cancelled) return
          setSearchIds(null)
          toast({ title: causeText(error), tone: 'danger' })
        })
        .finally(() => { if (!cancelled) setSearchLoading(false) })
    }, 200)
    return () => {
      cancelled = true
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [needle, remote, active, toast])

  const localId = selectedLocal?.id ?? null
  const localUpdatedAt = selectedLocal?.updatedAt ?? 0
  useEffect(() => {
    if (remote || !active || !localId || !needsFull) {
      setDetailLoading(false)
      setDetailError(null)
      return
    }
    const cached = fullGists.get(localId)
    if (cached && cached.updatedAt >= localUpdatedAt) {
      setDetailLoading(false)
      return
    }
    let cancelled = false
    setDetailLoading(true)
    setDetailError(null)
    githubApi.getSavedGist(localId)
      .then((gist) => {
        if (cancelled) return
        setFullGists((previous) => {
          const next = new Map(previous)
          next.delete(localId)
          next.set(localId, gist)
          while (next.size > 20) {
            const oldest = next.keys().next().value
            if (oldest === undefined) break
            next.delete(oldest)
          }
          return next
        })
      })
      .catch((error) => { if (!cancelled) setDetailError(causeText(error)) })
      .finally(() => { if (!cancelled) setDetailLoading(false) })
    return () => { cancelled = true }
  }, [remote, active, localId, localUpdatedAt, needsFull, fullGists])

  const retryFull = () => {
    if (!localId) return
    setDetailError(null)
    setFullGists((previous) => {
      const next = new Map(previous)
      next.delete(localId)
      return next
    })
  }

  const updatePrefs = (patch: Partial<GistPrefs>) => {
    setPrefs((previous) => {
      const next = { ...previous, ...patch }
      saveGistPrefs(next)
      return next
    })
  }
  const changeViewMode = (mode: 'list' | 'card') => {
    setViewMode(mode)
    saveGistViewMode(mode)
  }
  const selectView = (view: GistViewId) => {
    setSelectedView(view)
    setRemotePage(1)
    setSelectedGistId(null)
    setSelectedRemoteId(null)
    setSelectedIds(new Set())
    setQuery('')
    navigateToAddress('/development/github/gists', gistListSearch(view, 1))
  }
  const changeRemotePage = (page: number) => {
    setRemotePage(page)
    navigateToAddress('/development/github/gists', gistListSearch(selectedView, page))
  }
  const toggleExpand = (id: string) => setExpanded((previous) => { const next = new Set(previous); if (next.has(id)) next.delete(id); else next.add(id); return next })
  const persist = (gist: SavedGist) => upsertGist({ ...gist, updatedAt: Date.now() })
  const currentGist = (gist: SavedGist) => useGithubStore.getState().gists.find((entry) => entry.id === gist.id) ?? gist
  const togglePin = (gist: SavedGist) => { const current = currentGist(gist); void patchGist(current.id, { pinned: !current.pinned }) }
  const toggleFav = (gist: SavedGist) => { const current = currentGist(gist); void patchGist(current.id, { favorited: !current.favorited }) }
  const toggleTag = (gist: SavedGist, tag: string) => { const current = currentGist(gist); void patchGist(current.id, { tagIds: current.tagIds.includes(tag) ? current.tagIds.filter((id) => id !== tag) : [...current.tagIds, tag] }) }
  const updateNotes = (notes: string) => { if (selectedGistId) void patchGist(selectedGistId, { notes }) }
  const snapshotFits = (data: GistItem): boolean =>
    utf8ByteLength(JSON.stringify(data)) <= MAX_GIST_DATA_BYTES
  const snapshotTooLarge = (): string =>
    t('development.github.gists.snapshot_too_large', {
      limit: Math.round(MAX_GIST_DATA_BYTES / (1024 * 1024)),
    })
  const saveLocal = async (gist: SavedGist): Promise<boolean> => {
    let data = gist.data
    if (data.files.some((file) => !file.content && file.size > 0)) {
      try {
        data = await githubApi.gistDetail(gist.id, remoteAccountId)
      } catch (cause) {
        toast({ title: cause instanceof Error ? cause.message : t('development.github.common.load_failed'), tone: 'danger' })
        return false
      }
    }
    if (!snapshotFits(data)) {
      toast({ title: snapshotTooLarge(), tone: 'danger' })
      return false
    }
    const now = Date.now()
    const saved = await persist({ id: gist.id, description: data.description, url: data.url, data, tagIds: [], pinned: false, favorited: false, notes: '', createdAt: now, updatedAt: now })
    if (!saved) return false
    setSelectedGistId(gist.id)
    navigateToAddress(gistAddress(gist.id))
    return true
  }
  const check = (id: string, next: boolean) => setSelectedIds((previous) => { const set = new Set(previous); if (next) set.add(id); else set.delete(id); return set })
  const selectAll = () => setSelectedIds((previous) => { const all = items.length > 0 && items.every((gist) => previous.has(gist.id)); const next = new Set(previous); items.forEach((gist) => { if (all) next.delete(gist.id); else next.add(gist.id) }); return next })
  const batchPin = (pinned: boolean) => { if (selectedIds.size > 0) void batchUpdate(Array.from(selectedIds), { pinned }) }
  const batchFav = (favorited: boolean) => { if (selectedIds.size > 0) void batchUpdate(Array.from(selectedIds), { favorited }) }
  const batchTag = (tag: string, action: 'add' | 'remove') => { if (selectedIds.size > 0) void batchUpdate(Array.from(selectedIds), action === 'add' ? { addTagIds: [tag] } : { removeTagIds: [tag] }) }
  const batchRemove = async () => {
    if (selectedIds.size === 0) return
    const ok = await confirm({ title: t('development.github.gists.delete_title'), description: t('development.github.gists.delete_batch_desc', { count: selectedIds.size }), confirmLabel: t('development.github.gists.confirm_delete'), tone: 'danger' })
    if (!ok) return
    void batchDelete(Array.from(selectedIds))
    setSelectedIds(new Set())
    setSelectedGistId(null)
  }
  const deleteOne = async (id: string) => {
    if (remote) {
      if (!canEditRemote) return
      const ok = await confirm({ title: t('development.github.gists.delete_title'), description: t('development.github.gists.delete_remote_desc', { description: detailGist?.description ?? id }), confirmLabel: t('development.github.gists.confirm_delete'), tone: 'danger' })
      if (!ok) return
      try { await githubApi.deleteRemoteGist(id, remoteAccountId); if (savedRemoteIds.has(id)) void deleteGist(id); setSelectedRemoteId(null); void remoteQuery.refetch() }
      catch (cause) { toast({ title: cause instanceof Error ? cause.message : t('development.github.gists.delete_failed'), tone: 'danger' }) }
      return
    }
    const ok = await confirm({ title: t('development.github.gists.delete_title'), description: t('development.github.gists.delete_local_desc', { description: selectedLocal?.description ?? id }), confirmLabel: t('development.github.gists.confirm_delete'), tone: 'danger' })
    if (!ok) return
    void deleteGist(id)
    setSelectedGistId(null)
  }
  const updateRemote = async (gist: GistItem, files: GistFilesPatch) => {
    const updated = await githubApi.updateRemoteGist(gist.id, {
      description: gist.description,
      ...(Object.keys(files).length > 0 ? { files } : {}),
    }, remoteAccountId)
    setSelectedRemoteId(updated.id)
    const local = gists.find((entry) => entry.id === gist.id)
    if (local) persist({ ...local, data: updated, updatedAt: Date.now() })
    void remoteQuery.refetch()
    void remoteDetail.refetch()
  }
  const restoreRemoteRevision = async (revision: GistItem): Promise<boolean> => {
    if (!remote || !canEditRemote || !detailGist) return false
    try {
      const files = buildGistFilesPatch(detailGist.files, revision.files)
      const updated = await githubApi.updateRemoteGist(detailGist.id, {
        description: revision.description,
        ...(Object.keys(files).length > 0 ? { files } : {}),
      }, remoteAccountId)
      setSelectedRemoteId(updated.id)
      const local = gists.find((entry) => entry.id === detailGist.id)
      if (local) await persist({ ...local, description: updated.description, data: updated, updatedAt: Date.now() })
      void remoteQuery.refetch()
      void remoteDetail.refetch()
      toast({ title: t('development.github.gists.history_restored'), tone: 'success' })
      return true
    } catch (cause) {
      toast({ title: t('development.github.gists.history_restore_failed'), description: causeText(cause), tone: 'danger' })
      return false
    }
  }
  const updateLocal = (gist: GistItem) => {
    const current = useGithubStore.getState().gists.find((entry) => entry.id === selectedGistId)
    if (!current) return Promise.resolve(false)
    if (!snapshotFits(gist)) return Promise.reject(new Error(snapshotTooLarge()))
    return persist({ ...current, description: gist.description, url: gist.url || current.url, data: gist })
  }
  const pushLocal = async () => {
    if (!selectedLocal || !detailGist) return
    const ok = await confirm({
      title: t('development.github.gists.push_confirm_title'),
      description: t('development.github.gists.push_confirm_desc', { name: detailGist.description || detailGist.id }),
      confirmLabel: t('development.github.gists.push_to_github'),
      tone: 'danger',
    })
    if (!ok) return
    const ownerAccountId = accounts.find((account) => account.username.toLowerCase() === detailGist.owner?.login.toLowerCase())?.id ?? null
    try {
      const remoteGist = await githubApi.remoteGistDetail(selectedLocal.id, ownerAccountId)
      const patch = buildGistFilesPatch(remoteGist.files, detailGist.files)
      const updated = await githubApi.updateRemoteGist(selectedLocal.id, {
        description: detailGist.description,
        ...(Object.keys(patch).length > 0 ? { files: patch } : {}),
      }, ownerAccountId)
      const saved = await persist({ ...selectedLocal, description: updated.description, url: updated.url, data: updated, updatedAt: Date.now() })
      if (saved) toast({ title: t('development.github.gists.push_done'), tone: 'success' })
    } catch (cause) {
      toast({ title: t('development.github.gists.push_failed'), description: causeText(cause), tone: 'danger' })
    }
  }
  const addTag = (name: string, color: string, parentId: string | null) => { const now = Date.now(); void upsertGistTag({ id: tagId(), name, color, parentId, sortOrder: gistTags.filter((tag) => tag.parentId === parentId).length, createdAt: now, updatedAt: now }) }
  const editTag = (id: string, patch: { name: string; color: string; parentId: string | null }) => { const existing = gistTags.find((tag) => tag.id === id); if (existing) void upsertGistTag({ ...existing, ...patch, updatedAt: Date.now() }) }
  const refreshLocal = async () => {
    setRefreshing(true)
    try {
      await refresh()
    } finally {
      setRefreshing(false)
    }
  }

  const remoteTitle = selectedView === GIST_EXPLORE_VIEW ? t('development.github.gists.public_gists') : selectedView === GIST_MY_GITHUB_VIEW ? `${t('development.github.gists.my_github')}${activeAccount ? ` · ${activeAccount.username}` : ''}` : remoteUsername ? t('development.github.gists.user_gists', { username: remoteUsername }) : t('development.github.gists.explore_github')

  return (
    <>
      <GithubPanes
        title={t('development.github.gists.title')}
        sidebarHeader={<ModuleTabs value={tab} onChange={onTabChange} updateCount={countAvailableUpdates(appUpdates)} />}
        sidebarFooter={<SidebarFooter onOpenAccounts={onOpenAccounts} onOpenMirrors={onOpenMirrors} currentMirrorName={currentMirror?.name} />}
        detailDisabled={!detailGist}
        detailKey={remote ? selectedRemoteId : selectedGistId}
        active={active}
        sidebar={({ closeSidebar }) => (
          <GistSidebar
            tags={gistTags}
            savedGists={gists}
            selectedView={selectedView}
            onSelect={(view) => { selectView(view); closeSidebar() }}
            expanded={expanded}
            onToggleExpand={toggleExpand}
            onManageTags={() => { setTagManagerOpen(true); closeSidebar() }}
            onCreate={() => { setCreateOpen(true); closeSidebar() }}
            onImport={() => { setImportOpen(true); closeSidebar() }}
            accounts={accounts}
          />
        )}
        list={({ toggleSidebar, toggleDetail, detailDisabled }) => (
          <GistList
            query={query}
            onQueryChange={setQuery}
            searchRef={searchRef}
            onClear={() => setQuery('')}
            totalCount={items.length}
            savedTotal={gistTotal}
            savedTruncated={!remote && truncatedGists}
            onLoadAllSaved={() => void loadAllGists()}
            viewMode={viewMode}
            onViewModeChange={changeViewMode}
            prefs={prefs}
            onUpdatePrefs={updatePrefs}
            onRefresh={() => { if (remote) void remoteQuery.refetch(); else void refreshLocal() }}
            items={items}
            tags={gistTags}
            selectedGistId={remote ? selectedRemoteId : selectedGistId}
            onSelectGist={(gist) => {
              if (remote) {
                setSelectedRemoteId(gist.id)
                return
              }
              setSelectedGistId(gist.id)
              navigateToAddress(gistAddress(gist.id))
            }}
            onTogglePin={togglePin}
            onToggleFav={toggleFav}
            onToggleTag={toggleTag}
            selectedIds={selectedIds}
            onCheck={check}
            onSelectAll={selectAll}
            onBatchDelete={() => void batchRemove()}
            onBatchPin={batchPin}
            onBatchFav={batchFav}
            onBatchTag={batchTag}
            onCreate={() => setCreateOpen(true)}
            onImport={() => setImportOpen(true)}
            exportsEnabled={exportsEnabled}
            onOpenExportHistory={() => setExportHistoryOpen(true)}
            loading={remote ? remoteQuery.loading : refreshing || searchLoading}
            error={remote && remoteQuery.error instanceof Error ? remoteQuery.error.message : null}
            remote={remote}
            savedRemoteIds={remote ? savedRemoteIds : undefined}
            onSaveToLocal={remote ? (gist) => void saveLocal(gist) : undefined}
            hasNextPage={remote ? Boolean(remoteQuery.data?.hasNext) : false}
            currentPage={remote ? remotePage : 1}
            onLoadPage={changeRemotePage}
            remoteTitle={remote ? remoteTitle : undefined}
            toggleSidebar={toggleSidebar}
            toggleDetail={toggleDetail}
            detailDisabled={detailDisabled}
          />
        )}
        detail={detailLoading && !detailGist
          ? <div className="flex h-full items-center justify-center gap-2 text-[length:var(--text-12)] text-[var(--text-tertiary)]"><Spinner size={15} />{t('development.github.common.loading')}</div>
          : detailError && !detailGist
            ? <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center"><p className="text-[length:var(--text-12)] text-[var(--danger)]" role="alert">{detailError}</p><Button variant="secondary" size="sm" onClick={retryFull}>{t('development.github.common.retry')}</Button></div>
            : <GistDetail gist={detailGist} notes={remote ? '' : selectedLocal?.notes ?? ''} readOnly={remote ? !canEditRemote : !selectedLocal} exportsEnabled={exportsEnabled} exportable={!remote && Boolean(selectedLocal)} onUpdateNotes={remote || !selectedLocal ? undefined : updateNotes} onUpdateGist={remote ? updateRemote : selectedLocal ? updateLocal : undefined} onDeleteGist={remote || selectedLocal ? (id) => void deleteOne(id) : undefined} onOpenExportHistory={exportsEnabled ? () => setExportHistoryOpen(true) : undefined} onOpenHistory={remote && detailGist ? () => setHistoryOpen(true) : undefined} onPushToGithub={canPushLocal ? pushLocal : undefined} />}
      />
      <TagManager open={tagManagerOpen} onClose={() => setTagManagerOpen(false)} tags={gistTags} title={t('development.github.tags.manage_gist_title')} description={t('development.github.tags.manage_gist_desc')} onAdd={addTag} onUpdate={editTag} onDelete={(id) => void deleteGistTag(id)} />
      <GistImportDialog open={importOpen} onClose={() => setImportOpen(false)} accountId={activeAccountId} onImport={(gist) => { if (!snapshotFits(gist)) { toast({ title: snapshotTooLarge(), tone: 'danger' }); return } const now = Date.now(); persist({ id: gist.id, description: gist.description, url: gist.url, data: gist, tagIds: [], pinned: false, favorited: false, notes: '', createdAt: now, updatedAt: now }); setSelectedView(GIST_ALL_VIEW); setSelectedGistId(gist.id); navigateToAddress(gistAddress(gist.id)) }} />
      <GistCreateDialog open={createOpen} onClose={() => setCreateOpen(false)} accountCount={accounts.length} accounts={accounts} activeAccountId={activeAccountId} onOpenAccounts={() => { setCreateOpen(false); onOpenAccounts() }} onCreate={async (gist) => {
        const saved = await saveLocal(wrapRemote(gist, undefined))
        if (!saved) return false
        setSelectedView(GIST_ALL_VIEW)
        return true
      }} />
      <ExportHistoryDialog open={exportHistoryOpen} onClose={() => setExportHistoryOpen(false)} />
      <GistHistoryDialog open={historyOpen} onClose={() => setHistoryOpen(false)} gistId={detailGist?.id ?? ''} accountId={remoteAccountId} onRestore={remote && canEditRemote ? restoreRemoteRevision : undefined} />
    </>
  )
}
