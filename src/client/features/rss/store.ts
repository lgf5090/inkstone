/**
 * The reader's state: what is subscribed, what this device has read, and what is on screen.
 *
 * Three stores meet here, and the split is the design:
 *
 *  — the **library** (subscriptions, groups, read marks, favourites) belongs to the account and
 *    travels between devices, so it is saved to the Worker, debounced, and refused outright if it
 *    would arrive truncated;
 *  — the **articles** belong to this device. They are rebuildable from the network, so they go in
 *    IndexedDB under a byte ceiling rather than into the account row, where 400 feeds would be a
 *    megabyte per save;
 *  — the **view** (which article, which filter, how far down the list) is transient enough that
 *    losing it costs a reader a second, so it is kept per channel in memory and written out with
 *    the cache index rather than synced.
 *
 * Everything that can fail does so here rather than in a component: a refresh that half-worked has
 * to leave the feeds that answered showing their new articles and the ones that did not keeping
 * their old ones, and a save the server refused has to stay pending so the reader's next action
 * carries it instead of losing it.
 */
import { create } from 'zustand'
import { canonicalFeedUrl, safeHttpUrl, emptyLibrary, feedIdFor, newFeed, parseRssLibrary, RSS_LIMITS, type RssEntry, type RssFeed, type RssLibrary } from '@shared/rss/model'
import { channelKey, descendantGroupIds, feedShelfOrder, groupKey, parseChannelKey } from '@shared/rss/reading'
import { api } from '../../lib/api'
import { localDb } from '../../lib/db'
import { t } from '../../lib/i18n'
import { useSession } from '../../store/session'
import { rssReasonMessage as reasonMessage } from './reason'
import { FEED_PREPARE_BATCH, emptyIndex, normaliseIndex, normaliseResults, resultStamp, trimResults } from './rss-store-support'
import type { RssAiResult, RssState } from './rss-store-support'
import { createRssRuntime } from './rss-store-runtime'

