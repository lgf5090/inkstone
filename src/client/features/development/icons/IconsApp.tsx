import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertCircle, Download, Images, Loader2, RotateCcw, Upload, X } from 'lucide-react'
import type { IconAssetDetail, IconAssetSummary, IconBootstrap, IconCollection, IconCollectionStats, IconImport, IconImportItem, IconJob, IconLimits, IconSettings, IconUsageSummary } from '@shared/development/icons/types'
import { ICON_PNG_PRESETS } from '@shared/development/icons/limits'
import { ICON_BUILTIN_LIBRARIES } from '@shared/development/icons/builtins'
import { t } from '../../../lib/i18n'
import { useBreakpoint, useDebounced } from '../../../lib/hooks'
import { copyText } from '../../../lib/clipboard'
import { Button } from '../../../components/primitives'
import { Drawer, confirm } from '../../../components/overlay'
import { Empty, LoadingBlock } from '../../../components/feedback'
import { useUi } from '../../../store/ui'
import { batchAssets, cancelJob, createJob, deleteAsset, cancelBulkImport, fetchAsset, fetchAssets, fetchBootstrap, fetchCollectionStats, fetchImportFailures, fetchImports, fetchJobs, finishJob, recordUsage, retryJob, startBulkImport, stepBulkImport, updateAsset, uploadAsset } from './api'
import { runBrowserConversion } from './lib/convert'
import { activeFilterCount, browseQuery, clearFilters, readBrowseState, writeBrowseState, type BrowseState } from './lib/browse'
import { Sidebar } from './components/Sidebar'
import { Toolbar } from './components/Toolbar'
import { FilterPanel } from './components/FilterPanel'
import { DetailDrawer } from './components/DetailDrawer'
import { IconCard, IconRow, IconTableRow } from './components/IconCard'
import { CollectionManager, IconImportDialog, JobStrip, SettingsDialog, TagManager, UploadDialog } from './icons-app-collections'
import { CollectionStatsDialog, ConvertDialog, FailuresDialog, IconExportDialog } from './icons-app-dialogs'
import { CARD_CAPTION, DENSITY_MIN, EMPTY_BOOTSTRAP, GAP, GridSkeleton, LIST_ROW, TABLE_ROW, formatBytes, message } from './icons-app-support'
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
  const [detailSource, setDetailSource] = useState<{ body: string; viewBox: string } | null>(null)
  const [detailBusy, setDetailBusy] = useState('')
  const [selection, setSelection] = useState<Set<string>>(new Set())
  const [uploadOpen, setUploadOpen] = useState(false)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [tagOpen, setTagOpen] = useState(false)
  const [collectionOpen, setCollectionOpen] = useState(false)
  const [convertOpen, setConvertOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [activeImport, setActiveImport] = useState<IconImport | null>(null)
  const [importFailures, setImportFailures] = useState<IconImportItem[]>([])
  const [failuresOpen, setFailuresOpen] = useState(false)
  const [statsCollection, setStatsCollection] = useState<IconCollection | null>(null)
  const [collectionStats, setCollectionStats] = useState<IconCollectionStats | null>(null)
  const [statsBusy, setStatsBusy] = useState(false)
  const importRun = useRef<string | null>(null)
  const [exportOpen, setExportOpen] = useState(false)
  const [filterOpen, setFilterOpen] = useState(false)
  const [sidebarOpen, setSidebarOpen] = useState(false)
  const requestId = useRef(0)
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
  const applyBootstrap = useCallback((next: IconBootstrap) => {
    setBootstrap(next)
    setSettings(next.settings)
    setLimits(next.limits)
    setUsage(next.usage)
  }, [])

  useEffect(() => {
    writeBrowseState(browse)
  }, [browse])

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

  const driveImport = useCallback(async (job: IconImport) => {
    if (importRun.current === job.id) return
    importRun.current = job.id
    setActiveImport(job)
    try {
      let current = job
      while (current.status === 'running') {
        const result = await stepBulkImport(current.id)
        current = result.import
        setActiveImport(current)
        setImportFailures(result.failures)
        if (current.status !== 'running') break
      }
      await refresh()
      toast({
        title: current.failedItems
          ? `${t('development.icons.import.finished')} ${current.processedItems - current.failedItems} / ${current.totalItems}`
          : t('development.icons.import.finished'),
        tone: current.failedItems ? 'warning' : 'success',
      })
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    } finally {
      importRun.current = null
    }
  }, [refresh, toast])

  const resumeImport = useCallback(async () => {
    try {
      const rows = await fetchImports()
      // Several collections can be queued at once during a first-run seed; each is resumed in turn so a
      // closed tab never leaves a collection half-imported without anyone noticing.
      let resumed = false
      for (const row of rows.filter((entry) => entry.status === 'running' && entry.kind === 'iconify')) {
        resumed = true
        await driveImport(row)
      }
      // A failed import from an earlier visit must not be invisible just because nobody is driving it:
      // the banner carries the failure count and the Retry entry that runs the fill-missing pass.
      const failed = rows.find((entry) => entry.status === 'failed' && entry.kind === 'iconify')
      if (!resumed && failed) setActiveImport(failed)
    } catch {
      // A failed look-up leaves the page usable; the banner appears on the next visit.
    }
  }, [driveImport])

  /**
   * The first-run seed, driven from the browser through the resumable bulk import.
   *
   * It used to run in `waitUntil` with a per-icon importer capped at 140 icons; the platform killed it
   * partway and the remaining rows were treated as complete, which is how a library ended up with 85
   * icons forever. Now every seed is a small import job with a cursor: it is announced in the banner,
   * it survives a reload, and the collection's own numbers always match D1.
   */
  const seedLibraries = useCallback(async () => {
    setSeeding(true)
    try {
      for (const library of ICON_BUILTIN_LIBRARIES) {
        const current = await fetchBootstrap()
        applyBootstrap(current)
        const existing = current.collections.find((collection) => collection.slug === library.prefix)?.count ?? 0
        if (existing >= library.seedLimit) continue
        const job = await startBulkImport(library.prefix, 'seed')
        if (job.status === 'running') await driveImport(job)
      }
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    } finally {
      setSeeding(false)
      await refresh()
    }
  }, [applyBootstrap, driveImport, refresh, toast])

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

  const startImport = useCallback(async (prefix: string, mode: 'full' | 'missing') => {
    try {
      const job = await startBulkImport(prefix, mode)
      setImportOpen(false)
      setStatsCollection(null)
      await driveImport(job)
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    }
  }, [driveImport, toast])

  const startAllImports = useCallback(async () => {
    setImportOpen(false)
    for (const library of ICON_BUILTIN_LIBRARIES) {
      try {
        const job = await startBulkImport(library.prefix, 'full')
        await driveImport(job)
      } catch (cause) {
        toast({ title: `${library.name}: ${message(cause)}`, tone: 'danger' })
      }
    }
  }, [driveImport, toast])

  const openStats = useCallback(async (collection: IconCollection) => {
    setStatsCollection(collection)
    setCollectionStats(null)
    setStatsBusy(true)
    try {
      setCollectionStats(await fetchCollectionStats(collection.id))
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    } finally {
      setStatsBusy(false)
    }
  }, [toast])

  const openFailures = useCallback(async () => {
    if (!activeImport) return
    try {
      setImportFailures(await fetchImportFailures(activeImport.id))
      setFailuresOpen(true)
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    }
  }, [activeImport, toast])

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
    await batchAssets(item.favorited ? 'unfavorite' : 'favorite', [item.id])
    const favorited = !item.favorited
    setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, favorited } : entry))
    setDetail((current) => current && current.id === item.id ? { ...current, favorited } : current)
    if (browse.state === 'favorites' && !favorited) {
      setItems((current) => current.filter((entry) => entry.id !== item.id))
      setTotal((current) => Math.max(0, current - 1))
    }
    await refreshCounts()
  }, [browse.state, refreshCounts])

  const togglePinned = useCallback(async (item: IconAssetSummary) => {
    await batchAssets(item.pinned ? 'unpin' : 'pin', [item.id])
    const pinned = !item.pinned
    setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, pinned } : entry))
    setDetail((current) => current && current.id === item.id ? { ...current, pinned } : current)
    if (browse.state === 'pinned' && !pinned) {
      setItems((current) => current.filter((entry) => entry.id !== item.id))
      setTotal((current) => Math.max(0, current - 1))
    }
    await refreshCounts()
  }, [browse.state, refreshCounts])

  const remove = useCallback(async (item: IconAssetSummary) => {
    if (!(await confirm({ title: t('development.icons.common.delete_title'), description: t('development.icons.common.delete_description'), tone: 'danger' }))) return
    await deleteAsset(item.id)
    setItems((current) => current.filter((entry) => entry.id !== item.id))
    setTotal((current) => Math.max(0, current - 1))
    setSelection((current) => { const next = new Set(current); next.delete(item.id); return next })
    setDetail((current) => current?.id === item.id ? null : current)
    await refreshCounts()
    toast({ title: t('development.icons.common.delete'), tone: 'success' })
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

  const openDetail = useCallback(async (item: IconAssetSummary) => {
    setDetailBusy(item.id)
    try {
      const full = await fetchAsset(item.id)
      setDetail(full)
      void markUsed(full.id, 'view')
      if (full.format === 'svg') {
        const response = await fetch(full.rawUrl)
        const body = response.ok ? await response.text() : ''
        const viewBox = /viewBox\s*=\s*["']([^"']+)["']/i.exec(body)?.[1] ?? full.viewBox ?? '0 0 24 24'
        const inner = body.replace(/^[\s\S]*?<svg\b[^>]*>/i, '').replace(/<\/svg>[\s\S]*$/i, '').trim()
        setDetailSource(inner ? { body: inner, viewBox } : null)
      } else {
        setDetailSource(null)
      }
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    } finally {
      setDetailBusy('')
    }
  }, [markUsed, toast])

  const updateTags = useCallback(async (item: IconAssetDetail, tagIds: string[]) => {
    await updateAsset(item.id, { tagIds })
    const tags = (bootstrap?.tags ?? []).filter((tag) => tagIds.includes(tag.id)).map((tag) => ({ id: tag.id, name: tag.name, color: tag.color }))
    setDetail((current) => current?.id === item.id ? { ...current, tags } : current)
    setItems((current) => current.map((entry) => entry.id === item.id ? { ...entry, tags } : entry))
    await refreshCounts()
  }, [bootstrap, refreshCounts])

  const uploadFiles = useCallback(async (files: FileList | File[]) => {
    const list = Array.from(files)
    let done = 0
    let failed = 0
    for (const file of list) {
      try {
        const result = await uploadAsset(file, browse.collections[0])
        done += 1
        if (result.deduped) toast({ title: t('development.icons.upload.deduped'), tone: 'default' })
      } catch (cause) {
        failed += 1
        toast({ title: `${file.name}: ${message(cause)}`, tone: 'danger' })
      }
    }
    setUploadOpen(false)
    await refresh()
    toast({ title: failed ? `${done} / ${list.length}` : t('development.icons.upload.complete'), tone: failed ? 'warning' : 'success' })
  }, [browse.collections, refresh, toast])

  const startConvert = useCallback(async (kind: 'png' | 'ico' | 'sprite_svg' | 'sprite_png', sizes: number[], padding = 2, scales: number[] = [1], scss = false) => {
    const ids = [...(selection.size ? selection : new Set(items.slice(0, 20).map((item) => item.id)))]
    if (!ids.length) return
    const options = kind === 'png'
      ? { kind, sizes: sizes.filter((size) => ICON_PNG_PRESETS.includes(size as never)) }
      : kind === 'ico'
        ? { kind, sizes }
        : kind === 'sprite_svg'
          ? { kind, padding }
          : { kind, padding, scales, scss }
    const job = await createJob(ids, options)
    setConvertOpen(false)
    setJobs((current) => [job, ...current])
    toast({ title: t('development.icons.job.queued'), tone: 'default' })
    if (job.mode === 'browser') {
      setConverting(true)
      setConvertProgress(`0/${ids.length}`)
      const controller = new AbortController()
      browserAbort.current = controller
      try {
        const chosen = items.filter((item) => ids.includes(item.id))
        await runBrowserConversion(job, chosen, (progress) => setConvertProgress(`${progress.done}/${progress.total}`), controller.signal)
        if (!controller.signal.aborted) await finishJob(job.id)
        toast({ title: t('development.icons.job.done'), tone: 'success' })
      } catch (cause) {
        if (controller.signal.aborted) toast({ title: t('development.icons.job.canceled'), tone: 'default' })
        else toast({ title: message(cause), tone: 'danger' })
      } finally {
        browserAbort.current = null
        setConverting(false)
        setConvertProgress('')
        await refreshJobs()
        await refresh()
      }
    }
  }, [items, refresh, refreshJobs, selection, toast])

  const batch = useCallback(async (action: 'delete' | 'favorite' | 'pin') => {
    const ids = [...selection]
    if (!ids.length) return
    if (action === 'delete' && !(await confirm({ title: t('development.icons.common.delete_title'), description: t('development.icons.common.delete_description'), tone: 'danger' }))) return
    await batchAssets(action, ids)
    setSelection(new Set())
    await refresh()
    toast({ title: t('development.icons.toolbar.batch_done'), tone: 'success' })
  }, [refresh, selection, toast])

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
    const onMove = (event: PointerEvent): void => {
      const start = marqueeStart.current
      const rect = gridRef.current?.getBoundingClientRect()
      if (!start || !rect) return
      const x = Math.max(0, Math.min(rect.width, event.clientX - rect.left))
      const y = Math.max(0, Math.min(rect.height, event.clientY - rect.top))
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
    const onUp = (): void => {
      if (!marqueeStart.current?.moved) setSelection(new Set())
      marqueeStart.current = null
      setMarquee(null)
      setMarqueeActive(false)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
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
      onManageCollections={() => setCollectionOpen(true)}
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
          loading={loading}
          converting={converting}
          overQuota={overQuota}
          selectionCount={selection.size}
          onChange={setBrowse}
          onOpenFilters={() => setFilterOpen(true)}
          onOpenSidebar={() => setSidebarOpen(true)}
          onUpload={() => setUploadOpen(true)}
          onImport={() => setImportOpen(true)}
          onExport={() => setExportOpen(true)}
          onConvert={() => setConvertOpen(true)}
          onSettings={() => setSettingsOpen(true)}
          onRefresh={() => void refresh()}
          onClearSelection={() => setSelection(new Set())}
          onBatchDelete={() => void batch('delete')}
          onBatchFavorite={() => void batch('favorite')}
          onBatchPin={() => void batch('pin')}
        />

        {overQuota && usage && (
          <div data-testid="icons-over-quota" className="flex flex-wrap items-center gap-2 bg-[var(--danger-soft)] px-4 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
            <AlertCircle size={14} />
            <span>{t('development.icons.quota.over')} {formatBytes(usage.usedBytes)} / {formatBytes(usage.quotaBytes)}</span>
            <Button size="sm" variant="ghost" onClick={() => setSettingsOpen(true)}>{t('development.icons.settings.title')}</Button>
          </div>
        )}

        {seeding && (
          <div data-testid="icons-seeding" className="flex flex-wrap items-center gap-2 bg-[var(--accent-soft)] px-4 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            <Loader2 size={14} className="animate-spin" />
            <span>{t('development.icons.seed.running')}</span>
            <span className="tabular-nums text-[var(--text-tertiary)]">{t('development.icons.seed.count')} {counts?.all ?? 0}</span>
          </div>
        )}

        {converting && (
          <div data-testid="icons-converting" className="flex items-center gap-2 bg-[var(--accent-soft)] px-4 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            <Loader2 size={14} className="animate-spin" />
            <span>{t('development.icons.convert.browser')} {convertProgress}</span>
          </div>
        )}

        {activeImport && (activeImport.status === 'running' || activeImport.status === 'failed' || activeImport.failedItems > 0) && (
          <div data-testid="icons-import-banner" className="flex flex-wrap items-center gap-2 border-b border-[var(--border-subtle)] bg-[var(--bg-raised)] px-4 py-1.5 text-[length:var(--text-12)] text-[var(--text-secondary)]">
            {activeImport.status === 'running' ? <Loader2 size={14} className="animate-spin" /> : <AlertCircle size={14} className="text-[var(--warning)]" />}
            <span className="font-medium text-[var(--text-primary)]">{activeImport.prefix}</span>
            <span className="tabular-nums">{activeImport.processedItems} / {activeImport.totalItems}</span>
            <div className="h-1.5 w-32 overflow-hidden rounded-full bg-[var(--bg-hover)]">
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
          {detailBusy && <Loader2 size={12} className="ml-auto animate-spin" />}
        </div>

        {error && (
          <div className="flex items-center gap-2 bg-[var(--danger-soft)] px-4 py-2 text-[length:var(--text-12)] text-[var(--danger)]">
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
                {loadingMore ? <Loader2 size={13} className="animate-spin" /> : null}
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
            onManageCollections={() => setCollectionOpen(true)}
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
        onClose={() => { setDetail(null); setDetailSource(null) }}
        onFavorite={(entry) => void toggleFavorite(entry)}
        onPin={(entry) => void togglePinned(entry)}
        onDelete={(entry) => void remove(entry)}
        onTags={updateTags}
        notify={toast}
      />

      <UploadDialog open={uploadOpen} onClose={() => setUploadOpen(false)} onFiles={uploadFiles} collections={bootstrap?.collections ?? []} collectionId={browse.collections[0] ?? ''} onCollection={(id) => setBrowse({ ...browse, collections: id ? [id] : [] })} />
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
      <CollectionManager open={collectionOpen} onClose={() => setCollectionOpen(false)} collections={bootstrap?.collections ?? []} onChanged={refresh} notify={toast} />
      <TagManager open={tagOpen} onClose={() => setTagOpen(false)} tags={bootstrap?.tags ?? []} onChanged={refresh} notify={toast} />
      <ConvertDialog open={convertOpen} onClose={() => setConvertOpen(false)} onStart={startConvert} />
      <IconImportDialog
        open={importOpen}
        onClose={() => setImportOpen(false)}
        bootstrap={bootstrap}
        onStart={(prefix) => void startImport(prefix, 'full')}
        onStartAll={() => void startAllImports()}
      />
      <CollectionStatsDialog
        collection={statsCollection}
        stats={collectionStats}
        busy={statsBusy}
        onClose={() => setStatsCollection(null)}
        onFull={() => { if (statsCollection) void startImport(statsCollection.slug, 'full') }}
        onMissing={() => { if (statsCollection) void startImport(statsCollection.slug, 'missing') }}
      />
      <FailuresDialog open={failuresOpen} onClose={() => setFailuresOpen(false)} failures={importFailures} />
      <IconExportDialog
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        onDone={async (exported) => { setExportOpen(false); toast({ title: t('development.icons.export.done'), tone: 'success' }); window.location.href = exported.downloadUrl }}
        assetIds={selection.size ? [...selection] : items.slice(0, 20).map((item) => item.id)}
      />
      <JobStrip jobs={jobs} onCancel={async (id) => { browserAbort.current?.abort(); await cancelJob(id); await refreshJobs() }} onRetry={async (id) => { await retryJob(id); await refreshJobs() }} />
    </div>
  )
}
