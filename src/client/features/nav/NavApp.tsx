import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { BookOpen, ChevronRight, Copy, ExternalLink, FolderCog, FolderPlus, Lock, RefreshCw, Pencil, Pin, QrCode, Search, Trash2, X } from 'lucide-react'
import { compileQuery, queryMatches, type Query } from '../../lib/query-match'
import { t } from '../../lib/i18n'
import { copyText } from '../../lib/clipboard'
import { isImeComposing } from '../../lib/ime'
import { usePinyinVersion } from '../../lib/pinyin'
import { IS_DEMO_MODE } from '../../lib/runtime'
import { Button, IconButton } from '../../components/primitives'
import { Input } from '../../components/form'
import { Empty, LoadingBlock } from '../../components/feedback'
import { confirm, hasOpenLayer, useContextMenu, useClickOutside, type MenuItem } from '../../components/overlay'
import { useUi } from '../../store/ui'
import { useSession } from '../../store/session'
import { useAssistantToolRefresh } from '../chat'
import { buildSearchUrl, isHttpUrl, linkMatchesQuery, normalizeNavTags, type NavCategory, type NavLink, type NavBatchResult, type NavSettings } from '@shared/nav/model'
import type { NavAssistantContext } from '@shared/nav/assistant-context'
import { categoryDisplayName, navApi } from './api'
import { navErrorMessage, navErrorToast } from './errors'
import { requestTokens, useNavStore } from './nav-store'
import { CategoryRow, NAV_WRITE_TOOLS, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, clampSidebarWidth, createMatcher, readSidebarHidden, readSidebarWidth, restoreMoveFocus, sidebarHiddenKey, sidebarWidthKey } from './nav-app-support'
import type { SearchSuggestion } from './nav-app-support'
import { NavAppView } from './NavAppView'
export function NavApp() {
  if (IS_DEMO_MODE) {
    return <div className="flex h-full items-center justify-center p-8 text-center text-[length:var(--text-13)] text-[var(--text-tertiary)]">{t('nav.demo_unavailable')}</div>
  }
  return <NavAppContent />
}

