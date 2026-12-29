import { useCallback, useEffect, useRef, useState } from 'react'
import { BookOpen, ChevronRight, Copy, ExternalLink, FolderCog, FolderPlus, Lock, RefreshCw, Pencil, Pin, QrCode, Trash2 } from 'lucide-react'
import { t } from '../../lib/i18n'
import { copyText } from '../../lib/clipboard'
import { confirm, hasOpenLayer, useContextMenu, type MenuItem } from '../../components/overlay'
import { useUi } from '../../store/ui'
import { useSession } from '../../store/session'
import { useAssistantToolRefresh } from '@/features/chat/index'
import { isHttpUrl, normalizeNavTags, type NavCategory, type NavLink, type NavBatchResult, type NavSettings } from '@shared/nav/model'
import { navErrorToast } from './errors'
import { useNavStore } from './nav-store'
import { NAV_WRITE_TOOLS, SIDEBAR_MAX_WIDTH, SIDEBAR_MIN_WIDTH, clampSidebarWidth, readSidebarHidden, readSidebarWidth, restoreMoveFocus, sidebarHiddenKey, sidebarWidthKey } from './nav-app-support'
/** State, data and event wiring for the navigation app shell. */
export function useNavAppController() {
  const status = useNavStore((state) => state.status)
  const error = useNavStore((state) => state.error)
  const categories = useNavStore((state) => state.categories)
  const links = useNavStore((state) => state.links)
  const counts = useNavStore((state) => state.counts)
  const tags = useNavStore((state) => state.tags)
  const settings = useNavStore((state) => state.settings)
  const sync = useNavStore((state) => state.sync)
  const unlocks = useNavStore((state) => state.unlocks)
  const selectedCategory = useNavStore((state) => state.selectedCategory)
  const selectedSubcategory = useNavStore((state) => state.selectedSubcategory)
  const load = useNavStore((state) => state.load)
  const selectCategory = useNavStore((state) => state.selectCategory)
  const saveDisplay = useNavStore((state) => state.saveDisplay)
  const updateLink = useNavStore((state) => state.updateLink)
  const deleteLink = useNavStore((state) => state.deleteLink)
  const reorderLinks = useNavStore((state) => state.reorderLinks)
  const toast = useUi((state) => state.toast)
  const assistantDockOpen = useUi((state) => state.assistantDockOpen)
  const setAssistantDock = useUi((state) => state.setAssistantDock)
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
  const [dragId, setDragId] = useState<string | null>(null)
  const [selectedLinks, setSelectedLinks] = useState<Set<string>>(new Set())
  const [bulkTags, setBulkTags] = useState('')
  const [bulkCategory, setBulkCategory] = useState('')
  const [menuLink, setMenuLink] = useState<NavLink | null>(null)
  const [categoryMenu, setCategoryMenu] = useState<{ category: NavCategory | null; point: { x: number; y: number } } | null>(null)
  const context = useContextMenu()
  const settingsAnchor = useRef<HTMLButtonElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const sidebarResizeRef = useRef<{ pointerId: number; startX: number; startWidth: number } | null>(null)
  const mainRef = useRef<HTMLElement>(null)
  const loadMoreRef = useRef<HTMLDivElement>(null)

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
    setSelectedLinks((previous) => {
      if (!previous.size) return previous
      const present = new Set(links.map((link) => link.id))
      const next = new Set([...previous].filter((id) => present.has(id)))
      return next.size === previous.size ? previous : next
    })
  }, [links])
  useEffect(() => { setRootScope('all') }, [selectedCategory])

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
  const isLocked = useCallback((category: NavCategory): boolean => category.hasPassword && !unlocks[category.id], [unlocks])

  const openEditor = useCallback((link: NavLink | null = null, initial: { title: string; url: string } | null = null): void => {
    setEditor({ open: true, link, initial, defaultCategoryId: selectedSubcategory ?? selectedCategory ?? undefined })
  }, [selectedCategory, selectedSubcategory])

  function openCategoryManager(target: { editId?: string | null; parentId?: string | null; deleteId?: string | null } | null = null): void {
    setCategoryManagerTarget(target)
    setCategoryManagerOpen(true)
  }

  function closeCategoryManager(): void {
    setCategoryManagerOpen(false)
    setCategoryManagerTarget(null)
  }

  const shortcutRef = useRef<((event: KeyboardEvent) => void) | null>(null)
  useEffect(() => {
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
  }, [openEditor])
  useEffect(() => {
    const onKey = (event: KeyboardEvent): void => shortcutRef.current?.(event)
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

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
    try { await deleteLink(link.id) } catch (reason) { toast({ ...navErrorToast(reason), tone: 'danger' }) }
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

  function finishBulk(result: NavBatchResult, successMessage: string, requestedCount: number): void {
    const failed = failedBatchIds(result)
    setSelectedLinks(new Set(failed))
    if (failed.length === 0) {
      toast({ title: successMessage, tone: 'success' })
      return
    }
    toast({
      title: t('nav.bulk.partial', { succeeded: Math.max(0, requestedCount - failed.length), failed: failed.length }),
      tone: 'danger',
    })
  }

  async function bulkMove(): Promise<void> {
    if (!bulkCategory || selectedLinks.size === 0) return
    const ids = [...selectedLinks]
    try {
      const result = await useNavStore.getState().batch({ action: 'move', ids, fallbackCategoryId: bulkCategory })
      finishBulk(result, t('nav.bulk.moved'), ids.length)
    } catch (reason) { toast({ ...navErrorToast(reason), tone: 'danger' }) }
  }

  async function bulkTag(): Promise<void> {
    if (selectedLinks.size === 0) return
    const ids = [...selectedLinks]
    try {
      const result = await useNavStore.getState().batch({ action: 'tags', ids, tags: normalizeNavTags(bulkTags.split(',')) })
      setBulkTags('')
      finishBulk(result, t('nav.bulk.tagged'), ids.length)
    } catch (reason) { toast({ ...navErrorToast(reason), tone: 'danger' }) }
  }

  async function bulkDelete(): Promise<void> {
    if (selectedLinks.size === 0) return
    const count = selectedLinks.size
    if (!(await confirm({ title: t('nav.bulk.delete_confirm'), description: t('nav.checker.selected', { count }), confirmLabel: t('nav.delete'), tone: 'danger' }))) return
    const ids = [...selectedLinks]
    try {
      const result = await useNavStore.getState().batch({ action: 'delete', ids })
      finishBulk(result, t('nav.bulk.deleted'), ids.length)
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
    try { await updateLink(link.id, { pinned: !link.pinned }) } catch (reason) { toast({ ...navErrorToast(reason), tone: 'danger' }) }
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
      toast({ ...navErrorToast(reason), tone: 'danger' })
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
      toast({ ...navErrorToast(reason), tone: 'danger' })
    })
  }

  function toggleCardStyle(): void {
    const next: NavSettings['display'] = detailed
      ? { ...settings.display, cardStyle: 'simple' }
      : { ...settings.display, cardStyle: 'detailed', density: 'comfortable' }
    void saveDisplay(next).catch((reason) => toast({ ...navErrorToast(reason), tone: 'danger' }))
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

  return {
    status,
    links,
    categories,
    counts,
    tags,
    unlocks,
    selectedCategory,
    selectedSubcategory,
    load,
    error,
    setMobileOpen,
    sidebarHidden,
    setSidebarHidden,
    settings,
    sync,
    openCategoryManager,
    setBackupOpen,
    detailed,
    toggleCardStyle,
    setCheckerOpen,
    setDuplicatesOpen,
    setTrashOpen,
    openEditor,
    assistantDockOpen,
    setAssistantDock,
    settingsAnchor,
    setSettingsMenuOpen,
    selectedLinks,
    bulkTags,
    setBulkTags,
    bulkTag,
    bulkCategory,
    setBulkCategory,
    bulkMove,
    bulkDelete,
    setSelectedLinks,
    sidebarWidth,
    openCategoryMenu,
    setSidebarWidth,
    handleSidebarResizeKey,
    sidebarResizeRef,
    mainRef,
    loadMoreRef,
    rootScope,
    setRootScope,
    expanded,
    setExpanded,
    selectCategory,
    chooseCategory,
    categoryCount,
    isLocked,
    recordOpen,
    removeLink,
    openMenu,
    toggleLinkSelection,
    moveWithin,
    dropOn,
    dragId,
    setDragId,
    dropLinkIntoCategory,
    sortingPinned,
    setSortingPinned,
    sortingNormal,
    setSortingNormal,
    setImportOpen,
    mobileOpen,
    editor,
    setEditor,
    categoryManagerOpen,
    closeCategoryManager,
    categoryManagerTarget,
    unlockCategory,
    setUnlockCategory,
    checkerOpen,
    duplicatesOpen,
    trashOpen,
    archiveLink,
    setArchiveLink,
    importOpen,
    qr,
    setQr,
    settingsOpen,
    setSettingsOpen,
    backupOpen,
    settingsMenuOpen,
    context,
    menuLink,
    setMenuLink,
    menuItems,
    categoryMenu,
    setCategoryMenu,
    categoryMenuItemsFor,
    searchRef,
    activeSearchSource,
  }
}