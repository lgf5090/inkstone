import { useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AlertCircle, Bot, BookOpen, CheckCircle2, ChevronDown, ChevronRight, Cloud,
  ChevronsDown, ChevronsUp,
  Copy, ExternalLink, FolderCog, FolderPlus, GripVertical, History, LayoutGrid, List, Lock,
  RefreshCw,
  PanelLeft, Pencil, Pin, Plus, QrCode, Rows3, Search, Settings,
  Trash2, TrendingUp, Unplug, Upload, X,
} from 'lucide-react'
import { compileQuery, queryMatches, type Query } from '../../lib/query-match'
import { t } from '../../lib/i18n'
import { cn } from '../../lib/cn'
import { copyText } from '../../lib/clipboard'
import { isImeComposing } from '../../lib/ime'
import { usePinyinVersion } from '../../lib/pinyin'
import { IS_DEMO_MODE } from '../../lib/runtime'
import { Button, Badge, IconButton, Kbd } from '../../components/primitives'
import { Input, Segmented, Select } from '../../components/form'
import { Empty, LoadingBlock } from '../../components/feedback'
import { FilterInput } from '../../components/FilterInput'
import { Drawer, Menu, confirm, hasOpenLayer, useContextMenu, useClickOutside, type MenuItem } from '../../components/overlay'
import { SelectMenu } from '../../components/select-menu'
import { useUi } from '../../store/ui'
import { useSession } from '../../store/session'
import { AssistantDock, useAssistantToolRefresh } from '../chat'
import {
  buildSearchUrl, isHttpUrl, linkMatchesQuery, normalizeNavTags,
  type NavCategory, type NavLink, type NavBatchResult,
} from '@shared/nav/model'
import type { NavAssistantContext } from '@shared/nav/assistant-context'
import { categoryDisplayName, navApi } from './api'
import { navErrorMessage, navErrorToast } from './errors'
import { requestTokens, useNavStore } from './nav-store'
import { NavIcon } from './nav-icons'
import { NavLinkEditor } from './NavLinkEditor'
import { LinkCard } from './NavLinkCard'
import { NavLinkGrid } from './NavLinkGrid'
import { NavSettingsModal } from './NavSettings'
import { NavBackupModal } from './NavBackupPanel'
import { CategoryManagerModal, UnlockModal } from './NavCategories'
import { LinkCheckerModal } from './NavChecker'
import { NavDuplicatesModal } from './NavDuplicatesModal'
import { NavTrashModal } from './NavTrashModal'
import { NavArchiveModal } from './NavArchiveModal'
import { ImportExportModal, QrModal } from './NavImport'

const NAV_WRITE_TOOLS = new Set([
  'nav_create_link',
  'nav_update_link',
  'nav_move_links',
  'nav_rewrite_links',
  'nav_create_category',
  'nav_update_category',
  'nav_sort_links',
  'nav_delete_links',
  'nav_delete_category',
])

interface SearchSuggestion {
  id: string
  label: string
  kind: 'category' | 'link'
  categoryId: string
  subcategoryId: string | null
  query: string
}

function restoreMoveFocus(linkId: string, direction: -1 | 1, trigger: HTMLButtonElement): void {
  const active = document.activeElement
  // A reader who deliberately tabbed elsewhere during the write keeps their new focus.
  if (active !== document.body && active !== trigger && active?.isConnected) return
  const label = t(direction === -1 ? 'nav.move_up' : 'nav.move_down')
  const card = document.getElementById(`nav-title-${linkId}`)?.closest('article')
  const fallback = [...(card?.querySelectorAll<HTMLButtonElement>('button') ?? [])]
    .find((button) => button.getAttribute('aria-label') === label)
  ;(trigger.isConnected ? trigger : fallback)?.focus()
}

const SIDEBAR_HIDDEN_PREFIX = 'inkstone.nav.sidebarHidden.'
const SIDEBAR_WIDTH_PREFIX = 'inkstone.nav.sidebarWidth.'
const SIDEBAR_MIN_WIDTH = 180
const SIDEBAR_MAX_WIDTH = 360
const SIDEBAR_DEFAULT_WIDTH = 228

function sidebarHiddenKey(userId: string): string {
  return `${SIDEBAR_HIDDEN_PREFIX}${userId}`
}

function sidebarWidthKey(userId: string): string {
  return `${SIDEBAR_WIDTH_PREFIX}${userId}`
}

function clampSidebarWidth(value: number): number {
  return Math.round(Math.min(SIDEBAR_MAX_WIDTH, Math.max(SIDEBAR_MIN_WIDTH, value)))
}

