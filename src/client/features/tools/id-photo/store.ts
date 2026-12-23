import { create } from 'zustand'
import { useSession } from '../../../store/session'
import { PRINT_SHEET_PRESETS } from '@shared/tools/id-photo/presets'
import { BUILTIN_ID_PHOTO_SPECS } from '@shared/tools/id-photo/specs'
import { IdPhotoOptionsPatchSchema } from '@shared/tools/id-photo/schemas'
import type {
  IdPhotoAdjustOptions,
  IdPhotoExportFormat,
  IdPhotoSpec,
  IdPhotoUserSettings,
  PrintSheetOptions,
} from '@shared/tools/id-photo/types'
import {
  deleteCustomSpec as deleteCustomSpecRequest,
  getIdPhotoSettings,
  listCustomSpecs,
  updateCustomSpec,
  updateIdPhotoSettings,
} from './api'
import {
  clearDraft as clearStoredDraft,
  draftSource,
  loadDraft,
  readDraftMeta,
  saveDraft,
  type IdPhotoDraftMeta,
} from './draft-store'
import { defaultCompareIds, toggleCompareId } from './compare/compare-model'
import {
  panCrop,
  panPercent,
  percentToCrop,
  rotatedBounds,
  zoomPercentOf,
  type CropRect,
  type Size,
} from './engine/framing'

export type IdPhotoOptionsTab = 'spec' | 'color' | 'framing' | 'retouch' | 'attire'

export interface HeadBoxRatios {
  x: number
  y: number
  width: number
  height: number
}

const MAX_WORKING_EDGE = 2048
let activeImageLoad = 0

export function planSourceResize(width: number, height: number): { width: number; height: number } | null {
  const longest = Math.max(width, height)
  if (!(longest > MAX_WORKING_EDGE) || !(width > 0) || !(height > 0)) return null
  const ratio = MAX_WORKING_EDGE / longest
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
  }
}

function clampCropFn(rect: CropRect, layer: Size): CropRect {
  return {
    cropX: Math.min(layer.width - rect.cropWidth, Math.max(0, rect.cropX)),
    cropY: Math.min(layer.height - rect.cropHeight, Math.max(0, rect.cropY)),
    cropWidth: rect.cropWidth,
    cropHeight: rect.cropHeight,
  }
}

function cropRectOf(adjustOptions: IdPhotoAdjustOptions, layer: Size): CropRect | null {
  const { cropX, cropY, cropWidth, cropHeight } = adjustOptions
  if (cropX === undefined || cropY === undefined || !cropWidth || !cropHeight) return null
  return clampCropFn({ cropX, cropY, cropWidth, cropHeight }, layer)
}

function downscale(image: HTMLImageElement, width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height
  const ctx = canvas.getContext('2d')
  if (!ctx) {
    throw new Error('Canvas 2D context unavailable while preparing the working image')
  }
  ctx.drawImage(image, 0, 0, width, height)
  return canvas
}

interface LoadedWorkingImage {
  working: HTMLImageElement | HTMLCanvasElement
  sourceSize: Size
  workingSize: Size
}

function loadWorkingImage(src: string): Promise<LoadedWorkingImage | null> {
  return new Promise((resolve) => {
    const img = new Image()
    img.onload = () => {
      try {
        const plan = planSourceResize(img.naturalWidth, img.naturalHeight)
        const working = plan ? downscale(img, plan.width, plan.height) : img
        resolve({
          working,
          sourceSize: { width: img.naturalWidth, height: img.naturalHeight },
          workingSize: { width: working.width, height: working.height },
        })
      } catch {
        resolve(null)
      }
    }
    img.onerror = () => resolve(null)
    img.src = src
  })
}

