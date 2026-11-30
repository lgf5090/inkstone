import { useEffect } from 'react'
import { create } from 'zustand'
import {
  MEMO_DEFAULT_VISIBILITY,
  MEMO_PAGE_SIZE,
  MEMO_SYNC_POLL_MS,
} from '@shared/memos/constants'
import type {
  Memo,
  MemoCreateInput,
  MemoListQuery,
  MemoOrderDirection,
  MemoOrderField,
  MemoPatchInput,
  MemoState,
} from '@shared/memos/types'
import { ApiError } from '../../lib/api'
import { t } from '../../lib/i18n'
import { randomLocalId } from '../../lib/random-id'
import { memosApi } from './api'
import { memoTimeZone } from './calendar-model'
import { bump, isMemoDomain, type MemoDomain } from './events'
import { taggedMemoFilter } from './url-state'
import { enqueueMemoOperation, isRetryableMemoError } from './outbox'
export {
  MEMO_DISPLAY_STORAGE_KEY,
  MEMO_DRAFT_STORAGE_PREFIX,
  clearMemoDraft,
  createMemoDraftDebouncer,
  loadMemoDisplayPrefs,
  loadMemoDraft,
  memoDraftStorageKey,
  saveMemoDisplayPrefs,
  saveMemoDraft,
  type MemoDraftDebouncer,
  type MemoDraftInput,
} from './memo-storage'

const MEMO_LIST_WRITE_DOMAINS: readonly MemoDomain[] = ['list', 'detail', 'stats']
const MEMO_DELETE_WRITE_DOMAINS: readonly MemoDomain[] = ['list', 'detail', 'stats', 'attachments']
const MEMO_CONTENT_WRITE_DOMAINS: readonly MemoDomain[] = ['stats']
const MEMO_ORDER_FIELDS = ['pinned', 'state', 'visibility', 'spaceId', 'createdAt', 'updatedAt'] as const
const MEMO_FOCUS_DOMAINS: readonly MemoDomain[] = ['list', 'detail', 'stats']
const MEMO_CHANNEL_NAME = 'inkstone.memos'
const MEMO_ID_ALPHABET = '0123456789abcdefghjkmnpqrstvwxyz'

export interface MemoQuery {
  state: MemoState
  spaceId: string | null
  tag: string | null
  filter: string
  orderBy: MemoOrderField
  order: MemoOrderDirection
}

export const MEMO_QUERY_DEFAULTS: MemoQuery = {
  state: 'normal',
  spaceId: null,
  tag: null,
  filter: '',
  orderBy: 'created',
  order: 'desc',
}

export type MemoListStatus = 'idle' | 'loading' | 'loadingMore' | 'ready' | 'error'
export type MemoDetailStatus = 'idle' | 'loading' | 'ready' | 'error'

export interface MemoConflict {
  memoId: string
  memo: Memo | null
  message: string
}

interface MemosState {
  query: MemoQuery
  items: Memo[]
  cursor: string | null
  hasMore: boolean
  status: MemoListStatus
  error: string | null
  detail: Memo | null
  detailStatus: MemoDetailStatus
  detailError: string | null
  selectedId: string | null
  mutationError: string | null
  conflict: MemoConflict | null

  load: () => Promise<void>
  loadMore: () => Promise<void>
  refresh: () => Promise<void>
  openDetail: (id: string | null) => Promise<void>
  create: (input: MemoCreateInput) => Promise<Memo | null>
  patch: (id: string, input: MemoPatchInput) => Promise<Memo | null>
  remove: (id: string) => Promise<boolean>
  restore: (id: string) => Promise<Memo | null>
  setQuery: (patch: Partial<MemoQuery>) => void
  reset: () => void
  clearConflict: () => void
}

export function newMemoId(): string {
  const bytes = new Uint8Array(26)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, (byte) => MEMO_ID_ALPHABET[byte & 31]).join('')
}

function combinedFilter(query: MemoQuery): string | undefined {
  return taggedMemoFilter(query.filter, query.tag)
}

function toListQuery(query: MemoQuery, cursor: string | null): MemoListQuery {
  const result: MemoListQuery = {
    state: query.state,
    filter: combinedFilter(query),
    orderBy: query.orderBy,
    order: query.order,
    cursor,
    limit: MEMO_PAGE_SIZE,
    tz: memoTimeZone(),
  }
  if (query.spaceId) result.spaceId = query.spaceId
  return result
}

