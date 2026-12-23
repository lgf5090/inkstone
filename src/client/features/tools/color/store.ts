/**
 * Reactive state machine for Color Assistant (`tools/color`).
 */

import { create } from 'zustand'
import { getColorSpaceValues, normalizeHex } from '@shared/tools/color/spaces'
import { COLOR_HISTORY_WINDOW, DEFAULT_SEED_HEX, DEFAULT_UI_TAB, type ColorHistorySource } from '@shared/tools/color/contract'
import type {
  AiPaletteRequest,
  AiPaletteResult,
  ColorHistoryItem,
  ColorSettings,
  ColorSpaceValues,
  PaletteColorItem,
  PoeticInterpretResult,
  UserColorFavorite,
  UserColorPalette,
} from '@shared/tools/color/types'
import { useUi } from '../../../store/ui'
import { t } from '../../../lib/i18n'
import { colorApi } from './api'
import { buildColorBackup, parseColorBackup } from '@shared/tools/color/backup'
import { writeClipboardText } from './lib/clipboard'

/**
 * Family helper for dynamic translation key resolution.
 */
export const colorT = (sub: string) => t(('tools.color.' + sub) as Parameters<typeof t>[0])

export interface ColorStudioState {
  currentHex: string
  colorSpaceValues: ColorSpaceValues
  settings: ColorSettings
  traditionalTab: 'chinese' | 'nippon'
  colorHuntTagFilter: string

  favorites: UserColorFavorite[]
  palettes: UserColorPalette[]
  history: ColorHistoryItem[]
  isLoadingFavorites: boolean
  isLoadingPalettes: boolean
  isLoadingHistory: boolean
  /** Which collection panel could not be read — an empty list and a failed one look the same otherwise. */
  favoritesLoadFailed: boolean
  palettesLoadFailed: boolean
  historyLoadFailed: boolean

  /** Busy flags for the calls that leave the browser, owned here so views only read state and dispatch. */
  isGeneratingAiPalette: boolean
  isInterpretingColors: boolean
  isUploadingPoster: boolean

  // Modals visibility
  isContrastModalOpen: boolean
  isTokenScaleModalOpen: boolean
  isColorBlindnessModalOpen: boolean
  isCreatePaletteModalOpen: boolean
  isExportPaletteModalOpen: boolean
  exportTargetPalette: { title: string; colors: string[] } | null

  /** The row whose editor is open, by id: the list stays the single source of what it says. */
  editingFavoriteId: string | null
  editingPaletteId: string | null

  // Actions
  setCurrentHex: (hex: string, source?: ColorHistorySource) => void
  setCurrentHex: (hex: string, source?: ColorHistorySource) => void
  copyColor: (value: string, label?: string) => Promise<boolean>
  /** Writes arbitrary text (CSS snippets, token files) and toasts the outcome; `preview` shortens the toast. */
  copyText: (text: string, label: string, preview?: string) => Promise<boolean>
  setTraditionalTab: (tab: 'chinese' | 'nippon') => void
  setColorHuntTagFilter: (tag: string) => void

  generateAiPalette: (input: AiPaletteRequest) => Promise<AiPaletteResult | null>
  interpretColors: (colors: string[], theme?: string) => Promise<PoeticInterpretResult | null>
  uploadPoster: (dataUrl: string) => Promise<{ id: string } | null>

  fetchSettings: () => Promise<void>
  /** Resolves true when the server accepted the change; on failure the stored settings stay untouched. */
  updateSettings: (partial: Partial<ColorSettings>) => Promise<boolean>

  fetchFavorites: () => Promise<void>
  addFavorite: (hex: string, name?: string, tags?: string[]) => Promise<void>
  removeFavorite: (id: string) => Promise<void>
  updateFavorite: (id: string, patch: { name?: string; tags?: string[]; note?: string }) => Promise<boolean>
  moveFavorite: (id: string, delta: number) => Promise<void>

  fetchPalettes: () => Promise<void>
  savePalette: (
    title: string,
    colors: PaletteColorItem[],
    sourceType?: UserColorPalette['sourceType'],
    tags?: string[],
    description?: string,
  ) => Promise<boolean>
  togglePaletteFavorite: (id: string) => Promise<void>
  removePalette: (id: string) => Promise<void>
  updatePalette: (
    id: string,
    patch: { title?: string; description?: string; tags?: string[] },
  ) => Promise<boolean>
  movePalette: (id: string, delta: number) => Promise<void>

