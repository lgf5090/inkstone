/** RSS client state types, result normalization, and view helpers. */
import { parseRssLibrary, type RssEntry, type RssFeed, type RssLibrary } from '@shared/rss/model'
import { type RssChannel, type RssFilter, type RssSort } from '@shared/rss/reading'
import type { RssBackup } from '@shared/rss/backup'
import type { LinkPlatform } from '@shared/rss/platform'
import type { RssAiKind } from './ai'
/** Which version of the article the reader is looking at: the author's, or an answer about it. */
export type RssReadingVersion = 'original' | 'summary' | 'translation'

/** What a model already answered about one article, kept on the device that asked. */
export interface RssAiResult {
  summary?: string
  translation?: string
  at: number
}

export interface RssChannelView {
  entryId: string
  filter: RssFilter
  query: string
  sort: RssSort
  version: RssReadingVersion
  /** One platform of the channel, or all of them. */
  platform: LinkPlatform | 'all'
  listTop: number
  readerTop: number
}

export interface RssAddResult {
  ok: boolean
  feed?: RssFeed
  error?: string
}

export interface RssRefreshSummary {
  refreshed: number
  changed: number
  unchanged: number
  failed: number
  skipped: number
  elapsedMs: number
}

/** What one feed's blob on this device costs, as the durable index recorded it. */
export interface RssCacheMeta {
  fetchedAt: number
  /** Last time this device read the blob; absent on ledgers written before access-aware LRU. */
  accessedAt?: number
  /** UTF-8 bytes of the serialized article cache. */
  bytes: number
  /** The part of {@link RssCacheMeta.bytes} that is article body. Absent for a feed this build has
   * not stored or read since the field existed, which the storage panel says instead of guessing. */
  body?: number
  /** Articles in the blob, so a cold load can say what it holds without reading it. */
  count?: number
}

export interface RssState {
  status: 'idle' | 'loading' | 'ready' | 'error'
  /** The account whose library is loaded; a different session user forces a fresh load. */
  ownerId: string
  offline: boolean
  library: RssLibrary
  /** feedId → the articles this device holds, newest first as the feed sent them. */
  articles: Record<string, RssEntry[]>
  fetchedAt: Record<string, number>
  /** Per feed: when this device last stored it and what that storage costs. Survives a reload. */
  cache: Record<string, RssCacheMeta>
  /** What a model answered, per article, on this device. */
  results: Record<string, RssAiResult>
  /** What {@link RssState.loadAllCached} built, or null before the first search asks for it. */
  allCached: RssEntry[] | null
  views: Record<string, RssChannelView>
  channel: RssChannel
  refreshing: string[]
  progress: { done: number, total: number } | null
  saveError: string | null
  savedAt: number
  load: () => Promise<void>
  /**
   * Re-read the account's library without touching the articles.
   *
   * The assistant marks articles through the same server rows this device syncs, so after a turn
   * beside this page the reader expects the unread badge to move. A device with unsaved changes
   * keeps its own copy: overwriting them here is how a mark the reader just made disappears.
   */
  reloadFromServer: () => Promise<void>
  reconcile: () => Promise<void>
  reset: () => void
  open: (channel: RssChannel) => Promise<void>
  setFilter: (filter: RssFilter) => void
  setQuery: (query: string) => void
  setListTop: (top: number, key?: string) => void
  setReaderTop: (top: number, key?: string) => void
  setSort: (sort: RssSort) => void
  /** Show one platform of this channel — its videos, its bridged posts — or all of it. */
  setPlatform: (platform: LinkPlatform | 'all') => void
  /** Which version of the article is on the reading pane. */
  setVersion: (version: RssReadingVersion) => void
  /** Keep a model's answer about one article, so the reader does not pay for it twice. */
  rememberResult: (entryId: string, kind: RssAiKind, text: string) => void
  /** Drop the stored answer of one kind for one article. */
  forgetResult: (entryId: string, kind: RssAiKind) => void
  /** Dismiss articles: they leave every channel until the reader undoes it. */
  hideEntries: (entryIds: string[], hidden: boolean) => void
  setFeedTags: (feedId: string, tags: string[]) => void
  addGroup: (name: string, parentId?: string | null) => string
  /** Re-parent and reorder a folder in one step; a cycle is refused, not repaired later. */
  moveGroupTo: (groupId: string, parentId: string | null, index?: number) => void
  setGroupAppearance: (groupId: string, patch: { icon?: string | null, color?: string | null }) => void
  moveFeedTo: (feedId: string, groupId: string, index?: number) => void
  /** Pin a subscription to the head of its shelf, or let it back down. */
  setPinned: (feedId: string, pinned: boolean) => void
  openEntry: (entryId: string) => void
  closeEntry: () => void
  view: () => RssChannelView
  markRead: (entryIds: string[], read: boolean) => void
  markReadBefore: (feedIds: string[], before: number) => void
  toggleFavorite: (entryId: string) => void
  toggleLater: (entryId: string) => void
  /** Set favourites or read-later for many rows in one library update and one save. */
  markEntries: (entryIds: string[], patch: { favorite?: boolean, later?: boolean }) => void
  markOpened: (entryId: string) => void
  rememberSavedNote: (entryId: string, kind: string, noteId: string) => void
  refresh: (feedIds?: string[], options?: { force?: boolean, staleMs?: number }) => Promise<RssRefreshSummary>
  addFeed: (url: string, groupId?: string) => Promise<RssAddResult>
  importFeeds: (inputs: Array<{ url: string, title: string, group: string, groupPath?: string[] }>) => Promise<number>
  restoreBackup: (backup: RssBackup) => Promise<void>
  removeFeed: (feedId: string) => void
  renameFeed: (feedId: string, title: string) => void
  moveFeed: (feedId: string, groupId: string) => void
  setPaused: (feedId: string, paused: boolean) => void
  renameGroup: (groupId: string, name: string) => void
  removeGroup: (groupId: string) => void
  toggleGroupCollapsed: (groupId: string) => void
  /** Every article this device holds, bodies dropped, built once and kept for the session. */
  loadAllCached: () => Promise<RssEntry[]>
  clearCache: () => Promise<void>
  syncRefreshSchedule: () => void
  /**
   * Drop the article bodies this device holds and keep the rows: the list still reads, the marks and
   * the notes stay, and the bytes come back from the feeds when the reader opens something.
   */
  clearBodies: () => Promise<number>
  flush: (options?: { keepalive?: boolean }) => Promise<void>
  retrySave: () => void
}

