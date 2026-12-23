/**
 * Zustand store for Short Links client state and UI workflow.
 */

import { create } from 'zustand'
import { BREAKDOWN_PAGE_SIZE } from '@shared/tools/shortlinks/types'
import type {
  AnalyticsBounds,
  BreakdownPage,
  BundleStats,
  ClickStats,
  DashboardStats,
  HeatmapData,
  ShortLink,
  ShortLinkBundle,
  ShortlinkApiKey,
  ShortlinkBackup,
  ShortlinksSettings,
  TimelineData,
  TimelineRange,
} from '@shared/tools/shortlinks/types'
import { shortlinksApi } from './api'
import { useUiStore } from '../../../lib/ui-store'

export interface LinksFilter {
  search: string
  status: 'all' | 'active' | 'disabled'
  page: number
  pageSize: number
  sortBy: 'created_at' | 'clicks'
  sortOrder: 'asc' | 'desc'
  bundleId?: number
  tag?: string
}

export interface ShortlinksStoreState {
  // Dashboard
  dashboardStats: DashboardStats | null
  dashboardRange: TimelineRange
  loadingDashboard: boolean
  fetchDashboard: (range?: TimelineRange, bounds?: AnalyticsBounds) => Promise<void>

  // Links List
  links: ShortLink[]
  totalLinks: number
  loadingLinks: boolean
  filter: LinksFilter
  setFilter: (patch: Partial<LinksFilter>) => void
  fetchLinks: () => Promise<void>

  // Link Detail & Analytics
  activeLinkId: number | null
  activeLink: ShortLink | null
  activeLinkStats: ClickStats | null
  activeLinkTimeline: TimelineData | null
  activeLinkHeatmap: HeatmapData | null
  activeTimelineRange: TimelineRange
  customRange: AnalyticsBounds | null
  loadingDetail: boolean
  selectLink: (id: number | null) => Promise<void>
  setTimelineRange: (range: TimelineRange) => Promise<void>
  setCustomRange: (bounds: AnalyticsBounds | null) => Promise<void>
  refreshActiveLink: () => Promise<void>

  // Bundles
  bundles: ShortLinkBundle[]
  loadingBundles: boolean
  activeBundleId: number | null
  activeBundleLinks: ShortLink[]
  activeBundleStats: BundleStats | null
  loadingBundleDetail: boolean
  fetchBundles: () => Promise<void>
  selectBundle: (id: number | null) => Promise<void>

  // Settings, API Keys, Backups
  settings: ShortlinksSettings | null
  apiKeys: ShortlinkApiKey[]
  backups: ShortlinkBackup[]
  loadingSettings: boolean
  fetchSettings: () => Promise<void>
  fetchApiKeys: () => Promise<void>
  fetchBackups: () => Promise<void>

  // Breakdown Modal state
  breakdownModalOpen: boolean
  breakdownDimension: string | null
  breakdownPage: BreakdownPage | null
  breakdownSearch: string
  loadingBreakdown: boolean
  loadingMoreBreakdown: boolean
  openBreakdown: (dimension: string) => Promise<void>
  setBreakdownSearch: (search: string) => Promise<void>
  loadMoreBreakdown: () => Promise<void>
  closeBreakdown: () => void

  // Modals
  createModalOpen: boolean
  setCreateModalOpen: (open: boolean) => void

  editModalOpen: boolean
  editingLink: ShortLink | null
  openEditModal: (link: ShortLink) => void
  closeEditModal: () => void

  addSlugModalOpen: boolean
  addSlugLinkId: number | null
  openAddSlugModal: (linkId: number) => void
  closeAddSlugModal: () => void

  qrModalOpen: boolean
  qrLink: ShortLink | null
  openQrModal: (link: ShortLink) => void
  closeQrModal: () => void

  bundleModalOpen: boolean
  editingBundle: ShortLinkBundle | null
  openBundleModal: (bundle?: ShortLinkBundle | null) => void
  closeBundleModal: () => void

  manageBundleLinksModalOpen: boolean
  setManageBundleLinksModalOpen: (open: boolean) => void

  importModalOpen: boolean
  setImportModalOpen: (open: boolean) => void
}