export const DEFAULT_ADJUST_OPTIONS: IdPhotoAdjustOptions = {
  specId: 'cn_one_inch',
  bgColor: '#ffffff',
  bgType: 'solid',
  feathering: 10,
  brightness: 0,
  contrast: 0,
  smoothness: 0,
  whitening: 0,
  sharpness: 0,
  attireId: undefined,
  attireScale: 1.0,
  attireOffsetX: 0,
  attireOffsetY: 0,
  cropX: undefined,
  cropY: undefined,
  cropWidth: undefined,
  cropHeight: undefined,
  rotation: 0,
}

const PAPER_SIZES = PRINT_SHEET_PRESETS.map((preset) => preset.id)

const EXPORT_FORMATS: readonly IdPhotoExportFormat[] = ['jpg', 'jpeg', 'png', 'webp']
const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/

export const DEFAULT_PRINT_OPTIONS: PrintSheetOptions = {
  paperSize: '6inch',
  orientation: 'portrait',
  gapMm: 2,
  marginMm: 4,
  showCropMarks: true,
  dpi: 300,
}

export interface IdPhotoExportResult {
  bytes: number
  format: IdPhotoExportFormat
  targetKb?: number
  exceededTarget: boolean
  widthPx?: number
  heightPx?: number
  /** Set when the export ran; compliance ignores a measurement from another input state. */
  fingerprint?: string
}

export type IdPhotoRenderMode = 'source' | 'archived'

export type LoadArchivedResult = 'ok' | 'spec_missing' | 'invalid_options' | 'decode_failed'

export interface IdPhotoState {
  // Navigation & Tabs
  activeOptionsTab: IdPhotoOptionsTab
  setActiveOptionsTab: (tab: IdPhotoOptionsTab) => void
  optionsAccordionOpen: boolean
  toggleOptionsAccordion: () => void

  // Image Source
  imageSrc: string | null
  originalImageSrc: string | null
  imageElement: HTMLImageElement | HTMLCanvasElement | null
  sourceSize: { width: number; height: number } | null
  workingSize: Size | null
  /** `archived` means the loaded bitmap is an already processed cloud portrait. */
  renderMode: IdPhotoRenderMode
  framingLayer: () => Size | null
  cropRect: () => CropRect | null
  headBox: HeadBoxRatios | null
  setHeadBox: (box: HeadBoxRatios | null) => void
  cropPercents: () => { zoom: number; x: number; y: number } | null
  setCropPercents: (zoom: number, x: number, y: number) => void
  panByRatio: (dx: number, dy: number) => void
  resetCrop: () => void
  setImageSrc: (src: string | null) => Promise<boolean>
  loadArchivedRecord: (input: {
    src: string
    specId: string
    optionsJson: string
    bgColor: string
  }) => Promise<LoadArchivedResult>

  // Spec Selection
  selectedSpecId: string
  customSpecs: IdPhotoSpec[]
  userSettings: IdPhotoUserSettings | null
  compareSpecIds: string[] | null
  toggleCompareSpec: (specId: string) => 'none' | 'min' | 'max'
  resetCompareSpecs: () => void
  setSelectedSpecId: (specId: string) => void
  getActiveSpec: () => IdPhotoSpec
  loadCustomSpecs: () => Promise<void>
  loadPreferences: () => Promise<void>
  loadUserSettings: () => Promise<IdPhotoUserSettings>
  saveUserSettings: (patch: Partial<Omit<IdPhotoUserSettings, 'userId' | 'updatedAt'>>) => Promise<IdPhotoUserSettings>
  toggleCustomSpecFavorite: (specId: string) => Promise<void>
  deleteCustomSpec: (specId: string) => Promise<{
    resetSelected: boolean
    resetDefault: boolean
    defaultUpdateFailed: boolean
  }>
  applyUserSettings: (settings: IdPhotoUserSettings) => void

  // Adjust Options
  adjustOptions: IdPhotoAdjustOptions
  setAdjustOptions: (patch: Partial<IdPhotoAdjustOptions>) => void
  setBgColor: (color: string, isGradient?: boolean, endColor?: string) => void
  resetAdjustOptions: () => void
  rotateImage: (deltaDegrees: number) => void

