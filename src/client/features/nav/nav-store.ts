import { create } from 'zustand'
import type { NavBootstrap, NavBatchResult, NavCategory, NavCounts, NavDisplaySettings, NavLink, NavSearchSettings, NavVisit } from '@shared/nav/model'
import { useSession } from '../../store/session'
import { navApi } from './api'
import { clearNavSessionStorage } from './session-storage'
import { clearOfflineCache, isOfflineFailure, queueEntry, readOfflineCache, readOfflineQueue, writeOfflineCache, writeOfflineQueue, type OfflineMutationInput } from './offline'
import { buildOfflineLink, buildOfflineUpdate, replayOfflineQueue, resetOfflineReplay } from './nav-offline-sync'
import { mergeUserUnlocks, requestTokens, trimUnlocks, writeUnlocks, type StoredUnlock } from './nav-unlock-storage'
import { createVisitQueue } from './nav-visit-queue'
import { adjustTotals, collectTags, initialNavState, sortCategories } from './nav-store-state'

export { requestTokens, type StoredUnlock } from './nav-unlock-storage'

export type NavSyncState = 'idle' | 'saving' | 'saved' | 'error'
export type NavStatus = 'loading' | 'ready' | 'error'

interface NavState {
  status: NavStatus
  error: string | null
  categories: NavCategory[]
  links: NavLink[]
  visits: Record<string, NavVisit>
  counts: NavCounts
  tags: string[]
  settings: NavBootstrap['settings']
  sync: NavSyncState
  unlocks: Record<string, StoredUnlock>
  nextOffset: number | null
  loadingMore: boolean
  loadMoreError: string | null
  offlineDiscarded: number
  offlineDiscardError: string | null
  pinnedTotal: number | null
  normalTotal: number | null
  recentLinks: NavLink[]
  frequentLinks: Array<{ link: NavLink; count: number }>
  selectedCategory: string | null
  selectedSubcategory: string | null
  query: string
  load: (force?: boolean) => Promise<void>
  loadMore: () => Promise<void>
  unlock: (categoryId: string, password: string) => Promise<boolean>
  setQuery: (query: string) => void
  selectCategory: (categoryId: string | null, subcategoryId?: string | null) => void
  createCategory: (body: unknown) => Promise<NavCategory>
  updateCategory: (id: string, body: unknown) => Promise<NavCategory>
  deleteCategory: (id: string, fallbackCategoryId: string) => Promise<void>
  reorderCategories: (parentId: string | null, orderedIds: string[]) => Promise<void>
  reorderCategoryGroups: (groups: { parentId: string | null; orderedIds: string[] }[]) => Promise<void>
  createLink: (body: unknown) => Promise<NavLink>
  updateLink: (id: string, body: unknown) => Promise<NavLink>
  deleteLink: (id: string) => Promise<void>
  reorderLinks: (scope: 'pinned' | 'category', orderedIds: string[], categoryId?: string) => Promise<void>
  batch: (body: { action: 'delete' | 'move' | 'rewrite' | 'tags'; ids: string[]; fallbackCategoryId?: string; template?: string; tags?: string[] }) => Promise<NavBatchResult>
  saveDisplay: (value: NavDisplaySettings) => Promise<void>
  saveSearch: (value: NavSearchSettings) => Promise<void>
  saveAiModel: (modelId: string) => Promise<void>
  recordVisit: (link: NavLink) => void
  flushVisits: (keepalive?: boolean) => void
  clearOfflineQueue: () => void
  dismissOfflineDiscarded: () => void
}

interface CacheEntry {
  userId: string
  data: NavBootstrap
}

let cache: CacheEntry | null = null
let listenersInstalled = false
let loadEpoch = 0
let unlockUserId: string | null = null
let loadingMore = false

function currentUserId(): string | null {
  return useSession.getState().user?.id ?? null
}

function installVisitFlush(): void {
  if (listenersInstalled || typeof window === 'undefined') return
  listenersInstalled = true
  const flush = () => useNavStore.getState().flushVisits(true)
  window.addEventListener('pagehide', flush)
  window.addEventListener('online', () => { void useNavStore.getState().load(true) })
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush()
  })
  // The store is a module singleton, so this listener is intentionally never removed; a page is the
  // lifetime of this app and a second one after a full reload starts from a new module graph.
}