export const useShortlinksStore = create<ShortlinksStoreState>((set, get) => {
  // Per-store async coordination: every request family gets an epoch so a slow response from an old
  // selection cannot overwrite the newer one, and duplicate bundle/settings fetches share one run.
  let linksRequestSeq = 0
  let detailRequestSeq = 0
  let dashboardRequestSeq = 0
  let bundleRequestSeq = 0
  let breakdownRequestSeq = 0
  let timelineSeeded = false
  let linksFetchTimer: ReturnType<typeof setTimeout> | null = null
  let bundlesInFlight: Promise<void> | null = null
  let settingsInFlight: Promise<void> | null = null

  const scheduleLinksFetch = (fetch: () => Promise<void>): void => {
    if (linksFetchTimer) clearTimeout(linksFetchTimer)
    linksFetchTimer = setTimeout(() => {
      linksFetchTimer = null
      void fetch()
    }, 250)
  }

  const detailQuery = () => {
    const { activeTimelineRange, customRange } = get()
    return customRange
      ? { range: 'all' as const, bounds: customRange }
      : { range: activeTimelineRange, bounds: undefined }
  }

  return {
    // Dashboard
    dashboardStats: null,
    dashboardRange: '30d',
    loadingDashboard: false,
    fetchDashboard: async (range, bounds) => {
      const seq = ++dashboardRequestSeq
      const nextRange = range ?? get().dashboardRange
      if (range) set({ dashboardRange: range })
      set({ loadingDashboard: true })
      try {
        const stats = await shortlinksApi.getDashboard(nextRange, bounds)
        if (seq !== dashboardRequestSeq) return
        set({ dashboardStats: stats })
      } catch (e) {
        if (seq !== dashboardRequestSeq) return
        useUiStore.getState().toast((e as Error).message, 'error')
      } finally {
        if (seq === dashboardRequestSeq) set({ loadingDashboard: false })
      }
    },

    // Links List
    links: [],
    totalLinks: 0,
    loadingLinks: false,
    filter: {
      search: '',
      status: 'all',
      page: 1,
      pageSize: 20,
      sortBy: 'created_at',
      sortOrder: 'desc',
    },
    setFilter: (patch) => {
      set((state) => ({ filter: { ...state.filter, ...patch } }))
      // A keystroke in the search or tag box is debounced; every other filter change fetches at once.
      if (patch.search !== undefined || patch.tag !== undefined) scheduleLinksFetch(get().fetchLinks)
      else void get().fetchLinks()
    },
    fetchLinks: async () => {
      const seq = ++linksRequestSeq
      set({ loadingLinks: true })
      const { filter } = get()
      try {
        const res = await shortlinksApi.getLinks({
          limit: filter.pageSize,
          offset: (filter.page - 1) * filter.pageSize,
          search: filter.search || undefined,
          status: filter.status,
          tag: filter.tag || undefined,
          sort_by: filter.sortBy,
          sort_order: filter.sortOrder,
          bundle_id: filter.bundleId,
        })
        if (seq !== linksRequestSeq) return
        set({ links: res.items, totalLinks: res.total })
      } catch (e) {
        if (seq !== linksRequestSeq) return
        useUiStore.getState().toast((e as Error).message, 'error')
      } finally {
        if (seq === linksRequestSeq) set({ loadingLinks: false })
      }
    },

    // Link Detail & Analytics
    activeLinkId: null,
    activeLink: null,
    activeLinkStats: null,
    activeLinkTimeline: null,
    activeLinkHeatmap: null,
    activeTimelineRange: '30d',
    customRange: null,
    loadingDetail: false,

    selectLink: async (id: number | null) => {
      detailRequestSeq++
      set({
        activeLinkId: id,
        activeLink: null,
        activeLinkStats: null,
        activeLinkTimeline: null,
        activeLinkHeatmap: null,
        customRange: null,
      })
      if (id === null) {
        set({ loadingDetail: false })
        return
      }
      await get().refreshActiveLink()
    },

    setTimelineRange: async (range: TimelineRange) => {
      const seq = ++detailRequestSeq
      set({ activeTimelineRange: range, customRange: null })
      const { activeLinkId } = get()
      if (!activeLinkId) return
      set({ loadingDetail: true })
      try {
        const [stats, timeline, heatmap] = await Promise.all([
          shortlinksApi.getLinkStats(activeLinkId, range),
          shortlinksApi.getLinkTimeline(activeLinkId, range),
          shortlinksApi.getLinkHeatmap(activeLinkId, range),
        ])
        if (seq !== detailRequestSeq || get().activeLinkId !== activeLinkId) return
        set({ activeLinkStats: stats, activeLinkTimeline: timeline, activeLinkHeatmap: heatmap })
      } catch (e) {
        if (seq !== detailRequestSeq) return
        useUiStore.getState().toast((e as Error).message, 'error')
      } finally {
        if (seq === detailRequestSeq) set({ loadingDetail: false })
      }
    },

    setCustomRange: async (bounds: AnalyticsBounds | null) => {
      const seq = ++detailRequestSeq
      set({ customRange: bounds })
      const { activeLinkId } = get()
      if (!activeLinkId || !bounds) return
      set({ loadingDetail: true })
      try {
        const [stats, timeline, heatmap] = await Promise.all([
          shortlinksApi.getLinkStats(activeLinkId, 'all', bounds),
          shortlinksApi.getLinkTimeline(activeLinkId, 'all', bounds),
          shortlinksApi.getLinkHeatmap(activeLinkId, 'all', bounds),
        ])
        if (seq !== detailRequestSeq || get().activeLinkId !== activeLinkId) return
        set({ activeLinkStats: stats, activeLinkTimeline: timeline, activeLinkHeatmap: heatmap })
      } catch (e) {
        if (seq !== detailRequestSeq) return
        useUiStore.getState().toast((e as Error).message, 'error')
      } finally {
        if (seq === detailRequestSeq) set({ loadingDetail: false })
      }
    },

    refreshActiveLink: async () => {
      const { activeLinkId } = get()
      if (!activeLinkId) return
      const seq = ++detailRequestSeq
      const { range, bounds } = detailQuery()
      set({ loadingDetail: true })
      try {
        const [link, stats, timeline, heatmap] = await Promise.all([
          shortlinksApi.getLink(activeLinkId),
          shortlinksApi.getLinkStats(activeLinkId, range, bounds),
          shortlinksApi.getLinkTimeline(activeLinkId, range, bounds),
          shortlinksApi.getLinkHeatmap(activeLinkId, range, bounds),
        ])
        if (seq !== detailRequestSeq || get().activeLinkId !== activeLinkId) return
        set({ activeLink: link, activeLinkStats: stats, activeLinkTimeline: timeline, activeLinkHeatmap: heatmap })
      } catch (e) {
        if (seq !== detailRequestSeq) return
        useUiStore.getState().toast((e as Error).message, 'error')
      } finally {
        if (seq === detailRequestSeq) set({ loadingDetail: false })
      }
    },

    // Bundles
    bundles: [],
    loadingBundles: false,
    activeBundleId: null,
    activeBundleLinks: [],
    activeBundleStats: null,
    loadingBundleDetail: false,

    fetchBundles: async () => {
      if (bundlesInFlight) return bundlesInFlight
      const run = (async () => {
        set({ loadingBundles: true })
        try {
          const bundles = await shortlinksApi.getBundles()
          set({ bundles })
        } catch (e) {
          useUiStore.getState().toast((e as Error).message, 'error')
        } finally {
          set({ loadingBundles: false })
        }
      })()
      bundlesInFlight = run
      try {
        await run
      } finally {
        bundlesInFlight = null
      }
    },

    selectBundle: async (id: number | null) => {
      const seq = ++bundleRequestSeq
      set({ activeBundleId: id })
      if (id === null) {
        set({ activeBundleLinks: [], activeBundleStats: null, loadingBundleDetail: false })
        return
      }
      set({ loadingBundleDetail: true })
      try {
        const [links, stats] = await Promise.all([
          shortlinksApi.getBundleLinks(id),
          shortlinksApi.getBundleStats(id, get().activeTimelineRange),
        ])
        if (seq !== bundleRequestSeq || get().activeBundleId !== id) return
        set({ activeBundleLinks: links, activeBundleStats: stats })
      } catch (e) {
        if (seq !== bundleRequestSeq) return
        useUiStore.getState().toast((e as Error).message, 'error')
      } finally {
        if (seq === bundleRequestSeq) set({ loadingBundleDetail: false })
      }
    },

    // Settings, API Keys, Backups
    settings: null,
    apiKeys: [],
    backups: [],
    loadingSettings: false,

    fetchSettings: async () => {
      if (settingsInFlight) return settingsInFlight
      const run = (async () => {
        set({ loadingSettings: true })
        try {
          const settings = await shortlinksApi.getSettings()
          set((state) => {
            if (timelineSeeded) return { settings }
            timelineSeeded = true
            return {
              settings,
              activeTimelineRange: settings.default_range,
              dashboardRange: settings.default_range,
            }
          })
        } catch (e) {
          useUiStore.getState().toast((e as Error).message, 'error')
        } finally {
          set({ loadingSettings: false })
        }
      })()
      settingsInFlight = run
      try {
        await run
      } finally {
        settingsInFlight = null
      }
    },

    fetchApiKeys: async () => {
      try {
        const keys = await shortlinksApi.getApiKeys()
        set({ apiKeys: keys })
      } catch (e) {
        useUiStore.getState().toast((e as Error).message, 'error')
      }
    },

    fetchBackups: async () => {
      try {
        const backups = await shortlinksApi.getBackups()
        set({ backups })
      } catch (e) {
        useUiStore.getState().toast((e as Error).message, 'error')
      }
    },

    // Breakdown
    breakdownModalOpen: false,
    breakdownDimension: null,
    breakdownPage: null,
    breakdownSearch: '',
    loadingBreakdown: false,
    loadingMoreBreakdown: false,

    openBreakdown: async (dimension: string) => {
      const { activeLinkId } = get()
      if (!activeLinkId) return
      breakdownRequestSeq++
      set({
        breakdownModalOpen: true,
        breakdownDimension: dimension,
        breakdownSearch: '',
        // A search typed against one dimension must not narrow the next one.
        breakdownPage: null,
      })
      await get().setBreakdownSearch('')
    },

    setBreakdownSearch: async (search: string) => {
      const { activeLinkId, breakdownDimension } = get()
      if (!activeLinkId || !breakdownDimension) return
      const seq = ++breakdownRequestSeq
      const { range, bounds } = detailQuery()
      set({ breakdownSearch: search, loadingBreakdown: true })
      try {
        const page = await shortlinksApi.getLinkBreakdown(activeLinkId, {
          dimension: breakdownDimension,
          range,
          bounds,
          limit: BREAKDOWN_PAGE_SIZE,
          offset: 0,
          search: search.trim() || undefined,
        })
        if (seq !== breakdownRequestSeq) return
        set({ breakdownPage: page })
      } catch (e) {
        if (seq !== breakdownRequestSeq) return
        useUiStore.getState().toast((e as Error).message, 'error')
      } finally {
        if (seq === breakdownRequestSeq) set({ loadingBreakdown: false })
      }
    },

    loadMoreBreakdown: async () => {
      const { activeLinkId, breakdownDimension, breakdownPage, breakdownSearch } = get()
      if (!activeLinkId || !breakdownDimension || !breakdownPage?.has_more) return
      const seq = breakdownRequestSeq
      const { range, bounds } = detailQuery()
      set({ loadingMoreBreakdown: true })
      try {
        const next = await shortlinksApi.getLinkBreakdown(activeLinkId, {
          dimension: breakdownDimension,
          range,
          bounds,
          limit: BREAKDOWN_PAGE_SIZE,
          offset: breakdownPage.items.length,
          search: breakdownSearch.trim() || undefined,
        })
        if (seq !== breakdownRequestSeq) return
        const current = get().breakdownPage
        if (!current) return
        set({ breakdownPage: { ...next, items: [...current.items, ...next.items] } })
      } catch (e) {
        if (seq !== breakdownRequestSeq) return
        useUiStore.getState().toast((e as Error).message, 'error')
      } finally {
        if (seq === breakdownRequestSeq) set({ loadingMoreBreakdown: false })
      }
    },

    closeBreakdown: () => {
      breakdownRequestSeq++
      set({ breakdownModalOpen: false, breakdownDimension: null, breakdownPage: null, breakdownSearch: '' })
    },

    // Modals
    createModalOpen: false,
    setCreateModalOpen: (open) => set({ createModalOpen: open }),

    editModalOpen: false,
    editingLink: null,
    openEditModal: (link) => set({ editModalOpen: true, editingLink: link }),
    closeEditModal: () => set({ editModalOpen: false, editingLink: null }),

    addSlugModalOpen: false,
    addSlugLinkId: null,
    openAddSlugModal: (linkId) => set({ addSlugModalOpen: true, addSlugLinkId: linkId }),
    closeAddSlugModal: () => set({ addSlugModalOpen: false, addSlugLinkId: null }),

    qrModalOpen: false,
    qrLink: null,
    openQrModal: (link) => set({ qrModalOpen: true, qrLink: link }),
    closeQrModal: () => set({ qrModalOpen: false, qrLink: null }),

    bundleModalOpen: false,
    editingBundle: null,
    openBundleModal: (bundle) => set({ bundleModalOpen: true, editingBundle: bundle ?? null }),
    closeBundleModal: () => set({ bundleModalOpen: false, editingBundle: null }),

    manageBundleLinksModalOpen: false,
    setManageBundleLinksModalOpen: (open) => set({ manageBundleLinksModalOpen: open }),

    importModalOpen: false,
    setImportModalOpen: (open) => set({ importModalOpen: open }),
  }
})