  /** The loaded collection as a file, and that file back in. See `backupHint` for what "loaded" means. */
  exportBackup: () => Promise<void>
  /** `duplicates` are rows the server already holds (409); `failed` are rows that could not be written. */
  importBackup: (
    text: string,
  ) => Promise<{ favorites: number; palettes: number; duplicates: number; failed: number }>
  /** While a restore is running: how many rows are done out of the file's total, or null when idle. */
  backupImportProgress: { done: number; total: number } | null
  fetchHistory: () => Promise<void>
  clearHistory: () => Promise<void>

  // Modals controls
  openContrastModal: () => void
  closeContrastModal: () => void
  openTokenScaleModal: () => void
  closeTokenScaleModal: () => void
  openColorBlindnessModal: () => void
  closeColorBlindnessModal: () => void
  openCreatePaletteModal: () => void
  closeCreatePaletteModal: () => void
  openExportPaletteModal: (palette: { title: string; colors: string[] }) => void
  closeExportPaletteModal: () => void
  openEditFavorite: (id: string) => void
  closeEditFavorite: () => void
  openEditPalette: (id: string) => void
  closeEditPalette: () => void
}

const DEFAULT_HEX = DEFAULT_SEED_HEX

/** How long the pointer has to rest before the color lands in the history. */
const HISTORY_IDLE_MS = 600

interface HistoryQueue {
  schedule(hex: string, source: ColorHistorySource): void
  /** Forget the last written colour, so clearing the trail lets the same colour be recorded again. */
  forgetLast(): void
  /** Drop the pending timer and remembered colour — used between tests and if the module reloads. */
  dispose(): void
}

/**
 * The pending history write, held outside the store on purpose.
 *
 * A drag of the hue slider calls `setCurrentHex` once per step, and each of those used to POST a row and
 * then GET the whole list back — thirty-one steps measured twenty writes and twenty reads. Nothing in the
 * interface shows a timer, so the schedule lives in its own queue instance rather than in render-visible
 * state, and only the last color of a burst is kept: the intermediate ones were never what the reader meant
 * to pick. Keeping the state inside a factory (instead of module-level variables) means a reload or a test
 * starts from a clean queue without reaching into the module.
 */
function createHistoryQueue(idleMs: number): HistoryQueue {
  let pending: { hex: string; source: ColorHistorySource } | null = null
  let timer: ReturnType<typeof setTimeout> | null = null
  let lastLogged: string | null = null

  return {
    schedule(hex, source) {
      pending = { hex, source }
      if (timer) return

      timer = setTimeout(() => {
        timer = null
        const entry = pending
        pending = null
        if (!entry || entry.hex === lastLogged) return

        lastLogged = entry.hex
        colorApi
          .addHistory(entry.hex, entry.source)
          .then(() => {
            useColorStudioStore.getState().fetchHistory()
          })
          .catch((error: unknown) => {
            // A history row is a convenience trail, not reader data: losing one must not interrupt picking
            // colors. The hex is released so the next change over that color retries rather than being
            // silently remembered as already saved.
            lastLogged = null
            console.debug('[tools/color] history write failed', entry.hex, error)
          })
      }, idleMs)
    },
    forgetLast() {
      lastLogged = null
    },
    dispose() {
      if (timer) clearTimeout(timer)
      timer = null
      pending = null
      lastLogged = null
    },
  }
}

let historyQueue = createHistoryQueue(HISTORY_IDLE_MS)

/** Replaces the queue between tests: a pending timer from one test must not write during the next. */
export function __resetHistoryQueueForTests(): void {
  historyQueue.dispose()
  historyQueue = createHistoryQueue(HISTORY_IDLE_MS)
}

/**
 * Settings PUTs run one after another.
 *
 * Flipping two switches quickly used to send two requests in parallel; whichever answered last replaced
 * the whole settings object, so a slow first answer could undo the second edit. A promise chain keeps the
 * server order equal to the click order.
 */
let settingsWriteChain: Promise<void> = Promise.resolve()