function NavAppContent() {
  const status = useNavStore((state) => state.status)
  const error = useNavStore((state) => state.error)
  const categories = useNavStore((state) => state.categories)
  const links = useNavStore((state) => state.links)
  const visits = useNavStore((state) => state.visits)
  const counts = useNavStore((state) => state.counts)
  const tags = useNavStore((state) => state.tags)
  const nextOffset = useNavStore((state) => state.nextOffset)
  const loadingMore = useNavStore((state) => state.loadingMore)
  const loadMoreError = useNavStore((state) => state.loadMoreError)
  const pinnedTotal = useNavStore((state) => state.pinnedTotal)
  const normalTotal = useNavStore((state) => state.normalTotal)
  const recentLinks = useNavStore((state) => state.recentLinks)
  const frequentLinks = useNavStore((state) => state.frequentLinks)
  const settings = useNavStore((state) => state.settings)
  const sync = useNavStore((state) => state.sync)
  const unlocks = useNavStore((state) => state.unlocks)
  const selectedCategory = useNavStore((state) => state.selectedCategory)
  const selectedSubcategory = useNavStore((state) => state.selectedSubcategory)
  const query = useNavStore((state) => state.query)
  const [tagFilter, setTagFilter] = useState<string | null>(null)
  const load = useNavStore((state) => state.load)
  const loadMore = useNavStore((state) => state.loadMore)
  const setQuery = useNavStore((state) => state.setQuery)
  const selectCategory = useNavStore((state) => state.selectCategory)
  const saveDisplay = useNavStore((state) => state.saveDisplay)
  const saveSearch = useNavStore((state) => state.saveSearch)
  const updateLink = useNavStore((state) => state.updateLink)
  const deleteLink = useNavStore((state) => state.deleteLink)
  const reorderLinks = useNavStore((state) => state.reorderLinks)
  const toast = useUi((state) => state.toast)
  const assistantDockOpen = useUi((state) => state.assistantDockOpen)
  const setAssistantDock = useUi((state) => state.setAssistantDock)
  const pinyinVersion = usePinyinVersion()
  const deferredQuery = useDeferredValue(query)
  const compiledQuery = useMemo(() => compileQuery(deferredQuery), [deferredQuery])
  const [validFilter, setValidFilter] = useState<Query>(() => compiledQuery.error ? compileQuery('') : compiledQuery)
  const matcher = useMemo(() => createMatcher(validFilter), [validFilter, pinyinVersion])
  const effectiveQuery = validFilter.text.trim()
  const remoteFilter = Boolean(effectiveQuery || tagFilter)
  const pageKey = `${selectedCategory ?? ''}|${selectedSubcategory ?? ''}|${validFilter.text}|${tagFilter ?? ''}`
  useLayoutEffect(() => {
    if (!compiledQuery.error) setValidFilter(compiledQuery)
  }, [compiledQuery])
  const userId = useSession((state) => state.user?.id ?? '')
  const [sidebarHidden, setSidebarHidden] = useState(() => readSidebarHidden(userId))
  const [sidebarWidth, setSidebarWidth] = useState(() => readSidebarWidth(userId))
  // The toggle belongs to the account whose session is loaded, so an account switch reads that account's
  // own value instead of inheriting the one left on the screen.
  useEffect(() => {
    setSidebarHidden(readSidebarHidden(userId))
    setSidebarWidth(readSidebarWidth(userId))
  }, [userId])
  const [mobileOpen, setMobileOpen] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [editor, setEditor] = useState<{ open: boolean; link: NavLink | null; initial: { title: string; url: string } | null; defaultCategoryId?: string }>({ open: false, link: null, initial: null })
  const [unlockCategory, setUnlockCategory] = useState<NavCategory | null>(null)
  const [categoryManagerOpen, setCategoryManagerOpen] = useState(false)
  const [categoryManagerTarget, setCategoryManagerTarget] = useState<{ editId?: string | null; parentId?: string | null; deleteId?: string | null } | null>(null)
  const [categoryFilter, setCategoryFilter] = useState('')
  const [checkerOpen, setCheckerOpen] = useState(false)
  const [duplicatesOpen, setDuplicatesOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [archiveLink, setArchiveLink] = useState<NavLink | null>(null)
  const [importOpen, setImportOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [backupOpen, setBackupOpen] = useState(false)
  const [settingsMenuOpen, setSettingsMenuOpen] = useState(false)
  const [qr, setQr] = useState<{ url: string; title: string } | null>(null)
  const [sortingPinned, setSortingPinned] = useState(false)
  const [sortingNormal, setSortingNormal] = useState(false)
  const [rootScope, setRootScope] = useState<'all' | 'self'>('all')
  const [remoteLinks, setRemoteLinks] = useState<NavLink[]>([])
  const [remotePinnedTotal, setRemotePinnedTotal] = useState(0)
  const [remoteNormalTotal, setRemoteNormalTotal] = useState(0)
  const [remoteNextOffset, setRemoteNextOffset] = useState<number | null>(null)
  const [searchLoading, setSearchLoading] = useState(false)
  const [searchError, setSearchError] = useState<string | null>(null)
  const [suggestionIndex, setSuggestionIndex] = useState(-1)
  const [suggestionsOpen, setSuggestionsOpen] = useState(false)
  const [searchAttempt, setSearchAttempt] = useState(0)
  const [dragId, setDragId] = useState<string | null>(null)
  const [selectedLinks, setSelectedLinks] = useState<Set<string>>(new Set())
  const [bulkTags, setBulkTags] = useState('')
  const [bulkCategory, setBulkCategory] = useState('')
  const [menuLink, setMenuLink] = useState<NavLink | null>(null)
  const [categoryMenu, setCategoryMenu] = useState<{ category: NavCategory | null; point: { x: number; y: number } } | null>(null)
  const context = useContextMenu()
  const paged = nextOffset !== null || pinnedTotal !== null || normalTotal !== null
  const searchRequestId = useRef(0)
  const searchPagePending = useRef(false)
  const settingsAnchor = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const searchContainerRef = useRef<HTMLDivElement>(null)
  const sidebarResizeRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null)
  const loadMoreRef = useRef<HTMLDivElement>(null)
  const mainRef = useRef<HTMLElement>(null)

  useEffect(() => { void load(true) }, [load, userId])
  useAssistantToolRefresh(NAV_WRITE_TOOLS, () => load(true))
  useEffect(() => {
    if (typeof window === 'undefined' || !userId) return
    try {
      window.localStorage.setItem(sidebarHiddenKey(userId), sidebarHidden ? '1' : '0')
    } catch (error) {
      console.warn('[inkstone] Navigation sidebar preference could not be written:', error)
    }
  }, [sidebarHidden, userId])
  useEffect(() => {
    if (typeof window === 'undefined' || !userId) return
    try {
      window.localStorage.setItem(sidebarWidthKey(userId), String(sidebarWidth))
    } catch (error) {
      console.warn('[inkstone] Navigation sidebar width could not be written:', error)
    }
  }, [sidebarWidth, userId])
  useEffect(() => {
    if (typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    const url = params.get('add_url')
    if (!url) return
    const title = params.get('add_title') ?? ''
    window.history.replaceState({}, '', window.location.pathname)
    if (!isHttpUrl(url) && !url.startsWith('mailto:') && !url.startsWith('tel:')) return
    setEditor({ open: true, link: null, initial: { title, url } })
  }, [])
  useEffect(() => {
    setSortingPinned(false)
    setSortingNormal(false)
    setSelectedLinks(new Set())
  }, [pageKey])
  useEffect(() => {
    setSelectedLinks((previous) => {
      if (!previous.size) return previous
      const present = new Set(links.map((link) => link.id))
      const next = new Set([...previous].filter((id) => present.has(id)))
      return next.size === previous.size ? previous : next
    })
  }, [links])
  useEffect(() => { setRootScope('all') }, [selectedCategory])
  // The handler closes over `openEditor`, which is rebuilt every render, so the latest one is parked in a
  // ref and the listener itself is registered exactly once. It used to be re-added on every render, which
  // meant a keypress per keystroke in the search box.
  const shortcutRef = useRef<((event: KeyboardEvent) => void) | null>(null)
  shortcutRef.current = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
    const target = event.target as HTMLElement | null
    if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
    if (hasOpenLayer()) return
    if (event.key === '/') {
      event.preventDefault()
      searchRef.current?.focus()
      searchRef.current?.select()
      return
    }
    if (event.key.toLowerCase() === 'n') {
      event.preventDefault()
      openEditor()
    }
  }
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => shortcutRef.current?.(event)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const selectedRoot = categories.find((category) => category.id === selectedCategory && !category.parentId) ?? null
  const suggestions = useMemo(() => {
    const text = query.trim()
    if (!text || text.startsWith('!') || text.startsWith('/')) return []
    const compiled = compileQuery(text)
    if (compiled.error) return []
    const categoryMatches: SearchSuggestion[] = categories
      .filter((category) => queryMatches(compiled, categoryDisplayName(category.name, category.kind)) !== null)
      .slice(0, 4)
      .map((category) => ({
        id: `category:${category.id}`,
        label: categoryDisplayName(category.name, category.kind),
        kind: 'category',
        categoryId: category.parentId ?? category.id,
        subcategoryId: category.parentId ? category.id : null,
        query: '',
      }))
    const linkMatches: SearchSuggestion[] = links
      .filter((link) => queryMatches(compiled, link.title) !== null || linkMatchesQuery(link, text))
      .slice(0, 6)
      .map((link) => ({ id: `link:${link.id}`, label: link.title, kind: 'link', categoryId: link.categoryId, subcategoryId: null, query: link.title }))
    return [...categoryMatches, ...linkMatches].slice(0, 8)
  }, [query, categories, links, pinyinVersion])
  useClickOutside([searchContainerRef], suggestionsOpen, () => {
    setSuggestionsOpen(false)
    setSuggestionIndex(-1)
  })
  useEffect(() => {
    setSuggestionIndex(-1)
    if (suggestions.length === 0) setSuggestionsOpen(false)
  }, [query, suggestions.length])
  const subcategories = useMemo(() => selectedRoot ? categories.filter((category) => category.parentId === selectedRoot.id).sort((a, b) => a.sortOrder - b.sortOrder) : [], [categories, selectedRoot])
  const expandableRoots = useMemo(() => categories.filter((category) => !category.parentId && categories.some((item) => item.parentId === category.id)), [categories])
  const allRootsExpanded = expandableRoots.length > 0 && expandableRoots.every((category) => expanded.has(category.id))
  useEffect(() => {
    const requestId = ++searchRequestId.current
    searchPagePending.current = false
    if (!paged || !remoteFilter) {
      setRemoteLinks([])
      setRemotePinnedTotal(0)
      setRemoteNormalTotal(0)
      setRemoteNextOffset(null)
      setSearchError(null)
      setSearchLoading(false)
      return
    }
    let active = true
    setSearchLoading(true)
    setSearchError(null)
    void navApi.search(effectiveQuery, selectedSubcategory ?? selectedCategory, Boolean(selectedRoot && !selectedSubcategory && rootScope === 'all'), 0, requestTokens(unlocks), tagFilter)
      .then((result) => {
        if (!active || requestId !== searchRequestId.current) return
        setRemoteLinks(result.links)
          setRemotePinnedTotal(result.pinnedTotal)
        setRemoteNormalTotal(result.normalTotal)
        setRemoteNextOffset(result.nextOffset)
      })
      .catch((error) => {
        if (!active || requestId !== searchRequestId.current) return
        setRemoteLinks([])
          setRemotePinnedTotal(0)
        setRemoteNormalTotal(0)
        setRemoteNextOffset(null)
        setSearchError(navErrorMessage(error))
      })
      .finally(() => { if (active && requestId === searchRequestId.current) setSearchLoading(false) })
    return () => { active = false }
  }, [paged, remoteFilter, effectiveQuery, tagFilter, selectedCategory, selectedSubcategory, selectedRoot, rootScope, unlocks, searchAttempt])
  async function loadMoreSearch(): Promise<void> {
    const offset = remoteNextOffset
    if (!paged || !remoteFilter || offset === null || searchPagePending.current) return
    const requestId = searchRequestId.current
    searchPagePending.current = true
    setSearchLoading(true)
    setSearchError(null)
    try {
      const result = await navApi.search(effectiveQuery, selectedSubcategory ?? selectedCategory, Boolean(selectedRoot && !selectedSubcategory && rootScope === 'all'), offset, requestTokens(unlocks), tagFilter)
      if (requestId !== searchRequestId.current) return
      setRemoteLinks((current) => [...new Map([...current, ...result.links].map((link) => [link.id, link])).values()])
      setRemotePinnedTotal(result.pinnedTotal)
      setRemoteNormalTotal(result.normalTotal)
      setRemoteNextOffset(result.nextOffset)
    } catch (error) {
      if (requestId === searchRequestId.current) setSearchError(navErrorMessage(error))
    } finally {
      searchPagePending.current = false
      if (requestId === searchRequestId.current) setSearchLoading(false)
    }
  }
  const sidebarTree = useMemo(() => {
    const roots = categories.filter((category) => !category.parentId).sort((a, b) => a.sortOrder - b.sortOrder)
    const children = new Map<string, NavCategory[]>()
    for (const category of categories) {
      if (!category.parentId) continue
      const siblings = children.get(category.parentId) ?? []
      siblings.push(category)
      children.set(category.parentId, siblings)
    }
    for (const siblings of children.values()) siblings.sort((a, b) => a.sortOrder - b.sortOrder)
    const text = categoryFilter.trim()
    if (!text) return { roots, children, filtering: false }
    const compiled = compileQuery(text)
    const matches = (name: string): boolean => queryMatches(compiled, name) !== null
    const visibleRoots = roots.filter((root) => matches(root.name) || (children.get(root.id) ?? []).some((child) => matches(child.name)))
    const visibleChildren = new Map<string, NavCategory[]>()
    for (const root of visibleRoots) {
      const all = children.get(root.id) ?? []
      visibleChildren.set(root.id, matches(root.name) ? all : all.filter((child) => matches(child.name)))
    }
    return { roots: visibleRoots, children: visibleChildren, filtering: true }
  }, [categories, categoryFilter, pinyinVersion])
  const scopedLinks = useMemo(() => {
    if (paged && remoteFilter) return remoteLinks
    let scoped = links
    if (selectedSubcategory) scoped = links.filter((link) => link.categoryId === selectedSubcategory)
    else if (selectedRoot && subcategories.length > 0 && rootScope === 'self') scoped = links.filter((link) => link.categoryId === selectedRoot.id)
    else if (selectedCategory) {
      const scope = new Set([selectedCategory, ...categories.filter((category) => category.parentId === selectedCategory).map((category) => category.id)])
      scoped = links.filter((link) => scope.has(link.categoryId))
    }
    return scoped.filter((link) => (!tagFilter || link.tags.includes(tagFilter)) && matcher(link))
  }, [links, selectedCategory, selectedSubcategory, categories, matcher, selectedRoot, subcategories.length, rootScope, paged, remoteFilter, remoteLinks, tagFilter])
  const showSmart = !selectedCategory && !selectedSubcategory && !remoteFilter
  const recent = useMemo(() => {
    if (!showSmart) return []
    if (paged) return recentLinks
    const quota = Math.max(0, settings.display.recentLinksCount)
    if (!quota) return []
    const byId = new Map(links.map((link) => [link.id, link]))
    return Object.entries(visits)
      .filter(([id, visit]) => visit.lastVisitedAt > 0 && byId.has(id))
      .sort((a, b) => b[1].lastVisitedAt - a[1].lastVisitedAt)
      .slice(0, quota)
      .map(([id]) => byId.get(id)!)
  }, [showSmart, paged, recentLinks, settings.display.recentLinksCount, visits, links])
  const frequent = useMemo(() => {
    if (!showSmart) return []
    if (paged) return frequentLinks
    const quota = Math.max(0, settings.display.frequentLinksCount)
    if (!quota) return []
    const byId = new Map(links.map((link) => [link.id, link]))
    return Object.entries(visits)
      .filter(([id, visit]) => visit.visitCount > 0 && byId.has(id))
      .sort((a, b) => b[1].visitCount - a[1].visitCount || b[1].lastVisitedAt - a[1].lastVisitedAt)
      .slice(0, quota)
      .map(([id]) => ({ link: byId.get(id)!, count: visits[id]!.visitCount }))
  }, [showSmart, paged, frequentLinks, settings.display.frequentLinksCount, visits, links])
  const pinned = useMemo(() => scopedLinks.filter((link) => link.pinned).sort((a, b) => a.pinnedOrder - b.pinnedOrder), [scopedLinks])
  const selectedSubcategoryName = categories.find((category) => category.id === selectedSubcategory)?.name ?? null
  const navContext = useMemo<NavAssistantContext>(() => ({
    categoryId: selectedCategory,
    categoryName: selectedRoot?.name ?? null,
    subcategoryId: selectedSubcategory,
    subcategoryName: selectedSubcategoryName,
    query: query.trim() || null,
    totalLinks: counts.total,
    visibleLinks: scopedLinks.length,
    pinnedCount: pinned.length,
    lockedCategories: categories.filter((category) => category.hasPassword && !unlocks[category.id]).length,
    unlockTokens: requestTokens(unlocks),
  }), [selectedCategory, selectedRoot?.name, selectedSubcategory, selectedSubcategoryName, query, counts.total, scopedLinks.length, pinned.length, categories, unlocks])
  const normal = useMemo(() => scopedLinks.filter((link) => !link.pinned).sort((a, b) => a.sortOrder - b.sortOrder), [scopedLinks])
  const displayNormalTotal = paged && remoteFilter ? remoteNormalTotal : (selectedCategory || selectedSubcategory ? normal.length : (normalTotal ?? normal.length))
  const hasMoreNormal = paged && (remoteFilter ? remoteNextOffset !== null && remoteNormalTotal > 0 : nextOffset !== null)
  const displayPinnedTotal = paged && remoteFilter ? remotePinnedTotal : (selectedCategory || selectedSubcategory ? pinned.length : (pinnedTotal ?? pinned.length))
  const hasMorePinned = paged && (remoteFilter ? remoteNextOffset !== null && remotePinnedTotal > 0 : nextOffset !== null)
  useEffect(() => {
    const node = loadMoreRef.current
    if (!node || !hasMoreNormal || searchLoading || loadingMore) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) {
        if (remoteFilter) void loadMoreSearch()
        else void loadMore()
      }
    }, { rootMargin: '800px 0px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [hasMoreNormal, remoteFilter, searchLoading, loadingMore, pageKey, loadMore])
  const collectionPartial = paged && nextOffset !== null
  const canSortPinned = !selectedCategory && !remoteFilter && !collectionPartial
  const normalScopeId = selectedSubcategory ?? (selectedRoot && (subcategories.length === 0 || rootScope === 'self') ? selectedRoot.id : null)
  const canSortNormal = !remoteFilter && Boolean(normalScopeId) && !collectionPartial
  const pageLoading = remoteFilter ? searchLoading : loadingMore
  function advancePinned(): void {
    if (remoteFilter) void loadMoreSearch()
    else void loadMore()
  }
  function advanceNormal(): void {
    if (remoteFilter) void loadMoreSearch()
    else void loadMore()
  }
  const detailed = settings.display.cardStyle === 'detailed' && settings.display.density === 'comfortable'
  const activeSearchSource = settings.search.sources.find((source) => source.id === settings.search.selectedSourceId && source.enabled) ?? null

  const categoryCount = useCallback((category: NavCategory): number | null => {
    // A locked folder's size is not sent to this client at all, so say nothing rather than show a confident
    // zero — an empty-looking protected folder reads as a bug.
    if (category.hasPassword && !unlocks[category.id]) return null
    const own = counts.byCategory[category.id] ?? 0
    if (category.parentId) return own
    return own + categories.filter((child) => child.parentId === category.id).reduce((sum, child) => sum + (counts.byCategory[child.id] ?? 0), 0)
  }, [counts.byCategory, categories, unlocks])
  const isLocked = (category: NavCategory): boolean => category.hasPassword && !unlocks[category.id]

  function openEditor(link: NavLink | null = null, initial: { title: string; url: string } | null = null): void {
    setEditor({ open: true, link, initial, defaultCategoryId: selectedSubcategory ?? selectedCategory ?? undefined })
  }

  function openCategoryManager(target: { editId?: string | null; parentId?: string | null; deleteId?: string | null } | null = null): void {
    setCategoryManagerTarget(target)
    setCategoryManagerOpen(true)
  }

  function closeCategoryManager(): void {
    setCategoryManagerOpen(false)
    setCategoryManagerTarget(null)
  }

  function chooseCategory(category: NavCategory | null, subcategory: string | null = null): void {
    setMobileOpen(false)
    if (category && isLocked(category)) {
      setUnlockCategory(category)
      return
    }
    if (category?.parentId) {
      selectCategory(category.parentId, category.id)
      return
    }
    if (category) {
      setExpanded((current) => {
        const next = new Set(current)
        if (next.has(category.id)) next.delete(category.id)
        else next.add(category.id)
        return next
      })
    }
    selectCategory(category?.id ?? null, subcategory)
  }

  function recordOpen(link: NavLink): void {
    useNavStore.getState().recordVisit(link)
  }

  async function removeLink(link: NavLink): Promise<void> {
    if (!(await confirm({ title: t('nav.link.delete_confirm'), tone: 'danger', confirmLabel: t('nav.delete') }))) return
    try { await deleteLink(link.id) } catch (reason) { toast({ ...navErrorToast(reason) , tone: 'danger' }) }
  }

  function toggleLinkSelection(link: NavLink): void {
    setSelectedLinks((current) => {
      const next = new Set(current)
      if (next.has(link.id)) next.delete(link.id)
      else next.add(link.id)
      return next
    })
  }

  function failedBatchIds(result: NavBatchResult): string[] {
    return [...new Set(result.failed.map((item) => typeof item === 'string' ? item : item.id))]
  }

  function finishBulk(result: NavBatchResult, successMessage: string): void {
    const failed = failedBatchIds(result)
    if (failed.length === 0) {
      setSelectedLinks(new Set())
      toast({ title: successMessage, tone: 'success' })
      return
    }
    setSelectedLinks(new Set(failed))
    toast({
      title: t('nav.bulk.partial', { succeeded: Math.max(0, selectedLinks.size - failed.length), failed: failed.length }),
      tone: 'danger',
    })
  }

  async function bulkMove(): Promise<void> {
    if (!bulkCategory || selectedLinks.size === 0) return
    try {
      const result = await useNavStore.getState().batch({ action: 'move', ids: [...selectedLinks], fallbackCategoryId: bulkCategory })
      finishBulk(result, t('nav.bulk.moved'))
    } catch (reason) { toast({ ...navErrorToast(reason), tone: 'danger' }) }
  }

  async function bulkTag(): Promise<void> {
    if (selectedLinks.size === 0) return
    try {
      const result = await useNavStore.getState().batch({ action: 'tags', ids: [...selectedLinks], tags: normalizeNavTags(bulkTags.split(',')) })
      setBulkTags('')
      finishBulk(result, t('nav.bulk.tagged'))
    } catch (reason) { toast({ ...navErrorToast(reason), tone: 'danger' }) }
  }

  async function bulkDelete(): Promise<void> {
    if (selectedLinks.size === 0) return
    if (!(await confirm({ title: t('nav.bulk.delete_confirm'), description: t('nav.checker.selected', { count: selectedLinks.size }), confirmLabel: t('nav.delete'), tone: 'danger' }))) return
    try {
      const result = await useNavStore.getState().batch({ action: 'delete', ids: [...selectedLinks] })
      finishBulk(result, t('nav.bulk.deleted'))
    } catch (reason) { toast({ ...navErrorToast(reason), tone: 'danger' }) }
  }

  function dropLinkIntoCategory(event: React.DragEvent, categoryId: string): void {
    if (!dragId) return
    event.preventDefault()
    const id = dragId
    setDragId(null)
    void updateLink(id, { categoryId }).catch((reason) => toast({ ...navErrorToast(reason), tone: 'danger' }))
  }

  async function togglePin(link: NavLink): Promise<void> {
    try { await updateLink(link.id, { pinned: !link.pinned }) } catch (reason) { toast({ ...navErrorToast(reason) , tone: 'danger' }) }
  }

  async function copyLink(link: NavLink): Promise<void> {
    if (await copyText(link.url)) toast({ title: t('nav.copied'), tone: 'success' })
    else toast({ title: t('nav.error.generic'), tone: 'danger' })
  }

  function openMenu(link: NavLink, point: { x: number; y: number }): void {
    setMenuLink(link)
    context.openAt(point)
  }

  function openCategoryMenu(event: React.MouseEvent, category: NavCategory | null): void {
    event.preventDefault()
    event.stopPropagation()
    setCategoryMenu({ category, point: { x: event.clientX, y: event.clientY } })
  }

  async function copyCategoryName(category: NavCategory): Promise<void> {
    if (await copyText(category.name)) toast({ title: t('nav.category.copied'), tone: 'success' })
    else toast({ title: t('nav.error.generic'), tone: 'danger' })
  }

  function categoryMenuItemsFor(category: NavCategory | null): MenuItem[] {
    if (!category) {
      return [
        { id: 'new-root', label: t('nav.category.add_root'), icon: <FolderPlus size={13} />, onSelect: () => openCategoryManager({ parentId: null }) },
        { id: 'manage', label: t('nav.category_manager'), icon: <FolderCog size={13} />, onSelect: () => openCategoryManager() },
        { id: 'refresh', label: t('nav.refresh'), icon: <RefreshCw size={13} />, onSelect: () => void load(true) },
      ]
    }
    const hasChildren = categories.some((item) => item.parentId === category.id)
    return [
      { id: 'open', label: t('nav.open'), icon: <ExternalLink size={13} />, onSelect: () => chooseCategory(category) },
      ...(category.parentId ? [] : [{
        id: 'child', label: t('nav.category.add_child', { name: category.name }), icon: <FolderPlus size={13} />, onSelect: () => openCategoryManager({ parentId: category.id }),
      }]),
      { id: 'edit', label: t('nav.edit'), icon: <Pencil size={13} />, onSelect: () => openCategoryManager({ editId: category.id }) },
      { id: 'copy-name', label: t('nav.copy_name'), icon: <Copy size={13} />, onSelect: () => void copyCategoryName(category) },
      ...(category.parentId || !hasChildren ? [] : [{
        id: 'toggle', label: expanded.has(category.id) ? t('nav.category.collapse') : t('nav.category.expand'), icon: <ChevronRight size={13} />, onSelect: () => setExpanded((current) => { const next = new Set(current); if (next.has(category.id)) next.delete(category.id); else next.add(category.id); return next }),
      }]),
      ...(isLocked(category) ? [{ id: 'unlock', label: t('nav.unlock.action'), icon: <Lock size={13} />, onSelect: () => setUnlockCategory(category) }] : []),
      { id: 'manage', label: t('nav.category_manager'), icon: <FolderCog size={13} />, onSelect: () => openCategoryManager() },
      { id: 'delete', label: t('nav.category.delete_title'), icon: <Trash2 size={13} />, tone: 'danger' as const, separatorBefore: true, onSelect: () => openCategoryManager({ deleteId: category.id }) },
    ]
  }

  async function moveWithin(list: NavLink[], link: NavLink, direction: -1 | 1, categoryId: string | null, trigger: HTMLButtonElement): Promise<void> {
    const index = list.findIndex((item) => item.id === link.id)
    const target = index + direction
    if (index < 0 || target < 0 || target >= list.length) return
    const next = [...list]
    ;[next[index], next[target]] = [next[target]!, next[index]!]
    const restoreFocus = document.activeElement === trigger
    try {
      await reorderLinks(categoryId ? 'category' : 'pinned', next.map((item) => item.id), categoryId ?? undefined)
    } catch (reason) {
      toast({ ...navErrorToast(reason) , tone: 'danger' })
    } finally {
      if (restoreFocus) window.setTimeout(() => restoreMoveFocus(link.id, direction, trigger), 0)
    }
  }

  function dropOn(list: NavLink[], target: NavLink, categoryId: string | null): void {
    if (!dragId || dragId === target.id) return
    const from = list.findIndex((item) => item.id === dragId)
    const to = list.findIndex((item) => item.id === target.id)
    if (from < 0 || to < 0) return
    const next = [...list]
    const [moved] = next.splice(from, 1)
    next.splice(to, 0, moved!)
    setDragId(null)
    void reorderLinks(categoryId ? 'category' : 'pinned', next.map((item) => item.id), categoryId ?? undefined).catch((reason) => {
      toast({ ...navErrorToast(reason) , tone: 'danger' })
    })
  }

  function applySuggestion(suggestion: SearchSuggestion): void {
    if (suggestion.kind === 'category') {
      chooseCategory(categories.find((category) => category.id === suggestion.categoryId) ?? null, suggestion.subcategoryId)
      setQuery('')
    } else setQuery(suggestion.query)
    setSuggestionIndex(-1)
    setSuggestionsOpen(false)
  }

  function handleSearchKeyDown(event: React.KeyboardEvent<HTMLInputElement>): void {
    if (isImeComposing(event)) return
    if (event.key === 'Escape' && suggestionsOpen) {
      event.preventDefault()
      setSuggestionIndex(-1)
      setSuggestionsOpen(false)
      return
    }
    if (!suggestions.length) return
    if (!suggestionsOpen) {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setSuggestionsOpen(true)
        setSuggestionIndex(event.key === 'ArrowDown' ? 0 : suggestions.length - 1)
      }
      return
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      const step = event.key === 'ArrowDown' ? 1 : -1
      setSuggestionIndex((current) => (current + step + suggestions.length) % suggestions.length)
      return
    }
    if (event.key === 'Enter' && suggestionIndex >= 0) {
      event.preventDefault()
      applySuggestion(suggestions[suggestionIndex]!)
    }
  }

  async function submitSearch(event: React.FormEvent): Promise<void> {
    event.preventDefault()
    setSuggestionsOpen(false)
    const text = query.trim()
    if (!text) return
    const bang = /^!([^\s]+)\s+(.+)$/.exec(text)
    if (!bang && settings.search.mode !== 'external') return
    const source = bang
      ? settings.search.sources.find((item) => item.enabled && (item.id === bang[1] || item.name.toLowerCase() === bang[1]!.toLowerCase()))
      : activeSearchSource
    if (!source) {
      toast({ title: t('nav.search.no_source'), tone: 'warning' })
      return
    }
    const target = buildSearchUrl(source, bang?.[2] ?? text)
    if (target) window.open(target, '_blank', 'noopener,noreferrer')
  }

  function changeMode(mode: 'internal' | 'external'): void {
    const next = { ...settings.search, mode, selectedSourceId: settings.search.selectedSourceId ?? settings.search.sources.find((source) => source.enabled)?.id ?? null }
    void saveSearch(next).catch((reason) => toast({ ...navErrorToast(reason) , tone: 'danger' }))
  }

  function changeEngine(id: string): void {
    void saveSearch({ ...settings.search, selectedSourceId: id || null }).catch((reason) => toast({ ...navErrorToast(reason) , tone: 'danger' }))
  }

  function toggleCardStyle(): void {
    const next: NavSettings['display'] = detailed
      ? { ...settings.display, cardStyle: 'simple' }
      : { ...settings.display, cardStyle: 'detailed', density: 'comfortable' }
    void saveDisplay(next).catch((reason) => toast({ ...navErrorToast(reason) , tone: 'danger' }))
  }

  const menuItems: MenuItem[] = menuLink ? [
    { id: 'open', label: t('nav.open'), icon: <ExternalLink size={13} />, onSelect: () => { recordOpen(menuLink); if (settings.display.openInNewTab) window.open(menuLink.url, '_blank', 'noopener,noreferrer'); else window.location.href = menuLink.url } },
    { id: 'copy', label: t('nav.copy'), icon: <Copy size={13} />, onSelect: () => void copyLink(menuLink) },
    { id: 'qr', label: t('nav.qr'), icon: <QrCode size={13} />, onSelect: () => setQr({ url: menuLink.url, title: menuLink.title }) },
    { id: 'archive', label: menuLink.archived ? t('nav.archive.read') : t('nav.archive.capture'), icon: <BookOpen size={13} />, onSelect: () => setArchiveLink(menuLink) },
    { id: 'pin', label: menuLink.pinned ? t('nav.unpin') : t('nav.pin'), icon: <Pin size={13} />, onSelect: () => void togglePin(menuLink) },
    { id: 'edit', label: t('nav.edit'), icon: <Pencil size={13} />, separatorBefore: true, onSelect: () => openEditor(menuLink) },
    { id: 'delete', label: t('nav.delete'), icon: <Trash2 size={13} />, tone: 'danger', onSelect: () => void removeLink(menuLink) },
  ] : []

  function resizeSidebarBy(delta: number): void {
    setSidebarWidth((current) => clampSidebarWidth(current + delta))
  }

  function handleSidebarResizeKey(event: React.KeyboardEvent<HTMLDivElement>): void {
    const step = event.shiftKey ? 24 : 8
    if (event.key === 'ArrowLeft') resizeSidebarBy(-step)
    else if (event.key === 'ArrowRight') resizeSidebarBy(step)
    else if (event.key === 'Home') setSidebarWidth(SIDEBAR_MIN_WIDTH)
    else if (event.key === 'End') setSidebarWidth(SIDEBAR_MAX_WIDTH)
    else return
    event.preventDefault()
  }

  function sidebar() {
    return (
      <div className="flex min-h-full flex-col gap-0.5 p-2" onContextMenu={(event) => { if (event.target === event.currentTarget) openCategoryMenu(event, null) }}>
        <div className="relative mb-1">
          <Search size={13} className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[var(--text-quaternary)]" />
          <Input
            value={categoryFilter}
            onChange={(event) => setCategoryFilter(event.target.value)}
            placeholder={t('nav.category.filter')}
            aria-label={t('nav.category.filter')}
            className="pl-7 pr-7"
          />
          {categoryFilter && (
            <IconButton
              label={t('nav.search.clear')}
              size="xs"
              className="absolute right-0 top-1/2 -translate-y-1/2"
              onClick={() => setCategoryFilter('')}
            >
              <X size={12} />
            </IconButton>
          )}
        </div>
        <CategoryRow label={t('nav.all')} icon="layout-grid" count={counts.total} active={!selectedCategory} locked={false} onSelect={() => chooseCategory(null)} onContextMenu={(event) => openCategoryMenu(event, null)} onMenuAt={(point) => setCategoryMenu({ category: null, point })} />
        {sidebarTree.roots.length === 0 && sidebarTree.filtering && (
          <p className="px-2 py-3 text-center text-[length:var(--text-11-5)] text-[var(--text-quaternary)]">{t('nav.category.no_match')}</p>
        )}
        {sidebarTree.roots.map((root) => {
          const children = sidebarTree.children.get(root.id) ?? []
          const fullChildren = categories.filter((category) => category.parentId === root.id)
          const open = sidebarTree.filtering || expanded.has(root.id)
          return (
            <div key={root.id}>
              <CategoryRow
                label={categoryDisplayName(root.name, root.kind)}
                icon={root.icon}
                count={categoryCount(root)}
                active={selectedCategory === root.id && !selectedSubcategory}
                locked={isLocked(root)}
                hasChildren={!sidebarTree.filtering && fullChildren.length > 0}
                expanded={open}
                onToggle={() => setExpanded((current) => { const next = new Set(current); if (next.has(root.id)) next.delete(root.id); else next.add(root.id); return next })}
                onSelect={() => chooseCategory(root)}
                onContextMenu={(event) => openCategoryMenu(event, root)} onMenuAt={(point) => setCategoryMenu({ category: root, point })}
                onDragOver={(event) => { if (dragId) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' } }}
                onDropLink={(event) => dropLinkIntoCategory(event, root.id)}
              />
              {open && children.map((child) => (
                <div key={child.id} className="ml-[var(--nav-category-child-indent)] border-l border-[var(--border-subtle)]">
                  <CategoryRow
                    label={categoryDisplayName(child.name, child.kind)}
                    icon={child.icon}
                    count={categoryCount(child)}
                    active={selectedSubcategory === child.id}
                    locked={isLocked(child)}
                    small
                    onSelect={() => chooseCategory(root, child.id)}
                    onContextMenu={(event) => openCategoryMenu(event, child)} onMenuAt={(point) => setCategoryMenu({ category: child, point })}
                    onDragOver={(event) => { if (dragId) { event.preventDefault(); event.dataTransfer.dropEffect = 'move' } }}
                    onDropLink={(event) => dropLinkIntoCategory(event, child.id)}
                  />
                </div>
              ))}
            </div>
          )
        })}
      </div>
    )
  }

  if (status === 'loading' && !links.length && !categories.length) return <LoadingBlock label={t('nav.loading')} />
  if (status === 'error' && !links.length && !categories.length) {
    return <Empty art="folder" title={t('nav.error.generic')} description={error ?? undefined} action={<Button onClick={() => void load(true)}>{t('nav.retry')}</Button>} />
  }

  return <NavAppView setMobileOpen={setMobileOpen} sidebarHidden={sidebarHidden} setSidebarHidden={setSidebarHidden} settings={settings} submitSearch={submitSearch} changeMode={changeMode} activeSearchSource={activeSearchSource} changeEngine={changeEngine} tags={tags} tagFilter={tagFilter} setTagFilter={setTagFilter} searchContainerRef={searchContainerRef} suggestions={suggestions} setSuggestionsOpen={setSuggestionsOpen} setSuggestionIndex={setSuggestionIndex} searchRef={searchRef} query={query} setQuery={setQuery} Boolean={Boolean} handleSearchKeyDown={handleSearchKeyDown} compiledQuery={compiledQuery} suggestionsOpen={suggestionsOpen} suggestionIndex={suggestionIndex} applySuggestion={applySuggestion} sync={sync} openCategoryManager={openCategoryManager} setBackupOpen={setBackupOpen} detailed={detailed} toggleCardStyle={toggleCardStyle} setCheckerOpen={setCheckerOpen} setDuplicatesOpen={setDuplicatesOpen} setTrashOpen={setTrashOpen} openEditor={openEditor} assistantDockOpen={assistantDockOpen} setAssistantDock={setAssistantDock} settingsAnchor={settingsAnchor} setSettingsMenuOpen={setSettingsMenuOpen} error={error} loadMoreError={loadMoreError} loadMore={loadMore} selectedLinks={selectedLinks} bulkTags={bulkTags} setBulkTags={setBulkTags} bulkTag={bulkTag} bulkCategory={bulkCategory} setBulkCategory={setBulkCategory} categories={categories} bulkMove={bulkMove} bulkDelete={bulkDelete} setSelectedLinks={setSelectedLinks} Set={Set} sidebarWidth={sidebarWidth} openCategoryMenu={openCategoryMenu} expandableRoots={expandableRoots} allRootsExpanded={allRootsExpanded} setExpanded={setExpanded} sidebar={sidebar} setSidebarWidth={setSidebarWidth} handleSidebarResizeKey={handleSidebarResizeKey} sidebarResizeRef={sidebarResizeRef} mainRef={mainRef} subcategories={subcategories} rootScope={rootScope} setRootScope={setRootScope} selectCategory={selectCategory} selectedRoot={selectedRoot} selectedSubcategory={selectedSubcategory} categoryCount={categoryCount} chooseCategory={chooseCategory} isLocked={isLocked} showSmart={showSmart} recent={recent} recordOpen={recordOpen} removeLink={removeLink} openMenu={openMenu} frequent={frequent} paged={paged} remoteFilter={remoteFilter} searchError={searchError} remoteNextOffset={remoteNextOffset} loadMoreSearch={loadMoreSearch} setSearchAttempt={setSearchAttempt} searchLoading={searchLoading} remoteLinks={remoteLinks} pinned={pinned} displayPinnedTotal={displayPinnedTotal} canSortPinned={canSortPinned} sortingPinned={sortingPinned} setSortingPinned={setSortingPinned} pageKey={pageKey} toggleLinkSelection={toggleLinkSelection} moveWithin={moveWithin} dropOn={dropOn} setDragId={setDragId} hasMorePinned={hasMorePinned} pageLoading={pageLoading} advancePinned={advancePinned} displayNormalTotal={displayNormalTotal} canSortNormal={canSortNormal} sortingNormal={sortingNormal} setSortingNormal={setSortingNormal} normal={normal} hasMoreNormal={hasMoreNormal} setImportOpen={setImportOpen} normalScopeId={normalScopeId} loadMoreRef={loadMoreRef} advanceNormal={advanceNormal} navContext={navContext} mobileOpen={mobileOpen} editor={editor} setEditor={setEditor} categoryManagerOpen={categoryManagerOpen} closeCategoryManager={closeCategoryManager} categoryManagerTarget={categoryManagerTarget} unlockCategory={unlockCategory} setUnlockCategory={setUnlockCategory} checkerOpen={checkerOpen} duplicatesOpen={duplicatesOpen} trashOpen={trashOpen} archiveLink={archiveLink} setArchiveLink={setArchiveLink} importOpen={importOpen} qr={qr} setQr={setQr} settingsOpen={settingsOpen} setSettingsOpen={setSettingsOpen} backupOpen={backupOpen} settingsMenuOpen={settingsMenuOpen} context={context} menuLink={menuLink} setMenuLink={setMenuLink} menuItems={menuItems} categoryMenu={categoryMenu} setCategoryMenu={setCategoryMenu} categoryMenuItemsFor={categoryMenuItemsFor} />;
}