  // Print Sheet Options
  printOptions: PrintSheetOptions
  setPrintOptions: (patch: Partial<PrintSheetOptions>) => void

  // Export Settings
  exportFormat: IdPhotoExportFormat
  setExportFormat: (format: IdPhotoExportFormat) => void
  targetMaxKb: number | undefined
  setTargetMaxKb: (kb: number | undefined) => void

  lastExport: IdPhotoExportResult | null
  setLastExport: (result: IdPhotoExportResult | null) => void

  // View toggles
  guidesVisible: boolean
  toggleGuides: () => void
  draftMeta: IdPhotoDraftMeta | null
  draftStatus: 'idle' | 'pending' | 'saved' | 'too_large' | 'failed'
  draftOwnerId: string | null
  refreshDraftMeta: () => void
  clearDraft: () => Promise<void>
  restoreDraft: () => Promise<boolean>
  resetForUserChange: () => void
  fullscreenModalOpen: boolean
  setFullscreenModalOpen: (open: boolean) => void
  customSpecModalOpen: boolean
  setCustomSpecModalOpen: (open: boolean) => void
}

export const useIdPhotoStore = create<IdPhotoState>((set, get) => ({
  activeOptionsTab: 'spec',
  setActiveOptionsTab: (activeOptionsTab) => set({ activeOptionsTab }),
  optionsAccordionOpen: true,
  toggleOptionsAccordion: () => set((s) => ({ optionsAccordionOpen: !s.optionsAccordionOpen })),

  imageSrc: null,
  originalImageSrc: null,
  imageElement: null,
  sourceSize: null,
  setImageSrc: (src) => {
    const loadId = ++activeImageLoad
    const uncrop = (options: IdPhotoAdjustOptions): IdPhotoAdjustOptions => ({
      ...options,
      cropX: undefined,
      cropY: undefined,
      cropWidth: undefined,
      cropHeight: undefined,
    })
    clearDraftTimer()
    if (!src) {
      const scope = draftScope()
      set((s) => ({
        imageSrc: null,
        originalImageSrc: null,
        imageElement: null,
        sourceSize: null,
        workingSize: null,
        lastExport: null,
        headBox: null,
        draftMeta: null,
        draftStatus: 'idle',
        draftOwnerId: null,
        adjustOptions: uncrop(s.adjustOptions),
      }))
      return clearStoredDraft(scope)
        .catch(() => {
          // The local draft is already gone from memory; a blocked IndexedDB must not keep the portrait loaded.
          set({ draftStatus: 'failed' })
        })
        .then(() => false)
    }
    const ownerId = draftScope()
    return loadWorkingImage(src).then((loaded) => {
      if (loadId !== activeImageLoad || !loaded) return false
      set((s) => ({
        imageSrc: src,
        originalImageSrc: src,
        imageElement: loaded.working,
        sourceSize: loaded.sourceSize,
        workingSize: loaded.workingSize,
        lastExport: null,
        headBox: null,
        renderMode: 'source',
        draftOwnerId: ownerId,
        adjustOptions: uncrop(s.adjustOptions),
      }))
      return true
    })
  },

  renderMode: 'source',
  loadArchivedRecord: async ({ src, specId, optionsJson, bgColor }) => {
    let raw: unknown
    try {
      raw = JSON.parse(optionsJson)
    } catch {
      return 'invalid_options'
    }
    const parsed = IdPhotoOptionsPatchSchema.safeParse(raw)
    if (!parsed.success) return 'invalid_options'

    const loadId = ++activeImageLoad
    const loaded = await loadWorkingImage(src)
    if (loadId !== activeImageLoad || !loaded) return 'decode_failed'

    const { customSpecs, selectedSpecId } = get()
    const specExists = (id: string) =>
      customSpecs.some((spec) => spec.id === id) || BUILTIN_ID_PHOTO_SPECS.some((spec) => spec.id === id)
    const specMissing = !specExists(specId)
    const fallbackSpecId = specExists(selectedSpecId) ? selectedSpecId : BUILTIN_ID_PHOTO_SPECS[0].id
    const nextSpecId = specMissing ? fallbackSpecId : specId
    const safeBg = HEX_COLOR.test(bgColor)
      ? bgColor
      : parsed.data.bgColor && HEX_COLOR.test(parsed.data.bgColor)
        ? parsed.data.bgColor
        : DEFAULT_ADJUST_OPTIONS.bgColor
    const preservedCrop = {
      ...(parsed.data.cropX !== undefined ? { cropX: parsed.data.cropX } : {}),
      ...(parsed.data.cropY !== undefined ? { cropY: parsed.data.cropY } : {}),
      ...(parsed.data.cropWidth !== undefined ? { cropWidth: parsed.data.cropWidth } : {}),
      ...(parsed.data.cropHeight !== undefined ? { cropHeight: parsed.data.cropHeight } : {}),
    }

    clearDraftTimer()
    set({
      imageSrc: src,
      originalImageSrc: src,
      imageElement: loaded.working,
      sourceSize: loaded.sourceSize,
      workingSize: loaded.workingSize,
      selectedSpecId: nextSpecId,
      lastExport: null,
      headBox: null,
      renderMode: 'archived',
      draftOwnerId: draftScope(),
      draftMeta: readDraftMeta(draftScope()),
      draftStatus: 'idle',
      adjustOptions: {
        ...DEFAULT_ADJUST_OPTIONS,
        specId: nextSpecId,
        bgColor: safeBg,
        ...preservedCrop,
      },
    })
    return specMissing ? 'spec_missing' : 'ok'
  },

  selectedSpecId: 'cn_one_inch',
  customSpecs: [],
  userSettings: null,
  setSelectedSpecId: (selectedSpecId) => {
    const spec =
      get().customSpecs.find((s) => s.id === selectedSpecId) ??
      BUILTIN_ID_PHOTO_SPECS.find((s) => s.id === selectedSpecId)

    set((s) => ({
      selectedSpecId,
      targetMaxKb: spec?.fileSizeMaxKb,
      adjustOptions: {
        ...s.adjustOptions,
        specId: selectedSpecId,
        cropX: undefined,
        cropY: undefined,
        cropWidth: undefined,
        cropHeight: undefined,
      },
    }))
  },

  getActiveSpec: () => {
    const { selectedSpecId, customSpecs } = get()
    const custom = customSpecs.find((s) => s.id === selectedSpecId)
    if (custom) return custom
    const builtin = BUILTIN_ID_PHOTO_SPECS.find((s) => s.id === selectedSpecId)
    return builtin ?? BUILTIN_ID_PHOTO_SPECS[0]
  },

  workingSize: null,

  headBox: null,
  setHeadBox: (headBox) => set({ headBox }),

  framingLayer: () => {
    const { workingSize, adjustOptions } = get()
    if (!workingSize) return null
    return rotatedBounds(workingSize.width, workingSize.height, adjustOptions.rotation ?? 0)
  },

  cropRect: () => {
    const layer = get().framingLayer()
    if (!layer) return null
    const manual = cropRectOf(get().adjustOptions, layer)
    if (manual) return manual
    const spec = get().getActiveSpec()
    return percentToCrop(layer, spec.widthPx / spec.heightPx, 0, 50, 50)
  },

  cropPercents: () => {
    const layer = get().framingLayer()
    if (!layer) return null
    const rect = cropRectOf(get().adjustOptions, layer)
    if (!rect) return { zoom: 0, x: 50, y: 50 }
    return { zoom: zoomPercentOf(rect, layer, rect.cropWidth / rect.cropHeight), ...panPercent(rect, layer) }
  },

  panByRatio: (dx, dy) => {
    const layer = get().framingLayer()
    const rect = get().cropRect()
    if (!layer || !rect) return
    set((s) => ({ adjustOptions: { ...s.adjustOptions, ...panCrop(rect, layer, dx * rect.cropWidth, dy * rect.cropHeight) } }))
  },

  setCropPercents: (zoom, x, y) =>
    set((s) => {
      const layer = s.framingLayer()
      if (!layer) return s
      const rect = percentToCrop(layer, s.getActiveSpec().widthPx / s.getActiveSpec().heightPx, zoom, x, y)
      return { adjustOptions: { ...s.adjustOptions, ...rect } }
    }),

  resetCrop: () =>
    set((s) => ({
      adjustOptions: {
        ...s.adjustOptions,
        cropX: undefined,
        cropY: undefined,
        cropWidth: undefined,
        cropHeight: undefined,
      },
    })),

  compareSpecIds: null,

  toggleCompareSpec: (specId) => {
    const { compareSpecIds, selectedSpecId, customSpecs } = get()
    const current = compareSpecIds ?? defaultCompareIds(selectedSpecId, [...customSpecs, ...BUILTIN_ID_PHOTO_SPECS])
    const next = toggleCompareId(current, specId)
    if (next.refused !== 'none') return next.refused
    set({ compareSpecIds: next.ids })
    return 'none'
  },

  resetCompareSpecs: () => set({ compareSpecIds: null }),

  loadCustomSpecs: async () => {
    const specs = await listCustomSpecs()
    set({ customSpecs: Array.isArray(specs) ? specs : [] })
  },

  loadPreferences: async () => {
    const settings = await get().loadUserSettings()
    get().applyUserSettings(settings)
  },

  loadUserSettings: async () => {
    const settings = await getIdPhotoSettings()
    set({ userSettings: settings })
    return settings
  },

  saveUserSettings: async (patch) => {
    const updated = await updateIdPhotoSettings(patch)
    set({ userSettings: updated })
    get().applyUserSettings(updated)
    return updated
  },

  toggleCustomSpecFavorite: async (specId) => {
    const target = get().customSpecs.find((spec) => spec.id === specId)
    if (!target) return
    await updateCustomSpec(specId, { isFavorite: !target.isFavorite })
    await get().loadCustomSpecs()
  },

  deleteCustomSpec: async (specId) => {
    await deleteCustomSpecRequest(specId)
    await get().loadCustomSpecs()
    let resetSelected = false
    let resetDefault = false
    let defaultUpdateFailed = false
    if (get().selectedSpecId === specId) {
      get().setSelectedSpecId(BUILTIN_ID_PHOTO_SPECS[0].id)
      resetSelected = true
    }
    if (get().userSettings?.defaultSpecId === specId) {
      try {
        const updated = await updateIdPhotoSettings({ defaultSpecId: BUILTIN_ID_PHOTO_SPECS[0].id })
        set({ userSettings: updated })
        if (!get().imageSrc) get().applyUserSettings(updated)
        resetDefault = true
      } catch {
        // The custom spec is already deleted; report the stale default so the view can warn instead of claiming success.
        defaultUpdateFailed = true
      }
    }
    return { resetSelected, resetDefault, defaultUpdateFailed }
  },

  applyUserSettings: (settings) =>
    set((s) => {
      if (s.imageSrc) return { userSettings: settings }
      const knownSpec = [
        ...s.customSpecs,
        ...BUILTIN_ID_PHOTO_SPECS,
      ].some((spec) => spec.id === settings.defaultSpecId)
      const selectedSpecId = knownSpec ? settings.defaultSpecId : s.selectedSpecId
      const selectedSpec =
        s.customSpecs.find((spec) => spec.id === selectedSpecId) ??
        BUILTIN_ID_PHOTO_SPECS.find((spec) => spec.id === selectedSpecId)
      const bgColor = HEX_COLOR.test(settings.defaultBgColor)
        ? settings.defaultBgColor
        : s.adjustOptions.bgColor
      const defaultFormat = settings.defaultExportFormat as IdPhotoExportFormat
      const exportFormat = EXPORT_FORMATS.includes(defaultFormat) ? defaultFormat : s.exportFormat
      const paperSize = PAPER_SIZES.includes(settings.printPaperSize)
        ? settings.printPaperSize
        : s.printOptions.paperSize

      return {
        userSettings: settings,
        selectedSpecId,
        targetMaxKb: selectedSpec?.fileSizeMaxKb,
        adjustOptions: { ...s.adjustOptions, specId: selectedSpecId, bgColor },
        exportFormat,
        printOptions: { ...s.printOptions, paperSize },
      }
    }),

  adjustOptions: { ...DEFAULT_ADJUST_OPTIONS },
  setAdjustOptions: (patch) =>
    set((s) => ({
      adjustOptions: { ...s.adjustOptions, ...patch },
    })),

  setBgColor: (bgColor, isGradient = false, endColor) =>
    set((s) => ({
      adjustOptions: {
        ...s.adjustOptions,
        bgColor,
        bgType: isGradient ? 'gradient' : 'solid',
        bgGradientEndColor: endColor,
      },
    })),

  resetAdjustOptions: () =>
    set((s) => ({
      adjustOptions: {
        ...DEFAULT_ADJUST_OPTIONS,
        specId: s.selectedSpecId,
      },
    })),

  rotateImage: (delta) =>
    set((s) => {
      const current = s.adjustOptions.rotation ?? 0
      const next = (current + delta + 360) % 360
      return {
        adjustOptions: {
          ...s.adjustOptions,
          rotation: next,
          cropX: undefined,
          cropY: undefined,
          cropWidth: undefined,
          cropHeight: undefined,
        },
      }
    }),

  printOptions: { ...DEFAULT_PRINT_OPTIONS },
  setPrintOptions: (patch) =>
    set((s) => ({
      printOptions: { ...s.printOptions, ...patch },
    })),

  lastExport: null,
  setLastExport: (lastExport) => set({ lastExport }),

  exportFormat: 'jpg',
  setExportFormat: (exportFormat) => set({ exportFormat }),
  targetMaxKb: undefined,
  setTargetMaxKb: (targetMaxKb) => set({ targetMaxKb }),

  guidesVisible: true,
  toggleGuides: () => set((s) => ({ guidesVisible: !s.guidesVisible })),
  fullscreenModalOpen: false,
  setFullscreenModalOpen: (fullscreenModalOpen) => set({ fullscreenModalOpen }),
  customSpecModalOpen: false,
  setCustomSpecModalOpen: (customSpecModalOpen) => set({ customSpecModalOpen }),

  draftMeta: null,
  draftStatus: 'idle',
  draftOwnerId: null,
  refreshDraftMeta: () => set({ draftMeta: readDraftMeta(draftScope()) }),
  clearDraft: async () => {
    clearDraftTimer()
    await clearStoredDraft(draftScope())
    set({ draftMeta: null, draftStatus: 'idle' })
  },
  restoreDraft: async () => {
    clearDraftTimer()
    const draft = await loadDraft(draftScope())
    if (!draft) {
      set({ draftMeta: null })
      return false
    }
    if (!(await get().setImageSrc(draft.src))) return false
    const known = [...get().customSpecs, ...BUILTIN_ID_PHOTO_SPECS].some((spec) => spec.id === draft.specId)
    const parsed = IdPhotoOptionsPatchSchema.safeParse(draft.options)
    const safeOptions = parsed.success ? parsed.data : {}
    set((s) => ({
      adjustOptions: {
        ...s.adjustOptions,
        ...safeOptions,
        ...(known ? { specId: draft.specId } : { specId: s.selectedSpecId }),
      },
      ...(known ? { selectedSpecId: draft.specId } : {}),
      draftStatus: 'saved',
    }))
    return true
  },
  resetForUserChange: () => {
    clearDraftTimer()
    set((s) => ({
      imageSrc: null,
      originalImageSrc: null,
      imageElement: null,
      sourceSize: null,
      workingSize: null,
      lastExport: null,
      headBox: null,
      renderMode: 'source',
      draftMeta: readDraftMeta(draftScope()),
      draftStatus: 'idle',
      draftOwnerId: null,
      adjustOptions: {
        ...s.adjustOptions,
        cropX: undefined,
        cropY: undefined,
        cropWidth: undefined,
        cropHeight: undefined,
      },
    }))
  },
}))

