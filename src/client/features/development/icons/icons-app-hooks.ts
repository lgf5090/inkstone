import { useCallback, useRef, type Dispatch, type MutableRefObject, type SetStateAction } from 'react'
import type { IconAssetSummary, IconBootstrap, IconCollection, IconCollectionStats, IconImport, IconImportItem, IconJob } from '@shared/development/icons/types'
import { ICON_JOB_HEARTBEAT_MS, ICON_MAX_BATCH_IDS, ICON_PNG_PRESETS } from '@shared/development/icons/limits'
import { ICON_BUILTIN_LIBRARIES } from '@shared/development/icons/builtins'
import { t } from '../../../lib/i18n'
import { confirm } from '../../../components/overlay'
import type { ToastInput } from '../../../store/ui'
import { batchAssets, createJob, fetchAsset, fetchBootstrap, fetchCollectionStats, fetchImportFailures, fetchImports, fetchJobItems, finishJob, heartbeatJob, startBulkImport, stepBulkImport, uploadAsset } from './api'
import { runBrowserConversion } from './lib/convert'
import { message } from './icons-app-support'

type IconsImportsOptions = {
  activeImport: IconImport | null
  setActiveImport: Dispatch<SetStateAction<IconImport | null>>
  importRun: MutableRefObject<string | null>
  refresh: () => Promise<void>
  toast: (input: ToastInput) => void
  applyBootstrap: (next: IconBootstrap) => void
  setImportFailures: Dispatch<SetStateAction<IconImportItem[]>>
  setFailuresOpen: Dispatch<SetStateAction<boolean>>
  setSeeding: Dispatch<SetStateAction<boolean>>
  setImportOpen: Dispatch<SetStateAction<boolean>>
  setStatsCollection: Dispatch<SetStateAction<IconCollection | null>>
  setCollectionStats: Dispatch<SetStateAction<IconCollectionStats | null>>
  setStatsBusy: Dispatch<SetStateAction<boolean>>
}

const IMPORT_STALL_LIMIT = 5

