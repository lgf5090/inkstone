
import { canonicalFeedUrl, newGroup, newGroupId, RSS_LIMITS, type RssEntry, type RssFeed, type RssGroup, type RssLibrary } from '@shared/rss/model'
import { channelKey, feedsForChannel, feedWantsRefresh, groupKey, migrateEntryMarks, orderByStaleness, refreshBackoffMs, remoteContentKey, type RssChannel } from '@shared/rss/reading'
import { diffLibrary, patchChars, patchIsEmpty } from '@shared/rss/patch'
import { FeedParseError, parseFeed, type ParsedFeed } from '../../lib/rss/feed'
import { api } from '../../lib/api'
import { localDb } from '../../lib/db'
import { t } from '../../lib/i18n'
import { useSession } from '../../store/session'
import { sanitizeFeedHtml } from './sanitize'
import { rssReasonMessage as reasonMessage } from './reason'
import { DEFAULT_VIEW, FEED_PREPARE_BATCH, FETCH_BATCH, KEEPALIVE_BODY_BYTES, SAVE_DEBOUNCE_MS, VIEW_WRITE_DEBOUNCE_MS, emptyIndex } from './rss-store-support'
import type { CacheIndex, RssCacheMeta, RssChannelView, RssRefreshSummary, RssState } from './rss-store-support'
import type { StateCreator } from 'zustand'

type RssSet = Parameters<StateCreator<RssState>>[0]
type RssGet = Parameters<StateCreator<RssState>>[1]