const DRAFT_DEBOUNCE_MS = 1200

function draftScope(): string {
  return useSession.getState().user?.id ?? ''
}

let draftTimer: ReturnType<typeof setTimeout> | null = null

function clearDraftTimer(): void {
  if (draftTimer) clearTimeout(draftTimer)
  draftTimer = null
}

function writeDraftNow(expectedScope: string): void {
  draftTimer = null
  const state = useIdPhotoStore.getState()
  if (state.draftOwnerId !== expectedScope || draftScope() !== expectedScope) return
  const src = draftSource(state.imageSrc)
  if (!src) return
  void saveDraft({ src, specId: state.selectedSpecId, options: state.adjustOptions, scope: expectedScope })
    .then((result) => {
      const current = useIdPhotoStore.getState()
      if (current.draftOwnerId !== expectedScope || draftScope() !== expectedScope) return
      if (result.ok) {
        current.refreshDraftMeta()
        useIdPhotoStore.setState({ draftStatus: 'saved' })
      } else {
        useIdPhotoStore.setState({ draftStatus: 'too_large' })
      }
    })
    .catch(() => {
      const current = useIdPhotoStore.getState()
      if (current.draftOwnerId !== expectedScope || draftScope() !== expectedScope) return
      // A draft is a convenience, so a device whose storage refuses does not break the studio.
      useIdPhotoStore.setState({ draftStatus: 'failed' })
    })
}

