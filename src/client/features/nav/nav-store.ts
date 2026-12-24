import { create } from 'zustand'
import type {
  NavBootstrap,
  NavBatchResult,
  NavCategory,
  NavCounts,
  NavDisplaySettings,
  NavLink,
  NavSearchSettings,
  NavVisit,
} from '@shared/nav/model'
import { DEFAULT_NAV_SETTINGS, NAV_LIMITS, newNavId, normalizeLinkUrl, normalizeNavTags } from '@shared/nav/model'
import { ApiError } from '../../lib/api'
import { useSession } from '../../store/session'
import { navApi } from './api'
import { clearNavSessionStorage } from './session-storage'
import { clearOfflineCache, isOfflineFailure, isRetryableOfflineError, queueEntry, readOfflineCache, readOfflineQueue, writeOfflineCache, writeOfflineQueue, type OfflineMutationInput } from './offline'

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

/** A persisted unlock, with the expiry the server answered with so a stale entry can be dropped on read. */
export interface StoredUnlock {
  token: string
  expiresAt: number
}

let cache: CacheEntry | null = null
let visitTimer: ReturnType<typeof setTimeout> | null = null
let pendingVisits = new Map<string, number>()
let pendingVisitBatchId: string | null = null
let listenersInstalled = false
let loadEpoch = 0
let visitEpoch = 0
let unlockUserId: string | null = null
let visitUserId: string | null = null
let loadingMore = false
let offlineReplay: { userId: string; promise: Promise<OfflineReplayResult> } | null = null

interface OfflineReplayResult {
  done: boolean
  discarded: number
  discardError: string | null
}

function currentUserId(): string | null {
  return useSession.getState().user?.id ?? null
}