function matchesQuery(memo: Memo, query: MemoQuery): boolean {
  if (memo.parentId !== null) return false
  if (memo.state !== query.state) return false
  if (query.spaceId !== null && memo.spaceId !== query.spaceId) return false
  return true
}

function syncMemo(items: Memo[], memo: Memo, query: MemoQuery): Memo[] {
  const index = items.findIndex((entry) => entry.id === memo.id)
  const visible = matchesQuery(memo, query)
  if (!visible) return index < 0 ? items : items.filter((entry) => entry.id !== memo.id)
  if (index < 0) return [memo, ...items]
  return items.map((entry) => (entry.id === memo.id ? memo : entry))
}

function restoreRemovedMemo(current: Memo[], previous: Memo[], id: string): Memo[] {
  if (current.some((entry) => entry.id === id)) return current
  const index = previous.findIndex((entry) => entry.id === id)
  if (index < 0) return current
  const restored = previous[index]!
  const next = [...current]
  next.splice(Math.min(index, next.length), 0, restored)
  return next
}

function appendUnique(items: Memo[], incoming: Memo[]): Memo[] {
  const seen = new Set(items.map((entry) => entry.id))
  const next = [...items]
  for (const memo of incoming) {
    if (seen.has(memo.id)) continue
    seen.add(memo.id)
    next.push(memo)
  }
  return next
}

function applyOptimisticPatch(memo: Memo, input: MemoPatchInput): Memo {
  return {
    ...memo,
    ...(input.content !== undefined ? { content: input.content } : {}),
    ...(input.visibility !== undefined ? { visibility: input.visibility } : {}),
    ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
    ...(input.pinned !== undefined ? { pinned: input.pinned } : {}),
    ...(input.state !== undefined ? { state: input.state } : {}),
    ...(input.location !== undefined ? { location: input.location } : {}),
    ...(input.createdAt !== undefined ? { createdAt: input.createdAt } : {}),
    ...(input.updatedAt !== undefined ? { updatedAt: input.updatedAt } : {}),
    ...(input.encrypted !== undefined ? { encrypted: input.encrypted } : {}),
    ...(input.contentCipher !== undefined ? { contentCipher: input.contentCipher } : {}),
    ...(input.tags !== undefined ? { tags: input.tags } : {}),
    ...(input.encrypted === true
      ? { content: '', title: '', snippet: '' }
      : {}),
  }
}

export function optimisticMemo(input: MemoCreateInput, id: string): Memo {
  const now = Math.floor(Date.now() / 1000)
  return {
    id,
    content: input.encrypted ? '' : input.content,
    title: '',
    snippet: '',
    tags: input.tags ?? [],
    visibility: input.visibility ?? MEMO_DEFAULT_VISIBILITY,
    state: 'normal',
    pinned: false,
    spaceId: input.spaceId ?? null,
    parentId: input.parentId ?? null,
    location: input.location ?? null,
    properties: {
      hasLink: false,
      hasCode: false,
      hasTaskList: false,
      hasIncompleteTasks: false,
      hasLocation: Boolean(input.location),
    },
    attachments: [],
    reactions: [],
    relations: [],
    commentCount: 0,
    rev: 0,
    createdAt: input.createdAt ?? now,
    updatedAt: input.updatedAt ?? input.createdAt ?? now,
    encrypted: Boolean(input.encrypted),
    contentCipher: input.contentCipher ?? '',
  }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function failureMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : t('api.error.unknown')
}

const MEMO_TAB_ID = randomLocalId('memo-tab')

interface MemoMutationMessage {
  type: 'memo-mutation'
  sourceId: string
  domains: MemoDomain[]
}

let memoChannel: BroadcastChannel | null = null
let memoChannelBlocked = false

function channel(): BroadcastChannel | null {
  if (memoChannelBlocked || typeof BroadcastChannel === 'undefined') return null
  if (memoChannel) return memoChannel
  try {
    memoChannel = new BroadcastChannel(MEMO_CHANNEL_NAME)
    memoChannel.onmessage = (event: MessageEvent) => {
      const data = event.data as Partial<MemoMutationMessage> | null
      if (!data || data.type !== 'memo-mutation' || data.sourceId === MEMO_TAB_ID) return
      if (!Array.isArray(data.domains)) return
      for (const domain of data.domains) {
        if (isMemoDomain(domain)) bump(domain)
      }
    }
  } catch (error) {
    memoChannelBlocked = true
    console.warn('[inkstone] Memo cross-tab channel is unavailable', error)
  }
  return memoChannel
}