useIdPhotoStore.subscribe((state, previous) => {
  if (
    state.draftOwnerId !== previous.draftOwnerId
  ) {
    clearDraftTimer()
  }
  if (
    state.adjustOptions !== previous.adjustOptions ||
    state.selectedSpecId !== previous.selectedSpecId ||
    state.exportFormat !== previous.exportFormat ||
    state.targetMaxKb !== previous.targetMaxKb
  ) {
    if (state.lastExport !== null) useIdPhotoStore.setState({ lastExport: null })
  }
  if (state.imageSrc === previous.imageSrc && state.adjustOptions === previous.adjustOptions && state.selectedSpecId === previous.selectedSpecId) return
  if (!state.imageSrc) {
    clearDraftTimer()
    if (state.draftStatus !== 'idle' && state.draftStatus !== 'failed') {
      useIdPhotoStore.setState({ draftStatus: 'idle' })
    }
    return
  }
  if (!draftSource(state.imageSrc)) {
    clearDraftTimer()
    if (state.draftStatus !== 'idle') useIdPhotoStore.setState({ draftStatus: 'idle' })
    return
  }
  const ownerId = state.draftOwnerId
  if (ownerId === null || ownerId !== draftScope()) return
  useIdPhotoStore.setState({ draftStatus: 'pending' })
  clearDraftTimer()
  draftTimer = setTimeout(() => writeDraftNow(ownerId), DRAFT_DEBOUNCE_MS)
})

let lastDraftSessionUser: string | undefined
useSession.subscribe((session) => {
  const userId = session.user?.id ?? ''
  if (lastDraftSessionUser === undefined) {
    lastDraftSessionUser = userId
    return
  }
  if (userId === lastDraftSessionUser) return
  lastDraftSessionUser = userId
  useIdPhotoStore.getState().resetForUserChange()
})