export const DEFAULT_VIEW: RssChannelView = { entryId: '', filter: 'all', query: '', sort: 'newest', version: 'original', platform: 'all', listTop: 0, readerTop: 0 }

/** How many articles keep a model's answer, and how much text that may be, on this device. */
export const RESULT_ARTICLES = 200

export const RESULT_CHARS = 400_000

/**
 * A clock that cannot repeat.
 *
 * The answer budget is spent newest-first, so two answers written in the same millisecond still have
 * to order themselves — otherwise the trim keeps an arbitrary half of them and the reader loses the
 * one they asked for a second ago.
 */
export let lastResultAt = 0

export function resultStamp(): number {
  lastResultAt = Math.max(Date.now(), lastResultAt + 1)
  return lastResultAt
}

export const FETCH_BATCH = 25

export const SAVE_DEBOUNCE_MS = 900

/** The browser's keepalive allowance; larger writes must survive in the local outbox snapshot. */
export const KEEPALIVE_BODY_BYTES = 64 * 1024

/** Scroll events update the view immediately but coalesce the IndexedDB write. */
export const VIEW_WRITE_DEBOUNCE_MS = 250

/** How many feed caches are read at once when a large channel opens. */
export const FEED_PREPARE_BATCH = 20

export interface CacheIndex {
  articles: Record<string, RssCacheMeta>
  views: Record<string, RssChannelView>
  /** Which account's library and pending save this device holds. */
  ownerId?: string
  library?: RssLibrary
  pendingLibrary?: RssLibrary
  savedAt?: number
}

export function emptyIndex(): CacheIndex {
  return { articles: {}, views: {} }
}

/**
 * The newest answers, inside the article and character ceilings.
 *
 * A summary is a paid, streamed answer, so it is worth keeping — and not worth keeping forever. The
 * budget is spent newest-first, and one article is always kept even if it is alone over the line, so
 * a reader who asked about exactly one enormous article still finds it there.
 */
export function trimResults(results: Record<string, RssAiResult>): Record<string, RssAiResult> {
  const kept: Record<string, RssAiResult> = {}
  let chars = 0
  const ordered = Object.entries(results)
    .filter(([, result]) => Number.isFinite(result.at))
    .sort((a, b) => b[1].at - a[1].at)
    .slice(0, RESULT_ARTICLES)
  for (const [id, result] of ordered) {
    const size = (result.summary?.length ?? 0) + (result.translation?.length ?? 0)
    if (chars && chars + size > RESULT_CHARS) break
    kept[id] = result
    chars += size
  }
  return kept
}