function publishMemoMutation(domains: readonly MemoDomain[]): void {
  const bus = channel()
  if (!bus) return
  try {
    bus.postMessage({ type: 'memo-mutation', sourceId: MEMO_TAB_ID, domains: [...domains] })
  } catch (error) {
    console.warn('[inkstone] Memo change broadcast failed', error)
  }
}

function afterMutation(local: readonly MemoDomain[], broadcast: readonly MemoDomain[] = local): void {
  for (const domain of local) bump(domain)
  publishMemoMutation(broadcast)
}

/**
 * A patch that only rewrites the body keeps the memo where it is. Bumping `list` for it would make
 * the feed refetch its first page, discarding every page already loaded and scrolling the reader
 * back — so the local bump is limited to the statistics, while other tabs still hear about `list`.
 */
function patchChangesMembership(input: MemoPatchInput): boolean {
  return MEMO_ORDER_FIELDS.some((field) => input[field] !== undefined)
}

export const useMemos = create<MemosState>()((set, get) => {
  let listController: AbortController | null = null
  let listTicket = 0
  let detailController: AbortController | null = null
  let detailTicket = 0

  const runLoad = async (resetItems: boolean): Promise<void> => {
    listController?.abort()
    const controller = new AbortController()
    listController = controller
    const ticket = ++listTicket
    const query = get().query
    set({
      status: 'loading',
      error: null,
      ...(resetItems ? { items: [], cursor: null, hasMore: false } : {}),
    })
    try {
      const page = await memosApi.list(toListQuery(query, null), controller.signal)
      if (ticket !== listTicket) return
      const currentItems = get().items
      const incomingIds = new Set(page.items.map((memo) => memo.id))
      const items = resetItems
        ? page.items
        : [...page.items, ...currentItems.filter((memo) => !incomingIds.has(memo.id))]
      set({
        items,
        cursor: page.nextCursor,
        hasMore: page.nextCursor !== null,
        status: 'ready',
      })
    } catch (error) {
      if (ticket !== listTicket || isAbortError(error)) return
      set({ status: 'error', error: failureMessage(error) })
    } finally {
      if (listController === controller) listController = null
    }
  }

  return {
    query: { ...MEMO_QUERY_DEFAULTS },
    items: [],
    cursor: null,
    hasMore: false,
    status: 'idle',
    error: null,
    detail: null,
    detailStatus: 'idle',
    detailError: null,
    selectedId: null,
    mutationError: null,
    conflict: null,

    load: () => runLoad(true),

    refresh: () => runLoad(false),

    async loadMore() {
      const state = get()
      if (state.status !== 'ready' && state.status !== 'error') return
      if (!state.hasMore || !state.cursor) return
      listController?.abort()
      const controller = new AbortController()
      listController = controller
      const ticket = ++listTicket
      const query = state.query
      const cursor = state.cursor
      set({ status: 'loadingMore', error: null })
      try {
        const page = await memosApi.list(toListQuery(query, cursor), controller.signal)
        if (ticket !== listTicket) return
        set({
          items: appendUnique(get().items, page.items),
          cursor: page.nextCursor,
          hasMore: page.nextCursor !== null,
          status: 'ready',
        })
      } catch (error) {
        if (ticket !== listTicket || isAbortError(error)) return
        set({ status: 'error', error: failureMessage(error) })
      } finally {
        if (listController === controller) listController = null
      }
    },

    async openDetail(id) {
      detailController?.abort()
      detailController = null
      const ticket = ++detailTicket
      if (!id) {
        set({ selectedId: null, detail: null, detailStatus: 'idle', detailError: null })
        return
      }
      const known = get().detail?.id === id
        ? get().detail
        : get().items.find((entry) => entry.id === id) ?? null
      set({ selectedId: id, detail: known, detailStatus: 'loading', detailError: null })
      const controller = new AbortController()
      detailController = controller
      try {
        const memo = await memosApi.get(id, controller.signal)
        if (ticket !== detailTicket) return
        set((state) => ({
          detail: memo,
          detailStatus: 'ready',
          items: syncMemo(state.items, memo, state.query),
        }))
      } catch (error) {
        if (ticket !== detailTicket || isAbortError(error)) return
        set({ detailStatus: 'error', detailError: failureMessage(error) })
      } finally {
        if (detailController === controller) detailController = null
      }
    },

    async create(input) {
      const query = get().query
      const id = input.id ?? newMemoId()
      const optimistic = optimisticMemo(input, id)
      set((state) => ({
        items: matchesQuery(optimistic, query) && !state.items.some((entry) => entry.id === id)
          ? [optimistic, ...state.items]
          : state.items,
        mutationError: null,
      }))
      try {
        const saved = await memosApi.create({ ...input, id })
        set((state) => ({
          items: syncMemo(state.items.filter((entry) => entry.id !== id), saved, state.query),
          detail: state.detail?.id === id ? saved : state.detail,
          selectedId: state.selectedId === id ? saved.id : state.selectedId,
        }))
        afterMutation(input.attachmentIds
          ? [...MEMO_LIST_WRITE_DOMAINS, 'attachments']
          : MEMO_LIST_WRITE_DOMAINS)
        return saved
      } catch (error) {
        if (isRetryableMemoError(error)) {
          if (!enqueueMemoOperation({ kind: 'create', payload: { ...input, id } })) {
            set((state) => ({
              items: state.items.filter((entry) => entry.id !== id),
              mutationError: t('memos.outbox.storage_failed'),
            }))
            return null
          }
          return optimistic
        }
        set((state) => ({
          items: state.items.filter((entry) => entry.id !== id),
          mutationError: failureMessage(error),
        }))
        return null
      }
    },

    async patch(id, input) {
      const beforeItem = get().items.find((entry) => entry.id === id) ?? null
      const beforeDetail = get().detail?.id === id ? get().detail : null
      if (beforeItem) {
        set((state) => ({
          items: state.items.map((entry) => (entry.id === id ? applyOptimisticPatch(entry, input) : entry)),
          mutationError: null,
        }))
      }
      if (beforeDetail) {
        set((state) => ({
          detail: state.detail?.id === id ? applyOptimisticPatch(state.detail, input) : state.detail,
        }))
      }
      try {
        const saved = await memosApi.patch(id, input)
        set((state) => ({
          items: syncMemo(state.items, saved, state.query),
          detail: state.detail?.id === id ? saved : state.detail,
          conflict: state.conflict?.memoId === id ? null : state.conflict,
        }))
        const domains: readonly MemoDomain[] = input.attachmentIds
          ? [...MEMO_LIST_WRITE_DOMAINS, 'attachments']
          : MEMO_LIST_WRITE_DOMAINS
        if (patchChangesMembership(input)) afterMutation(domains)
        else afterMutation(MEMO_CONTENT_WRITE_DOMAINS, domains)
        return saved
      } catch (error) {
        if (isRetryableMemoError(error)) {
          if (!enqueueMemoOperation({ kind: 'patch', memoId: id, payload: input })) {
            set((state) => ({
              items: beforeItem
                ? state.items.map((entry) => entry.id === id ? beforeItem : entry)
                : state.items,
              detail: beforeDetail && state.detail?.id === id ? beforeDetail : state.detail,
              mutationError: t('memos.outbox.storage_failed'),
            }))
            return null
          }
          return beforeItem ? applyOptimisticPatch(beforeItem, input) : beforeDetail
        }
        const message = t('api.error.conflict')
        if (error instanceof ApiError && error.isConflict) {
          let current: Memo | null = null
          try {
            current = await memosApi.get(id)
          } catch (readError) {
            console.warn('[inkstone] Could not read the server copy of a conflicted memo', readError)
          }
          if (current) {
            set((state) => ({
              items: syncMemo(state.items, current, state.query),
              detail: state.detail?.id === id ? current : state.detail,
              conflict: { memoId: id, memo: current, message },
              mutationError: message,
            }))
            afterMutation(['list', 'detail'])
          } else {
            set((state) => ({
              items: beforeItem
                ? state.items.map((entry) => (entry.id === id ? beforeItem : entry))
                : state.items,
              detail: beforeDetail && state.detail?.id === id ? beforeDetail : state.detail,
              conflict: { memoId: id, memo: null, message },
              mutationError: message,
            }))
          }
          return null
        }
        set((state) => ({
          items: beforeItem
            ? state.items.map((entry) => (entry.id === id ? beforeItem : entry))
            : state.items,
          detail: beforeDetail && state.detail?.id === id ? beforeDetail : state.detail,
          mutationError: failureMessage(error),
        }))
        return null
      }
    },

    async remove(id) {
      const state = get()
      const beforeItems = state.items
      const beforeDetail = state.detail?.id === id ? state.detail : null
      const wasSelected = state.selectedId === id
      set({
        items: state.items.filter((entry) => entry.id !== id),
        detail: state.detail?.id === id ? null : state.detail,
        selectedId: wasSelected ? null : state.selectedId,
        mutationError: null,
      })
      try {
        await memosApi.remove(id)
        afterMutation(MEMO_DELETE_WRITE_DOMAINS)
        return true
      } catch (error) {
        if (error instanceof ApiError && error.status === 404) {
          afterMutation(MEMO_DELETE_WRITE_DOMAINS)
          return true
        }
        set((current) => ({
          items: restoreRemovedMemo(current.items, beforeItems, id),
          detail: beforeDetail && current.detail === null && current.selectedId === null
            ? beforeDetail
            : current.detail,
          selectedId: wasSelected && current.selectedId === null ? id : current.selectedId,
          mutationError: failureMessage(error),
        }))
        return false
      }
    },

    async restore(id) {
      try {
        const memo = await memosApi.restore(id)
        set((state) => ({
          items: syncMemo(state.items, memo, state.query),
          detail: state.detail?.id === id ? memo : state.detail,
          mutationError: null,
        }))
        afterMutation(MEMO_LIST_WRITE_DOMAINS)
        return memo
      } catch (error) {
        set({ mutationError: failureMessage(error) })
        return null
      }
    },

    setQuery(patch) {
      listController?.abort()
      listController = null
      listTicket += 1
      set((state) => ({
        query: { ...state.query, ...patch },
        items: [],
        cursor: null,
        hasMore: false,
        status: 'idle',
        error: null,
      }))
    },

    reset() {
      listController?.abort()
      listController = null
      listTicket += 1
      detailController?.abort()
      detailController = null
      detailTicket += 1
      set({
        query: { ...MEMO_QUERY_DEFAULTS },
        items: [],
        cursor: null,
        hasMore: false,
        status: 'idle',
        error: null,
        detail: null,
        detailStatus: 'idle',
        detailError: null,
        selectedId: null,
        mutationError: null,
        conflict: null,
      })
    },

    clearConflict() {
      set((state) => ({
        conflict: null,
        mutationError: state.conflict && state.mutationError === state.conflict.message
          ? null
          : state.mutationError,
      }))
    },
  }
})