function applyBootstrap(data: NavBootstrap, append = false): Partial<NavState> {
  const links = append
    ? [...new Map([...useNavStore.getState().links, ...data.links].map((link) => [link.id, link])).values()]
    : data.links
  return {
    status: 'ready',
    error: null,
    categories: data.categories,
    links,
    visits: { ...(append ? useNavStore.getState().visits : {}), ...data.visits },
    counts: data.counts,
    tags: data.tags ?? [...new Set(links.flatMap((link) => link.tags))].sort(),
    settings: data.settings,
    nextOffset: data.nextOffset ?? null,
    loadMoreError: null,
    pinnedTotal: data.pinnedTotal ?? null,
    normalTotal: data.normalTotal ?? null,
    recentLinks: data.recentLinks ?? [],
    frequentLinks: data.frequentLinks ?? [],
  }
}

const BATCH_CHUNK = 500

const visitQueue = createVisitQueue({
  currentUserId,
  send: (batchId, visits, keepalive) => navApi.visits(batchId, visits, keepalive),
  onStatus: (sync) => useNavStore.setState({ sync }),
  flush: (keepalive) => useNavStore.getState().flushVisits(keepalive),
})

export const useNavStore = create<NavState>((set, get) => {
  const run = async <T>(task: () => Promise<T>): Promise<T> => {
    set({ sync: 'saving' })
    try {
      const result = await task()
      set({ sync: 'saved' })
      setTimeout(() => {
        if (get().sync === 'saved') set({ sync: 'idle' })
      }, 1500)
      return result
    } catch (error) {
      set({ sync: 'error' })
      throw error
    }
  }

  const persistOffline = (user: string, data: NavBootstrap): void => {
    if (data.settings.display.offlineLibrary) writeOfflineCache(user, data)
    else clearOfflineCache(user)
  }

  const fallbackToLocal = (user: string, unlocks: Record<string, StoredUnlock>, error: unknown): void => {
    const offline = readOfflineCache(user)
    if (offline) {
      cache = { userId: user, data: offline }
      set({ ...applyBootstrap(offline), unlocks, status: 'ready', error: 'offline' })
    } else if (cache?.userId === user) {
      set({ status: 'ready', error: 'offline', unlocks })
    } else {
      set({ status: 'error', error: error instanceof Error ? error.message : 'load_failed', unlocks })
    }
  }

  const queueOffline = (user: string, mutation: OfflineMutationInput): void => {
    writeOfflineQueue(user, [...readOfflineQueue(user), queueEntry(mutation)])
    const base = cache?.userId === user ? cache.data : readOfflineCache(user)
    if (base) {
      const state = get()
      writeOfflineCache(user, { ...base, links: state.links, counts: state.counts, visits: state.visits, tags: state.tags })
    }
    set({ sync: 'error' })
  }

  const applyCategoryUpsert = (category: NavCategory): void => {
    const state = get()
    const exists = state.categories.some((item) => item.id === category.id)
    const categories = exists
      ? state.categories.map((item) => item.id === category.id ? category : item)
      : sortCategories([...state.categories, category])
    set({ categories })
  }

  const applyLinkUpsert = (link: NavLink): void => {
    const state = get()
    const existing = state.links.find((item) => item.id === link.id)
    const links = existing
      ? state.links.map((item) => item.id === link.id ? link : item)
      : [...state.links, link]
    const byCategory = { ...state.counts.byCategory }
    let total = state.counts.total
    if (!existing) {
      total += 1
      byCategory[link.categoryId] = (byCategory[link.categoryId] ?? 0) + 1
    } else if (existing.categoryId !== link.categoryId) {
      byCategory[existing.categoryId] = Math.max(0, (byCategory[existing.categoryId] ?? 1) - 1)
      byCategory[link.categoryId] = (byCategory[link.categoryId] ?? 0) + 1
    }
    const tags = collectTags(links)
    const totals = existing && Boolean(existing.pinned) !== link.pinned
      ? adjustTotals(state, existing.pinned, link.pinned)
      : adjustTotals(state, null, existing ? null : link.pinned)
    set({ links, counts: { total, byCategory }, tags, ...totals })
  }

  const applyLinkRemoved = (id: string, existing: NavLink | undefined): void => {
    const state = get()
    const removed = existing ?? state.links.find((item) => item.id === id)
    if (!removed) return
    const links = state.links.filter((item) => item.id !== id)
    const byCategory = {
      ...state.counts.byCategory,
      [removed.categoryId]: Math.max(0, (state.counts.byCategory[removed.categoryId] ?? 1) - 1),
    }
    const totals = adjustTotals(state, removed.pinned, null)
    set({
      links,
      counts: { total: Math.max(0, state.counts.total - 1), byCategory },
      tags: collectTags(links),
      ...totals,
      ...(state.nextOffset !== null ? { nextOffset: Math.max(0, state.nextOffset - 1) } : {}),
    })
  }

  const refresh = async (): Promise<boolean> => {
    const user = currentUserId()
    const epoch = ++loadEpoch
    if (!user) {
      set({ status: 'error', error: 'unauthenticated' })
      return false
    }
    const unlocks = mergeUserUnlocks(user, unlockUserId, get().unlocks)
    unlockUserId = user
    try {
      const data = await navApi.bootstrap(requestTokens(unlocks))
      if (epoch !== loadEpoch || currentUserId() !== user) return true
      cache = { userId: user, data }
      persistOffline(user, data)
      set({ ...applyBootstrap(data), unlocks })
      return true
    } catch (error) {
      if (epoch === loadEpoch && currentUserId() === user) fallbackToLocal(user, unlocks, error)
      return false
    }
  }

  return {
    ...initialNavState(),

    async load(force = false) {
      installVisitFlush()
      const user = currentUserId()
      const epoch = ++loadEpoch
      if (!user) {
        set({ status: 'error', error: 'unauthenticated' })
        return
      }
      const unlocks = mergeUserUnlocks(user, unlockUserId, get().unlocks)
      const tokens = requestTokens(unlocks)
      unlockUserId = user
      let queueFailed = false
      let discarded = 0
      let discardError: string | null = null
      if (!force && cache?.userId === user) {
        set({ ...applyBootstrap(cache.data), unlocks })
      } else {
        set({ status: 'loading', error: null })
      }
      try {
        if ((typeof navigator === 'undefined' || navigator.onLine !== false) && readOfflineQueue(user).length) {
          const replay = await replayOfflineQueue(user, tokens, force)
          queueFailed = !replay.done
          discarded = replay.discarded
          discardError = replay.discardError
        }
        const data = await navApi.bootstrap(tokens)
        if (epoch !== loadEpoch || currentUserId() !== user) return
        cache = { userId: user, data }
        persistOffline(user, data)
        set({
          ...applyBootstrap(data),
          unlocks,
          ...(queueFailed ? { error: 'offline_queue' } : {}),
          ...(discarded ? { offlineDiscarded: discarded, offlineDiscardError: discardError } : {}),
        })
      } catch (error) {
        if (epoch !== loadEpoch || currentUserId() !== user) return
        fallbackToLocal(user, unlocks, error)
      }
    },

    async loadMore() {
      const offset = get().nextOffset
      const user = currentUserId()
      if (offset === null || !user || loadingMore) return
      const epoch = loadEpoch
      loadingMore = true
      set({ loadingMore: true, loadMoreError: null })
      try {
        const data = await navApi.bootstrap(requestTokens(get().unlocks), offset)
        if (epoch !== loadEpoch || currentUserId() !== user) return
        set(applyBootstrap(data, true))
      } catch (error) {
        if (epoch === loadEpoch && currentUserId() === user) {
          set({ loadMoreError: error instanceof Error ? error.message : 'load_failed' })
        }
      } finally {
        loadingMore = false
        if (epoch === loadEpoch && currentUserId() === user) set({ loadingMore: false })
      }
    },

    async unlock(categoryId, password) {
      const user = currentUserId()
      if (!user) throw new Error('unauthenticated')
      const { token, expiresAt } = await run(() => navApi.unlockCategory(categoryId, password))
      // Trimmed on write as well as on read, so the store can never hold more than the server reads back.
      const unlocks = trimUnlocks({ ...get().unlocks, [categoryId]: { token, expiresAt } })
      unlockUserId = user
      writeUnlocks(user, unlocks)
      set({ unlocks })
      return refresh()
    },

    setQuery(query) {
      set({ query })
    },

    selectCategory(categoryId, subcategoryId = null) {
      set({ selectedCategory: categoryId, selectedSubcategory: subcategoryId })
    },

    async createCategory(body) {
      const { category } = await run(() => navApi.createCategory(body, requestTokens(get().unlocks)))
      applyCategoryUpsert(category)
      return category
    },

    async updateCategory(id, body) {
      const { category } = await run(() => navApi.updateCategory(id, body, requestTokens(get().unlocks)))
      applyCategoryUpsert(category)
      return category
    },

    async deleteCategory(id, fallbackCategoryId) {
      await run(() => navApi.deleteCategory(id, fallbackCategoryId, requestTokens(get().unlocks)))
      const state = get()
      const removedIds = new Set(state.categories.filter((category) => category.id === id || category.parentId === id).map((category) => category.id))
      const byCategory = { ...state.counts.byCategory }
      for (const removedId of removedIds) {
        byCategory[fallbackCategoryId] = (byCategory[fallbackCategoryId] ?? 0) + (byCategory[removedId] ?? 0)
        delete byCategory[removedId]
      }
      const links = state.links.map((link) => removedIds.has(link.categoryId) ? { ...link, categoryId: fallbackCategoryId } : link)
      const selectionCleared = state.selectedCategory !== null && removedIds.has(state.selectedCategory)
        || state.selectedSubcategory !== null && removedIds.has(state.selectedSubcategory)
      set({
        categories: state.categories.filter((category) => !removedIds.has(category.id)),
        links,
        counts: { ...state.counts, byCategory },
        ...(selectionCleared ? { selectedCategory: null, selectedSubcategory: null } : {}),
      })
    },

    async reorderCategories(parentId, orderedIds) {
      await run(() => navApi.orderCategories(parentId, orderedIds, requestTokens(get().unlocks)))
      const order = new Map(orderedIds.map((id, index) => [id, index]))
      set({
        categories: sortCategories(get().categories.map((category) => {
          if ((category.parentId ?? null) !== (parentId ?? null)) return category
          const orderIndex = order.get(category.id)
          return orderIndex === undefined ? category : { ...category, sortOrder: orderIndex }
        })),
      })
    },

    async reorderCategoryGroups(groups) {
      const byParent = new Map<string, { parentId: string | null; orderedIds: string[] }>()
      for (const group of groups) {
        byParent.set(group.parentId ?? '', { parentId: group.parentId ?? null, orderedIds: [...new Set(group.orderedIds)] })
      }
      const normalized = [...byParent.values()].filter((group) => group.orderedIds.length > 0)
      if (!normalized.length) return
      const unlocks = requestTokens(get().unlocks)
      await run(() => navApi.orderCategoryGroups(normalized, unlocks))
      const next = new Map(get().categories.map((category) => [category.id, category]))
      for (const group of normalized) {
        const order = new Map(group.orderedIds.map((id, index) => [id, index]))
        for (const category of [...next.values()]) {
          if ((category.parentId ?? null) !== group.parentId) continue
          const orderIndex = order.get(category.id)
          if (orderIndex !== undefined) next.set(category.id, { ...category, sortOrder: orderIndex })
        }
      }
      set({ categories: sortCategories([...next.values()]) })
    },

    async createLink(body) {
      const user = currentUserId()
      if (!user) throw new Error('unauthenticated')
      let link: NavLink
      try {
        ({ link } = await run(() => navApi.createLink(body, requestTokens(get().unlocks))))
      } catch (error) {
        if (!get().settings.display.offlineLibrary || !isOfflineFailure(error)) throw error
        const built = buildOfflineLink(body, get())
        if (!built) throw error
        applyLinkUpsert(built.link)
        queueOffline(user, built.mutation)
        return built.link
      }
      applyLinkUpsert(link)
      return link
    },

    async updateLink(id, body) {
      const user = currentUserId()
      if (!user) throw new Error('unauthenticated')
      let link: NavLink
      try {
        ({ link } = await run(() => navApi.updateLink(id, body, requestTokens(get().unlocks))))
      } catch (error) {
        if (!get().settings.display.offlineLibrary || !isOfflineFailure(error)) throw error
        const built = buildOfflineUpdate(id, body, get())
        if (!built) throw error
        applyLinkUpsert(built.link)
        queueOffline(user, built.mutation)
        return built.link
      }
      applyLinkUpsert(link)
      return link
    },

    async deleteLink(id) {
      const user = currentUserId()
      if (!user) throw new Error('unauthenticated')
      const existing = get().links.find((item) => item.id === id)
      try {
        await run(() => navApi.deleteLink(id, requestTokens(get().unlocks)))
      } catch (error) {
        if (!get().settings.display.offlineLibrary || !isOfflineFailure(error)) throw error
        if (!existing) throw error
        applyLinkRemoved(id, existing)
        queueOffline(user, { kind: 'delete', id })
        return
      }
      applyLinkRemoved(id, existing)
    },

    async reorderLinks(scope, orderedIds, categoryId) {
      await run(() => navApi.orderLinks({ scope, categoryId, orderedIds }, requestTokens(get().unlocks)))
      const order = new Map(orderedIds.map((id, index) => [id, index]))
      set({
        links: get().links.map((link) => {
          const index = order.get(link.id)
          if (index === undefined) return link
          if (scope === 'pinned') return link.pinned ? { ...link, pinnedOrder: index } : link
          return link.categoryId === categoryId && !link.pinned ? { ...link, sortOrder: index } : link
        }),
      })
    },

    async batch(body) {
      const unlocks = requestTokens(get().unlocks)
      let result: NavBatchResult
      try {
        result = await run(async () => {
          if (body.action === 'delete') {
            let deleted = 0
            const failed: string[] = []
            for (let index = 0; index < body.ids.length; index += BATCH_CHUNK) {
              const page = await navApi.batch({ ...body, ids: body.ids.slice(index, index + BATCH_CHUNK) }, unlocks)
              if (!('deleted' in page)) throw new Error('Unexpected batch response')
              deleted += page.deleted
              failed.push(...page.failed)
            }
            return { deleted, failed }
          }
          if (body.action === 'move') {
            let moved = 0
            const failed: string[] = []
            for (let index = 0; index < body.ids.length; index += BATCH_CHUNK) {
              const page = await navApi.batch({ ...body, ids: body.ids.slice(index, index + BATCH_CHUNK) }, unlocks)
              if (!('moved' in page)) throw new Error('Unexpected batch response')
              moved += page.moved
              failed.push(...page.failed)
            }
            return { moved, failed }
          }
          if (body.action === 'tags') {
            const tagged: string[] = []
            const failed: string[] = []
            for (let index = 0; index < body.ids.length; index += BATCH_CHUNK) {
              const page = await navApi.batch({ ...body, ids: body.ids.slice(index, index + BATCH_CHUNK) }, unlocks)
              if (!('tagged' in page)) throw new Error('Unexpected batch response')
              tagged.push(...page.tagged)
              failed.push(...page.failed)
            }
            return { tagged, failed }
          }
          const updated: Array<{ id: string; url: string }> = []
          const failed: Array<{ id: string; error: string }> = []
          for (let index = 0; index < body.ids.length; index += BATCH_CHUNK) {
            const page = await navApi.batch({ ...body, ids: body.ids.slice(index, index + BATCH_CHUNK) }, unlocks)
            if (!('updated' in page)) throw new Error('Unexpected batch response')
            updated.push(...page.updated)
            failed.push(...page.failed)
          }
          return { updated, failed }
        })
      } catch (error) {
        await get().load(true)
        throw error
      }
      await get().load(true)
      return result
    },

    async saveDisplay(value) {
      await run(() => navApi.saveSettings('display', value))
      set({ settings: { ...get().settings, display: value } })
      const user = currentUserId()
      if (user && !value.offlineLibrary) clearOfflineCache(user)
      else if (user && cache?.userId === user) {
        const data = { ...cache.data, settings: { ...cache.data.settings, display: value } }
        cache = { userId: user, data }
        writeOfflineCache(user, data)
      }
    },

    async saveSearch(value) {
      await run(() => navApi.saveSettings('search', value))
      set({ settings: { ...get().settings, search: value } })
    },

    async saveAiModel(modelId) {
      const value = { modelId }
      await run(() => navApi.saveSettings('ai', value))
      set({ settings: { ...get().settings, ai: value } })
    },

    recordVisit(link) {
      if (!visitQueue.record(link.id)) return
      const previous = get().visits[link.id] ?? { lastVisitedAt: 0, visitCount: 0 }
      set({ visits: { ...get().visits, [link.id]: { lastVisitedAt: Date.now(), visitCount: previous.visitCount + 1 } } })
    },

    flushVisits(keepalive = false) {
      visitQueue.flush(keepalive)
    },

    clearOfflineQueue() {
      const user = currentUserId()
      if (!user) return
      writeOfflineQueue(user, [])
      set({ offlineDiscarded: 0, offlineDiscardError: null, ...(get().error === 'offline_queue' ? { error: null } : {}) })
    },

    dismissOfflineDiscarded() {
      set({ offlineDiscarded: 0, offlineDiscardError: null })
    },
  }
})

export function clearNavSessionState(): void {
  // One sweep, shared with the shell's session-cleared listener: whichever path signs the reader out, the
  // same prefixes leave the same way.
  clearNavSessionStorage()
  loadEpoch += 1
  unlockUserId = null
  visitQueue.reset()
  cache = null
  resetOfflineReplay()
  useNavStore.setState(initialNavState())
}

if (typeof window !== 'undefined') {
  // While the feature is loaded it cleans its own memory; the shell's static handler is what reaches
  // storage when navigation was never opened. Both are idempotent, and neither waits on a chunk the
  // other is still fetching.
  window.addEventListener('inkstone:session-cleared', () => clearNavSessionState())
}