/** Device data from an earlier build: keep what parses, drop the rest rather than half-trusting it. */
export function normaliseResults(value: unknown): Record<string, RssAiResult> {
  const out: Record<string, RssAiResult> = {}
  if (!value || typeof value !== 'object') return out
  for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
    const stored = item as Partial<RssAiResult>
    if (!stored || typeof stored !== 'object' || typeof stored.at !== 'number' || !Number.isFinite(stored.at)) continue
    const result: RssAiResult = { at: Math.max(0, Math.trunc(stored.at)) }
    for (const kind of ['summary', 'translation'] as const) {
      const text = stored[kind]
      if (typeof text === 'string' && text.trim()) result[kind] = text.slice(0, 20_000)
    }
    if (result.summary || result.translation) out[key.slice(0, 80)] = result
  }
  return trimResults(out)
}

export function normaliseIndex(value: unknown): CacheIndex {
  const out = emptyIndex()
  if (!value || typeof value !== 'object') return out
  const source = value as { articles?: unknown, views?: unknown, ownerId?: unknown, library?: unknown, pendingLibrary?: unknown, savedAt?: unknown }
  if (typeof source.ownerId === 'string' && source.ownerId) out.ownerId = source.ownerId.slice(0, 80)
  if (source.library) out.library = parseRssLibrary(source.library).data ?? undefined
  if (source.pendingLibrary) out.pendingLibrary = parseRssLibrary(source.pendingLibrary).data ?? undefined
  out.savedAt = typeof source.savedAt === 'number' && Number.isFinite(source.savedAt) ? Math.max(0, source.savedAt) : undefined
  if (source.articles && typeof source.articles === 'object') {
    for (const [key, item] of Object.entries(source.articles as Record<string, unknown>)) {
      const meta = item as { fetchedAt?: unknown, accessedAt?: unknown, bytes?: unknown, body?: unknown, count?: unknown }
      if (typeof meta?.fetchedAt === 'number' && typeof meta.bytes === 'number') {
        out.articles[key.slice(0, 80)] = {
          fetchedAt: meta.fetchedAt,
          accessedAt: typeof meta.accessedAt === 'number' && Number.isFinite(meta.accessedAt) ? Math.max(0, meta.accessedAt) : undefined,
          bytes: Math.max(0, meta.bytes),
          // An index an older build wrote measured neither, and a guessed split is worse than none:
          // the storage panel leaves those feeds out of the body line until the feed is read again.
          body: typeof meta.body === 'number' ? Math.max(0, Math.min(meta.body, meta.bytes)) : undefined,
          count: typeof meta.count === 'number' ? Math.max(0, Math.trunc(meta.count)) : undefined,
        }
      }
    }
  }
  if (source.views && typeof source.views === 'object') {
    for (const [key, item] of Object.entries(source.views as Record<string, unknown>)) {
      const stored = item as Partial<RssChannelView>
      if (!stored || typeof stored !== 'object') continue
      out.views[key.slice(0, 120)] = {
        entryId: typeof stored.entryId === 'string' ? stored.entryId.slice(0, 80) : '',
        filter: stored.filter === 'unread' || stored.filter === 'starred' || stored.filter === 'later' ? stored.filter : 'all',
        query: typeof stored.query === 'string' ? stored.query.slice(0, 200) : '',
        sort: stored.sort === 'oldest' || stored.sort === 'source' ? stored.sort : 'newest',
        version: stored.version === 'summary' || stored.version === 'translation' ? stored.version : 'original',
        platform: stored.platform === 'youtube' || stored.platform === 'bilibili' || stored.platform === 'wechat' || stored.platform === 'web' ? stored.platform : 'all',
        listTop: Number.isFinite(stored.listTop) ? Math.max(0, Math.trunc(Number(stored.listTop))) : 0,
        readerTop: Number.isFinite(stored.readerTop) ? Math.max(0, Math.trunc(Number(stored.readerTop))) : 0,
      }
    }
  }
  return out
}

/** The library as the rest of the feature reads it: the same object, plus what this device holds. */
export function rssView(state: Pick<RssState, 'library' | 'articles'>) {
  return { library: state.library, articles: state.articles }
}