export function useRefreshOnFocus(domains: readonly MemoDomain[] = MEMO_FOCUS_DOMAINS): void {
  useEffect(() => {
    if (typeof window === 'undefined' || typeof document === 'undefined') return
    let hidden = document.visibilityState === 'hidden'
    let refreshQueued = false
    const refresh = (): void => {
      if (refreshQueued) return
      refreshQueued = true
      queueMicrotask(() => {
        refreshQueued = false
        for (const domain of domains) bump(domain)
      })
    }
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') {
        hidden = true
        return
      }
      if (!hidden) return
      hidden = false
      refresh()
    }
    const onFocus = (): void => {
      refresh()
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    window.addEventListener('focus', onFocus)
    return () => {
      document.removeEventListener('visibilitychange', onVisibilityChange)
      window.removeEventListener('focus', onFocus)
    }
  }, [domains])
}

export function useMemoSync(): void {
  useRefreshOnFocus()
  useEffect(() => {
    channel()
    let disposed = false
    let since = 0
    let timer: number | null = null
    let inFlight = false
    let activeController: AbortController | null = null
    const schedule = (): void => {
      if (disposed || timer !== null) return
      timer = window.setTimeout(() => { void poll() }, MEMO_SYNC_POLL_MS)
    }
    const poll = async (): Promise<void> => {
      timer = null
      if (disposed || inFlight || document.visibilityState === 'hidden') {
        schedule()
        return
      }
      inFlight = true
      const controller = new AbortController()
      activeController = controller
      try {
        const page = await memosApi.changes(since, controller.signal)
        if (disposed) return
        since = page.nextCursor
        if (page.changes.length > 0) {
          bump('list')
          bump('detail')
          bump('stats')
        }
      } catch (error) {
        if (!disposed && !isAbortError(error)) {
          console.warn('[inkstone] Memo incremental sync failed', error)
        }
      } finally {
        inFlight = false
        activeController = null
        schedule()
      }
    }
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'visible' && timer !== null) {
        window.clearTimeout(timer)
        timer = null
        void poll()
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    schedule()
    return () => {
      disposed = true
      activeController?.abort()
      if (timer !== null) window.clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [])
}