export function createRssRuntime(set: RssSet, get: RssGet) {
let saveTimer = 0
  let saveInFlight: Promise<void> | null = null
  let dirty = false
  let saveRevision = 0
  let saveGeneration = 0
  let autoRefreshTimer = 0
  let viewTimer = 0
  let index: CacheIndex = emptyIndex()
  /**
   * What this device last handed the account, in full.
   *
   * Every later write is measured from it, which is what makes a save a change set rather than a
   * copy of the whole library — and why a write the server refused does not have to be repeated by
   * hand: the next change set is still computed from the last one that landed, so it carries both.
   */
  let sent: RssLibrary | null = null
  const loading = new Map<string, Promise<void>>()
  let refreshInFlight: Promise<RssRefreshSummary> | null = null
  let refreshGeneration = 0
  let reconnect: (() => void) | null = null

  function scheduleSave(): void {
    dirty = true
    saveRevision++
    writeIndex()
    if (saveTimer) return
    saveTimer = window.setTimeout(() => {
      saveTimer = 0
      void flushSave()
    }, SAVE_DEBOUNCE_MS)
  }

  /** The one place a library is written out: never twice at once, and retried by the next action. */
  function flushSave(keepalive = false): Promise<void> {
    // A session switch must not write the previous account's pending library into the next account.
    const owner = useSession.getState().user?.id ?? ''
    if (get().ownerId !== owner) {
      if (saveTimer) window.clearTimeout(saveTimer)
      saveTimer = 0
      dirty = false
      return Promise.resolve()
    }
    // Asked for while another write is still out: queue behind it rather than dropping the
    // change. Returning the in-flight promise alone left the newest library unsaved until the
    // reader did something else, which is how a debounce can lose the last keystroke.
    if (saveInFlight) return saveInFlight.then(() => (dirty ? flushSave(keepalive) : undefined))
    if (!dirty) return Promise.resolve()
    const current = get().library
    const snapshot = structuredClone(current)
    const revision = saveRevision
    const generation = saveGeneration
    const patch = sent ? diffLibrary(sent, current) : null
    if (patch && patchIsEmpty(patch)) {
      dirty = false
      writeIndex()
      return Promise.resolve()
    }
    const usePatch = Boolean(patch && patchChars(patch) < RSS_LIMITS.payloadChars)
    const body = usePatch ? JSON.stringify({ patch }) : JSON.stringify({ library: JSON.stringify(snapshot) })
    const bodyBytes = new TextEncoder().encode(body).byteLength
    if (bodyBytes > RSS_LIMITS.payloadBytes) {
      set({ saveError: t('rss.error.library_too_large') })
      console.warn('[inkstone] RSS library save refused: request body exceeds the storage budget')
      return Promise.resolve()
    }
    const sendKeepalive = keepalive && bodyBytes <= KEEPALIVE_BODY_BYTES
    let retry = false
    const run: Promise<void> = (async () => {
      try {
        if (usePatch) await api.rss.patch(patch, sendKeepalive)
        else await api.rss.save(JSON.stringify(snapshot), sendKeepalive)
        if (generation !== saveGeneration) return
        sent = snapshot
        dirty = saveRevision !== revision
        retry = dirty
        set({ saveError: null, savedAt: Date.now() })
        writeIndex()
      }
      catch (error) {
        if (generation !== saveGeneration) return
        // `dirty` stays set: a save the server refused is not a save that happened, and the next
        // action should carry the earlier one with it rather than lose both.
        set({ saveError: error instanceof Error && error.message ? error.message : t('rss.error.save_failed') })
        console.warn('[inkstone] RSS library save failed', error)
      }
    })()
    saveInFlight = run
    void run.finally(() => {
      if (saveInFlight !== run) return
      saveInFlight = null
      if (retry && dirty && !saveTimer) {
        saveTimer = window.setTimeout(() => {
          saveTimer = 0
          void flushSave()
        }, SAVE_DEBOUNCE_MS)
      }
    })
    return run
  }

  /**
   * The debounce is a promise about a few seconds, not about the tab never closing.
   *
   * `pagehide` is what still fires when the browser throws the document away (the app forbids
   * `beforeunload`'s dialog), and a hidden tab may never come back. Both send the pending change set
   * now, the same way the reading library's own leave handler does; `flushSave` is idempotent, so a
   * page that was already clean costs nothing.
   */
  const flushOnLeave = (): void => {
    if (viewTimer) window.clearTimeout(viewTimer)
    viewTimer = 0
    if (saveTimer) window.clearTimeout(saveTimer)
    saveTimer = 0
    writeIndex()
    void flushSave(true)
  }
  function dueFeedIds(now = Date.now()): string[] {
    const interval = useSession.getState().settings.rss.refreshIntervalMinutes * 60_000
    if (interval <= 0) return []
    return get().library.feeds
      .filter(feed => !feed.paused)
      .filter(feed => now - Math.max(feed.updatedAt, feed.lastAttemptAt) >= Math.max(interval, refreshBackoffMs(feed.errorCount)))
      .map(feed => feed.id)
  }

  function refreshDueFeeds(): void {
    if (navigator.onLine === false) return
    if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return
    const due = dueFeedIds()
    if (due.length) void get().refresh(due)
  }

  function scheduleAutoRefresh(): void {
    if (autoRefreshTimer) window.clearInterval(autoRefreshTimer)
    autoRefreshTimer = 0
    if (navigator.onLine === false) return
    const interval = useSession.getState().settings.rss.refreshIntervalMinutes * 60_000
    if (interval <= 0) return
    autoRefreshTimer = window.setInterval(refreshDueFeeds, interval)
  }

  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', flushOnLeave)
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') flushOnLeave()
      else refreshDueFeeds()
    })
  }

  function writeIndex(): void {
    if (get().status === 'ready') {
      const current = structuredClone(get().library)
      const ownerId = get().ownerId
      index = dirty
        ? { ...index, ownerId, pendingLibrary: current }
        : { ...index, ownerId, library: current, pendingLibrary: undefined, savedAt: get().savedAt }
    }
    const pending = dirty
    const generation = saveGeneration
    void localDb.persistRssCacheIndex(index).catch((error: unknown) => {
      if (generation !== saveGeneration) return
      console.warn('[inkstone] RSS local library snapshot could not be written', error)
      if (pending) set({ saveError: t('rss.error.save_failed') })
    })
  }

  /** What one feed's articles cost, split so the storage panel can say what the bytes are. */
  function cacheMeta(entries: RssEntry[], fetchedAt: number): RssCacheMeta {
    const encoder = new TextEncoder()
    return {
      fetchedAt,
      accessedAt: Date.now(),
      bytes: encoder.encode(JSON.stringify(entries)).byteLength,
      body: entries.reduce((sum, entry) => sum + encoder.encode(entry.content).byteLength, 0),
      count: entries.length,
    }
  }

  /** Hand the durable index to the components that show it. The index itself stays module-private. */
  function publishCache(): void {
    set({ cache: { ...index.articles } })
  }

  /** Keep the device cache inside its ceiling by dropping the feeds it has touched least recently. */
  async function trimCache(): Promise<void> {
    let total = Object.values(index.articles).reduce((sum, meta) => sum + meta.bytes, 0)
    if (total <= RSS_LIMITS.cacheBytes) return
    for (const [feedId, meta] of Object.entries(index.articles).sort((a, b) => (a[1].accessedAt ?? a[1].fetchedAt) - (b[1].accessedAt ?? b[1].fetchedAt))) {
      if (total <= RSS_LIMITS.cacheBytes) break
      delete index.articles[feedId]
      total -= meta.bytes
      await localDb.dropRssArticles(feedId)
      set((state) => {
        const articles = { ...state.articles }
        const fetchedAt = { ...state.fetchedAt }
        delete articles[feedId]
        delete fetchedAt[feedId]
        return { articles, fetchedAt, allCached: null }
      })
    }
    writeIndex()
    publishCache()
  }

  async function storeArticles(feedId: string, entries: RssEntry[], fetched = Date.now()): Promise<void> {
    index = { ...index, articles: { ...index.articles, [feedId]: cacheMeta(entries, fetched) } }
    await localDb.saveRssArticles({ feedId, fetchedAt: fetched, entries })
    // The index is what a later load asks before it goes to the network: which feeds this device
    // really holds, when it last saw them, and how much room they take. Written only here, it stays
    // true to the blobs beside it — and a reload gets to keep its conditional GETs instead of
    // refetching every subscription because the ledger said nothing was cached.
    writeIndex()
    publishCache()
    set(state => ({
      articles: { ...state.articles, [feedId]: entries },
      fetchedAt: { ...state.fetchedAt, [feedId]: fetched },
      allCached: null,
    }))
    await trimCache()
  }

  /** Read one feed's articles back from the device cache, at most once per feed at a time. */
  function ensureArticles(feedId: string): Promise<void> {
    if (get().articles[feedId]) return Promise.resolve()
    const ongoing = loading.get(feedId)
    if (ongoing) return ongoing
    const run = (async () => {
      const cached = await localDb.loadRssArticles(feedId)
      if (!cached) {
        if (navigator.onLine !== false) {
          try {
            const remote = await api.rss.articles(feedId)
            if (remote.articles.length) {
              // A server row is a preview: mark it as not freshly fetched from the feed so the next
              // refresh still pulls the full document and any body the server released.
              await storeArticles(feedId, remote.articles, 0)
              return
            }
          }
          catch (error) {
            console.warn('[inkstone] RSS server articles could not be loaded', { feedId, error })
          }
        }
        // The index is what a refresh trusts to decide whether a validator is worth sending. An
        // entry whose blob is gone would vouch for a list this device does not have, and the feed
        // would answer `304` to a browser that has nothing to show.
        if (index.articles[feedId]) {
          delete index.articles[feedId]
          writeIndex()
        }
        return
      }
      // Reading a blob is an access for LRU purposes. Re-measuring also upgrades ledgers written
      // before bodies, counts and UTF-8 byte accounting existed.
      index = { ...index, articles: { ...index.articles, [feedId]: cacheMeta(cached.entries, cached.fetchedAt) } }
      writeIndex()
      publishCache()
      set((state) => {
        if (state.articles[feedId]) return state
        return {
          articles: { ...state.articles, [feedId]: cached.entries },
          fetchedAt: { ...state.fetchedAt, [feedId]: cached.fetchedAt },
        }
      })
      })().finally(() => loading.delete(feedId))
    loading.set(feedId, run)
    return run
  }

  function patchFeed(feedId: string, patch: Partial<RssFeed>): void {
    set(state => ({
      library: {
        ...state.library,
        feeds: state.library.feeds.map(feed => (feed.id === feedId ? { ...feed, ...patch } : feed)),
      },
    }))
  }

  function markFeedFailed(feed: RssFeed, error: string): void {
    patchFeed(feed.id, {
      error: error.slice(0, RSS_LIMITS.errorChars),
      lastAttemptAt: Date.now(),
      errorCount: feed.errorCount + 1,
      lastErrorAt: Date.now(),
    })
  }

  function viewKey(): string {
    return channelKey(get().channel)
  }

  function readView(key: string): RssChannelView {
    const stored = get().views[key]
    const durable = index.views[key]
    if (stored) {
      // Scroll positions are kept in the index without a state write, so the stored record can be
      // one update behind the durable copy.
      if (!durable || (durable.readerTop === stored.readerTop && durable.listTop === stored.listTop)) return stored
      return { ...stored, readerTop: durable.readerTop, listTop: durable.listTop }
    }
    if (durable) return durable
    const rss = useSession.getState().settings.rss
    return {
      ...DEFAULT_VIEW,
      filter: rss.defaultFilter === 'unread' || rss.defaultFilter === 'starred' ? rss.defaultFilter : 'all',
      sort: rss.sortOrder,
    }
  }

  function writeView(key: string, patch: Partial<RssChannelView>): void {
    const next = { ...readView(key), ...patch }
    set(state => ({ views: { ...state.views, [key]: next } }))
    index = { ...index, views: { ...index.views, [key]: next } }
    if (viewTimer) window.clearTimeout(viewTimer)
    viewTimer = window.setTimeout(() => {
      viewTimer = 0
      writeIndex()
    }, VIEW_WRITE_DEBOUNCE_MS)
  }

  /**
   * A scroll position, kept out of the reactive view record.
   *
   * Scroll events arrive once per frame; writing them through {@link writeView} replaced `views`
   * on every frame and re-rendered every component subscribed to the store. The durable index
   * still gets the whole view, debounced, and {@link readView} hands the position back when an
   * article or channel is opened again.
   */
  function rememberViewPosition(key: string, patch: Partial<Pick<RssChannelView, 'readerTop' | 'listTop'>>): void {
    const current = readView(key)
    const next = { ...current, ...patch }
    if (next.readerTop === current.readerTop && next.listTop === current.listTop) return
    index = { ...index, views: { ...index.views, [key]: next } }
    if (viewTimer) window.clearTimeout(viewTimer)
    viewTimer = window.setTimeout(() => {
      viewTimer = 0
      writeIndex()
    }, VIEW_WRITE_DEBOUNCE_MS)
  }

  /** The feeds a channel is made of, with their articles read into memory first. */
  async function prepare(channel: RssChannel): Promise<void> {
    const members = feedsForChannel(get().library, channel)
    for (let offset = 0; offset < members.length; offset += FEED_PREPARE_BATCH) {
      await Promise.all(members.slice(offset, offset + FEED_PREPARE_BATCH).map(feed => ensureArticles(feed.id)))
    }
    if (navigator.onLine !== false) {
      const preview = members.filter(feed => !feed.paused && index.articles[feed.id]?.fetchedAt === 0).map(feed => feed.id)
      if (preview.length) void get().refresh(preview)
    }
  }

  /**
   * One feed's worth of parsing, or null when the document is not a feed.
   *
   * Bodies are sanitized here, once, on the way into the cache — so what a reader later saves to a
   * note is the same string they were shown, and a corrupt document cannot take a whole refresh
   * down with it.
   */
  function parseArticle(xml: string, url: string): (ParsedFeed & { entries: RssEntry[] }) | null {
    try {
      const parsed = parseFeed(xml, url)
      return { ...parsed, entries: parsed.entries.map(entry => ({ ...entry, content: sanitizeFeedHtml(entry.content, entry.link) })) }
    }
    catch (error) {
      if (error instanceof FeedParseError) return null
      console.warn('[inkstone] RSS document could not be read', url, error)
      return null
    }
  }

  /** Find the folder a name belongs to under one parent, or add it. Names that fold together
   * land in one shelf, and only within the parent they were typed under.
   */
  function groupForName(groups: RssGroup[], name: string, parentId: string | null = null): { list: RssGroup[], id: string } {
    const trimmed = name.trim().slice(0, RSS_LIMITS.groupChars)
    if (!trimmed) return { list: groups, id: '' }
    const existing = groups.find(group => (group.parentId ?? '') === (parentId ?? '') && groupKey(group.name) === groupKey(trimmed))
    if (existing) return { list: groups, id: existing.id }
    const id = newGroupId()
    return { list: [...groups, newGroup(id, trimmed, groups.length, parentId)], id }
  }

  const byPosition = (a: { position: number }, b: { position: number }): number => a.position - b.position

  async function performRefresh(feedIds?: string[], options: { force?: boolean, staleMs?: number } = {}): Promise<RssRefreshSummary> {
    const started = Date.now()
    const now = Date.now()
    const generation = refreshGeneration
    const { feeds } = get().library
    const wanted = new Set(feedIds?.length ? feedIds : feeds.map(feed => feed.id))
    const candidates = orderByStaleness(feeds.filter(feed => wanted.has(feed.id)
      && feedWantsRefresh(feed, now, options.force === true, options.staleMs ?? 0)))
    if (!candidates.length) {
      return { refreshed: 0, changed: 0, unchanged: 0, failed: 0, skipped: 0, elapsedMs: 0 }
    }
    set({ refreshing: candidates.map(feed => feed.id), progress: { done: 0, total: candidates.length } })
    let changed = 0
    let unchanged = 0
    let failed = 0
    let done = 0
    try {
      batches: for (let offset = 0; offset < candidates.length; offset += FETCH_BATCH) {
        const batch = candidates.slice(offset, offset + FETCH_BATCH)
        let results: Awaited<ReturnType<typeof api.rss.fetch>>['results'] = []
        try {
          results = (await api.rss.fetch(batch.map(feed => {
            // A validator is only worth sending to a device that has something to validate. The
            // library carries the etag across browsers, so a second device that asked anyway got
            // `304 Not Modified` for a list it did not have — and stayed empty forever.
            const holds = !!index.articles[feed.id]
            return {
              url: feed.url,
              etag: options.force || !holds ? undefined : feed.etag || undefined,
              lastModified: options.force || !holds ? undefined : feed.lastModified || undefined,
            }
          }))).results
        }
        catch (error) {
          if (generation !== refreshGeneration) break batches
          // The whole batch is unreachable: keep each feed's old articles and count them failed.
          for (const feed of batch) markFeedFailed(feed, error instanceof Error && error.message ? error.message : t('rss.error.unreachable'))
          failed += batch.length
          done += batch.length
          set({ progress: { done, total: candidates.length } })
          continue
        }
        for (const feed of batch) {
          if (generation !== refreshGeneration) break batches
          const result = results.find(item => canonicalFeedUrl(item.url) === canonicalFeedUrl(feed.url))
          if (!result) {
            failed++
            done++
            markFeedFailed(feed, t('rss.error.unreachable'))
            continue
          }
          if (!result.ok) {
            failed++
            done++
            markFeedFailed(feed, result.reason ? reasonMessage(result.reason, result.status) : t('rss.error.unreachable'))
            continue
          }
          if (result.status === 304) {
            unchanged++
            done++
            if (result.finalUrl && canonicalFeedUrl(result.finalUrl) !== canonicalFeedUrl(feed.url)) patchFeed(feed.id, { url: result.finalUrl })
            patchFeed(feed.id, { updatedAt: Date.now(), lastAttemptAt: Date.now(), error: '', errorCount: 0, lastErrorAt: 0 })
            continue
          }
          const parsed = parseArticle(result.xml ?? '', feed.url)
          if (!parsed) {
            failed++
            done++
            markFeedFailed(feed, t('rss.error.not_a_feed'))
            continue
          }
          const aliases = new Map<string, string>()
          const previousEntries = get().articles[feed.id] ?? []
          for (const next of parsed.entries) {
            const key = remoteContentKey(next.link)
            if (!key) continue
            for (const previous of previousEntries) {
              if (previous.id !== next.id && remoteContentKey(previous.link) === key) aliases.set(previous.id, next.id)
            }
          }
          if (aliases.size) {
            set((state) => {
              const views = { ...state.views }
              for (const [viewKey, view] of Object.entries(views)) {
                const entryId = aliases.get(view.entryId)
                if (entryId) views[viewKey] = { ...view, entryId }
              }
              const results = { ...state.results }
              for (const [id, result] of Object.entries(results)) {
                const nextId = aliases.get(id)
                if (!nextId) continue
                if (!results[nextId]) results[nextId] = result
                delete results[id]
              }
              return { library: migrateEntryMarks(state.library, aliases), views, results, allCached: null }
            })
          }
          try {
            const entries = parsed.entries.map(entry => ({ ...entry, feedId: feed.id }))
            await storeArticles(feed.id, entries)
            if (result.finalUrl && canonicalFeedUrl(result.finalUrl) !== canonicalFeedUrl(feed.url)) patchFeed(feed.id, { url: result.finalUrl })
          }
          catch (error) {
            failed++
            done++
            markFeedFailed(feed, error instanceof Error && error.message ? error.message : t('rss.error.unreachable'))
            continue
          }
          if (generation !== refreshGeneration) break batches
          changed++
          done++
          patchFeed(feed.id, {
            title: feed.titleLocked ? feed.title : parsed.title || feed.title,
            siteUrl: parsed.siteUrl || feed.siteUrl,
            imageUrl: parsed.imageUrl || feed.imageUrl,
            updatedAt: Date.now(),
            lastAttemptAt: Date.now(),
            error: '',
            errorCount: 0,
            lastErrorAt: 0,
            etag: result.etag ?? feed.etag,
            lastModified: result.lastModified ?? feed.lastModified,
          })
        }
        if (generation === refreshGeneration) set({ progress: { done, total: candidates.length } })
      }
    }
    finally {
      if (generation === refreshGeneration) set({ refreshing: [], progress: null })
    }
    if (generation === refreshGeneration) {
      scheduleSave()
      await flushSave()
    }
    return {
      refreshed: done,
      changed,
      unchanged,
      failed,
      skipped: candidates.length - done,
      elapsedMs: Date.now() - started,
    }
  }

  return {
    get saveTimer() { return saveTimer },
    set saveTimer(value) { saveTimer = value },
    get saveInFlight() { return saveInFlight },
    set saveInFlight(value) { saveInFlight = value },
    get dirty() { return dirty },
    set dirty(value) { dirty = value },
    get saveRevision() { return saveRevision },
    set saveRevision(value) { saveRevision = value },
    get saveGeneration() { return saveGeneration },
    set saveGeneration(value) { saveGeneration = value },
    get autoRefreshTimer() { return autoRefreshTimer },
    set autoRefreshTimer(value) { autoRefreshTimer = value },
    get viewTimer() { return viewTimer },
    set viewTimer(value) { viewTimer = value },
    get index() { return index },
    set index(value) { index = value },
    get sent() { return sent },
    set sent(value) { sent = value },
    loading,
    get refreshInFlight() { return refreshInFlight },
    set refreshInFlight(value) { refreshInFlight = value },
    get refreshGeneration() { return refreshGeneration },
    set refreshGeneration(value) { refreshGeneration = value },
    get reconnect() { return reconnect },
    set reconnect(value) { reconnect = value },
    scheduleSave,
    flushSave,
    flushOnLeave,
    dueFeedIds,
    refreshDueFeeds,
    scheduleAutoRefresh,
    writeIndex,
    cacheMeta,
    publishCache,
    trimCache,
    storeArticles,
    ensureArticles,
    patchFeed,
    markFeedFailed,
    viewKey,
    readView,
    writeView,
    rememberViewPosition,
    prepare,
    parseArticle,
    groupForName,
    byPosition,
    performRefresh,
  }
}
