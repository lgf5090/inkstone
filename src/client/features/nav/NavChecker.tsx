import { useEffect, useMemo, useRef, useState } from 'react'
import { Pencil, RefreshCw, Square, Trash2 } from 'lucide-react'
import { isHttpUrl, type NavBatchResult, type NavLink } from '@shared/nav/model'
import { t } from '../../lib/i18n'
import { relativeTime } from '../../lib/time'
import { ApiError } from '../../lib/api'
import { useUi } from '../../store/ui'
import { Segmented, Select } from '../../components/form'
import { Modal, confirm, prompt } from '../../components/overlay'
import { Button } from '../../components/primitives'
import { categoryOptions, navApi } from './api'
import { navErrorToast } from './errors'
import { useNavStore } from './nav-store'
import { CACHE_TTL_MS, normalizedLinkUrl, readCache, writeCache, type CheckRow } from './checker-cache'
import { NavCheckerProgress, NavCheckerResults } from './nav-checker-results'
import { CHECK_BATCH, CHECK_CONCURRENCY, CHECK_RENDER_PAGE, LIVE_STATE_LIMIT, MODAL_WIDTH, PUBLISH_INTERVAL_MS, CACHE_INTERVAL_MS, SCAN_DEADLINE_MS, RATE_LIMIT_RETRY_MS, RATE_LIMIT_RETRIES, toRow, useIsDesktop } from './nav-checker-support'
import type { BatchReport, CheckFilter, CheckPhase } from './nav-checker-types'