function readSidebarWidth(userId: string): number {
  if (typeof window === 'undefined' || !userId) return SIDEBAR_DEFAULT_WIDTH
  try {
    const stored = Number(window.localStorage.getItem(sidebarWidthKey(userId)))
    return Number.isFinite(stored) && stored > 0 ? clampSidebarWidth(stored) : SIDEBAR_DEFAULT_WIDTH
  } catch (error) {
    console.warn('[inkstone] Navigation sidebar width could not be read:', error)
    return SIDEBAR_DEFAULT_WIDTH
  }
}

function readSidebarHidden(userId: string): boolean {
  if (typeof window === 'undefined' || !userId) return false
  try {
    return window.localStorage.getItem(sidebarHiddenKey(userId)) === '1'
  } catch (error) {
    console.warn('[inkstone] Navigation sidebar preference could not be read:', error)
    return false
  }
}

function createMatcher(query: Query): (link: NavLink) => boolean {
  const text = query.text.trim()
  if (!text) return () => true
  if (query.error) return () => false
  if (query.pattern) {
    return (link) => {
      query.pattern!.lastIndex = 0
      return query.pattern!.test(link.title) || query.pattern!.test(link.description ?? '') || query.pattern!.test(link.url)
    }
  }
  return (link) => queryMatches(query, link.title) !== null || linkMatchesQuery(link, text)
}

function SyncBadge({ status }: { status: 'idle' | 'saving' | 'saved' | 'error' }) {
  if (status === 'idle') return null
  return (
    <span role="status" aria-live="polite" aria-atomic="true" className={cn('inline-flex items-center gap-1 text-[length:var(--text-10-5)]', status === 'error' ? 'text-[var(--danger)]' : status === 'saved' ? 'text-[var(--success)]' : 'text-[var(--text-tertiary)]')}>
      {status === 'saved' ? <CheckCircle2 size={12} aria-hidden="true" /> : status === 'error' ? <AlertCircle size={12} aria-hidden="true" /> : <span className="size-2 animate-pulse rounded-full bg-current" aria-hidden="true" />}
      <span className="sr-only sm:not-sr-only">{status === 'saving' ? t('nav.sync.saving') : status === 'saved' ? t('nav.sync.saved') : t('nav.sync.error')}</span>
    </span>
  )
}

function SectionTitle({ icon, title, count, action }: { icon: React.ReactNode; title: string; count: number; action?: React.ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <div className="flex items-center gap-1.5">
        <span className="text-[var(--text-tertiary)]">{icon}</span>
        <h3 className="text-[length:var(--text-12-5)] font-semibold text-[var(--text-primary)]">{title}</h3>
        <Badge tone="neutral">{count}</Badge>
      </div>
      {action}
    </div>
  )
}

interface CategoryRowProps {
  label: string
  icon: string
  count: number | null
  active: boolean
  locked: boolean
  small?: boolean
  expanded?: boolean
  hasChildren?: boolean
  onSelect: () => void
  onToggle?: () => void
  onContextMenu?: (event: React.MouseEvent) => void
  onMenuAt?: (point: { x: number; y: number }) => void
  onDragOver?: (event: React.DragEvent) => void
  onDropLink?: (event: React.DragEvent) => void
}

const LONG_PRESS_MS = 480