export function useIconsImports(options: IconsImportsOptions) {
  const { activeImport, setActiveImport, importRun, refresh, toast, applyBootstrap, setImportFailures, setFailuresOpen, setSeeding, setImportOpen, setStatsCollection, setCollectionStats, setStatsBusy } = options

  const driveImport = useCallback(async (job: IconImport) => {
    if (importRun.current === job.id) return
    importRun.current = job.id
    setActiveImport(job)
    try {
      let current = job
      let lastProcessed = -1
      let stalled = 0
      while (current.status === 'running') {
        const result = await stepBulkImport(current.id)
        current = result.import
        setActiveImport(current)
        setImportFailures(result.failures)
        if (current.status !== 'running') break
        if (current.processedItems === lastProcessed) stalled += 1
        else stalled = 0
        lastProcessed = current.processedItems
        if (stalled >= IMPORT_STALL_LIMIT) throw new Error(t('development.icons.import.stalled'))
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

  return { resumeImport, seedLibraries, startImport, startAllImports, openStats, openFailures }
}

type IconsJobActionsOptions = {
  browseCollections: string[]
  refresh: () => Promise<void>
  refreshJobs: () => Promise<void>
  toast: (input: ToastInput) => void
  selection: Set<string>
  setSelection: Dispatch<SetStateAction<Set<string>>>
  items: IconAssetSummary[]
  setUploadOpen: Dispatch<SetStateAction<boolean>>
  setConvertOpen: Dispatch<SetStateAction<boolean>>
  setJobs: Dispatch<SetStateAction<IconJob[]>>
  setConverting: Dispatch<SetStateAction<boolean>>
  setConvertProgress: Dispatch<SetStateAction<string>>
  browserAbort: MutableRefObject<AbortController | null>
}

export function useIconsJobActions(options: IconsJobActionsOptions) {
  const { browseCollections, refresh, refreshJobs, toast, selection, setSelection, items, setUploadOpen, setConvertOpen, setJobs, setConverting, setConvertProgress, browserAbort } = options
  const runningBrowserJobs = useRef(new Set<string>())

  const runBrowser = useCallback(async (job: IconJob, chosen: IconAssetSummary[]): Promise<void> => {
    if (runningBrowserJobs.current.has(job.id)) return
    runningBrowserJobs.current.add(job.id)
    setConverting(true)
    setConvertProgress(`0/${chosen.length}`)
    const controller = new AbortController()
    browserAbort.current = controller
    const heartbeat = window.setInterval(() => {
      void heartbeatJob(job.id).catch(() => {
        // A transient heartbeat failure is retried on the next tick; the job lease still has headroom.
      })
    }, ICON_JOB_HEARTBEAT_MS)
    try {
      await heartbeatJob(job.id)
      await runBrowserConversion(job, chosen, (progress) => setConvertProgress(`${progress.done}/${progress.total}`), controller.signal)
      if (!controller.signal.aborted) await finishJob(job.id)
      toast({ title: t('development.icons.job.done'), tone: 'success' })
    } catch (cause) {
      if (controller.signal.aborted) toast({ title: t('development.icons.job.canceled'), tone: 'default' })
      else toast({ title: message(cause), tone: 'danger' })
    } finally {
      window.clearInterval(heartbeat)
      browserAbort.current = null
      runningBrowserJobs.current.delete(job.id)
      setConverting(false)
      setConvertProgress('')
      await refreshJobs()
      await refresh()
    }
  }, [browserAbort, refresh, refreshJobs, setConvertProgress, setConverting, toast])

  const uploadFiles = useCallback(async (files: FileList | File[], collectionId?: string, onProgress?: (done: number, total: number) => void, optimize = false) => {
    const list = Array.from(files)
    const target = collectionId || browseCollections[0]
    let done = 0
    let failed = 0
    for (const file of list) {
      try {
        const result = await uploadAsset(file, target, undefined, optimize)
        done += 1
        if (result.deduped) toast({ title: t('development.icons.upload.deduped'), tone: 'default' })
      } catch (cause) {
        failed += 1
        toast({ title: `${file.name}: ${message(cause)}`, tone: 'danger' })
      }
      onProgress?.(done + failed, list.length)
    }
    setUploadOpen(false)
    await refresh()
    toast({ title: failed ? `${done} / ${list.length}` : t('development.icons.upload.complete'), tone: failed ? 'warning' : 'success' })
  }, [browseCollections, refresh, setUploadOpen, toast])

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
    try {
      const job = await createJob(ids, options)
      setConvertOpen(false)
      setJobs((current) => [job, ...current])
      toast({ title: t('development.icons.job.queued'), tone: 'default' })
      if (job.mode === 'browser') {
        const chosen = items.filter((item) => ids.includes(item.id))
        await runBrowser(job, chosen)
      }
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    }
  }, [items, runBrowser, selection, setConvertOpen, setJobs, toast])

  const resumeBrowserJob = useCallback(async (job: IconJob): Promise<void> => {
    if (job.mode !== 'browser' || (job.status !== 'queued' && job.status !== 'running')) return
    if (runningBrowserJobs.current.has(job.id)) return
    try {
      const jobItems = await fetchJobItems(job.id)
      const pending = jobItems.filter((entry) => entry.status === 'queued' || entry.status === 'running')
      if (!pending.length) return
      const assets: IconAssetSummary[] = []
      for (const entry of pending) {
        try {
          assets.push(await fetchAsset(entry.assetId))
        } catch {
          // A deleted asset makes the job unrecoverable here; its item will expire with the lease.
        }
      }
      if (assets.length) await runBrowser(job, assets)
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    }
  }, [runBrowser, toast])

  const batch = useCallback(async (action: 'delete' | 'favorite' | 'pin' | 'move' | 'tag' | 'meta' | 'optimize' | 'transform', extra: { collectionId?: string | null; tagIds?: string[]; license?: string; author?: string; sourceUrl?: string; mode?: 'safe' | 'aggressive' | 'stroke' | 'fill' | 'multi'; color?: string; stroke?: number } = {}, idsOverride?: string[]) => {
    const ids = idsOverride ?? [...selection]
    if (!ids.length) return
    if (action === 'delete' && !(await confirm({ title: t('development.icons.common.delete_title'), description: t('development.icons.common.delete_description'), tone: 'danger' }))) return
    try {
      const failed = new Set<string>()
      for (let offset = 0; offset < ids.length; offset += ICON_MAX_BATCH_IDS) {
        const chunk = ids.slice(offset, offset + ICON_MAX_BATCH_IDS)
        const result = await batchAssets(action, chunk, extra)
        for (const entry of result.results) if (!entry.ok) failed.add(entry.id)
      }
      setSelection(failed)
      await refresh()
      if (failed.size) toast({ title: `${t('development.icons.toolbar.batch_done')} · ${ids.length - failed.size} / ${ids.length}`, tone: 'warning' })
      else toast({ title: t('development.icons.toolbar.batch_done'), tone: 'success' })
    } catch (cause) {
      toast({ title: message(cause), tone: 'danger' })
    }
  }, [refresh, selection, setSelection, toast])

  return { uploadFiles, startConvert, resumeBrowserJob, batch }
}