export function LinkCheckerModal({ open, onClose, onEditLink }: {
  open: boolean
  onClose: () => void
  onEditLink: (link: NavLink) => void
}) {
  const links = useNavStore((state) => state.links)
  const countsTotal = useNavStore((state) => state.counts.total)
  const nextOffset = useNavStore((state) => state.nextOffset)
  const categories = useNavStore((state) => state.categories)
  const batch = useNavStore((state) => state.batch)
  const deleteLink = useNavStore((state) => state.deleteLink)
  const toast = useUi((state) => state.toast)

  const [phase, setPhase] = useState<CheckPhase>('idle')
  const [filter, setFilter] = useState<CheckFilter>('all')
  const [results, setResults] = useState<Record<string, CheckRow>>({})
  const [checking, setChecking] = useState<Set<string>>(new Set())
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [progress, setProgress] = useState({ checked: 0, total: 0 })
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null)
  const [renderPage, setRenderPage] = useState({ key: 'all', limit: CHECK_RENDER_PAGE })
  const [busy, setBusy] = useState(false)
  const [loadingAll, setLoadingAll] = useState(false)
  const [moveTarget, setMoveTarget] = useState('')
  const [batchReport, setBatchReport] = useState<BatchReport | null>(null)
  const isDesktop = useIsDesktop()

  const abortRef = useRef<AbortController | null>(null)
  const resultsRef = useRef<Record<string, CheckRow>>({})
  const checkingRef = useRef<Set<string>>(new Set())
  const checkedRef = useRef(0)
  const totalRef = useRef(0)
  const scanLargeRef = useRef(false)
  const deadlineHitRef = useRef(false)
  const publishTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const cacheTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const deadlineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    if (!open) return
    abortRef.current?.abort()
    abortRef.current = null
    if (publishTimerRef.current !== null) {
      clearTimeout(publishTimerRef.current)
      publishTimerRef.current = null
    }
    if (cacheTimerRef.current !== null) {
      clearTimeout(cacheTimerRef.current)
      cacheTimerRef.current = null
    }
    if (deadlineTimerRef.current !== null) {
      clearTimeout(deadlineTimerRef.current)
      deadlineTimerRef.current = null
    }
    scanLargeRef.current = false
    checkedRef.current = 0
    totalRef.current = 0
    checkingRef.current = new Set()
    deadlineHitRef.current = false
    const cached = readCache(useNavStore.getState().links)
    resultsRef.current = cached.rows
    setResults(cached.rows)
    setLastCheckedAt(cached.lastCheckedAt)
    setPhase('idle')
    setFilter('all')
    setChecking(new Set())
    setSelected(new Set())
    setProgress({ checked: 0, total: 0 })
    setBusy(false)
    setLoadingAll(false)
    setMoveTarget('')
    setBatchReport(null)
    setRenderPage({ key: 'all', limit: CHECK_RENDER_PAGE })
  }, [open])

  useEffect(() => {
    if (!open) return
    const byId = new Map(links.map((link) => [link.id, link]))
    const entries = Object.entries(resultsRef.current)
    const next = Object.fromEntries(entries.filter(([id, row]) => {
      const link = byId.get(id)
      return link && row.url === normalizedLinkUrl(link)
    }))
    if (Object.keys(next).length === entries.length) return
    const removed = new Set(entries.filter(([id]) => !(id in next)).map(([id]) => id))
    resultsRef.current = next
    setResults(next)
    setSelected((current) => {
      if (![...current].some((id) => removed.has(id))) return current
      const selected = new Set(current)
      for (const id of removed) selected.delete(id)
      return selected
    })
    setLastCheckedAt(Object.values(next).reduce((latest, row) => Math.max(latest, row.checkedAt), 0) || null)
    writeCache(next)
  }, [links, open])

  useEffect(() => () => {
    abortRef.current?.abort()
    if (publishTimerRef.current !== null) clearTimeout(publishTimerRef.current)
    if (cacheTimerRef.current !== null) clearTimeout(cacheTimerRef.current)
    if (deadlineTimerRef.current !== null) clearTimeout(deadlineTimerRef.current)
  }, [])

  const categoryNames = useMemo(() => {
    const names = new Map<string, string>()
    for (const category of categories) names.set(category.id, category.name)
    return names
  }, [categories])

  const batchFailures = batchReport
    ? 'updated' in batchReport.result
      ? batchReport.result.failed
      : batchReport.result.failed.map((id) => ({ id, error: 'not_found' }))
    : []
  const failedBatchIds = new Set(batchFailures.map((item) => item.id))
  const successfulBatchIds = batchReport?.ids.filter((id) => !failedBatchIds.has(id)) ?? []
  const rewrittenUrls = new Map(batchReport && 'updated' in batchReport.result ? batchReport.result.updated.map((item) => [item.id, item.url]) : [])

  const counts = useMemo(() => {
    const next = { ok: 0, warning: 0, broken: 0, skipped: 0 }
    for (const link of links) {
      const row = results[link.id]
      if (!row) continue
      next[row.level] += 1
    }
    return next
  }, [links, results])

  const brokenLinks = useMemo(
    () => links.filter((link) => results[link.id]?.level === 'broken' && isHttpUrl(link.url)),
    [links, results],
  )

  const visibleLinks = useMemo(
    () => links.filter((link) => filter === 'all' || results[link.id]?.level === filter),
    [links, results, filter],
  )
  const renderLimit = renderPage.key === filter ? renderPage.limit : CHECK_RENDER_PAGE
  const renderedLinks = visibleLinks.slice(0, renderLimit)
  const hasMoreRows = renderedLinks.length < visibleLinks.length
  useEffect(() => {
    setRenderPage((current) => current.key === filter ? current : { key: filter, limit: CHECK_RENDER_PAGE })
  }, [filter])

  const hasResults = lastCheckedAt !== null || Object.keys(results).length > 0
  const partial = nextOffset !== null || links.length < countsTotal

  async function loadAllAndScan(force = false): Promise<void> {
    if (loadingAll || phase === 'scanning') return
    setLoadingAll(true)
    try {
      while (useNavStore.getState().nextOffset !== null) {
        const before = useNavStore.getState().nextOffset
        await useNavStore.getState().loadMore()
        const state = useNavStore.getState()
        if (state.loadMoreError) throw new Error(state.loadMoreError)
        if (state.nextOffset === before) break
      }
      const state = useNavStore.getState()
      if (state.links.length < state.counts.total) throw new Error(t('nav.checker.load_all_failed'))
      await startScan(state.links, force)
    } catch (error) {
      toast({ title: error instanceof Error && error.message ? error.message : t('nav.checker.load_all_failed'), tone: 'danger' })
    } finally {
      setLoadingAll(false)
    }
  }
  const percent = progress.total > 0 ? Math.round((progress.checked / progress.total) * 100) : 0
  const moveOptions = useMemo(() => categoryOptions(categories), [categories])

  function writeCacheSoon(): void {
    if (cacheTimerRef.current !== null) return
    cacheTimerRef.current = setTimeout(() => {
      cacheTimerRef.current = null
      writeCache(resultsRef.current)
    }, CACHE_INTERVAL_MS)
  }

  function publishNow(): void {
    if (publishTimerRef.current !== null) {
      clearTimeout(publishTimerRef.current)
      publishTimerRef.current = null
    }
    setResults(resultsRef.current)
    setChecking(new Set(checkingRef.current))
    setProgress({ checked: checkedRef.current, total: totalRef.current })
  }

  function schedulePublish(): void {
    if (publishTimerRef.current !== null) return
    publishTimerRef.current = setTimeout(() => {
      publishTimerRef.current = null
      publishNow()
      writeCacheSoon()
    }, PUBLISH_INTERVAL_MS)
  }

  function flushScanState(): void {
    if (publishTimerRef.current !== null) {
      clearTimeout(publishTimerRef.current)
      publishTimerRef.current = null
    }
    if (cacheTimerRef.current !== null) {
      clearTimeout(cacheTimerRef.current)
      cacheTimerRef.current = null
    }
    setResults(resultsRef.current)
    setChecking(new Set())
    setProgress({ checked: checkedRef.current, total: totalRef.current })
    writeCache(resultsRef.current)
  }

  function applyResults(rows: Record<string, CheckRow>, immediate = !scanLargeRef.current): void {
    if (!Object.keys(rows).length) return
    const byId = new Map(useNavStore.getState().links.map((link) => [link.id, link]))
    const currentRows = Object.fromEntries(Object.entries(rows).filter(([id, row]) => {
      const link = byId.get(id)
      return link && row.url === normalizedLinkUrl(link)
    }))
    if (!Object.keys(currentRows).length) return
    resultsRef.current = { ...resultsRef.current, ...currentRows }
    if (immediate) {
      setResults(resultsRef.current)
      writeCache(resultsRef.current)
      return
    }
    schedulePublish()
  }

  function clearResults(ids: readonly string[]): void {
    if (!ids.length) return
    const next = { ...resultsRef.current }
    for (const id of ids) delete next[id]
    resultsRef.current = next
    setResults(next)
    writeCache(next)
  }

  async function startScan(targets: NavLink[], force = false): Promise<void> {
    const at = Date.now()
    const queue = targets.filter((link) => {
      if (!isHttpUrl(link.url)) return false
      if (force) return true
      // A verdict still inside the cache window is the answer already. Re-fetching every link on each
      // press is how a ten-thousand bookmark scan reaches its own rate limit before it finishes.
      const row = resultsRef.current[link.id]
      if (row && row.url !== normalizedLinkUrl(link)) return true
      // `skipped` is the one verdict that says nothing about the bookmark — it means our own resolver
      // could not answer — so caching it as an answer would freeze the whole library at "unknown" after
      // one outage and neither rescan button would ever retry it.
      if (row?.level === 'skipped') return true
      return !row || at - row.checkedAt >= CACHE_TTL_MS
    })
    if (!queue.length) {
      toast({ title: targets.length ? t('nav.checker.all_fresh') : t('nav.checker.none') })
      return
    }
    abortRef.current?.abort()
    const controller = new AbortController()
    abortRef.current = controller
    const startedAt = Date.now()
    if (deadlineTimerRef.current !== null) clearTimeout(deadlineTimerRef.current)
    deadlineTimerRef.current = setTimeout(() => {
      deadlineTimerRef.current = null
      deadlineHitRef.current = true
      controller.abort()
    }, SCAN_DEADLINE_MS)
    scanLargeRef.current = queue.length > LIVE_STATE_LIMIT
    checkedRef.current = 0
    totalRef.current = queue.length
    checkingRef.current = new Set(queue.map((link) => link.id))
    deadlineHitRef.current = false
    setPhase('scanning')
    setProgress({ checked: 0, total: queue.length })
    setChecking(new Set(checkingRef.current))
    setSelected(new Set())

    const chunks: NavLink[][] = []
    for (let index = 0; index < queue.length; index += CHECK_BATCH) {
      chunks.push(queue.slice(index, index + CHECK_BATCH))
    }
    let nextChunk = 0

    const worker = async (): Promise<void> => {
      let rateLimitWaits = 0
      // A worker owns its chunk until it finishes with it. Reading the cursor and only advancing it
      // after the await let all three workers claim the same chunk: those bookmarks were fetched three
      // times while the skipped chunks were never checked at all, and the progress bar ran past 100%.
      let pending: NavLink[] | null = null
      while (!controller.signal.aborted) {
        if (Date.now() - startedAt > SCAN_DEADLINE_MS) {
          deadlineHitRef.current = true
          controller.abort()
          return
        }
        if (pending === null) {
          pending = chunks[nextChunk] ?? null
          nextChunk += 1
          if (pending === null) return
        }
        const chunk = pending
        try {
          const urls = [...new Set(chunk.map((link) => link.url))]
          const { results: batchRows } = await navApi.check(urls, controller.signal)
          if (controller.signal.aborted) return
          const byUrl = new Map(batchRows.map((row) => [row.url, row]))
          const now = Date.now()
          const rows: Record<string, CheckRow> = {}
          for (const link of chunk) {
            const result = byUrl.get(link.url)
            if (result) rows[link.id] = toRow(result, now, link.url)
          }
          pending = null
          rateLimitWaits = 0
          applyResults(rows)
          checkedRef.current += chunk.length
          for (const link of chunk) checkingRef.current.delete(link.id)
          if (scanLargeRef.current) {
            schedulePublish()
          } else {
            setProgress({ checked: checkedRef.current, total: totalRef.current })
            setChecking(new Set(checkingRef.current))
          }
        } catch (error) {
          if (controller.signal.aborted) return
          // The per-minute budget is shared with the rest of the account's traffic, so a full scan of a
          // large library will touch it. Waiting the window out keeps the results gathered so far and
          // resumes the same chunk instead of cancelling the run.
          if (error instanceof ApiError && error.status === 429 && rateLimitWaits < RATE_LIMIT_RETRIES) {
            rateLimitWaits += 1
            await new Promise((resolve) => setTimeout(resolve, RATE_LIMIT_RETRY_MS))
            continue
          }
          throw error
        }
      }
    }

    try {
      await Promise.all(Array.from({ length: Math.min(CHECK_CONCURRENCY, chunks.length) }, worker))
    } catch (error) {
      if (deadlineTimerRef.current !== null) { clearTimeout(deadlineTimerRef.current); deadlineTimerRef.current = null }
      controller.abort()
      flushScanState()
      setPhase('cancelled')
      toast({ ...navErrorToast(error), tone: 'danger' })
      return
    }
    if (controller.signal.aborted) {
      if (deadlineTimerRef.current !== null) { clearTimeout(deadlineTimerRef.current); deadlineTimerRef.current = null }
      flushScanState()
      if (deadlineHitRef.current) {
        setPhase('cancelled')
        toast({ title: t('nav.checker.deadline'), tone: 'danger' })
      }
      return
    }
    if (deadlineTimerRef.current !== null) { clearTimeout(deadlineTimerRef.current); deadlineTimerRef.current = null }
    abortRef.current = null
    flushScanState()
    setPhase('done')
    setLastCheckedAt(Date.now())
  }

  function stopScan(): void {
    if (deadlineTimerRef.current !== null) { clearTimeout(deadlineTimerRef.current); deadlineTimerRef.current = null }
    abortRef.current?.abort()
    abortRef.current = null
    flushScanState()
    setPhase('cancelled')
  }

  async function requestClose(): Promise<void> {
    if (phase === 'scanning') {
      const confirmed = await confirm({
        title: t('nav.checker.close_confirm'),
        tone: 'danger',
        confirmLabel: t('nav.close'),
        cancelLabel: t('nav.cancel'),
      })
      if (!confirmed) return
      if (deadlineTimerRef.current !== null) {
        clearTimeout(deadlineTimerRef.current)
        deadlineTimerRef.current = null
      }
      abortRef.current?.abort()
      abortRef.current = null
      flushScanState()
    }
    onClose()
  }

  async function recheck(link: NavLink): Promise<void> {
    if (checking.has(link.id)) return
    setChecking((current) => new Set(current).add(link.id))
    try {
      const { results: rows } = await navApi.check([link.url])
      const row = rows[0]
      if (row) {
        applyResults({ [link.id]: toRow(row, Date.now(), link.url) }, true)
        setLastCheckedAt(Date.now())
      }
    } catch (error) {
      toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      setChecking((current) => {
        const next = new Set(current)
        next.delete(link.id)
        return next
      })
    }
  }

  async function removeLink(link: NavLink): Promise<void> {
    const confirmed = await confirm({
      title: t('nav.link.delete_confirm'),
      description: link.title,
      tone: 'danger',
      confirmLabel: t('nav.delete'),
      cancelLabel: t('nav.cancel'),
    })
    if (!confirmed) return
    try {
      await deleteLink(link.id)
      clearResults([link.id])
      setSelected((current) => {
        const next = new Set(current)
        next.delete(link.id)
        return next
      })
    } catch (error) {
      toast({ ...navErrorToast(error), tone: 'danger' })
    }
  }

  function toggleSelected(id: string, next: boolean): void {
    setSelected((current) => {
      const value = new Set(current)
      if (next) value.add(id)
      else value.delete(id)
      return value
    })
  }

  function selectVisible(): void {
    setSelected(new Set(renderedLinks.map((link) => link.id)))
  }

  function selectAllFiltered(): void {
    setSelected(new Set(visibleLinks.map((link) => link.id)))
  }

  function selectBroken(): void {
    setSelected(new Set(brokenLinks.map((link) => link.id)))
  }

  function reportBatch(action: BatchReport['action'], ids: string[], result: NavBatchResult): void {
    const titles = new Map(links.map((link) => [link.id, link.title]))
    setBatchReport({ action, ids, titles: Object.fromEntries(ids.map((id) => [id, titles.get(id) ?? id])), result })
  }

  async function bulkDelete(): Promise<void> {
    const ids = [...selected]
    if (!ids.length || busy) return
    const confirmed = await confirm({
      title: t('nav.checker.batch_delete'),
      description: t('nav.checker.selected', { count: ids.length }),
      tone: 'danger',
      confirmLabel: t('nav.delete'),
      cancelLabel: t('nav.cancel'),
    })
    if (!confirmed) return
    setBusy(true)
    try {
      const result = await batch({ action: 'delete', ids })
      reportBatch('delete', ids, result)
      const failed = new Set('deleted' in result ? result.failed : [])
      clearResults(ids.filter((id) => !failed.has(id)))
      setSelected(failed)
    } catch (error) {
      toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function bulkRewrite(): Promise<void> {
    const ids = [...selected]
    if (!ids.length || busy) return
    const template = await prompt({
      title: t('nav.checker.batch_rewrite'),
      description: t('nav.checker.rewrite_hint'),
      placeholder: 'https://example.com{path}',
    })
    if (!template) return
    setBusy(true)
    try {
      const result = await batch({ action: 'rewrite', ids, template })
      reportBatch('rewrite', ids, result)
      const updatedIds = 'updated' in result ? result.updated.map((item) => item.id) : []
      const failedIds = 'updated' in result ? result.failed.map((item) => item.id) : ids
      clearResults(updatedIds)
      setSelected(new Set(failedIds))
    } catch (error) {
      toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  async function bulkMove(): Promise<void> {
    const ids = [...selected]
    if (!ids.length || !moveTarget || busy) return
    setBusy(true)
    try {
      const result = await batch({ action: 'move', ids, fallbackCategoryId: moveTarget })
      reportBatch('move', ids, result)
      const failed = new Set('moved' in result ? result.failed : [])
      setSelected(failed)
      setMoveTarget('')
    } catch (error) {
      toast({ ...navErrorToast(error), tone: 'danger' })
    } finally {
      setBusy(false)
    }
  }

  if (!open) return null

  return (
    <Modal
      open={open}
      onClose={() => void requestClose()}
      className="nav-surface"
      title={t('nav.checker.title')}
      width={MODAL_WIDTH}
      bodyClassName="flex flex-col gap-3"
      footer={
        <>
          <Button variant="ghost" onClick={() => void requestClose()}>
            {t('nav.close')}
          </Button>
          {phase === 'scanning' ? (
            <Button variant="secondary" icon={<Square size={12} />} onClick={stopScan}>
              {t('nav.checker.stop')}
            </Button>
          ) : (
            <>
              <Button
                variant="primary"
                icon={<RefreshCw size={13} />}
                disabled={busy || loadingAll}
                loading={loadingAll}
                onClick={() => void (partial ? loadAllAndScan() : startScan(links))}
              >
                {hasResults ? t('nav.checker.scan_stale') : t('nav.checker.start')}
              </Button>
              {hasResults && (
                <Button variant="ghost" disabled={busy || loadingAll} onClick={() => void (partial ? loadAllAndScan(true) : startScan(links, true))}>
                  {t('nav.checker.restart')}
                </Button>
              )}
            </>
          )}
        </>
      }
    >
      {links.length === 0 ? (
        <p className="py-8 text-center text-[length:var(--text-12)] text-[var(--text-quaternary)]">
          {t('nav.checker.none')}
        </p>
      ) : (
        <>
          {partial && (
            <div role="status" className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2 text-[length:var(--text-11-5)] text-[var(--text-secondary)]">
              <span>{t('nav.checker.partial_notice', { loaded: links.length, total: countsTotal })}</span>
              <Button size="sm" variant="secondary" loading={loadingAll} disabled={busy || loadingAll || phase === 'scanning'} onClick={() => void loadAllAndScan()}>
                {t('nav.checker.load_all_scan')}
              </Button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            {phase !== 'scanning' && brokenLinks.length > 0 && (
              <Button
                size="sm"
                variant="secondary"
                icon={<RefreshCw size={12} />}
                disabled={busy}
                onClick={() => void startScan(brokenLinks, true)}
              >
                {t('nav.checker.recheck_broken')}
              </Button>
            )}
            <p className="min-w-0 flex-1 text-[length:var(--text-11-5)] leading-relaxed text-[var(--text-quaternary)]">
              {t('nav.checker.help')}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Segmented<CheckFilter>
              size="sm"
              label={t('nav.checker.title')}
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: `${t('nav.checker.all')} (${links.length})` },
                { value: 'broken', label: `${t('nav.checker.broken')} (${counts.broken})` },
                { value: 'warning', label: `${t('nav.checker.warning')} (${counts.warning})` },
                { value: 'ok', label: `${t('nav.checker.ok')} (${counts.ok})` },
                // Only when there is something to show: a fifth segment would crowd the phone header for
                // a state most scans never produce.
                ...(counts.skipped > 0 ? [{ value: 'skipped' as const, label: `${t('nav.checker.skipped')} (${counts.skipped})` }] : []),
              ]}
            />
            {lastCheckedAt !== null && (
              <span className="text-[length:var(--text-10-5)] text-[var(--text-quaternary)]">
                {t('nav.checker.last', { time: relativeTime(lastCheckedAt) })}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('nav.checker.total', { count: links.length })}
            </span>
            <span className="text-[length:var(--text-11)] text-[var(--success)]">
              {t('nav.checker.ok')} {counts.ok}
            </span>
            <span className="text-[length:var(--text-11)] text-[var(--warning)]">
              {t('nav.checker.warning')} {counts.warning}
            </span>
            <span className="text-[length:var(--text-11)] text-[var(--danger)]">
              {t('nav.checker.broken')} {counts.broken}
            </span>
            <span className="text-[length:var(--text-11)] text-[var(--text-tertiary)]">
              {t('nav.checker.skipped')} {counts.skipped}
            </span>
            {checking.size > 0 && (
              <span className="text-[length:var(--text-11)] text-[var(--accent)]">
                {t('nav.checker.checking')} {checking.size}
              </span>
            )}
          </div>

          <NavCheckerProgress phase={phase} progress={progress} percent={percent} />
          <div className="flex flex-wrap items-center gap-2 rounded-[var(--r-md)] border border-[var(--border-subtle)] bg-[var(--bg-inset)] p-2">
            <Button size="sm" variant="ghost" onClick={selectVisible}>
              {t('nav.checker.select_current')}
            </Button>
            {hasMoreRows && (
              <Button size="sm" variant="ghost" onClick={selectAllFiltered}>
                {t('nav.checker.select_all_results', { count: visibleLinks.length })}
              </Button>
            )}
            <Button size="sm" variant="ghost" disabled={brokenLinks.length === 0} onClick={selectBroken}>
              {t('nav.checker.select_broken_count', { count: brokenLinks.length })}
            </Button>
            <Button size="sm" variant="ghost" disabled={selected.size === 0} onClick={() => setSelected(new Set())}>
              {t('nav.checker.clear_selection')}
            </Button>
            {selected.size > 0 && (
              <>
                <span className="text-[length:var(--text-11-5)] font-medium text-[var(--text-secondary)]">
                  {t('nav.checker.selected', { count: selected.size })}
                </span>
                <div className="ml-auto flex flex-wrap items-center gap-1.5">
                  <Button
                    size="sm"
                    variant="danger"
                    icon={<Trash2 size={12} />}
                    disabled={busy}
                    onClick={() => void bulkDelete()}
                  >
                    {t('nav.checker.batch_delete')}
                  </Button>
                  <Button
                    size="sm"
                    variant="secondary"
                    icon={<Pencil size={12} />}
                    disabled={busy}
                    onClick={() => void bulkRewrite()}
                  >
                    {t('nav.checker.batch_rewrite')}
                  </Button>
                  <Select
                    aria-label={t('nav.checker.move_target')}
                    value={moveTarget}
                    onChange={(event) => setMoveTarget(event.target.value)}
                    className="w-40"
                  >
                    <option value="">{t('nav.checker.move_target')}</option>
                    {moveOptions.map((option) => (
                      <option key={option.value} value={option.value}>{option.label}</option>
                    ))}
                  </Select>
                  <Button
                    size="sm"
                    variant="secondary"
                    disabled={!moveTarget || busy}
                    onClick={() => void bulkMove()}
                  >
                    {t('nav.checker.batch_move')}
                  </Button>
                </div>
              </>
            )}
          </div>

          <NavCheckerResults
            phase={phase}
            batchReport={batchReport}
            batchFailures={batchFailures}
            successfulBatchIds={successfulBatchIds}
            rewrittenUrls={rewrittenUrls}
            visibleLinks={visibleLinks}
            renderedLinks={renderedLinks}
            hasMoreRows={hasMoreRows}
            isDesktop={isDesktop}
            filter={filter}
            selected={selected}
            results={results}
            checking={checking}
            categoryNames={categoryNames}
            onToggleSelected={toggleSelected}
            onLoadMore={() => setRenderPage({ key: filter, limit: renderLimit + CHECK_RENDER_PAGE })}
            onRecheck={(link) => void recheck(link)}
            onRemove={(link) => void removeLink(link)}
            onEdit={onEditLink}
          />
        </>
      )}
    </Modal>
  )
}