function CategoryRow({ label, icon, count, active, locked, small, expanded, hasChildren, onSelect, onToggle, onContextMenu, onMenuAt, onDragOver, onDropLink }: CategoryRowProps) {
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null)
  const suppressed = useRef(false)

  function endPress(): void {
    if (!press.current) return
    clearTimeout(press.current.timer)
    press.current = null
  }

  function beginPress(event: React.PointerEvent): void {
    if (event.pointerType === 'mouse' || !onMenuAt) return
    const { clientX: x, clientY: y } = event
    suppressed.current = false
    press.current = {
      x,
      y,
      timer: setTimeout(() => {
        press.current = null
        suppressed.current = true
        onMenuAt({ x, y })
      }, LONG_PRESS_MS),
    }
  }

  function movePress(event: React.PointerEvent): void {
    if (!press.current) return
    if (Math.abs(event.clientX - press.current.x) > 8 || Math.abs(event.clientY - press.current.y) > 8) endPress()
  }

  useEffect(() => () => {
    if (press.current) clearTimeout(press.current.timer)
  }, [])

  return (
    <div
      onContextMenu={onContextMenu}
      onDragOver={onDragOver}
      onDrop={onDropLink}
      className={cn('flex items-center gap-0.5 rounded-[var(--r-sm)]', active ? 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]' : 'text-[var(--text-secondary)] hover:bg-[var(--bg-hover)]')}
    >
      {!small && (
        <span className="flex size-[var(--nav-category-arrow-slot)] shrink-0 items-center justify-center">
          {hasChildren ? (
            <IconButton size="xs" label={expanded ? t('nav.collapse_sidebar') : t('nav.expand_sidebar')} onClick={onToggle} aria-expanded={expanded}>
              {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
            </IconButton>
          ) : null}
        </span>
      )}
      <Button
        variant="ghost"
        size="sm"
        onClick={() => { if (suppressed.current) { suppressed.current = false; return } onSelect() }}
        onKeyDown={(event) => {
          if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return
          event.preventDefault()
          const rect = event.currentTarget.getBoundingClientRect()
          onMenuAt?.({ x: rect.left + 12, y: rect.bottom - 2 })
        }}
        onPointerDown={beginPress}
        onPointerMove={movePress}
        onPointerUp={endPress}
        onPointerCancel={endPress}
        onPointerLeave={endPress}
        aria-current={active ? 'page' : undefined}
        className={cn('flex min-h-11 min-w-0 flex-1 items-center gap-1.5 px-0 py-2 pr-1 text-left md:min-h-0 md:px-0 md:py-1.5', small ? 'pl-2 text-[length:var(--text-11-5)]' : 'text-[length:var(--text-12)]')}
      >
        <NavIcon name={icon} size={small ? 13 : 15} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {locked && <Lock size={11} className="shrink-0 text-[var(--warning)]" aria-label={t('nav.locked')} role="img" />}
        <span className={cn('shrink-0 text-[length:var(--text-10)]', active ? 'text-[var(--accent-on-soft)]' : 'text-[var(--text-quaternary)]')}>{count === null ? <span aria-hidden="true">—</span> : count}</span>
      </Button>
    </div>
  )
}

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
    void saveDisplay({ ...settings.display, cardStyle: detailed ? 'simple' : 'detailed' }).catch((reason) => toast({ ...navErrorToast(reason) , tone: 'danger' }))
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

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--bg-base)]" data-nav-app="">
      <header className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--bg-base)] px-2 py-2 sm:px-3">
        <div className="flex flex-wrap items-center gap-2">
          <IconButton label={t('nav.categories')} className="min-h-11 min-w-11 md:hidden" onClick={() => setMobileOpen(true)}><PanelLeft size={16} /></IconButton>
          {sidebarHidden && <IconButton label={t('nav.expand_sidebar')} className="hidden md:inline-flex" onClick={() => setSidebarHidden(false)}><PanelLeft size={16} /></IconButton>}
          <h1 className="min-w-0 max-w-[var(--nav-title-max-width)] truncate text-[length:var(--text-14)] font-semibold text-[var(--text-primary)]">{settings.display.navTitle || t('nav.title')}</h1>
          <form onSubmit={(event) => void submitSearch(event)} className="flex min-w-[var(--nav-search-min-width)] flex-1 flex-wrap items-center gap-1.5">
            {/* Named for what it actually switches: which search Enter submits to. Filtering the list is
                always on, so the old pair read as a scope filter over the bookmarks themselves. */}
            <Segmented size="sm" value={settings.search.mode} onChange={(value) => changeMode(value as 'internal' | 'external')} options={[{ value: 'internal', label: t('nav.search.internal') }, { value: 'external', label: t('nav.search.external') }]} label={t('nav.settings.mode')} />
            {settings.search.mode === 'external' && (
              <SelectMenu
                size="sm"
                label={t('nav.search.engine')}
                value={activeSearchSource?.id ?? ''}
                options={settings.search.sources.filter((source) => source.enabled).map((source) => ({ value: source.id, label: source.name }))}
                onChange={changeEngine}
                placeholder={t('nav.search.engine')}
                className="max-w-[var(--nav-engine-max-width)]"
              />
            )}
            {tags.length > 0 && (
              <Select
                aria-label={t('nav.tags.filter')}
                value={tagFilter ?? ''}
                onChange={(event) => setTagFilter(event.target.value || null)}
                className="max-w-[var(--nav-tag-filter-max-width)]"
              >
                <option value="">{t('nav.tags.all')}</option>
                {tags.map((tag) => <option key={tag} value={tag}>{tag}</option>)}
              </Select>
            )}
            <div
              ref={searchContainerRef}
              className="relative min-w-[var(--nav-search-field-min-width)] flex-1"
              onFocus={() => { if (suggestions.length > 0) setSuggestionsOpen(true) }}
              onBlur={(event) => {
                if (event.currentTarget.contains(event.relatedTarget as Node | null)) return
                setSuggestionsOpen(false)
                setSuggestionIndex(-1)
              }}
            >
              <FilterInput
                inputRef={searchRef}
                value={query}
                onChange={(value) => { setQuery(value); setSuggestionsOpen(Boolean(value.trim())) }}
                onKeyDown={handleSearchKeyDown}
                query={compiledQuery}
                label={t('nav.search.placeholder')}
                placeholder={activeSearchSource && settings.search.mode === 'external' ? t('nav.search.use_engine', { name: activeSearchSource.name }) : t('nav.search.placeholder')}
                size="panel"
                className="mt-0 w-full"
                role="combobox"
                aria-expanded={suggestionsOpen && suggestions.length > 0}
                aria-controls={suggestionsOpen && suggestions.length > 0 ? 'nav-search-suggestions' : undefined}
                aria-activedescendant={suggestionsOpen && suggestionIndex >= 0 ? `nav-search-suggestion-${suggestionIndex}` : undefined}
                trailing={!query ? <span className="pointer-events-none absolute right-2 top-1/2 hidden -translate-y-1/2 md:inline-flex"><Kbd keys={['/']} /></span> : undefined}
              />
              {suggestionsOpen && suggestions.length > 0 && (
                <div id="nav-search-suggestions" role="listbox" className="absolute inset-x-0 top-full z-30 mt-1 max-h-72 overflow-y-auto rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-1 shadow-[var(--shadow-pop)]">
                  {suggestions.map((suggestion, index) => (
                    <Button
                      key={suggestion.id}
                      id={`nav-search-suggestion-${index}`}
                      role="option"
                      aria-selected={suggestionIndex === index}
                      tabIndex={-1}
                      variant="ghost"
                      size="sm"
                      block
                      className={cn('justify-start text-left', suggestionIndex === index && 'bg-[var(--accent-soft)] text-[var(--accent-on-soft)]')}
                      onMouseEnter={() => setSuggestionIndex(index)}
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => applySuggestion(suggestion)}
                    >
                      {suggestion.kind === 'category' ? <FolderCog size={13} /> : <Search size={13} />}
                      <span className="truncate">{suggestion.label}</span>
                    </Button>
                  ))}
                </div>
              )}
            </div>
          </form>
          <SyncBadge status={sync} />
          <div className="ml-auto flex items-center gap-1">
            <Button size="sm" variant="secondary" className="hidden sm:inline-flex" icon={<FolderCog size={14} />} onClick={() => openCategoryManager()} title={t('nav.category_manager')}><span className="hidden sm:inline">{t('nav.category_manager')}</span></Button>
            <Button size="sm" variant="secondary" className="hidden sm:inline-flex" icon={<Cloud size={14} />} onClick={() => setBackupOpen(true)} title={t('nav.backup.title')}><span className="hidden sm:inline">{t('nav.backup.title')}</span></Button>
            <Button size="sm" variant="secondary" className="min-h-11 md:min-h-0" icon={detailed ? <Rows3 size={14} /> : <LayoutGrid size={14} />} onClick={toggleCardStyle} title={t('nav.card_style')}><span className="hidden sm:inline">{detailed ? t('nav.card_switch_simple') : t('nav.card_switch_detailed')}</span></Button>
            <Button size="sm" variant="secondary" className="min-h-11 md:min-h-0" icon={<Unplug size={14} />} onClick={() => setCheckerOpen(true)} title={t('nav.checker')}><span className="hidden sm:inline">{t('nav.checker')}</span></Button>
            <Button size="sm" variant="secondary" className="min-h-11 md:min-h-0" icon={<Copy size={14} />} onClick={() => setDuplicatesOpen(true)} title={t('nav.duplicates.title')}><span className="hidden sm:inline">{t('nav.duplicates.title')}</span></Button>
            <Button size="sm" variant="secondary" className="min-h-11 md:min-h-0" icon={<Trash2 size={14} />} onClick={() => setTrashOpen(true)} title={t('nav.trash.title')}><span className="hidden sm:inline">{t('nav.trash.title')}</span></Button>
            <Button size="sm" variant="primary" className="min-h-11 md:min-h-0" icon={<Plus size={14} />} trailing={<span className="hidden md:inline-flex"><Kbd keys={['n']} /></span>} onClick={() => openEditor()}>{t('nav.add')}</Button>
            <IconButton label={t('nav.ai.open')} className="min-h-11 min-w-11 md:min-h-0 md:min-w-0" active={assistantDockOpen} onClick={() => setAssistantDock(!assistantDockOpen)}><Bot size={15} /></IconButton>
            <IconButton ref={settingsAnchor} label={t('nav.settings')} className="min-h-11 min-w-11 md:min-h-0 md:min-w-0" onClick={() => setSettingsMenuOpen(true)}><Settings size={15} /></IconButton>
          </div>
        </div>
      </header>
      {(error === 'offline' || error === 'offline_queue') && (
        <p role="status" className="shrink-0 border-b border-[var(--border-subtle)] bg-[var(--warning-soft)] px-3 py-1.5 text-center text-[length:var(--text-11.5)] text-[var(--warning)]">
          {t(error === 'offline' ? 'nav.offline.active' : 'nav.offline.queued')}
        </p>
      )}
      {loadMoreError && (
        <div role="alert" className="flex shrink-0 flex-wrap items-center justify-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--danger-soft)] px-3 py-1.5 text-[length:var(--text-11.5)] text-[var(--danger)]">
          <span>{t('nav.load_more_failed')}</span>
          <Button size="sm" variant="ghost" onClick={() => void loadMore()}>{t('nav.retry')}</Button>
        </div>
      )}

      {selectedLinks.size > 0 && (
        <section aria-label={t('nav.bulk.title')} className="mx-2 mb-2 flex shrink-0 flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-default)] bg-[var(--bg-surface)] p-2 sm:mx-3">
          <span role="status" aria-live="polite" className="text-[length:var(--text-12)] font-medium text-[var(--text-primary)]">{t('nav.checker.selected', { count: selectedLinks.size })}</span>
          <Input value={bulkTags} onChange={(event) => setBulkTags(event.target.value)} placeholder={t('nav.bulk.tags_placeholder')} aria-label={t('nav.bulk.tags')} className="w-40" />
          <Button size="sm" variant="secondary" onClick={() => void bulkTag()}>{t('nav.bulk.tag')}</Button>
          <Select value={bulkCategory} onChange={(event) => setBulkCategory(event.target.value)} aria-label={t('nav.bulk.move')} className="w-40">
            <option value="">{t('nav.bulk.move')}</option>
            {categories.map((category) => <option key={category.id} value={category.id}>{categoryDisplayName(category.name, category.kind)}</option>)}
          </Select>
          <Button size="sm" variant="secondary" disabled={!bulkCategory} onClick={() => void bulkMove()}>{t('nav.bulk.move')}</Button>
          <Button size="sm" variant="danger" onClick={() => void bulkDelete()}>{t('nav.delete')}</Button>
          <Button size="sm" variant="ghost" onClick={() => setSelectedLinks(new Set())}>{t('nav.bulk.clear')}</Button>
        </section>
      )}

      <div className="flex min-h-0 flex-1 overflow-hidden">
        {!sidebarHidden && (
          <>
            <aside style={{ width: sidebarWidth }} onContextMenu={(event) => { if (event.target === event.currentTarget) openCategoryMenu(event, null) }} className="hidden shrink-0 overflow-y-auto border-r border-[var(--border-subtle)] bg-[var(--bg-sunken)] md:block">
            <div className="flex items-center justify-between px-3 py-2">
              <span className="text-[length:var(--text-10-5)] font-semibold uppercase tracking-wide text-[var(--text-quaternary)]">{t('nav.categories')}</span>
              <div className="flex items-center gap-0.5">
                {expandableRoots.length > 0 && (
                  <IconButton
                    label={allRootsExpanded ? t('nav.collapse_all') : t('nav.expand_all')}
                    size="sm"
                    onClick={() => setExpanded(allRootsExpanded ? new Set() : new Set(expandableRoots.map((category) => category.id)))}
                  >
                    {allRootsExpanded ? <ChevronsUp size={13} /> : <ChevronsDown size={13} />}
                  </IconButton>
                )}
                <IconButton label={t('nav.collapse_sidebar')} size="sm" onClick={() => setSidebarHidden(true)}><ChevronRight size={13} className="rotate-180" /></IconButton>
              </div>
            </div>
            {sidebar()}
          </aside>
          <div
            role="separator"
            aria-label={t('nav.sidebar.resize')}
            aria-orientation="vertical"
            aria-valuemin={SIDEBAR_MIN_WIDTH}
            aria-valuemax={SIDEBAR_MAX_WIDTH}
            aria-valuenow={sidebarWidth}
            tabIndex={0}
            onDoubleClick={() => setSidebarWidth(SIDEBAR_DEFAULT_WIDTH)}
            onKeyDown={handleSidebarResizeKey}
            onPointerDown={(event) => {
              if (event.button !== 0) return
              event.preventDefault()
              event.currentTarget.setPointerCapture(event.pointerId)
              sidebarResizeRef.current = { pointerId: event.pointerId, startX: event.clientX, startWidth: sidebarWidth }
            }}
            onPointerMove={(event) => {
              const resize = sidebarResizeRef.current
              if (!resize || resize.pointerId !== event.pointerId) return
              setSidebarWidth(clampSidebarWidth(resize.startWidth + event.clientX - resize.startX))
            }}
            onPointerUp={(event) => {
              if (sidebarResizeRef.current?.pointerId !== event.pointerId) return
              sidebarResizeRef.current = null
              if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
            }}
            onPointerCancel={() => { sidebarResizeRef.current = null }}
            className="group hidden w-2 shrink-0 cursor-col-resize touch-none items-center justify-center bg-[var(--bg-sunken)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)] md:flex"
          >
            <span className="h-full w-px bg-[var(--border-subtle)] group-hover:bg-[var(--accent)]" aria-hidden="true" />
          </div>
          </>
        )}
        <main ref={mainRef} className="min-h-0 flex-1 overflow-y-auto p-2 sm:p-3">
          {subcategories.length > 0 && (
            <div className="mb-3 flex flex-wrap items-center gap-1 border-b border-[var(--border-subtle)] pb-2">
              <Segmented
                size="sm"
                label={t('nav.category.scope')}
                value={rootScope}
                onChange={(value) => { setRootScope(value as 'all' | 'self'); selectCategory(selectedRoot!.id, null) }}
                options={[{ value: 'all', label: t('nav.category.scope_all') }, { value: 'self', label: t('nav.category.scope_self') }]}
              />
              <Button variant={!selectedSubcategory ? 'secondary' : 'subtle'} size="sm" aria-current={!selectedSubcategory ? 'true' : undefined} onClick={() => selectCategory(selectedRoot!.id, null)} className={cn('min-h-11 rounded-full px-2.5 py-1 text-[length:var(--text-11-5)] md:min-h-0', !selectedSubcategory ? 'border-transparent bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)] hover:bg-[var(--accent-soft)]' : '')}>
                {t('nav.all')}<span className="ml-1 opacity-70">{categoryCount(selectedRoot!) ?? '—'}</span>
              </Button>
              {subcategories.map((sub) => (
                <Button key={sub.id} variant={selectedSubcategory === sub.id ? 'secondary' : 'subtle'} size="sm" aria-current={selectedSubcategory === sub.id ? 'true' : undefined} onClick={() => chooseCategory(selectedRoot, sub.id)} className={cn('flex min-h-11 items-center gap-1 rounded-full px-2.5 py-1 text-[length:var(--text-11-5)] md:min-h-0', selectedSubcategory === sub.id ? 'border-transparent bg-[var(--accent-soft)] font-medium text-[var(--accent-on-soft)] hover:bg-[var(--accent-soft)]' : '')}>
                  <NavIcon name={sub.icon} size={12} />{categoryDisplayName(sub.name, sub.kind)}{isLocked(sub) && <Lock size={10} className="text-[var(--warning)]" aria-label={t('nav.locked')} role="img" />}<span className="opacity-70">{categoryCount(sub) ?? '—'}</span>
                </Button>
              ))}
            </div>
          )}

          {showSmart && recent.length > 0 && (
            <section className="mb-5">
              <SectionTitle icon={<History size={14} />} title={t('nav.recent')} count={recent.length} action={<span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('nav.recent_quota', { shown: recent.length, quota: settings.display.recentLinksCount })}</span>} />
              <div className={cn('grid items-stretch [grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr))]', detailed ? 'gap-3' : 'gap-2')}>
                {recent.map((link) => <LinkCard key={link.id} link={link} detailed={detailed} openInNewTab={settings.display.openInNewTab} sorting={false} onOpen={recordOpen} onEdit={openEditor} onDelete={(item) => void removeLink(item)} onMenu={openMenu} onMove={() => {}} onDropOn={() => {}} />)}
              </div>
            </section>
          )}
          {showSmart && frequent.length > 0 && (
            <section className="mb-5">
              <SectionTitle icon={<TrendingUp size={14} />} title={t('nav.frequent')} count={frequent.length} action={<span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">{t('nav.frequent_quota', { shown: frequent.length, quota: settings.display.frequentLinksCount })}</span>} />
              <div className={cn('grid items-stretch [grid-template-columns:repeat(auto-fill,minmax(min(100%,220px),1fr))]', detailed ? 'gap-3' : 'gap-2')}>
                {frequent.map(({ link, count }) => <LinkCard key={link.id} link={link} detailed={detailed} openInNewTab={settings.display.openInNewTab} visitCount={count} sorting={false} onOpen={recordOpen} onEdit={openEditor} onDelete={(item) => void removeLink(item)} onMenu={openMenu} onMove={() => {}} onDropOn={() => {}} />)}
              </div>
            </section>
          )}

          {paged && remoteFilter && searchError && (
            <div role="alert" className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-md)] border border-[var(--danger)] bg-[var(--danger-soft)] px-3 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
              <span>{searchError}</span>
              <Button size="sm" variant="ghost" onClick={() => remoteNextOffset !== null ? void loadMoreSearch() : setSearchAttempt((value) => value + 1)}>{t('common.retry')}</Button>
            </div>
          )}
          {paged && remoteFilter && searchLoading && remoteLinks.length === 0 && <LoadingBlock label={t('common.loading')} />}

          {pinned.length > 0 && (
            <section className="mb-5">
              <SectionTitle
                icon={<Pin size={14} />}
                title={t('nav.pinned')}
                count={displayPinnedTotal}
                action={canSortPinned ? <Button size="sm" variant={sortingPinned ? 'primary' : 'ghost'} icon={<GripVertical size={13} />} onClick={() => setSortingPinned(!sortingPinned)}>{sortingPinned ? t('nav.sort_done') : t('nav.sort')}</Button> : undefined}
              />
              <NavLinkGrid
                links={pinned}
                detailed={detailed}
                sorting={sortingPinned}
                layout={settings.display.layout}
                columns={settings.display.columns}
                resetKey={`pinned:${pageKey}`}
                scrollRootRef={mainRef}
                renderLink={(link) => <LinkCard key={link.id} link={link} detailed={detailed} openInNewTab={settings.display.openInNewTab} sorting={sortingPinned} selected={selectedLinks.has(link.id)} onSelect={toggleLinkSelection} onOpen={recordOpen} onEdit={openEditor} onDelete={(item) => void removeLink(item)} onMenu={openMenu} onMove={(item, direction, trigger) => void moveWithin(pinned, item, direction, null, trigger)} onDropOn={(target) => dropOn(pinned, target, null)} onDragStart={(item) => setDragId(item.id)} onDragEnd={() => setDragId(null)} />}
              />
              {hasMorePinned && (
                <div className="mt-3 flex justify-center">
                  <Button size="sm" variant="secondary" loading={pageLoading} onClick={advancePinned}>
                    {t('nav.load_more', { shown: pinned.length, total: displayPinnedTotal })}
                  </Button>
                </div>
              )}
            </section>
          )}

          <section>
            <SectionTitle
              icon={<List size={14} />}
              title={selectedSubcategory ? categoryDisplayName(categories.find((category) => category.id === selectedSubcategory)?.name ?? '', categories.find((category) => category.id === selectedSubcategory)?.kind) : selectedRoot?.name ? categoryDisplayName(selectedRoot.name, selectedRoot.kind) : t('nav.all')}
              count={displayNormalTotal}
              action={canSortNormal ? <Button size="sm" variant={sortingNormal ? 'primary' : 'ghost'} icon={<GripVertical size={13} />} onClick={() => setSortingNormal(!sortingNormal)}>{sortingNormal ? t('nav.sort_done') : t('nav.sort')}</Button> : undefined}
            />
            {normal.length === 0 && !hasMoreNormal && pinned.length > 0 ? (
              <p className="rounded-[var(--r-md)] border border-dashed border-[var(--border-subtle)] px-3 py-5 text-center text-[length:var(--text-11-5)] text-[var(--text-tertiary)]">{t('nav.empty.no_more')}</p>
            ) : normal.length === 0 && !hasMoreNormal ? (
              <Empty art="folder" title={remoteFilter ? t('nav.empty_search.title') : t('nav.empty.title')} description={remoteFilter ? t('nav.empty_search.description') : t('nav.empty.description')} action={!remoteFilter ? <div className="flex flex-wrap justify-center gap-2"><Button icon={<Plus size={13} />} onClick={() => openEditor()}>{t('nav.add')}</Button><Button variant="secondary" icon={<Upload size={13} />} onClick={() => setImportOpen(true)}>{t('nav.import_short')}</Button></div> : undefined} />
            ) : (
              <>
                <NavLinkGrid
                  links={normal}
                  detailed={detailed}
                  sorting={sortingNormal}
                  layout={settings.display.layout}
                  columns={settings.display.columns}
                  resetKey={`normal:${pageKey}`}
                  scrollRootRef={mainRef}
                  renderLink={(link) => <LinkCard key={link.id} link={link} detailed={detailed} openInNewTab={settings.display.openInNewTab} sorting={sortingNormal} selected={selectedLinks.has(link.id)} onSelect={toggleLinkSelection} onOpen={recordOpen} onEdit={openEditor} onDelete={(item) => void removeLink(item)} onMenu={openMenu} onMove={(item, direction, trigger) => void moveWithin(normal, item, direction, normalScopeId, trigger)} onDropOn={(target) => dropOn(normal, target, normalScopeId)} onDragStart={(item) => setDragId(item.id)} onDragEnd={() => setDragId(null)} />}
                />
                {hasMoreNormal && (
                  <div ref={loadMoreRef} className="mt-3 flex justify-center">
                    <Button size="sm" variant="secondary" loading={pageLoading} onClick={advanceNormal}>
                      {t('nav.load_more', { shown: normal.length, total: displayNormalTotal })}
                    </Button>
                  </div>
                )}
              </>
            )}
          </section>
        </main>
        {assistantDockOpen && <AssistantDock surface="nav" nav={navContext} />}
      </div>

      <Drawer open={mobileOpen} onClose={() => setMobileOpen(false)} side="left" width={300} title={t('nav.categories')} bodyClassName="nav-surface" className="nav-surface">
        {sidebar()}
      </Drawer>

      <NavLinkEditor
        open={editor.open}
        link={editor.link}
        initial={editor.initial}
        defaultCategoryId={editor.defaultCategoryId}
        onClose={() => setEditor({ open: false, link: null, initial: null })}
      />
      <CategoryManagerModal open={categoryManagerOpen} onClose={closeCategoryManager} initialEditId={categoryManagerTarget?.editId ?? null} initialParentId={categoryManagerTarget?.parentId} initialDeleteId={categoryManagerTarget?.deleteId ?? null} />
      <UnlockModal
        category={unlockCategory}
        onClose={() => {
          const locked = unlockCategory
          setUnlockCategory(null)
          if (locked && useNavStore.getState().unlocks[locked.id]) {
            if (locked.parentId) selectCategory(locked.parentId, locked.id)
            else selectCategory(locked.id, null)
          }
        }}
      />
      <LinkCheckerModal open={checkerOpen} onClose={() => setCheckerOpen(false)} onEditLink={(link) => { setCheckerOpen(false); openEditor(link) }} />
      <NavDuplicatesModal open={duplicatesOpen} onClose={() => setDuplicatesOpen(false)} />
      <NavTrashModal open={trashOpen} onClose={() => setTrashOpen(false)} />
      <NavArchiveModal link={archiveLink} onClose={() => setArchiveLink(null)} />
      <ImportExportModal open={importOpen} onClose={() => setImportOpen(false)} />
      <QrModal open={Boolean(qr)} onClose={() => setQr(null)} url={qr?.url ?? ''} title={qr?.title ?? ''} />
      <NavSettingsModal open={settingsOpen} onClose={() => setSettingsOpen(false)} />
      <NavBackupModal open={backupOpen} onClose={() => setBackupOpen(false)} />

      <Menu
        anchor={settingsAnchor}
        open={settingsMenuOpen}
        onClose={() => setSettingsMenuOpen(false)}
        items={[
          { id: 'categories', label: t('nav.category_manager'), icon: <FolderCog size={13} />, onSelect: () => openCategoryManager() },
          { id: 'import', label: t('nav.import_export'), icon: <Upload size={13} />, onSelect: () => setImportOpen(true) },
          { id: 'checker', label: t('nav.checker'), icon: <Unplug size={13} />, onSelect: () => setCheckerOpen(true) },
          { id: 'webdav', label: t('nav.backup.title'), icon: <Cloud size={13} />, onSelect: () => setBackupOpen(true) },
          { id: 'settings', label: t('nav.settings'), icon: <Settings size={13} />, separatorBefore: true, onSelect: () => setSettingsOpen(true) },
        ]}
        align="end"
        width={210}
        label={t('nav.settings')}
        className="nav-surface"
      />
      <Menu
        anchor={context.point ?? { x: 0, y: 0 }}
        open={Boolean(context.point && menuLink)}
        onClose={() => { context.close(); setMenuLink(null) }}
        items={menuItems}
        width={200}
        label={t('nav.more')}
        className="nav-surface"
      />
      <Menu
        anchor={categoryMenu?.point ?? { x: 0, y: 0 }}
        open={Boolean(categoryMenu)}
        onClose={() => setCategoryMenu(null)}
        items={categoryMenu ? categoryMenuItemsFor(categoryMenu.category) : []}
        width={220}
        label={t('nav.categories')}
        className="nav-surface"
      />
    </div>
  )
}