function newVisitBatchId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') return crypto.randomUUID()
  return `visit-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
}

function unlockKey(userId: string): string {
  return `inkstone.nav.unlocks.${userId}`
}

/**
 * The unlocks to keep, newest first and no more than the server will accept.
 *
 * `parseUnlockTokens` answers a longer list by taking the first `NAV_LIMITS.unlockTokens` entries, so a
 * client that stores more silently loses the ones it just granted — the folder reads as unlocked, shows no
 * lock, and then lists nothing. Trimming here keeps the store and the server agreeing on which twenty.
 */
function trimUnlocks(entries: Record<string, StoredUnlock>): Record<string, StoredUnlock> {
  const sorted = Object.entries(entries).sort((left, right) => right[1].expiresAt - left[1].expiresAt)
  return Object.fromEntries(sorted.slice(0, NAV_LIMITS.unlockTokens))
}

function readUnlocks(userId: string): Record<string, StoredUnlock> {
  if (typeof window === 'undefined') return {}
  try {
    const raw = window.sessionStorage.getItem(unlockKey(userId))
    const parsed = raw ? JSON.parse(raw) as unknown : null
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const now = Date.now()
    const out: Record<string, StoredUnlock> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      // A token the server has already expired still reads as unlocked on this client, which is how a
      // protected folder ends up looking empty rather than locked.
      if (!value || typeof value !== 'object') continue
      const entry = value as { token?: unknown; expiresAt?: unknown }
      if (typeof entry.token !== 'string' || typeof entry.expiresAt !== 'number') continue
      if (entry.expiresAt <= now) continue
      out[key] = { token: entry.token, expiresAt: entry.expiresAt }
    }
    return trimUnlocks(out)
  } catch (error) {
    console.warn('[inkstone] Navigation unlocks could not be read:', error)
    return {}
  }
}

function writeUnlocks(userId: string, unlocks: Record<string, StoredUnlock>): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(unlockKey(userId), JSON.stringify(unlocks))
  } catch (error) {
    console.warn('[inkstone] Navigation unlocks could not be persisted:', error)
  }
}

/** The header value: at most the newest `NAV_LIMITS.unlockTokens` tokens, matching what is in the store. */
export function requestTokens(unlocks: Record<string, StoredUnlock>): string[] {
  return Object.values(unlocks)
    .sort((left, right) => right.expiresAt - left.expiresAt)
    .slice(0, NAV_LIMITS.unlockTokens)
    .map((entry) => entry.token)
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

/** Next position after the largest value in a collection, without spreading a large array into Math.max. */
function nextOrder(links: readonly NavLink[], pick: (link: NavLink) => number): number {
  let max = -1
  for (const link of links) {
    const value = pick(link)
    if (value > max) max = value
  }
  return max + 1
}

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

  const replayOffline = (user: string, unlocks: string[], ignoreBackoff: boolean): Promise<OfflineReplayResult> => {
    if (offlineReplay?.userId === user) return offlineReplay.promise
    const promise = (async (): Promise<OfflineReplayResult> => {
      const queue = readOfflineQueue(user)
      const remaining: typeof queue = []
      let discarded = 0
      let discardError: string | null = null
      const now = Date.now()
      for (const mutation of queue) {
        if (!ignoreBackoff && mutation.nextAttemptAt && mutation.nextAttemptAt > now) {
          remaining.push(mutation)
          continue
        }
        try {
          if (mutation.kind === 'create') await navApi.createLink(mutation.body, unlocks)
          else if (mutation.kind === 'update') await navApi.updateLink(mutation.id, mutation.body, unlocks)
          else await navApi.deleteLink(mutation.id, unlocks)
        } catch (error) {
          if (mutation.kind === 'delete' && error instanceof ApiError && error.status === 404) continue
          if (isRetryableOfflineError(error)) {
            const attempts = mutation.attempts + 1
            remaining.push({
              ...mutation,
              attempts,
              lastError: error instanceof Error ? error.message : String(error),
              nextAttemptAt: Date.now() + Math.min(60_000 * 2 ** (attempts - 1), 30 * 60_000),
            })
            continue
          }
          discarded += 1
          discardError = error instanceof Error ? error.message : String(error)
        }
      }
      writeOfflineQueue(user, remaining)
      return { done: remaining.length === 0, discarded, discardError }
    })()
    offlineReplay = { userId: user, promise }
    void promise.then(
      () => { if (offlineReplay?.promise === promise) offlineReplay = null },
      () => { if (offlineReplay?.promise === promise) offlineReplay = null },
    )
    return promise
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

  const sortCategories = (categories: NavCategory[]): NavCategory[] =>
    [...categories].sort((left, right) =>
      Number(Boolean(left.parentId)) - Number(Boolean(right.parentId))
      || left.sortOrder - right.sortOrder
      || left.createdAt - right.createdAt)

  const applyCategoryUpsert = (category: NavCategory): void => {
    const state = get()
    const exists = state.categories.some((item) => item.id === category.id)
    const categories = exists
      ? state.categories.map((item) => item.id === category.id ? category : item)
      : sortCategories([...state.categories, category])
    set({ categories })
  }

  const adjustTotals = (state: NavState, pinnedBefore: boolean | null, pinnedAfter: boolean | null): Pick<NavState, 'pinnedTotal' | 'normalTotal'> => {
    const { pinnedTotal, normalTotal } = state
    let nextPinned = pinnedTotal
    let nextNormal = normalTotal
    if (pinnedBefore !== null && pinnedTotal !== null && normalTotal !== null) {
      if (pinnedBefore) nextPinned = Math.max(0, pinnedTotal - 1)
      else nextNormal = Math.max(0, normalTotal - 1)
    }
    if (pinnedAfter !== null && nextPinned !== null && nextNormal !== null) {
      if (pinnedAfter) nextPinned += 1
      else nextNormal += 1
    }
    return { pinnedTotal: nextPinned, normalTotal: nextNormal }
  }

  const collectTags = (links: NavLink[]): string[] =>
    [...new Set(links.flatMap((link) => link.tags))].sort((left, right) => left.localeCompare(right))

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
    const now = Date.now()
    const current = unlockUserId === user
      ? Object.fromEntries(Object.entries(get().unlocks).filter(([, entry]) => entry.expiresAt > now))
      : {}
    const unlocks = { ...current, ...readUnlocks(user) }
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
    status: 'loading',
    error: null,
    categories: [],
    links: [],
    visits: {},
    counts: { total: 0, byCategory: {} },
    tags: [],
    settings: DEFAULT_NAV_SETTINGS,
    sync: 'idle',
    unlocks: {},
    nextOffset: null,
    loadingMore: false,
    loadMoreError: null,
    offlineDiscarded: 0,
    offlineDiscardError: null,
    pinnedTotal: null,
    normalTotal: null,
    recentLinks: [],
    frequentLinks: [],
    selectedCategory: null,
    selectedSubcategory: null,
    query: '',

    async load(force = false) {
      installVisitFlush()
      const user = currentUserId()
      const epoch = ++loadEpoch
      if (!user) {
        set({ status: 'error', error: 'unauthenticated' })
        return
      }
      const now = Date.now()
      const current = unlockUserId === user
        ? Object.fromEntries(Object.entries(get().unlocks).filter(([, entry]) => entry.expiresAt > now))
        : {}
      const unlocks = { ...current, ...readUnlocks(user) }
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
          const replay = await replayOffline(user, tokens, force)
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
        const data = body as Record<string, unknown>
        const title = typeof data.title === 'string' ? data.title.trim() : ''
        const url = typeof data.url === 'string' ? normalizeLinkUrl(data.url) : null
        const categoryId = typeof data.categoryId === 'string' ? data.categoryId : ''
        if (!title || !url || !get().categories.some((category) => category.id === categoryId)) throw error
        const now = Date.now()
        const pinned = data.pinned === true
        link = {
          id: newNavId(), title, url, categoryId,
          icon: typeof data.icon === 'string' ? data.icon : null,
          description: typeof data.description === 'string' ? data.description : null,
          tags: normalizeNavTags(Array.isArray(data.tags) ? data.tags.filter((tag): tag is string => typeof tag === 'string') : []),
          pinned,
          pinnedOrder: pinned ? nextOrder(get().links.filter((item) => item.pinned), (item) => item.pinnedOrder) : 0,
          sortOrder: nextOrder(get().links.filter((item) => item.categoryId === categoryId), (item) => item.sortOrder),
          createdAt: now,
          updatedAt: now,
        }
        applyLinkUpsert(link)
        queueOffline(user, { kind: 'create', body: { ...data, id: link.id, title, url, tags: link.tags } })
        return link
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
        const existing = get().links.find((item) => item.id === id)
        if (!existing) throw error
        const data = body as Record<string, unknown>
        const patch: Partial<NavLink> = {}
        if (typeof data.title === 'string') patch.title = data.title.trim()
        if (typeof data.url === 'string') {
          const url = normalizeLinkUrl(data.url)
          if (!url) throw error
          patch.url = url
        }
        if (typeof data.icon === 'string' || data.icon === null) patch.icon = data.icon
        if (typeof data.description === 'string' || data.description === null) patch.description = data.description
        if (Array.isArray(data.tags)) patch.tags = normalizeNavTags(data.tags.filter((tag): tag is string => typeof tag === 'string'))
        if (typeof data.categoryId === 'string') {
          if (!get().categories.some((category) => category.id === data.categoryId)) throw error
          patch.categoryId = data.categoryId
        }
        if (typeof data.pinned === 'boolean') patch.pinned = data.pinned
        link = { ...existing, ...patch, updatedAt: Date.now() }
        if (patch.categoryId && patch.categoryId !== existing.categoryId) link.sortOrder = nextOrder(get().links.filter((item) => item.categoryId === link.categoryId), (item) => item.sortOrder)
        if (patch.pinned === true && !existing.pinned) link.pinnedOrder = nextOrder(get().links.filter((item) => item.pinned), (item) => item.pinnedOrder)
        if (patch.pinned === false) link.pinnedOrder = 0
        applyLinkUpsert(link)
        queueOffline(user, { kind: 'update', id, body: patch })
        return link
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
      const user = currentUserId()
      if (!user) return
      if (visitUserId && visitUserId !== user) {
        visitEpoch += 1
        pendingVisits = new Map()
      }
      visitUserId = user
      const previous = get().visits[link.id] ?? { lastVisitedAt: 0, visitCount: 0 }
      const next = { lastVisitedAt: Date.now(), visitCount: previous.visitCount + 1 }
      set({ visits: { ...get().visits, [link.id]: next } })
      pendingVisits.set(link.id, (pendingVisits.get(link.id) ?? 0) + 1)
      if (visitTimer) clearTimeout(visitTimer)
      visitTimer = setTimeout(() => get().flushVisits(false), 2000)
    },

    flushVisits(keepalive = false) {
      if (visitTimer) {
        clearTimeout(visitTimer)
        visitTimer = null
      }
      const user = visitUserId ?? currentUserId()
      const epoch = visitEpoch
      if (!user || !pendingVisits.size) return
      const visits = [...pendingVisits].map(([linkId, count]) => ({ linkId, count }))
      pendingVisits = new Map()
      const batchId = pendingVisitBatchId ?? (pendingVisitBatchId = newVisitBatchId())
      void navApi.visits(batchId, visits, keepalive).then(() => {
        if (pendingVisitBatchId === batchId) pendingVisitBatchId = null
        if (epoch === visitEpoch && currentUserId() === user) set({ sync: 'saved' })
      }).catch((error) => {
        if (epoch !== visitEpoch || currentUserId() !== user) return
        for (const visit of visits) pendingVisits.set(visit.linkId, (pendingVisits.get(visit.linkId) ?? 0) + visit.count)
        set({ sync: 'error' })
        console.warn('[inkstone] Navigation visit sync failed; retrying', error instanceof Error ? error.message : error)
        if (!visitTimer) visitTimer = setTimeout(() => get().flushVisits(false), 5000)
      })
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
  visitEpoch += 1
  unlockUserId = null
  visitUserId = null
  if (visitTimer) clearTimeout(visitTimer)
  visitTimer = null
  pendingVisits = new Map()
  pendingVisitBatchId = null
  cache = null
  offlineReplay = null
  useNavStore.setState({
    status: 'loading',
    error: null,
    categories: [],
    links: [],
    visits: {},
    counts: { total: 0, byCategory: {} },
    tags: [],
    settings: DEFAULT_NAV_SETTINGS,
    sync: 'idle',
    unlocks: {},
    nextOffset: null,
    loadingMore: false,
    loadMoreError: null,
    offlineDiscarded: 0,
    offlineDiscardError: null,
    pinnedTotal: null,
    normalTotal: null,
    recentLinks: [],
    frequentLinks: [],
    selectedCategory: null,
    selectedSubcategory: null,
    query: '',
  })
}

if (typeof window !== 'undefined') {
  // While the feature is loaded it cleans its own memory; the shell's static handler is what reaches
  // storage when navigation was never opened. Both are idempotent, and neither waits on a chunk the
  // other is still fetching.
  window.addEventListener('inkstone:session-cleared', () => clearNavSessionState())
}