function enqueueSettingsWrite<T>(task: () => Promise<T>): Promise<T> {
  const run = settingsWriteChain.then(task, task)
  settingsWriteChain = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

/** When a row was already saved the server answers 409, which is the row already being there. */
function isConflictError(error: unknown): boolean {
  return (error as { status?: number } | null)?.status === 409
}

/**
 * Backup rows are written a few at a time.
 *
 * A whole backup is up to `COLOR_BACKUP_MAX_ROWS` rows per collection, and sending them one after another
 * left the panel looking frozen for the length of hundreds of round trips. Small batches keep a handful of
 * writes in flight without opening a request per row all at once.
 */
const BACKUP_WRITE_CONCURRENCY = 4

type ReadKey = 'settings' | 'favorites' | 'palettes' | 'history'
const inFlightReads = new Map<ReadKey, Promise<void>>()

/**
 * A read that is already on the wire is shared, not repeated.
 *
 * The app shell and the favourites panel can both ask for the same collection within a frame; the second
 * caller waits on the first request instead of opening another one. Once it settles the next call reads
 * again, so retries and refreshes still reach the server.
 */
function shareInFlight(key: ReadKey, task: () => Promise<void>): Promise<void> {
  const existing = inFlightReads.get(key)
  if (existing) return existing
  const run = task().finally(() => {
    if (inFlightReads.get(key) === run) inFlightReads.delete(key)
  })
  inFlightReads.set(key, run)
  return run
}

/** Drops shared reads between tests: one that never settles in a test must not answer the next test. */
export function __resetColorReadsForTests(): void {
  inFlightReads.clear()
}

/** The list with `id` moved `delta` places, or null when it is already at that end. */
function movedBefore<T extends { id: string }>(list: T[], id: string, delta: number): T[] | null {
  const index = list.findIndex((item) => item.id === id)
  const target = index + delta
  if (index < 0 || target < 0 || target >= list.length) return null
  const next = [...list]
  const row = next[index]!
  next.splice(index, 1)
  next.splice(target, 0, row)
  return next
}

export const useColorStudioStore = create<ColorStudioState>((set, get) => ({
  currentHex: DEFAULT_HEX,
  colorSpaceValues: getColorSpaceValues(DEFAULT_HEX),
  settings: {
    stripHash: false,
    defaultFormat: 'hex',
    defaultUiTab: DEFAULT_UI_TAB,
    autoSaveHistory: true,
    updatedAt: Date.now(),
  },
  traditionalTab: 'chinese',
  colorHuntTagFilter: 'all',

  favorites: [],
  palettes: [],
  history: [],
  isLoadingFavorites: false,
  isLoadingPalettes: false,
  isLoadingHistory: false,
  favoritesLoadFailed: false,
  palettesLoadFailed: false,
  historyLoadFailed: false,
  isGeneratingAiPalette: false,
  isInterpretingColors: false,
  isUploadingPoster: false,

  isContrastModalOpen: false,
  isTokenScaleModalOpen: false,
  isColorBlindnessModalOpen: false,

  isCreatePaletteModalOpen: false,
  isExportPaletteModalOpen: false,
  exportTargetPalette: null,
  backupImportProgress: null,
  editingFavoriteId: null,
  editingPaletteId: null,

  setCurrentHex: (hex: string, source: ColorHistorySource = 'studio') => {
    const norm = normalizeHex(hex, true)
    set({
      currentHex: norm,
      colorSpaceValues: getColorSpaceValues(norm),
    })

    if (get().settings.autoSaveHistory) historyQueue.schedule(norm, source)
  },

  copyText: async (text: string, label: string, preview?: string) => {
    const ok = await writeClipboardText(text)
    useUi.getState().toast(
      ok
        ? { title: t('tools.color.toast.copied', { label, value: preview ?? text }), tone: 'success' }
        : { title: t('tools.color.toast.copy_failed'), tone: 'danger' },
    )
    return ok
  },

  copyColor: async (value: string, label?: string) => {
    const { settings } = get()
    let textToCopy = value

    // If copying hex and stripHash is enabled, remove leading #
    if (value.startsWith('#') && settings.stripHash) {
      textToCopy = value.slice(1)
    }

    const displayLabel = label || t('tools.color.studio.seed_color')
    return get().copyText(textToCopy, displayLabel)
  },

  setTraditionalTab: (tab: 'chinese' | 'nippon') => set({ traditionalTab: tab }),
  setColorHuntTagFilter: (tag: string) => set({ colorHuntTagFilter: tag }),

  generateAiPalette: async (input) => {
    set({ isGeneratingAiPalette: true })
    try {
      const data = await colorApi.generateAiPalette(input)
      if (data.degraded) {
        useUi.getState().toast({
          title: t('tools.color.ai.degraded_notice', {
            reason: t(('tools.color.ai.reason.' + (data.reason ?? 'upstream')) as Parameters<typeof t>[0]),
          }),
          tone: 'warning',
        })
      }
      return data
    } catch (e: unknown) {
      const err = e as Error
      useUi.getState().toast({
        title: err.message || t('tools.color.toast.ai_failed'),
        tone: 'danger',
      })
      return null
    } finally {
      set({ isGeneratingAiPalette: false })
    }
  },

  interpretColors: async (colors, theme) => {
    set({ isInterpretingColors: true })
    try {
      const result = await colorApi.interpretColors(colors, theme)
      useUi.getState().toast({
        title: result.degraded
          ? t('tools.color.image.ai_namer_fallback')
          : t('tools.color.toast.ai_success'),
        tone: result.degraded ? 'warning' : 'success',
      })
      return result
    } catch {
      useUi.getState().toast({ title: t('tools.color.toast.ai_failed'), tone: 'danger' })
      return null
    } finally {
      set({ isInterpretingColors: false })
    }
  },

  uploadPoster: async (dataUrl) => {
    set({ isUploadingPoster: true })
    try {
      return await colorApi.uploadAsset({
        assetType: 'palette_poster',
        fileFormat: 'png',
        data: dataUrl,
      })
    } catch (e: unknown) {
      const err = e as Error
      useUi.getState().toast({
        title: err.message || t('tools.color.poster.save_failed'),
        tone: 'danger',
      })
      return null
    } finally {
      set({ isUploadingPoster: false })
    }
  },

  fetchSettings: () =>
    shareInFlight('settings', async () => {
      try {
        const settings = await colorApi.getSettings()
        set({ settings })
      } catch (error: unknown) {
        // Best effort: without the server copy the studio keeps the local defaults above and stays usable.
        console.debug('[tools/color] settings fetch failed', error)
      }
    }),

  updateSettings: async (partial: Partial<ColorSettings>) => {
    try {
      const updated = await enqueueSettingsWrite(() => colorApi.updateSettings(partial))
      set({ settings: updated })
      useUi.getState().toast({
        title: t('tools.color.toast.settings_updated'),
        tone: 'success',
      })
      return true
    } catch (e: unknown) {
      const err = e as Error
      useUi.getState().toast({
        title: err.message || t('tools.color.toast.settings_update_failed'),
        tone: 'danger',
      })
      return false
    }
  },

  fetchFavorites: () =>
    shareInFlight('favorites', async () => {
      set({ isLoadingFavorites: true })
      try {
        const favorites = await colorApi.listFavorites()
        set({ favorites, isLoadingFavorites: false, favoritesLoadFailed: false })
      } catch {
        // Swallowing the reason silently showed "nothing saved yet" over a failed request, which reads as
        // the collection being gone. The panel names the failure and offers the same fetch again.
        set({ isLoadingFavorites: false, favoritesLoadFailed: true })
      }
    }),

  addFavorite: async (hex: string, name = '', tags: string[] = []) => {
    try {
      const created = await colorApi.createFavorite({ hex, name, tags })
      set((state) => ({ favorites: [created, ...state.favorites] }))
      useUi.getState().toast({
        title: t('tools.color.toast.favorite_added', { hex: created.hex }),
        tone: 'success',
      })
    } catch (e: unknown) {
      const err = e as Error
      useUi.getState().toast({
        title: err.message || t('tools.color.toast.favorite_add_failed'),
        tone: 'danger',
      })
    }
  },

  updateFavorite: async (id: string, patch) => {
    try {
      const updated = await colorApi.updateFavorite(id, patch)
      set((state) => ({ favorites: state.favorites.map((f) => (f.id === id ? updated : f)) }))
      useUi.getState().toast({ title: t('tools.color.toast.favorite_updated'), tone: 'success' })
      return true
    } catch (e: unknown) {
      const err = e as Error
      useUi.getState().toast({
        title: err.message || t('tools.color.toast.favorite_update_failed'),
        tone: 'danger',
      })
      return false
    }
  },

  moveFavorite: async (id: string, delta: number) => {
    const current = get().favorites
    const next = movedBefore(current, id, delta)
    if (!next) return
    // Optimistic: a reorder that waits for the server before it paints looks like the click did nothing.
    set({ favorites: next })
    try {
      set({ favorites: await colorApi.reorderFavorites(next.map((item) => item.id)) })
    } catch {
      set({ favorites: current })
      useUi.getState().toast({ title: t('tools.color.toast.order_save_failed'), tone: 'danger' })
    }
  },

  removeFavorite: async (id: string) => {
    try {
      await colorApi.deleteFavorite(id)
      set((state) => ({ favorites: state.favorites.filter((f) => f.id !== id) }))
      useUi.getState().toast({
        title: t('tools.color.toast.favorite_removed'),
        tone: 'default',
      })
    } catch {
      useUi.getState().toast({
        title: t('tools.color.toast.favorite_remove_failed'),
        tone: 'danger',
      })
    }
  },

  fetchPalettes: () =>
    shareInFlight('palettes', async () => {
      set({ isLoadingPalettes: true })
      try {
        const palettes = await colorApi.listPalettes()
        set({ palettes, isLoadingPalettes: false, palettesLoadFailed: false })
      } catch {
        set({ isLoadingPalettes: false, palettesLoadFailed: true })
      }
    }),

  savePalette: async (
    title: string,
    colors: PaletteColorItem[],
    sourceType: UserColorPalette['sourceType'] = 'custom',
    tags: string[] = [],
    description = '',
  ) => {
    try {
      const created = await colorApi.createPalette({
        title,
        colors,
        sourceType,
        tags,
        description,
        isFavorite: true,
      })
      set((state) => ({ palettes: [created, ...state.palettes] }))
      useUi.getState().toast({
        title: t('tools.color.toast.palette_saved', { title }),
        tone: 'success',
      })
      return true
    } catch (e: unknown) {
      const err = e as Error
      useUi.getState().toast({
        title: err.message || t('tools.color.toast.palette_save_failed'),
        tone: 'danger',
      })
      return false
    }
  },

  updatePalette: async (id, patch) => {
    try {
      const updated = await colorApi.updatePalette(id, patch)
      set((state) => ({ palettes: state.palettes.map((pal) => (pal.id === id ? updated : pal)) }))
      useUi.getState().toast({ title: t('tools.color.toast.palette_updated'), tone: 'success' })
      return true
    } catch (e: unknown) {
      const err = e as Error
      useUi.getState().toast({
        title: err.message || t('tools.color.toast.palette_update_failed'),
        tone: 'danger',
      })
      return false
    }
  },

  movePalette: async (id: string, delta: number) => {
    const current = get().palettes
    const next = movedBefore(current, id, delta)
    if (!next) return
    set({ palettes: next })
    try {
      set({ palettes: await colorApi.reorderPalettes(next.map((item) => item.id)) })
    } catch {
      set({ palettes: current })
      useUi.getState().toast({ title: t('tools.color.toast.order_save_failed'), tone: 'danger' })
    }
  },

  togglePaletteFavorite: async (id: string) => {
    try {
      const updated = await colorApi.togglePaletteFavorite(id)
      set((state) => ({
        palettes: state.palettes.map((p) => (p.id === id ? updated : p)),
      }))
      useUi.getState().toast({
        title: updated.isFavorite
          ? t('tools.color.toast.palette_favorite_added')
          : t('tools.color.toast.palette_favorite_removed'),
        tone: 'default',
      })
    } catch {
      useUi.getState().toast({
        title: t('tools.color.toast.palette_favorite_toggle_failed'),
        tone: 'danger',
      })
    }
  },

  removePalette: async (id: string) => {
    try {
      await colorApi.deletePalette(id)
      set((state) => ({ palettes: state.palettes.filter((p) => p.id !== id) }))
      useUi.getState().toast({
        title: t('tools.color.toast.palette_deleted'),
        tone: 'default',
      })
    } catch {
      useUi.getState().toast({
        title: t('tools.color.toast.palette_delete_failed'),
        tone: 'danger',
      })
    }
  },

  exportBackup: async () => {
    const { favorites, palettes } = get()
    // Loaded on demand: the eleven export builders are only needed when a reader asks for a file.
    const { triggerDownload } = await import('./lib/export-engine')
    const name = `inkstone-colors-${new Date().toISOString().slice(0, 10)}.json`
    triggerDownload(buildColorBackup({ favorites, palettes }), name, 'application/json')
    useUi.getState().toast({
      title: t('tools.color.backup.exported', { favorites: favorites.length, palettes: palettes.length }),
      tone: 'success',
    })
  },

  importBackup: async (text: string) => {
    const backup = parseColorBackup(text)
    if (!backup) {
      throw new Error(t('tools.color.backup.rejected'))
    }

    const total = backup.favorites.length + backup.palettes.length
    let done = 0
    let favorites = 0
    let palettes = 0
    let duplicates = 0
    let failed = 0
    set({ backupImportProgress: { done, total } })

    const track = (write: () => Promise<unknown>, onCreated: () => void) =>
      write()
        .then(onCreated)
        .catch((error: unknown) => {
          if (isConflictError(error)) duplicates++
          else {
            failed++
            console.debug('[tools/color] backup row failed', error)
          }
        })
        .finally(() => {
          done++
          set({ backupImportProgress: { done, total } })
        })

    const jobs = [
      ...backup.favorites.map((row) => () =>
        track(
          () =>
            colorApi.createFavorite({
              id: row.id,
              hex: row.hex,
              name: row.name,
              tags: row.tags,
              note: row.note,
            }),
          () => favorites++,
        ),
      ),
      ...backup.palettes.map((row) => () =>
        track(
          () =>
            colorApi.createPalette({
              id: row.id,
              title: row.title,
              colors: row.colors,
              sourceType: row.sourceType,
              description: row.description,
              tags: row.tags,
              isFavorite: row.isFavorite,
            }),
          () => palettes++,
        ),
      ),
    ]

    try {
      for (let i = 0; i < jobs.length; i += BACKUP_WRITE_CONCURRENCY) {
        await Promise.all(jobs.slice(i, i + BACKUP_WRITE_CONCURRENCY).map((job) => job()))
      }
      await Promise.all([get().fetchFavorites(), get().fetchPalettes()])
    } finally {
      set({ backupImportProgress: null })
    }
    return { favorites, palettes, duplicates, failed }
  },

  fetchHistory: () =>
    shareInFlight('history', async () => {
      set({ isLoadingHistory: true })
      try {
        const history = await colorApi.listHistory(COLOR_HISTORY_WINDOW)
        set({ history, isLoadingHistory: false, historyLoadFailed: false })
      } catch (error: unknown) {
        // A failed read must not pass for an empty trail; the panel names it and offers the same fetch again.
        set({ isLoadingHistory: false, historyLoadFailed: true })
        console.debug('[tools/color] history fetch failed', error)
      }
    }),

  clearHistory: async () => {
    try {
      await colorApi.clearHistory()
      set({ history: [], historyLoadFailed: false })
      // The trail is empty now, so the next color is worth recording even if it was the last one logged.
      historyQueue.forgetLast()
      useUi.getState().toast({
        title: t('tools.color.toast.history_cleared'),
        tone: 'default',
      })
    } catch (error: unknown) {
      // The reader asked for this, so a failure has to be said out loud; the rows stay where they are.
      console.debug('[tools/color] history clear failed', error)
      useUi.getState().toast({
        title: t('tools.color.toast.history_clear_failed'),
        tone: 'danger',
      })
    }
  },

  openContrastModal: () => set({ isContrastModalOpen: true }),
  closeContrastModal: () => set({ isContrastModalOpen: false }),
  openTokenScaleModal: () => set({ isTokenScaleModalOpen: true }),
  closeTokenScaleModal: () => set({ isTokenScaleModalOpen: false }),
  openColorBlindnessModal: () => set({ isColorBlindnessModalOpen: true }),
  closeColorBlindnessModal: () => set({ isColorBlindnessModalOpen: false }),
  openCreatePaletteModal: () => set({ isCreatePaletteModalOpen: true }),
  closeCreatePaletteModal: () => set({ isCreatePaletteModalOpen: false }),
  openExportPaletteModal: (palette) =>
    set({ isExportPaletteModalOpen: true, exportTargetPalette: palette }),
  closeExportPaletteModal: () =>
    set({ isExportPaletteModalOpen: false, exportTargetPalette: null }),

  openEditFavorite: (id: string) => set({ editingFavoriteId: id }),
  closeEditFavorite: () => set({ editingFavoriteId: null }),
  openEditPalette: (id: string) => set({ editingPaletteId: id }),
  closeEditPalette: () => set({ editingPaletteId: null }),
}))