export const useRss = create<RssState>((set, get) => {
  const runtime = createRssRuntime(set, get)

return {
    status: 'idle',
    ownerId: '',
    offline: false,
    library: emptyLibrary(),
    articles: {},
    fetchedAt: {},
    cache: {},
    results: {},
    allCached: null,
    views: {},
    channel: { kind: 'all' },
    refreshing: [],
    progress: null,
    saveError: null,
    savedAt: 0,

    async load() {
      const userId = useSession.getState().user?.id ?? ''
      if (get().ownerId !== userId) get().reset()
      else if (get().status === 'loading' || get().status === 'ready') return
      set({ status: 'loading', ownerId: userId })
      const [storedIndex, storedResults] = await Promise.all([localDb.loadRssCacheIndex(), localDb.loadRssResults()])
      const storedOwner = storedIndex && typeof storedIndex === 'object' && 'ownerId' in storedIndex && typeof storedIndex.ownerId === 'string'
        ? storedIndex.ownerId
        : ''
      const owned = storedIndex && (!storedOwner || storedOwner === userId) ? storedIndex : null
      runtime.index = normaliseIndex(owned)
      runtime.publishCache()
      set({ results: normaliseResults(storedResults) })
      let library: RssLibrary
      let baseline: RssLibrary
      let fromCache = false
      try {
        const response = await api.rss.load()
        baseline = parseRssLibrary(response.library).data ?? emptyLibrary()
        runtime.index = { ...runtime.index, library: structuredClone(baseline) }
        library = runtime.index.pendingLibrary ?? baseline
        runtime.dirty = Boolean(runtime.index.pendingLibrary)
        if (runtime.dirty) runtime.saveRevision++
        set({ savedAt: response.savedAt, offline: false })
      }
      catch (error) {
        console.warn('[inkstone] RSS library could not be loaded', error)
        const cached = runtime.index.pendingLibrary ?? runtime.index.library
        if (!cached) {
          set({
            status: 'error',
            saveError: error instanceof Error && error.message ? error.message : t('rss.error.load_failed'),
          })
          return
        }
        library = cached
        baseline = runtime.index.library ?? emptyLibrary()
        runtime.dirty = Boolean(runtime.index.pendingLibrary)
        fromCache = true
        set({ savedAt: runtime.index.savedAt ?? 0, offline: true })
      }
      const channel = parseChannelKey(library.lastChannel)
      set({ library, views: runtime.index.views, channel, status: 'ready' })
      runtime.sent = structuredClone(baseline)
      runtime.writeIndex()
      await runtime.prepare(channel)
      if (runtime.dirty) await runtime.flushSave()
      if (fromCache) {
        const onOnline = (): void => {
          runtime.reconnect = null
          void get().reconcile()
        }
        runtime.reconnect = onOnline
        window.addEventListener('online', onOnline, { once: true })
        return
      }
      // A feed this device holds no articles for is stale by definition: a second browser, a
      // cleared cache or an eviction all leave the subscription list intact and the reading empty,
      // and rss.no_articles is not an honest answer when the feed was never asked for.
      const missing = library.feeds.filter(feed => !feed.paused && !runtime.index.articles[feed.id])
      if (missing.length) void get().refresh(missing.map(feed => feed.id))
      runtime.scheduleAutoRefresh()
      runtime.refreshDueFeeds()
    },

    async reloadFromServer() {
      if (get().status !== 'ready' || runtime.dirty || runtime.saveInFlight) return
      try {
        const response = await api.rss.load()
        const library = parseRssLibrary(response.library).data ?? emptyLibrary()
        set({ library: { ...library, lastChannel: get().library.lastChannel }, savedAt: response.savedAt, saveError: null, offline: false })
        runtime.sent = structuredClone(get().library)
        runtime.writeIndex()
        runtime.scheduleAutoRefresh()
        runtime.refreshDueFeeds()
      }
      catch (error) {
        set({ saveError: error instanceof Error && error.message ? error.message : t('rss.error.load_failed'), offline: true })
        console.warn('[inkstone] RSS library could not be reloaded', error)
      }
    },

    async reconcile() {
      if (get().ownerId !== (useSession.getState().user?.id ?? '')) return
      await get().flush()
      if (runtime.dirty || runtime.saveInFlight) return
      await get().reloadFromServer()
    },

    reset() {
      if (runtime.reconnect) window.removeEventListener('online', runtime.reconnect)
      runtime.reconnect = null
      if (runtime.saveTimer) window.clearTimeout(runtime.saveTimer)
      if (runtime.autoRefreshTimer) window.clearInterval(runtime.autoRefreshTimer)
      runtime.autoRefreshTimer = 0
      if (runtime.viewTimer) window.clearTimeout(runtime.viewTimer)
      runtime.viewTimer = 0
      runtime.saveTimer = 0
      runtime.dirty = false
      runtime.saveRevision = 0
      runtime.saveGeneration++
      runtime.refreshGeneration++
      runtime.sent = null
      runtime.index = emptyIndex()
      runtime.loading.clear()
      set({
        status: 'idle',
        ownerId: '',
        offline: false,
        library: emptyLibrary(),
        articles: {},
        fetchedAt: {},
        cache: {},
        results: {},
        allCached: null,
        views: {},
        channel: { kind: 'all' },
        refreshing: [],
        progress: null,
        saveError: null,
        savedAt: 0,
      })
    },

    async open(channel) {
      const key = channelKey(channel)
      set(state => ({ channel, library: { ...state.library, lastChannel: key } }))
      runtime.scheduleSave()
      await runtime.prepare(channel)
    },

    setFilter(filter) {
      runtime.writeView(runtime.viewKey(), { filter })
    },

    setQuery(query) {
      runtime.writeView(runtime.viewKey(), { query })
    },

    setListTop(listTop, key) {
      runtime.rememberViewPosition(key ?? runtime.viewKey(), { listTop })
    },

    setReaderTop(readerTop, key) {
      runtime.rememberViewPosition(key ?? runtime.viewKey(), { readerTop })
    },

    setSort(sort) {
      runtime.writeView(runtime.viewKey(), { sort })
    },

    setPlatform(platform) {
      runtime.writeView(runtime.viewKey(), { platform })
    },

    setVersion(version) {
      runtime.writeView(runtime.viewKey(), { version })
    },

    rememberResult(entryId, kind, text) {
      const answer = text.trim()
      if (!entryId || !answer) return
      set((state) => {
        const current = state.results[entryId] ?? { at: 0 }
        const next: RssAiResult = { ...current, at: resultStamp(), [kind]: answer }
        return { results: trimResults({ ...state.results, [entryId]: next }) }
      })
      void localDb.saveRssResults(get().results)
    },

    forgetResult(entryId, kind) {
      set((state) => {
        const current = state.results[entryId]
        if (!current || !current[kind]) return state
        const next = { ...current }
        delete next[kind]
        const results = { ...state.results }
        if (next.summary || next.translation) results[entryId] = next
        else delete results[entryId]
        return { results: trimResults(results) }
      })
      void localDb.saveRssResults(get().results)
    },

    hideEntries(entryIds, hidden) {
      if (!entryIds.length) return
      set((state) => {
        const dropping = new Set(entryIds)
        const kept = state.library.hiddenIds.filter(id => !dropping.has(id))
        // Newest-first like the read marks, so the ceiling drops the oldest dismissals.
        const hiddenIds = hidden ? [...new Set([...entryIds, ...kept])].slice(0, RSS_LIMITS.hiddenIds) : kept
        return { library: { ...state.library, hiddenIds } }
      })
      runtime.scheduleSave()
    },

    setFeedTags(feedId, tags) {
      runtime.patchFeed(feedId, { tags: tags.slice(0, RSS_LIMITS.tagsPerFeed) })
      runtime.scheduleSave()
    },

    moveFeedTo(feedId, groupId, index = -1) {
      set((state) => {
        const feeds = state.library.feeds.map(feed => ({ ...feed }))
        const at = feeds.findIndex(feed => feed.id === feedId)
        if (at < 0) return {}
        const [moving] = feeds.splice(at, 1)
        moving.groupId = groupId
        // The array itself follows the shelf order, because a merged list reads the library in
        // array order: renumbering the field while the array stayed behind would sort two ways.
        const shelf: number[] = []
        feeds.forEach((feed, position) => {
          if (feed.groupId === groupId) shelf.push(position)
        })
        const wanted = index < 0 || index > shelf.length ? shelf.length : index
        const into = wanted >= shelf.length ? feeds.length : shelf[wanted]
        feeds.splice(into, 0, moving)
        feeds
          .filter(feed => feed.groupId === groupId)
          .forEach((feed, position) => { feed.order = position })
        return { library: { ...state.library, feeds } }
      })
      runtime.scheduleSave()
    },

    moveGroupTo(groupId, parentId, index = -1) {
      set((state) => {
        const groups = state.library.groups.map(group => ({ ...group }))
        const moving = groups.find(group => group.id === groupId)
        if (!moving) return {}
        if (parentId && (parentId === groupId || descendantGroupIds(groups, groupId).has(parentId))) return {}
        moving.parentId = parentId
        const siblings = groups.filter(group => (group.parentId ?? '') === (parentId ?? '') && group.id !== groupId).sort(runtime.byPosition)
        siblings.splice(index < 0 ? siblings.length : Math.min(index, siblings.length), 0, moving)
        const now = Date.now()
        siblings.forEach((group, position) => { group.position = position; group.updatedAt = now })
        return { library: { ...state.library, groups } }
      })
      runtime.scheduleSave()
    },

    setGroupAppearance(groupId, patch) {
      set(state => ({
        library: {
          ...state.library,
          groups: state.library.groups.map(group => (group.id === groupId ? { ...group, ...patch, updatedAt: Date.now() } : group)),
        },
      }))
      runtime.scheduleSave()
    },

    openEntry(entryId) {
      const current = runtime.readView(runtime.viewKey())
      runtime.writeView(runtime.viewKey(), { entryId, readerTop: current.entryId === entryId ? current.readerTop : 0 })
      get().markOpened(entryId)
      if (useSession.getState().settings.rss.markReadOnOpen) get().markRead([entryId], true)
    },

    closeEntry() {
      runtime.writeView(runtime.viewKey(), { entryId: '', readerTop: 0 })
    },

    view: () => runtime.readView(runtime.viewKey()),

    markRead(entryIds, read) {
      if (!entryIds.length) return
      set((state) => {
        const dropping = new Set(entryIds)
        const kept = state.library.readIds.filter(id => !dropping.has(id))
        // Read marks are kept newest-first so the ceiling drops the oldest history, not today's.
        const readIds = read ? [...new Set([...entryIds, ...kept])].slice(0, RSS_LIMITS.readIds) : kept
        return { library: { ...state.library, readIds } }
      })
      runtime.scheduleSave()
    },

    markReadBefore(feedIds, before) {
      const wanted = new Set(feedIds)
      if (!wanted.size || !Number.isFinite(before) || before <= 0) return
      set((state) => {
        const feeds = state.library.feeds.map(feed => wanted.has(feed.id)
          ? { ...feed, readBefore: Math.max(feed.readBefore ?? 0, before) }
          : feed)
        const older = Object.values(state.articles).flat().filter(entry => wanted.has(entry.feedId)
          && entry.publishedTs !== null && entry.publishedTs <= before).map(entry => entry.id)
        const readIds = [...new Set([...older, ...state.library.readIds])].slice(0, RSS_LIMITS.readIds)
        return { library: { ...state.library, feeds, readIds } }
      })
      runtime.scheduleSave()
    },

    toggleFavorite(entryId) {
      set((state) => {
        const has = state.library.favorites.includes(entryId)
        const favorites = has
          ? state.library.favorites.filter(id => id !== entryId)
          : [entryId, ...state.library.favorites].slice(0, RSS_LIMITS.favorites)
        return { library: { ...state.library, favorites } }
      })
      runtime.scheduleSave()
    },

    toggleLater(entryId) {
      set((state) => {
        const has = state.library.readLater.includes(entryId)
        const readLater = has
          ? state.library.readLater.filter(id => id !== entryId)
          : [entryId, ...state.library.readLater].slice(0, RSS_LIMITS.readLater)
        return { library: { ...state.library, readLater } }
      })
      runtime.scheduleSave()
    },

    markEntries(entryIds, patch) {
      if (!entryIds.length || (patch.favorite === undefined && patch.later === undefined)) return
      set((state) => {
        const ids = new Set(entryIds)
        const unique = entryIds.filter((id, index) => entryIds.indexOf(id) === index)
        let library = state.library
        if (patch.favorite !== undefined) {
          const current = library.favorites
          const added = unique.filter(id => !current.includes(id))
          const favorites = (patch.favorite ? [...added.reverse(), ...current] : current.filter(id => !ids.has(id))).slice(0, RSS_LIMITS.favorites)
          library = { ...library, favorites }
        }
        if (patch.later !== undefined) {
          const current = library.readLater
          const added = unique.filter(id => !current.includes(id))
          const readLater = (patch.later ? [...added.reverse(), ...current] : current.filter(id => !ids.has(id))).slice(0, RSS_LIMITS.readLater)
          library = { ...library, readLater }
        }
        return { library }
      })
      runtime.scheduleSave()
    },

    markOpened(entryId) {
      set(state => ({ library: { ...state.library, opened: { ...state.library.opened, [entryId]: Date.now() } } }))
      runtime.scheduleSave()
    },

    rememberSavedNote(entryId, kind, noteId) {
      set(state => ({
        library: { ...state.library, savedNotes: { ...state.library.savedNotes, [`${entryId}|${kind}`]: noteId } },
      }))
      runtime.scheduleSave()
    },

    async refresh(feedIds, options = {}) {
      while (runtime.refreshInFlight) await runtime.refreshInFlight
      const run = runtime.performRefresh(feedIds, options)
      runtime.refreshInFlight = run
      try {
        return await run
      }
      finally {
        if (runtime.refreshInFlight === run) runtime.refreshInFlight = null
      }
    },

    async addFeed(rawUrl, groupId = '') {
      // The address is fetched exactly as the reader wrote it and canonicalisation is only ever
      // a comparison: `www.` and a trailing slash are how a host is *named*, not what it answers to,
      // and asking for the folded form can get a refusal the written form never would.
      const written = safeHttpUrl((rawUrl || '').trim())
      if (!written) return { ok: false, error: t('rss.error.url_invalid') }
      let url = written.href
      if (get().library.feeds.some(feed => canonicalFeedUrl(feed.url) === canonicalFeedUrl(url))) {
        return { ok: false, error: t('rss.error.already_subscribed') }
      }
      if (get().library.feeds.length >= RSS_LIMITS.feeds) {
        return { ok: false, error: t('rss.error.feed_limit', { n: RSS_LIMITS.feeds }) }
      }
      let result
      try {
        result = (await api.rss.fetch([{ url }])).results[0]
      }
      catch (error) {
        return { ok: false, error: error instanceof Error && error.message ? error.message : t('rss.error.unreachable') }
      }
      if (result?.reason === 'not-a-feed') {
        try {
          const discovered = await api.rss.discover(url)
          if (discovered.feeds[0]) {
            url = discovered.feeds[0]
            result = (await api.rss.fetch([{ url }])).results[0]
          }
        }
        catch (error) {
          return { ok: false, error: error instanceof Error && error.message ? error.message : t('rss.error.unreachable') }
        }
      }
      if (!result?.ok || !result.xml) {
        return { ok: false, error: result?.reason ? reasonMessage(result.reason, result?.status) : t('rss.error.unreachable') }
      }
      if (result.finalUrl) url = result.finalUrl
      if (get().library.feeds.some(feed => canonicalFeedUrl(feed.url) === canonicalFeedUrl(url))) {
        return { ok: false, error: t('rss.error.already_subscribed') }
      }
      const parsed = runtime.parseArticle(result.xml, url)
      if (!parsed) return { ok: false, error: t('rss.error.not_a_feed') }
      const id = feedIdFor(url)
      const feed = newFeed(id, url, parsed.title || new URL(url).hostname, get().library.feeds.length)
      feed.groupId = groupId
      feed.siteUrl = parsed.siteUrl
      feed.imageUrl = parsed.imageUrl
      feed.updatedAt = Date.now()
      feed.lastAttemptAt = Date.now()
      feed.etag = result.etag ?? ''
      feed.lastModified = result.lastModified ?? ''
      set(state => ({ library: { ...state.library, feeds: [...state.library.feeds, feed] } }))
      await runtime.storeArticles(id, parsed.entries)
      runtime.scheduleSave()
      await get().open({ kind: 'feed', feedId: id })
      return { ok: true, feed }
    },

    async importFeeds(inputs) {
      const seen = new Set(get().library.feeds.map(feed => canonicalFeedUrl(feed.url)))
      let groups = get().library.groups
      const additions: RssFeed[] = []
      let order = get().library.feeds.length
      for (const input of inputs) {
        const written = safeHttpUrl((input.url || '').trim())
        if (!written) continue
        const url = written.href
        if (seen.has(canonicalFeedUrl(url))) continue
        if (additions.length + order >= RSS_LIMITS.feeds) break
        // An OPML outline chain becomes the same chain of folders here, so a reader who nests
        // their subscriptions gets them back nested instead of as one shelf with a slash in the name.
        let parentId: string | null = null
        for (const name of input.groupPath?.length ? input.groupPath : input.group ? [input.group] : []) {
          const next = runtime.groupForName(groups, name, parentId)
          if (!next.id) break
          groups = next.list
          parentId = next.id
        }
        const feed = newFeed(feedIdFor(url), url, input.title || new URL(url).hostname, order++)
        feed.groupId = parentId ?? ''
        additions.push(feed)
        seen.add(canonicalFeedUrl(url))
      }
      if (!additions.length) return 0
      set(state => ({ library: { ...state.library, feeds: [...state.library.feeds, ...additions], groups } }))
      runtime.scheduleSave()
      await runtime.flushSave()
      return additions.length
    },

    async restoreBackup(backup) {
      await api.rss.restoreBackup(backup)
      const restored = structuredClone(backup.library)
      const keep = new Set(restored.feeds.map(feed => feed.id))
      const removed = Object.keys(get().articles).filter(feedId => !keep.has(feedId))
      runtime.saveGeneration++
      if (runtime.saveTimer) window.clearTimeout(runtime.saveTimer)
      runtime.saveTimer = 0
      runtime.dirty = false
      runtime.sent = structuredClone(restored)
      set((state) => {
        const articles = Object.fromEntries(Object.entries(state.articles).filter(([feedId]) => keep.has(feedId)))
        const fetchedAt = Object.fromEntries(Object.entries(state.fetchedAt).filter(([feedId]) => keep.has(feedId)))
        return {
          library: restored,
          channel: parseChannelKey(restored.lastChannel),
          articles,
          fetchedAt,
          allCached: null,
          saveError: null,
        }
      })
      runtime.index = { ...runtime.index, articles: Object.fromEntries(Object.entries(runtime.index.articles).filter(([feedId]) => keep.has(feedId))) }
      for (const feedId of removed) await localDb.dropRssArticles(feedId)
      const byFeed = new Map<string, RssEntry[]>()
      for (const entry of backup.articles) {
        const list = byFeed.get(entry.feedId) ?? []
        list.push(entry)
        byFeed.set(entry.feedId, list)
      }
      for (const [feedId, entries] of byFeed) {
        if (entries.length) await runtime.storeArticles(feedId, entries, Math.max(...entries.map(entry => entry.fetchedAt ?? 0)) || Date.now())
      }
      runtime.writeIndex()
      await runtime.prepare(restored.lastChannel ? parseChannelKey(restored.lastChannel) : { kind: 'all' })
    },

    removeFeed(feedId) {
      set((state) => {
        const library: RssLibrary = {
          ...state.library,
          feeds: state.library.feeds.filter(feed => feed.id !== feedId),
        }
        const articles = { ...state.articles }
        const fetchedAt = { ...state.fetchedAt }
        delete articles[feedId]
        delete fetchedAt[feedId]
        return { library, articles, fetchedAt, allCached: null }
      })
      void localDb.dropRssArticles(feedId)
      const articles = { ...runtime.index.articles }
      delete articles[feedId]
      runtime.index = { ...runtime.index, articles }
      runtime.writeIndex()
      runtime.publishCache()
      runtime.scheduleSave()
    },

    renameFeed(feedId, title) {
      runtime.patchFeed(feedId, { title: title.trim().slice(0, RSS_LIMITS.nameChars), titleLocked: true })
      runtime.scheduleSave()
    },

    moveFeed(feedId, groupId) {
      runtime.patchFeed(feedId, { groupId })
      runtime.scheduleSave()
    },

    setPaused(feedId, paused) {
      runtime.patchFeed(feedId, { paused, ...(paused ? {} : { errorCount: 0, lastErrorAt: 0 }) })
      runtime.scheduleSave()
    },

    /**
     * Pin a subscription, or let it back down into the shelf.
     *
     * The flag alone would leave two orders in the library — the reader's arrangement and the pinned
     * band — and a drag or a move-up would then compute its index from one and land in the other.
     * So the row is also moved to where the flag puts it, which keeps `order` and the array the same
     * sequence the rail draws.
     */
    setPinned(feedId, pinned) {
      const feed = get().library.feeds.find(item => item.id === feedId)
      if (!feed || feed.pinned === pinned) return
      set(state => ({
        library: {
          ...state.library,
          feeds: state.library.feeds.map(item => (item.id === feedId ? { ...item, pinned } : item)),
        },
      }))
      const shelf = get().library.feeds
        .filter(item => item.groupId === feed.groupId)
        .sort(feedShelfOrder)
      get().moveFeedTo(feedId, feed.groupId, shelf.findIndex(item => item.id === feedId))
    },

    addGroup(name, parentId = null) {
      const { list, id } = runtime.groupForName(get().library.groups, name, parentId)
      if (!id) return ''
      if (list !== get().library.groups) set(state => ({ library: { ...state.library, groups: list } }))
      runtime.scheduleSave()
      return id
    },

    renameGroup(groupId, name) {
      const trimmed = name.trim().slice(0, RSS_LIMITS.groupChars)
      if (!trimmed) return
      const folded = groupKey(trimmed)
      set((state) => {
        const library: RssLibrary = {
          ...state.library,
          groups: state.library.groups.map(group => ({ ...group })),
          feeds: state.library.feeds.map(feed => ({ ...feed })),
        }
        // Renaming onto a name that already exists *in the same parent* merges the two shelves
        // rather than leaving two folders the reader has to keep straight. Under a different
        // parent the same name is deliberate, so it stays its own shelf.
        const moved = library.groups.find(group => group.id === groupId)
        const clash = library.groups.find(group => group.id !== groupId
          && (group.parentId ?? '') === (moved?.parentId ?? '')
          && groupKey(group.name) === folded)
        if (clash) {
          library.groups = library.groups.filter(group => group.id !== groupId)
          for (const feed of library.feeds) if (feed.groupId === groupId) feed.groupId = clash.id
        }
        else {
          const group = library.groups.find(item => item.id === groupId)
          if (group) group.name = trimmed
        }
        return { library }
      })
      runtime.scheduleSave()
    },

    /** Delete a folder. Its subscriptions go to the parent that was removed from, not to the
     * unfiled pile: a reader pruning one shelf should not have everything under it dumped in
     * their lap, and the note folders the reader already knows follow the same rule.
     */
    removeGroup(groupId) {
      set((state) => {
        const gone = state.library.groups.find(group => group.id === groupId)
        const upInto = gone?.parentId ?? ''
        const library: RssLibrary = {
          ...state.library,
          groups: state.library.groups
            .filter(group => group.id !== groupId)
            .map(group => (group.parentId === groupId ? { ...group, parentId: upInto || null } : group)),
          feeds: state.library.feeds.map(feed => (feed.groupId === groupId ? { ...feed, groupId: upInto } : feed)),
        }
        return { library }
      })
      runtime.scheduleSave()
    },

    toggleGroupCollapsed(groupId) {
      set(state => ({
        library: {
          ...state.library,
          groups: state.library.groups.map(group => (group.id === groupId ? { ...group, collapsed: !group.collapsed } : group)),
        },
      }))
      runtime.scheduleSave()
    },

    async loadAllCached() {
      const cached = get().allCached
      if (cached) return cached
      const out: RssEntry[] = []
      const feedIds = Object.keys(runtime.index.articles)
      for (let offset = 0; offset < feedIds.length; offset += FEED_PREPARE_BATCH) {
        const stored = await Promise.all(feedIds.slice(offset, offset + FEED_PREPARE_BATCH).map(feedId => localDb.loadRssArticles(feedId)))
        for (const value of stored) {
          if (!value) continue
          // The index exists to be searched, and a search reads a title and a summary. Keeping the
          // bodies would hold a hundred megabytes of HTML for a lookup that never opens one.
          for (const entry of value.entries) out.push({ ...entry, content: '' })
        }
      }
      out.sort((a, b) => (b.publishedTs ?? 0) - (a.publishedTs ?? 0))
      set({ allCached: out })
      return out
    },

    /** Drop every article this device holds. The library keeps the subscriptions, so the
     * next refresh rebuilds the list from the feeds themselves.
     */
    async clearCache() {
      for (const feedId of Object.keys(runtime.index.articles)) await localDb.dropRssArticles(feedId)
      runtime.index = { ...runtime.index, articles: {} }
      runtime.writeIndex()
      runtime.publishCache()
      set({ articles: {}, fetchedAt: {}, allCached: null })
    },

    /**
     * Keep the rows, drop the bodies.
     *
     * The body is the whole cost of an article cache — a title and a summary are a few dozen
     * characters each — so this is the release valve for a device that wants to stay subscribed to a
     * few hundred feeds without carrying their text. Two things have to follow or the list would lie:
     * the validators go, because a feed that answers `304` would leave the bodies empty for good, and
     * the search index goes, because it was built from bodies this device no longer has.
     */
    async clearBodies() {
      let feeds = 0
      for (const feedId of Object.keys(runtime.index.articles)) {
        const stored = await localDb.loadRssArticles(feedId)
        if (!stored || !stored.entries.some(entry => entry.content)) continue
        const entries = stored.entries.map(entry => ({ ...entry, content: '' }))
        await localDb.saveRssArticles({ feedId, fetchedAt: stored.fetchedAt, entries })
        runtime.index = { ...runtime.index, articles: { ...runtime.index.articles, [feedId]: runtime.cacheMeta(entries, stored.fetchedAt) } }
        set(state => ({ articles: { ...state.articles, [feedId]: entries } }))
        runtime.patchFeed(feedId, { etag: '', lastModified: '' })
        feeds++
      }
      if (!feeds) return 0
      runtime.writeIndex()
      runtime.publishCache()
      set({ allCached: null })
      runtime.scheduleSave()
      return feeds
    },

    async flush(options) {
      if (runtime.viewTimer) window.clearTimeout(runtime.viewTimer)
      runtime.viewTimer = 0
      if (runtime.saveTimer) window.clearTimeout(runtime.saveTimer)
      runtime.saveTimer = 0
      runtime.writeIndex()
      await runtime.flushSave(options?.keepalive)
    },

    retrySave() {
      void runtime.flushSave()
    },

    syncRefreshSchedule() {
      runtime.scheduleAutoRefresh()
    },
  }
})
export * from './rss-store-support'
