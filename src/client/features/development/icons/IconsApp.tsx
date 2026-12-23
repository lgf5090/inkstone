import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Download, Images, Loader2, RotateCcw, Upload, X } from 'lucide-react'
import type { IconAssetDetail, IconAssetSummary, IconBootstrap, IconCollection, IconCollectionStats, IconImport, IconImportItem, IconJob, IconLimits, IconSettings, IconUsageSummary } from '@shared/development/icons/types'
import { t } from '../../../lib/i18n'
import { useBreakpoint, useDebounced } from '../../../lib/hooks'
import { copyText } from '../../../lib/clipboard'
import { Button } from '../../../components/primitives'
import { Drawer, Modal, confirm } from '../../../components/overlay'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { useUi } from '../../../store/ui'
import { batchAssets, cancelJob, cancelBulkImport, deleteAsset, fetchAsset, fetchAssets, fetchBootstrap, fetchJobs, importIconFromUrl, optimizeAsset, recordUsage, replaceAsset, restoreRevision, retryJob, updateAsset, uploadAsset } from './api'
import { activeFilterCount, browseQuery, clearFilters, readBrowseState, writeBrowseState, type BrowseState } from './lib/browse'
import { Sidebar } from './components/Sidebar'
import { Toolbar } from './components/Toolbar'
import { FilterPanel } from './components/FilterPanel'
import { DetailDrawer } from './components/DetailDrawer'
import { IconCard, IconRow, IconTableRow } from './components/IconCard'
import { CollectionManager, IconImportDialog, JobStrip, SettingsDialog, TagManager, UploadDialog } from './icons-app-collections'
import { CollectionStatsDialog, ConvertDialog, FailuresDialog, IconExportDialog, IconShareDialog, IconTrashDialog } from './icons-app-dialogs'
import { BatchMetaDialog, BatchMoveDialog, BatchStyleDialog, BatchTagDialog } from './components/BatchDialogs'
import { StatsDialog } from './components/StatsDialog'
import { useIconsImports, useIconsJobActions } from './icons-app-hooks'
import { triggerDownload, CARD_CAPTION, DENSITY_MIN, EMPTY_BOOTSTRAP, GAP, GridSkeleton, LIST_ROW, TABLE_ROW, formatBytes, message } from './icons-app-support'
export function IconsApp() {
  const breakpoint = useBreakpoint()
  const toast = useUi((state) => state.toast)
  const [browse, setBrowse] = useState<BrowseState>(readBrowseState)
  const [bootstrap, setBootstrap] = useState<IconBootstrap | null>(null)
  const [settings, setSettings] = useState<IconSettings | null>(null)
  const [limits, setLimits] = useState<IconLimits | null>(null)
  const [usage, setUsage] = useState<IconUsageSummary | null>(null)
  const [jobs, setJobs] = useState<IconJob[]>([])
  const [converting, setConverting] = useState(false)
  const [convertProgress, setConvertProgress] = useState('')
  const [items, setItems] = useState<IconAssetSummary[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [seeding, setSeeding] = useState(false)
  const [cursor, setCursor] = useState<string | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [detail, setDetail] = useState<IconAssetDetail | null>(null)
  const [detailSource, setDetailSource] = useState<{ svg: string } | null>(null)
  const [detailBusy, setDetailBusy] = useState('')
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [uploadOpen, setUploadOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [tagOpen, setTagOpen] = useState(false)
  const [collectionOpen, setCollectionOpen] = useState(false)
  const [collectionCreating, setCollectionCreating] = useState(false)
  const [convertOpen, setConvertOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [activeImport, setActiveImport] = useState<IconImport | null>(null)
  const [importFailures, setImportFailures] = useState<IconImportItem[]>([])
  const [failuresOpen, setFailuresOpen] = useState(false)
  const [statsCollection, setStatsCollection] = useState<IconCollection | null>(null)
  const [collectionStats, setCollectionStats] = useState<IconCollectionStats | null>(null)
  const [statsBusy, setStatsBusy] = useState(false)
  const importRun = useRef<string | null>(null)
  const browserResumeRef = useRef(false)
  const [exportOpen, setExportOpen] = useState(false)
  const [statsOpen, setStatsOpen] = useState(false)
  const [trashOpen, setTrashOpen] = useState(false)
  const [shareCollection, setShareCollection] = useState<IconCollection | null>(null)
  const [batchDialog, setBatchDialog] = useState<'move' | 'tag' | 'meta' | 'transform' | null>(null)
  const [filterOpen, setFilterOpen] = useState(false)
  const [helpOpen, setHelpOpen] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const requestId = useRef(0)
  const detailRequest = useRef(0)
  const detailAbort = useRef<AbortController | null>(null)
  const browserAbort = useRef<AbortController | null>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const sentinelRef = useRef<HTMLDivElement>(null)
  const scrollFrame = useRef(0)
  const scrollTopRef = useRef(0)
  const [scrollTop, setScrollTop] = useState(0)
  const [viewportHeight, setViewportHeight] = useState(600)
  const [contentWidth, setContentWidth] = useState(960)
  const [marquee, setMarquee] = useState<{ x1: number; y1: number; x2: number; y2: number } | null>(null)
  const [marqueeActive, setMarqueeActive] = useState(false)
  const marqueeStart = useRef<{ x: number; y: number; moved: boolean } | null>(null)

  const debouncedQuery = useDebounced(browse.q, 260)
  const closeDetail = useCallback(() => {
    detailRequest.current += 1
    detailAbort.current?.abort()
    detailAbort.current = null
    setDetail(null)
    setDetailSource(null)
    setDetailBusy('')
  }, [])
  const applyBootstrap = useCallback((next: IconBootstrap) => {
    setBootstrap(next)
    setSettings(next.settings)
    setLimits(next.limits)
    setUsage(next.usage)
  }, [])
  useEffect(() => () => {
    detailAbort.current?.abort()
    detailAbort.current = null
  }, [])

  useEffect(() => {
    writeBrowseState(browse)
  }, [browse])

  useEffect(() => {
    setActiveIndex((current) => items.length ? Math.min(Math.max(current, 0), items.length - 1) : -1)
  }, [items.length])

  const load = useCallback(async (reset: boolean) => {
    const id = ++requestId.current
    if (reset) setLoading(true)
    else setLoadingMore(true)
    setError('')
    try {
      const page = await fetchAssets({
        ...browseQuery({ ...browse, q: debouncedQuery }),
        cursor: reset ? undefined : cursor ?? undefined,
      })
      if (id !== requestId.current) return
      setItems((current) => {
        if (reset) return page.items
        const byId = new Map(current.map((item) => [item.id, item]))
        for (const item of page.items) byId.set(item.id, item)
        return [...byId.values()]
      })
      setTotal(page.total ?? page.items.length)
      setCursor(page.nextCursor)
      setHasMore(page.hasMore)
    } catch (cause) {
      if (id === requestId.current) setError(message(cause))
    } finally {
      if (id === requestId.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [browse, cursor, debouncedQuery])

  const selectAllFiltered = useCallback(async () => {
    try {
      const ids = new Set<string>()
      let cursor: string | null = null
      for (let round = 0; round < 3 && ids.size < 500; round += 1) {
        const page = await fetchAssets({ ...browseQuery({ ...browse, q: debouncedQuery }), limit: 200, cursor: cursor ?? undefined })
        for (const item of page.items) {
          ids.add(item.id)
          if (ids.size >= 500) break
        }
        cursor = page.nextCursor
        if (!cursor || !page.hasMore) break
      }
      setSelection(ids)
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    }
  }, [browse, debouncedQuery, toast])
  const refresh = useCallback(async () => {
    const [next, page] = await Promise.all([
      fetchBootstrap(),
      fetchAssets(browseQuery({ ...browse, q: debouncedQuery })),
    ])
    applyBootstrap(next)
    setItems(page.items)
    setTotal(page.total ?? page.items.length)
    setCursor(page.nextCursor)
    setHasMore(page.hasMore)
  }, [applyBootstrap, browse, debouncedQuery])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: 0 })
    void load(true)
    // The tuple below is the exact filter surface; the browse object also carries view settings that
    // must not refetch the list.

  }, [
    debouncedQuery,
    browse.state,
    browse.sort,
    browse.pageSize,
    browse.style,
    browse.colorMode,
    browse.sizeMin,
    browse.sizeMax,
    browse.from,
    browse.to,
    browse.collections,
    browse.formats,
    browse.tags,
  ])

  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const observer = new ResizeObserver(() => {
      setViewportHeight(element.clientHeight)
      setContentWidth(Math.max(240, element.clientWidth - 24))
    })
    observer.observe(element)
    setViewportHeight(element.clientHeight)
    setContentWidth(Math.max(240, element.clientWidth - 24))
    return () => observer.disconnect()
  }, [loading, browse.view])

  const refreshJobs = useCallback(async () => {
    try {
      setJobs(await fetchJobs())
    } catch {
      // A failed poll leaves the last known list on screen.
    }
  }, [])

  useEffect(() => {
    void refreshJobs()
  }, [refreshJobs])

  const activeJob = jobs.find((job) => job.status === 'queued' || job.status === 'running')
  useEffect(() => {
    if (!activeJob) return
    const timer = window.setInterval(() => { void refreshJobs() }, 2000)
    return () => window.clearInterval(timer)
  }, [activeJob, refreshJobs])


  const { resumeImport, seedLibraries, startImport, startAllImports, openStats, openFailures } = useIconsImports({
    activeImport, setActiveImport, importRun, refresh, toast, applyBootstrap,
    setImportFailures, setFailuresOpen, setSeeding, setImportOpen,
    setStatsCollection, setCollectionStats, setStatsBusy,
  })

  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const next = await fetchBootstrap()
        if (cancelled) return
        applyBootstrap(next)
        if (next.counts.all === 0 && next.collections.length === 0) await seedLibraries()
      } catch (cause) {
        if (!cancelled) setError(message(cause))
      }
    })()
    return () => { cancelled = true }
    // The seed runs once per mount; it is driven through the same resumable import the dialog uses.

  }, [applyBootstrap])

  useEffect(() => {
    void resumeImport()
    // Resume once per mount; the import id guard inside driveImport prevents a second loop.

  }, [])


  useEffect(() => {
    const element = sentinelRef.current
    if (!element || !hasMore || loadingMore || loading) return
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting)) void load(false)
    }, { root: scrollRef.current, rootMargin: '240px' })
    observer.observe(element)
    return () => observer.disconnect()
  }, [hasMore, load, loading, loadingMore])

  const collectionNames = useMemo(
    () => new Map((bootstrap?.collections ?? []).map((collection) => [collection.id, collection.name])),
    [bootstrap],
  )

  /**
   * Every write that moves a facet count re-reads the rail, so "favorited 3" and the grid never disagree
   * until a manual reload. The request is cheap: the same bootstrap the first paint used.
   */
  const refreshCounts = useCallback(async () => {
    try {
      applyBootstrap(await fetchBootstrap())
    } catch {
      // A failed refresh keeps the last known numbers instead of zeroing the rail.
    }
  }, [applyBootstrap])

  /**
   * Copy, download and detail are what "recently used" means. The route existed but no caller used it,
   * so the rail's recent count could never leave zero; recording here also refreshes that count at once.
   */
  const markUsed = useCallback(async (id: string, action: 'copy' | 'download' | 'view') => {
    try {
      await recordUsage(id, action)
      await refreshCounts()
    } catch {
      // A usage counter is advisory: a failed write must not interrupt copying or opening.
    }
  }, [refreshCounts])

  const toggleFavorite = useCallback(async (item: IconAssetSummary) => {
    try {
      await batchAssets(item.favorited ? 'unfavorite' : 'favorite', [item.id])
      const favorited = !item.favorited
      setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, favorited } : entry))
      setDetail((current) => current && current.id === item.id ? { ...current, favorited } : current)
      if (browse.state === 'favorites' && !favorited) {
        setItems((current) => current.filter((entry) => entry.id !== item.id))
        setTotal((current) => Math.max(0, current - 1))
      }
      await refreshCounts()
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    }
  }, [browse.state, refreshCounts, toast])

  const togglePinned = useCallback(async (item: IconAssetSummary) => {
    try {
      await batchAssets(item.pinned ? 'unpin' : 'pin', [item.id])
      const pinned = !item.pinned
      setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, pinned } : entry))
      setDetail((current) => current && current.id === item.id ? { ...current, pinned } : current)
      if (browse.state === 'pinned' && !pinned) {
        setItems((current) => current.filter((entry) => entry.id !== item.id))
        setTotal((current) => Math.max(0, current - 1))
      }
      await refreshCounts()
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    }
  }, [browse.state, refreshCounts, toast])

  const remove = useCallback(async (item: IconAssetSummary) => {
    try {
      if (!(await confirm({ title: t('development.icons.common.delete_title'), description: t('development.icons.common.delete_description'), tone: 'danger' }))) return
      await deleteAsset(item.id)
      setItems((current) => current.filter((entry) => entry.id !== item.id))
      setTotal((current) => Math.max(0, current - 1))
      setSelection((current) => { const next = new Set(current); next.delete(item.id); return next })
      setDetail((current) => current?.id === item.id ? null : current)
      await refreshCounts()
      toast({ title: t('development.icons.common.delete'), tone: 'success' })
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    }
  }, [refreshCounts, toast])

  const toggleSelect = useCallback((id: string, checked: boolean) => {
    setSelection((current) => {
      const next = new Set(current)
      if (checked) next.add(id)
      else next.delete(id)
      return next
    })
  }, [])

  const copyIcon = useCallback(async (item: IconAssetSummary) => {
    try {
      if (item.format === 'svg') {
        const response = await fetch(item.rawUrl)
        if (!response.ok) throw new Error(t('development.icons.grid.error'))
        await copyText(await response.text())
      } else {
        await copyText(item.rawUrl)
      }
      toast({ title: t('development.icons.card.copied'), tone: 'success' })
      void markUsed(item.id, 'copy')
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    }
  }, [markUsed, toast])

  const openDetail = useCallback(async (item: { id: string }) => {
    const sequence = ++detailRequest.current
    detailAbort.current?.abort()
    const controller = new AbortController()
    detailAbort.current = controller
    setDetailBusy(item.id)
    try {
      const full = await fetchAsset(item.id, controller.signal)
      if (sequence !== detailRequest.current) return
      setDetail(full)
      void markUsed(full.id, 'view')
      if (full.format === 'svg') {
        const response = await fetch(full.rawUrl, { signal: controller.signal })
        const svg = response.ok ? await response.text() : ''
        if (sequence !== detailRequest.current) return
        setDetailSource(svg.trim() ? { svg } : null)
      } else {
        setDetailSource(null)
      }
    } catch (cause) {
      if (sequence === detailRequest.current && !controller.signal.aborted) toast({ title: message(cause), tone: 'danger' })
    } finally {
      if (detailAbort.current === controller) detailAbort.current = null
      if (sequence === detailRequest.current) setDetailBusy('')
    }
  }, [markUsed, toast])

  const updateTags = useCallback(async (item: IconAssetDetail, tagIds: string[]) => {
    try {
      await updateAsset(item.id, { tagIds })
      const tags = (bootstrap?.tags ?? []).filter((tag) => tagIds.includes(tag.id)).map((tag) => ({ id: tag.id, name: tag.name, color: tag.color }))
      setDetail((current) => current?.id === item.id ? { ...current, tags } : current)
      setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, tags } : entry))
      await refreshCounts()
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    }
  }, [bootstrap, refreshCounts, toast])


  const optimizeIcon = useCallback(async (item: IconAssetDetail, mode: 'safe' | 'aggressive') => {
    const result = await optimizeAsset(item.id, mode)
    if (result.changed) {
      setDetail((current) => current?.id === item.id ? result.asset : current)
      if (result.asset.format === 'svg') {
        const response = await fetch(result.asset.rawUrl)
        const svg = response.ok ? await response.text() : ''
        setDetailSource((current) => svg.trim() ? { svg } : current)
      }
      await refresh()
    }
    return result
  }, [refresh])
  const saveStyled = useCallback(async (item: IconAssetDetail, svg: string) => {
    const file = new File([svg], `${item.name}-styled.svg`, { type: 'image/svg+xml' })
    await uploadAsset(file, item.collectionId ?? undefined, `${item.name}-styled`)
    await refresh()
  }, [refresh])

  const updateMeta = useCallback(async (item: IconAssetDetail, patch: { license: string; author: string; sourceUrl: string }) => {
    const updated = await updateAsset(item.id, patch)
    setDetail((current) => current?.id === item.id ? { ...current, ...updated } : current)
    setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, license: updated.license, sourceUrl: updated.sourceUrl } : entry))
  }, [])
  const replaceIcon = useCallback(async (item: IconAssetDetail, file: File) => {
    try {
      const result = await replaceAsset(item.id, file)
      setDetail(result.asset)
      if (result.asset.format === 'svg') {
        const response = await fetch(result.asset.rawUrl)
        const svg = response.ok ? await response.text() : ''
        setDetailSource(svg.trim() ? { svg } : null)
      } else {
        setDetailSource(null)
      }
      await refresh()
      toast({ title: t('development.icons.detail.replace_done'), tone: 'success' })
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    }
  }, [refresh, toast])
  const restoreIconRevision = useCallback(async (item: IconAssetDetail, revisionId: string) => {
    try {
      const restored = await restoreRevision(item.id, revisionId)
      setDetail(restored)
      if (restored.format === 'svg') {
        const response = await fetch(restored.rawUrl)
        const svg = response.ok ? await response.text() : ''
        setDetailSource(svg.trim() ? { svg } : null)
      } else {
        setDetailSource(null)
      }
      await refresh()
      toast({ title: t('development.icons.detail.restore_done'), tone: 'success' })
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    }
  }, [refresh, toast])

  const { uploadFiles, startConvert, resumeBrowserJob, batch } = useIconsJobActions({
    browseCollections: browse.collections, refresh, refreshJobs, toast, selection, setSelection, items,
    setUploadOpen, setConvertOpen, setJobs, setConverting, setConvertProgress, browserAbort,
  })

  useEffect(() => {
    if (browserResumeRef.current) return
    browserResumeRef.current = true
    void (async () => {
      try {
        const list = await fetchJobs()
        setJobs(list)
        for (const job of list) {
          if (job.mode === 'browser' && (job.status === 'queued' || job.status === 'running')) void resumeBrowserJob(job)
        }
      } catch {
        // The job strip retries on the next poll; a failed lookup must not block the grid.
      }
    })()
  }, [resumeBrowserJob])

  const showSidebar = breakpoint !== 'mobile'
  const overQuota = Boolean(usage?.overQuota)
  const counts = bootstrap?.counts

  const cols = browse.view !== 'grid'
    ? 1
    : Math.max(2, Math.floor((contentWidth + GAP) / (DENSITY_MIN[browse.density] + GAP)))
  const cardWidth = browse.view === 'grid' ? Math.max(60, (contentWidth - GAP * (cols - 1)) / cols) : contentWidth
  const cardHeight = cardWidth + CARD_CAPTION
  const rowStride = browse.view === 'grid' ? cardHeight + GAP : browse.view === 'list' ? LIST_ROW : TABLE_ROW
  const totalRows = browse.view === 'grid' ? Math.ceil(items.length / cols) : items.length
  const startRow = Math.max(0, Math.floor(scrollTop / rowStride) - 2)
  const endRow = Math.min(totalRows, Math.ceil((scrollTop + viewportHeight) / rowStride) + 2)
  const gridStart = startRow * cols
  const visibleItems = browse.view === 'grid'
    ? items.slice(gridStart, endRow * cols)
    : items.slice(startRow, endRow)
  const padTop = startRow * rowStride
  const tailHeight = Math.max(0, (totalRows - endRow) * rowStride)
  const imageSize = Math.max(24, Math.min(64, Math.round(cardWidth * 0.46)))
  const filtersActive = activeFilterCount(browse) > 0 || Boolean(browse.q)
  const title = browse.collections.length
    ? browse.collections.map((id) => collectionNames.get(id) ?? id).join(', ')
    : browse.tags.length
      ? browse.tags.map((id) => bootstrap?.tags.find((tag) => tag.id === id)?.name ?? id).join(', ')
      : browse.state === 'all'
        ? t('development.icons.sidebar.all')
        : browse.state === 'favorites'
          ? t('development.icons.sidebar.favorites')
          : browse.state === 'pinned'
            ? t('development.icons.sidebar.pinned')
            : browse.state === 'recent'
              ? t('development.icons.sidebar.recent')
              : t('development.icons.sidebar.uncategorized')

  useEffect(() => {
    const handler = (event: KeyboardEvent): void => {
      const target = event.target as HTMLElement | null
      if (target?.tagName === 'INPUT' || target?.tagName === 'TEXTAREA' || target?.tagName === 'SELECT' || target?.isContentEditable) return
      if (event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'Escape') {
        if (helpOpen) { setHelpOpen(false); return }
        if (detail || detailBusy) { closeDetail(); event.preventDefault() }
        return
      }
      if (event.key === '?') { event.preventDefault(); setHelpOpen(true); return }
      if (detail || uploadOpen || settingsOpen || tagOpen || collectionOpen || convertOpen || importOpen || exportOpen || statsOpen || filterOpen || batchDialog || helpOpen) return
      const activeItem = activeIndex >= 0 ? items[activeIndex] : undefined
      const focusAt = (index: number): void => {
        const next = Math.max(0, Math.min(items.length - 1, index))
        setActiveIndex(next)
        const item = items[next]
        if (!item) return
        const row = browse.view === 'grid' ? Math.floor(next / cols) : next
        const element = document.querySelector<HTMLElement>(`[data-icon-card="${item.id}"] button, [data-icon-row="${item.id}"] button`)
        if (element) {
          element.focus({ preventScroll: true })
          element.scrollIntoView({ block: 'nearest' })
        } else if (scrollRef.current) {
          scrollRef.current.scrollTop = Math.max(0, row * rowStride - viewportHeight / 2)
        }
      }
      if (event.key === 'j' || event.key === 'ArrowDown') { event.preventDefault(); focusAt(activeIndex < 0 ? 0 : activeIndex + (browse.view === 'grid' ? cols : 1)); return }
      if (event.key === 'k' || event.key === 'ArrowUp') { event.preventDefault(); focusAt(activeIndex < 0 ? 0 : activeIndex - (browse.view === 'grid' ? cols : 1)); return }
      if (event.key === 'ArrowRight' && browse.view === 'grid') { event.preventDefault(); focusAt(activeIndex < 0 ? 0 : activeIndex + 1); return }
      if (event.key === 'ArrowLeft' && browse.view === 'grid') { event.preventDefault(); focusAt(activeIndex < 0 ? 0 : activeIndex - 1); return }
      if (!activeItem) return
      if (event.key === 'Enter') { event.preventDefault(); void openDetail(activeItem); return }
      if (event.key === ' ') { event.preventDefault(); toggleSelect(activeItem.id, !selection.has(activeItem.id)); return }
      if (event.key.toLowerCase() === 'c') { event.preventDefault(); void copyIcon(activeItem); return }
      if (event.key.toLowerCase() === 'd') { event.preventDefault(); triggerDownload(activeItem.rawUrl, `${activeItem.name}.${activeItem.format}`); void markUsed(activeItem.id, 'download'); return }
      if (event.key.toLowerCase() === 'f') { event.preventDefault(); void toggleFavorite(activeItem); return }
      if (event.key.toLowerCase() === 'p') { event.preventDefault(); void togglePinned(activeItem); return }
      if (event.key === 'Delete' || event.key === 'Backspace') { event.preventDefault(); if (selection.size) void batch('delete'); else void batch('delete', {}, [activeItem.id]) }
    }
    window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [activeIndex, batch, browse.view, closeDetail, collectionOpen, cols, convertOpen, copyIcon, detail, detailBusy, exportOpen, filterOpen, helpOpen, importOpen, items, markUsed, openDetail, rowStride, selection, settingsOpen, statsOpen, tagOpen, toggleFavorite, togglePinned, toggleSelect, uploadOpen, viewportHeight, batchDialog])

  const startMarquee = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0 || event.target !== event.currentTarget || browse.view !== 'grid') return
    const rect = gridRef.current?.getBoundingClientRect()
    if (!rect) return
    const x = event.clientX - rect.left
    const y = event.clientY - rect.top
    marqueeStart.current = { x, y, moved: false }
    setMarquee({ x1: x, y1: y, x2: x, y2: y })
    setMarqueeActive(true)
    event.preventDefault()
  }

  useEffect(() => {
    if (!marqueeActive) return
    let pointer: { clientX: number; clientY: number } | null = null
    const apply = (): void => {
      const start = marqueeStart.current
      const rect = gridRef.current?.getBoundingClientRect()
      if (!start || !rect || !pointer) return
      const x = Math.max(0, Math.min(rect.width, pointer.clientX - rect.left))
      const y = Math.max(0, Math.min(rect.height, pointer.clientY - rect.top))
      if (Math.abs(x - start.x) > 4 || Math.abs(y - start.y) > 4) start.moved = true
      setMarquee({ x1: start.x, y1: start.y, x2: x, y2: y })
      if (!start.moved) return
      const minX = Math.min(start.x, x)
      const maxX = Math.max(start.x, x)
      const minY = Math.min(start.y, y)
      const maxY = Math.max(start.y, y)
      const firstRow = Math.max(0, Math.floor(minY / rowStride))
      const lastRow = Math.min(totalRows - 1, Math.floor(maxY / rowStride))
      const next = new Set<string>()
      for (let row = firstRow; row <= lastRow; row += 1) {
        const top = row * rowStride
        if (top + cardHeight < minY || top > maxY) continue
        for (let col = 0; col < cols; col += 1) {
          const left = col * (cardWidth + GAP)
          if (left + cardWidth < minX || left > maxX) continue
          const item = items[row * cols + col]
          if (item) next.add(item.id)
        }
      }
      setSelection(next)
    }
    const onMove = (event: PointerEvent): void => {
      pointer = { clientX: event.clientX, clientY: event.clientY }
      apply()
    }
    const scroller = scrollRef.current
    let frame = 0
    const tick = (): void => {
      if (scroller && pointer && marqueeStart.current) {
        const bounds = scroller.getBoundingClientRect()
        const margin = 36
        let delta = 0
        if (pointer.clientY < bounds.top + margin) delta = -Math.min(20, Math.max(4, Math.ceil((bounds.top + margin - pointer.clientY) / 3)))
        else if (pointer.clientY > bounds.bottom - margin) delta = Math.min(20, Math.max(4, Math.ceil((pointer.clientY - (bounds.bottom - margin)) / 3)))
        if (delta) {
          scroller.scrollTop += delta
          apply()
        }
      }
      frame = window.requestAnimationFrame(tick)
    }
    const onUp = (): void => {
      if (!marqueeStart.current?.moved) setSelection(new Set())
      marqueeStart.current = null
      setMarquee(null)
      setMarqueeActive(false)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    frame = window.requestAnimationFrame(tick)
    return () => {
      window.cancelAnimationFrame(frame)
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
  }, [cardHeight, cardWidth, cols, items, marqueeActive, rowStride, totalRows])

  if (!bootstrap && loading) return <LoadingBlock label={t('development.icons.grid.loading')} />

  const sidebar = bootstrap && (
    <Sidebar
      bootstrap={bootstrap}
      state={browse}
      onChange={setBrowse}
      onManageCollections={() => { setCollectionCreating(false); setCollectionOpen(true) }}
      onNewCollection={() => { setCollectionCreating(true); setCollectionOpen(true) }}
      onManageTags={() => setTagOpen(true)}
      onStats={(collection) => void openStats(collection)}
    />
  )

  return (
    <div data-testid="icons-app-root" className="flex h-full min-h-0 w-full overflow-hidden bg-[var(--bg-base)]">
      {showSidebar && sidebar}

      <div className="flex min-w-0 flex-1 flex-col overflow-hidden">
        <Toolbar
          bootstrap={bootstrap}
          state={browse}
          total={total}
          pageCount={items.length}
          loading={loading}
          converting={converting}
          overQuota={overQuota}
          selectionCount={selection.size}
          onChange={setBrowse}
          onOpenFilters={() => setFilterOpen(true)}
          onOpenSidebar={() => setSidebarOpen(true)}
          canOpenSidebar={!showSidebar}
          onUpload={() => setUploadOpen(true)}
          onImport={() => setImportOpen(true)}
          onExport={() => setExportOpen(true)}
          onConvert={() => setConvertOpen(true)}
          onSettings={() => setSettingsOpen(true)}
          onRefresh={() => void refresh()}
          onClearSelection={() => setSelection(new Set())}
          onSelectAllFiltered={() => void selectAllFiltered()}
          onSelectAll={() => setSelection(new Set(items.map((entry) => entry.id)))}
          onInvertSelection={() => setSelection((current) => new Set(items.filter((entry) => !current.has(entry.id)).map((entry) => entry.id)))}
          onBatchDelete={() => void batch('delete')}
          onBatchFavorite={() => void batch('favorite')}
          onBatchPin={() => void batch('pin')}
          onBatchMove={() => setBatchDialog('move')}
          onBatchTag={() => setBatchDialog('tag')}
          onBatchMeta={() => setBatchDialog('meta')}
          onBatchOptimize={() => void batch('optimize')}
          onBatchTransform={() => setBatchDialog('transform')}
          onStats={() => setStatsOpen(true)}
          onTrash={() => setTrashOpen(true)}
          onHelp={() => setHelpOpen(true)}
        />

        {overQuota && usage && (
          <div data-testid="icons-over-quota" className="flex flex-wrap items-center gap-2 bg-[var(--danger-soft)] px-4 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
            <AlertCircle size={14} />
            <span>{t('development.icons.quota.over')} {formatBytes(usage.usedBytes)} / {formatBytes(usage.quotaBytes)}</span>
            <Button size="sm" variant="ghost" onClick={() => setSettingsOpen(true)}>{t('development.icons.settings.title')}</Button>
          </div>
        )}

        {seeding && (
          <div data-testid="icons-seeding" role="status" aria-live="polite" className="flex flex-wrap items-center gap-2 bg-[var(--accent-soft)] px-4 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            <Loader2 size={14} className="animate-spin motion-reduce:animate-none" />
            <span>{t('development.icons.seed.running')}</span>
            <span className="tabular-nums text-[var(--text-tertiary)]">{t('development.icons.seed.count')} {counts?.all ?? 0}</span>
          </div>
        )}

        {converting && (
          <div data-testid="icons-converting" role="status" aria-live="polite" className="flex items-center gap-2 bg-[var(--accent-soft)] px-4 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            <Loader2 size={14} className="animate-spin motion-reduce:animate-none" />
            <span>{t('development.icons.convert.browser')} {convertProgress}</span>
          </div>
        )}

        {activeImport && (activeImport.status === 'running' || activeImport.status === 'failed' || activeImport.failedItems > 0) && (
          <div data-testid="icons-import-banner" className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-raised)] px-4 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {activeImport.status === 'running' ? <Loader2 size={14} className="animate-spin motion-reduce:animate-none" /> : <AlertCircle size={14} className="text-[var(--warning)]" />}
            <span className="font-medium text-[var(--text-primary)]">{activeImport.prefix}</span>
            <span className="tabular-nums">{activeImport.processedItems} / {activeImport.totalItems}</span>
            <div
              role="progressbar"
              aria-label={t('development.icons.import.title')}
              aria-valuemin={0}
              aria-valuemax={activeImport.totalItems}
              aria-valuenow={activeImport.processedItems}
              aria-valuetext={`${activeImport.processedItems} / ${activeImport.totalItems}`}
              className="h-1.5 w-32 overflow-hidden rounded-full bg-[var(--bg-hover)]"
            >
              <div className="h-full rounded-full bg-[var(--accent)]" style={{ width: `${activeImport.totalItems ? Math.round((activeImport.processedItems / activeImport.totalItems) * 100) : 0}%` }} />
            </div>
            {activeImport.failedItems > 0 && (
              <Button size="sm" variant="ghost" onClick={() => void openFailures()}>{t('development.icons.import.failures')} {activeImport.failedItems}</Button>
            )}
            {activeImport.status !== 'running' && (activeImport.status === 'failed' || activeImport.failedItems > 0) && (
              <Button size="sm" variant="secondary" onClick={() => void startImport(activeImport.prefix, 'missing')}>
                <RotateCcw size={13} />{t('development.icons.import.retry')}
              </Button>
            )}
            {activeImport.status === 'running' && (
              <Button size="sm" variant="ghost" onClick={() => void cancelBulkImport(activeImport.id).then(() => setActiveImport(null))}>{t('development.icons.common.cancel')}</Button>
            )}
            {activeImport.status !== 'running' && (
              <button type="button" aria-label={t('development.icons.import.dismiss')} title={t('development.icons.import.dismiss')} onClick={() => setActiveImport(null)} className="ml-auto rounded p-0.5 text-[var(--text-tertiary)] hover:bg-[var(--bg-hover)]"><X size={13} /></button>
            )}
          </div>
        )}

        <div className="flex items-center gap-2 border-b border-[var(--border-subtle)] px-4 py-1 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
          <span className="truncate font-medium text-[var(--text-secondary)]">{title}</span>
          <span className="tabular-nums">{total.toLocaleString()}</span>
          {filtersActive && <span className="rounded-[var(--r-full)] bg-[var(--accent-soft)] px-1.5 text-[length:var(--text-10)] text-[var(--accent)]">{t('development.icons.filter.active')}</span>}
          {detailBusy && <Loader2 size={12} className="ml-auto animate-spin motion-reduce:animate-none" />}
        </div>

        {error && (
          <div role="alert" className="flex items-center gap-2 bg-[var(--danger-soft)] px-4 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
            <AlertCircle size={14} />
            <span className="min-w-0 flex-1 truncate">{error}</span>
            <Button size="sm" variant="ghost" onClick={() => void load(true)}>{t('development.icons.grid.retry')}</Button>
          </div>
        )}

        <div
          ref={scrollRef}
          onScroll={(event) => {
            scrollTopRef.current = event.currentTarget.scrollTop
            if (scrollFrame.current) return
            scrollFrame.current = window.requestAnimationFrame(() => {
              scrollFrame.current = 0
              setScrollTop(scrollTopRef.current)
            })
          }}
          className="min-h-0 flex-1 overflow-auto p-3"
          aria-busy={loading || loadingMore}
        >
          {loading ? (
            <GridSkeleton view={browse.view} cols={cols} cardHeight={cardHeight} />
          ) : items.length === 0 ? (
            <Empty
              art="notes"
              title={seeding ? t('development.icons.grid.empty.seed_title') : filtersActive ? t('development.icons.grid.empty.matches_title') : t('development.icons.grid.empty.title')}
              description={seeding ? t('development.icons.grid.empty.seed_description') : filtersActive ? t('development.icons.grid.empty.matches_description') : t('development.icons.grid.empty.description')}
              action={(
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {filtersActive && <Button size="sm" onClick={() => setBrowse(clearFilters({ ...browse, q: '' }))}>{t('development.icons.filter.clear')}</Button>}
                  {!filtersActive && <Button size="sm" onClick={() => void seedLibraries()}><Images size={14} />{t('development.icons.grid.empty.builtin')}</Button>}
                  {!filtersActive && <Button size="sm" variant="secondary" onClick={() => setImportOpen(true)}><Download size={14} />{t('development.icons.grid.empty.iconify')}</Button>}
                  {!filtersActive && <Button size="sm" variant="secondary" disabled={overQuota} onClick={() => setUploadOpen(true)}><Upload size={14} />{t('development.icons.toolbar.upload')}</Button>}
                </div>
              )}
            />
          ) : browse.view === 'grid' ? (
            <div
              ref={gridRef}
              className="relative select-none"
              style={{ height: totalRows * rowStride }}
              onPointerDown={startMarquee}
            >
              <div
                className="pointer-events-none absolute inset-x-0 top-0 grid will-change-transform"
                style={{ transform: `translateY(${padTop}px)`, gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, gap: GAP }}
              >
                {visibleItems.map((item) => (
                  <div key={item.id} className="pointer-events-auto">
                    <IconCard
                      item={item}
                      height={cardHeight}
                      imageSize={imageSize}
                      selected={selection.has(item.id)}
                      onOpen={openDetail}
                      onFavorite={toggleFavorite}
                      onPin={togglePinned}
                      onCopy={copyIcon}
                      onDownload={(entry) => void markUsed(entry.id, 'download')}
                      onSelect={toggleSelect}
                    />
                  </div>
                ))}
              </div>
              {marquee && (
                <div
                  className="pointer-events-none absolute rounded-[var(--r-sm)] border border-[var(--accent)] bg-[var(--accent-soft)] opacity-60"
                  style={{
                    left: Math.min(marquee.x1, marquee.x2),
                    top: Math.min(marquee.y1, marquee.y2),
                    width: Math.abs(marquee.x2 - marquee.x1),
                    height: Math.abs(marquee.y2 - marquee.y1),
                  }}
                />
              )}
            </div>
          ) : browse.view === 'list' ? (
            <div className="relative" style={{ height: items.length * LIST_ROW }}>
              <div className="absolute inset-x-0 top-0 flex flex-col gap-1 will-change-transform" style={{ transform: `translateY(${padTop}px)` }}>
                {visibleItems.map((item) => (
                  <IconRow
                    key={item.id}
                    item={item}
                    selected={selection.has(item.id)}
                    collectionName={item.collectionId ? collectionNames.get(item.collectionId) ?? '' : ''}
                    onOpen={openDetail}
                    onFavorite={toggleFavorite}
                    onPin={togglePinned}
                    onCopy={copyIcon}
                    onDownload={(entry) => void markUsed(entry.id, 'download')}
                    onSelect={toggleSelect}
                  />
                ))}
              </div>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[720px] table-fixed border-collapse text-[length:var(--text-12)]">
                <thead className="sticky top-0 z-10 bg-[var(--bg-surface)] text-[length:var(--text-10)] uppercase tracking-wide text-[var(--text-tertiary)]">
                  <tr className="border-b border-[var(--border-subtle)]">
                    <th className="w-8 px-2 py-2" aria-label={t('development.icons.table.select')} />
                    <th className="w-10 px-1 py-2" aria-label={t('development.icons.table.icon')} />
                    <th className="px-2 py-2 text-left font-medium">{t('development.icons.table.name')}</th>
                    <th className="w-36 px-2 py-2 text-left font-medium">{t('development.icons.table.collection')}</th>
                    <th className="w-16 px-2 py-2 text-left font-medium">{t('development.icons.table.format')}</th>
                    <th className="w-20 px-2 py-2 text-left font-medium">{t('development.icons.table.size')}</th>
                    <th className="w-48 px-2 py-2 text-left font-medium">{t('development.icons.table.tags')}</th>
                    <th className="w-16 px-2 py-2 text-left font-medium">{t('development.icons.table.status')}</th>
                    <th className="w-24 px-2 py-2 text-right font-medium">{t('development.icons.table.actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  <tr aria-hidden="true" style={{ height: padTop }}><td colSpan={9} /></tr>
                  {visibleItems.map((item) => (
                    <IconTableRow
                      key={item.id}
                      item={item}
                      selected={selection.has(item.id)}
                      collectionName={item.collectionId ? collectionNames.get(item.collectionId) ?? '' : ''}
                      onOpen={openDetail}
                      onFavorite={toggleFavorite}
                      onPin={togglePinned}
                      onCopy={copyIcon}
                      onDownload={(entry) => void markUsed(entry.id, 'download')}
                      onSelect={toggleSelect}
                    />
                  ))}
                  <tr aria-hidden="true" style={{ height: tailHeight }}><td colSpan={9} /></tr>
                </tbody>
              </table>
            </div>
          )}
          <div ref={sentinelRef} className="h-px w-full" aria-hidden="true" />
          {hasMore && (
            <div className="flex items-center justify-center gap-2 py-3 text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              <span>{t('development.icons.grid.loaded')} {items.length} / {total}</span>
              <Button size="sm" variant="secondary" disabled={loadingMore} onClick={() => void load(false)}>
                {loadingMore ? <Loader2 size={13} className="animate-spin motion-reduce:animate-none" /> : null}
                {t('development.icons.grid.load_more')}
              </Button>
            </div>
          )}
        </div>
      </div>

      {bootstrap && (
        <Drawer open={!showSidebar && sidebarOpen} onClose={() => setSidebarOpen(false)} side="left" width={288} title={t('development.icons.sidebar.title')}>
          <Sidebar
            bootstrap={bootstrap}
            state={browse}
            onChange={setBrowse}
            onManageCollections={() => { setCollectionCreating(false); setCollectionOpen(true) }}
            onNewCollection={() => { setCollectionCreating(true); setCollectionOpen(true) }}
            onManageTags={() => setTagOpen(true)}
            onStats={(collection) => void openStats(collection)}
            embedded
          />
        </Drawer>
      )}

      <FilterPanel open={filterOpen} onClose={() => setFilterOpen(false)} bootstrap={bootstrap ?? EMPTY_BOOTSTRAP} state={browse} onChange={setBrowse} />

      <DetailDrawer
        detail={detail}
        source={detailSource}
        collections={bootstrap?.collections ?? []}
        tags={bootstrap?.tags ?? []}
        onClose={closeDetail}
        onFavorite={(entry) => void toggleFavorite(entry)}
        onPin={(entry) => void togglePinned(entry)}
        onDelete={(entry) => void remove(entry)}
        onTags={updateTags}
        onOptimize={optimizeIcon}
        onSaveStyled={saveStyled}
        onMeta={updateMeta}
        onReplace={replaceIcon}
        onRestoreRevision={restoreIconRevision}
        notify={toast}
      />

      <UploadDialog open={uploadOpen} onClose={() => setUploadOpen(false)} onFiles={(files, collectionId, onProgress, optimize) => uploadFiles(files, collectionId, onProgress, optimize)} collections={bootstrap?.collections ?? []} collectionId={browse.collections[0] ?? ''} onCollection={(id) => setBrowse({ ...browse, collections: id ? [id] : [] })} onUrl={async (url, collectionId, optimize) => {
        try {
          const result = await importIconFromUrl(url, collectionId, optimize)
          await refresh()
          setUploadOpen(false)
          toast({ title: t(result.deduped ? 'development.icons.upload.deduped' : 'development.icons.upload.url_done'), tone: result.deduped ? 'default' : 'success' })
        } catch (cause) {
          toast({ title: message(cause), tone: 'danger' })
          throw cause
        }
      }} />
      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        settings={settings}
        limits={limits}
        usage={usage}
        isOwner={Boolean(bootstrap?.isOwner)}
        onSaved={(next) => { setSettings(next); setSettingsOpen(false); void refresh() }}
        onLimitsSaved={(next) => { setLimits(next); void refresh() }}
      />
      <CollectionManager open={collectionOpen} startCreating={collectionCreating} onClose={() => setCollectionOpen(false)} collections={bootstrap?.collections ?? []} onChanged={refresh} notify={toast} />
      <TagManager open={tagOpen} onClose={() => setTagOpen(false)} tags={bootstrap?.tags ?? []} onChanged={refresh} notify={toast} />
      <ConvertDialog open={convertOpen} onClose={() => setConvertOpen(false)} onStart={startConvert} />
      <IconImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        bootstrap={bootstrap}
        onStart={(prefix) => void startImport(prefix, 'full')}
        onStartAll={() => void startAllImports()}
        onPicked={() => void refresh()}
      />
      <CollectionStatsDialog
        collection={statsCollection}
        stats={collectionStats}
        busy={statsBusy}
        onClose={() => setStatsCollection(null)}
        onFull={() => { if (statsCollection) void startImport(statsCollection.slug, 'full') }}
        onMissing={() => { if (statsCollection) void startImport(statsCollection.slug, 'missing') }}
        onShare={() => { if (statsCollection) { setShareCollection(statsCollection); setStatsCollection(null) } }}
      />
      <IconShareDialog collection={shareCollection} onClose={() => setShareCollection(null)} />
      <FailuresDialog open={failuresOpen} onClose={() => setFailuresOpen(false)} failures={importFailures} />
      <StatsDialog open={statsOpen} onClose={() => setStatsOpen(false)} onOpenAsset={(id) => { setStatsOpen(false); void openDetail({ id }) }} />
      <IconTrashDialog open={trashOpen} onClose={() => setTrashOpen(false)} onChanged={() => void refresh()} />
      <BatchMoveDialog open={batchDialog === 'move'} collections={bootstrap?.collections ?? []} busy={false} error="" onClose={() => setBatchDialog(null)} onSubmit={(collectionId) => { setBatchDialog(null); void batch('move', { collectionId }) }} />
      <BatchTagDialog open={batchDialog === 'tag'} tags={bootstrap?.tags ?? []} busy={false} error="" onClose={() => setBatchDialog(null)} onSubmit={(tagIds) => { setBatchDialog(null); void batch('tag', { tagIds }) }} />
      <BatchStyleDialog open={batchDialog === 'transform'} busy={false} error="" onClose={() => setBatchDialog(null)} onSubmit={(options) => { setBatchDialog(null); void batch('transform', options) }} />
      <BatchMetaDialog open={batchDialog === 'meta'} busy={false} error="" onClose={() => setBatchDialog(null)} onSubmit={(options) => { setBatchDialog(null); void batch('meta', options) }} />
      <IconExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        onDone={async (exported) => { setExportOpen(false); toast({ title: t('development.icons.export.done'), tone: 'success' }); triggerDownload(exported.downloadUrl) }}
        assetIds={selection.size ? [...selection] : items.slice(0, 20).map((item) => item.id)}
        usingSelection={selection.size > 0}
      />
      <Modal open={helpOpen} onClose={() => setHelpOpen(false)} title={t('development.icons.shortcut.title')} width={460}>
        <div className="space-y-2 text-[length:var(--text-12)] text-[var(--text-secondary)]">
          {[
            ['/', 'development.icons.shortcut.search'],
            ['J / K · ↑ / ↓', 'development.icons.shortcut.move'],
            ['Enter', 'development.icons.shortcut.open'],
            ['Space', 'development.icons.shortcut.select'],
            ['C', 'development.icons.shortcut.copy'],
            ['D', 'development.icons.shortcut.download'],
            ['F', 'development.icons.shortcut.favorite'],
            ['P', 'development.icons.shortcut.pin'],
            ['Delete', 'development.icons.shortcut.delete'],
            ['Esc', 'development.icons.shortcut.close'],
          ].map(([keys, label]) => (
            <div key={keys} className="flex items-center justify-between gap-3">
              <span>{t(label as never)}</span>
              <kbd className="rounded-[var(--r-sm)] border border-[var(--border-subtle)] bg-[var(--bg-sunken)] px-1.5 py-0.5 font-mono text-[length:var(--text-11)] text-[var(--text-primary)]">{keys}</kbd>
            </div>
          ))}
        </div>
      </Modal>
      <JobStrip jobs={jobs} onCancel={async (id) => { browserAbort.current?.abort(); await cancelJob(id); await refreshJobs() }} onRetry={async (id) => {
        try {
          const job = jobs.find((entry) => entry.id === id)
          await retryJob(id)
          await refreshJobs()
          if (job?.mode === 'browser') void resumeBrowserJob({ ...job, status: 'queued' })
        } catch (cause) {
          toast({ title: message(cause), tone: 'danger' })
        }
      }} />
    </div>
  )
}
