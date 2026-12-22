/**
 * The store's own rules, tested without a browser.
 *
 * What is asserted here is the *decision*, not the copy: whether a device that holds no articles
 * asks for them, whether a device that does sends its validator, whether a refused save stays
 * pending. Each of those had a real failure behind it during the port, and a component test would
 * have watched the same symptom from too far away to name the cause.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { channelEntries } from '@shared/rss/reading'
import { emptyLibrary, newFeed, newGroup, parseRssLibrary, RSS_LIMITS, type RssEntry, type RssLibrary } from '@shared/rss/model'
import { applyLibraryPatch } from '@shared/rss/patch'

const feed = {
  id: 'f1',
  url: 'https://example.com/feed.xml',
  title: 'Example',
  siteUrl: 'https://example.com/',
  imageUrl: '',
  groupId: '',
  tags: [],
  order: 0,
  updatedAt: 1,
  lastAttemptAt: 1,
  error: '',
  errorCount: 0,
  lastErrorAt: 0,
  etag: '"v1"',
  lastModified: 'Tue, 02 Sep 2025 08:30:00 GMT',
  paused: false,
  pinned: false,
  titleLocked: false,
}

const saved = { version: 1, feeds: [feed], groups: [], readIds: [], favorites: [], readLater: [], hiddenIds: [], opened: {}, savedNotes: {}, lastChannel: 'feed:f1' }

const atom = `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Example</title>
  <link href="https://example.com/"/><entry><title>First</title><link href="https://example.com/1"/>
  <id>urn:1</id><updated>2025-09-02T10:00:00Z</updated><content type="html">&lt;p&gt;Body one&lt;/p&gt;</content></entry>
  <entry><title>Second</title><link href="https://example.com/2"/><id>urn:2</id>
  <updated>2025-09-01T10:00:00Z</updated><content type="html">&lt;p&gt;Body two&lt;/p&gt;</content></entry></feed>`

const cache = new Map<string, unknown>()
const calls: Array<{ path: string, body?: unknown }> = []
const keepaliveCalls: boolean[] = []
let fetchResults: Array<{ url: string, status: number, ok: boolean, xml?: string, etag?: string, reason?: string }> = []
let saveFails = false
let loadFails = false
let indexWriteFails = false
let indexWrites = 0
let articleLoadActive = 0
let articleLoadMaxActive = 0
let patchWait: Promise<void> | null = null
let fetchWait: Promise<void> | null = null
let fetchActive = 0
let fetchMaxActive = 0
let failedArticleFeed = ''
let serverArticles: RssEntry[] = []
const sessionMock = vi.hoisted(() => ({ id: '' }))

vi.mock('../../lib/db', () => ({
  localDb: {
    loadRssCacheIndex: () => Promise.resolve(cache.get('index') ?? null),
    persistRssCacheIndex: (value: unknown) => {
      indexWrites++
      if (indexWriteFails) return Promise.reject(new Error('IndexedDB unavailable'))
      cache.set('index', value)
      return Promise.resolve()
    },
    loadRssArticles: async (id: string) => {
      articleLoadActive++
      articleLoadMaxActive = Math.max(articleLoadMaxActive, articleLoadActive)
      try {
        await Promise.resolve()
        return cache.get(`articles:${id}`) ?? null
      }
      finally {
        articleLoadActive--
      }
    },
    saveRssArticles: async (value: { feedId: string }) => {
      if (value.feedId === failedArticleFeed) throw new Error('IndexedDB quota exceeded')
      cache.set(`articles:${value.feedId}`, value)
    },
    dropRssArticles: (id: string) => { cache.delete(`articles:${id}`); return Promise.resolve() },
    loadRssAi: () => Promise.resolve(null),
    saveRssAi: () => Promise.resolve(),
    loadRssResults: () => Promise.resolve(cache.get('results') ?? null),
    saveRssResults: (value: unknown) => { cache.set('results', value); return Promise.resolve() },
  },
}))

vi.mock('../../lib/api', () => ({
  api: {
    rss: {
      load: () => {
        calls.push({ path: 'load' })
        if (loadFails) return Promise.reject(new Error('Network unavailable'))
        return Promise.resolve({ savedAt: 1, library: cache.get('library') ?? null })
      },
      save: (library: string, keepalive = false) => {
        keepaliveCalls.push(keepalive)
        calls.push({ path: 'save', body: JSON.parse(library) })
        if (saveFails) return Promise.reject(new Error('The RSS library holds entries that cannot be stored'))
        cache.set('library', JSON.parse(library))
        return Promise.resolve({ savedAt: Date.now() })
      },
      patch: async (patch: unknown, keepalive = false) => {
        keepaliveCalls.push(keepalive)
        calls.push({ path: 'patch', body: patch })
        if (patchWait) await patchWait
        if (saveFails) return Promise.reject(new Error('The RSS library holds entries that cannot be stored'))
        const base = parseRssLibrary(cache.get('library')).data ?? emptyLibrary()
        cache.set('library', applyLibraryPatch(base, patch as never))
        return Promise.resolve({ savedAt: Date.now(), rows: 1 })
      },
      restoreBackup: async (backup: import('@shared/rss/backup').RssBackup) => {
        calls.push({ path: 'restore-backup', body: backup })
        cache.set('library', structuredClone(backup.library))
        return { ok: true, articles: backup.articles.length }
      },
      fetch: async (requests: Array<{ url: string, etag?: string, lastModified?: string }>) => {
        calls.push({ path: 'fetch', body: requests })
        fetchActive++
        fetchMaxActive = Math.max(fetchMaxActive, fetchActive)
        try {
          if (fetchWait) await fetchWait
          return { results: fetchResults }
        }
        finally {
          fetchActive--
        }
      },
      discover: async () => ({ url: '', title: '', feeds: [] }),
      articles: async (feedId: string) => ({ feedId, articles: serverArticles }),
      relayUrl: (url: string) => `/api/rss/relay?url=${encodeURIComponent(url)}`,
    },
  },
}))

vi.mock('../../store/session', () => {
  const state = () => ({ user: sessionMock.id ? { id: sessionMock.id } : undefined, settings: { rss: RSS_SETTINGS } })
  return { useSession: Object.assign(() => state(), { getState: state }) }
})

const RSS_SETTINGS = {
  refreshIntervalMinutes: 0,
  defaultFilter: 'all',
  markReadOnOpen: true,
  images: 'relay',
  showThumbnails: true,
  readingFont: 'serif',
  fontSize: 17,
  lineHeight: 1.8,
  columnWidth: 36,
  sortOrder: 'newest',
  articleFolder: 'RSS',
  dailyNoteTitle: 'YYYY-MM-DD',
  aiEnabled: false,
  aiLanguage: 'interface',
}

const { useRss } = await import('./store')

function reset(): void {
  cache.clear()
  calls.length = 0
  keepaliveCalls.length = 0
  saveFails = false
  loadFails = false
  indexWriteFails = false
  indexWrites = 0
  articleLoadActive = 0
  articleLoadMaxActive = 0
  patchWait = null
  fetchWait = null
  fetchActive = 0
  fetchMaxActive = 0
  failedArticleFeed = ''
  serverArticles.length = 0
  sessionMock.id = ''
  RSS_SETTINGS.refreshIntervalMinutes = 0
  fetchResults = []
  cache.set('library', JSON.parse(JSON.stringify(saved)))
  useRss.getState().reset()
}

beforeEach(reset)
afterEach(() => { vi.restoreAllMocks() })

/** Load, then wait for the refresh it starts so the assertions below are not racing it. */
async function boot(): Promise<void> {
  await useRss.getState().load()
  await vi.waitFor(() => expect(useRss.getState().refreshing).toHaveLength(0))
}

/** A device that has read this feed before: the blob and the index entry that vouches for it. */
function seedCachedArticles(): void {
  const entries = [{ id: 'kept', feedId: 'f1', title: 'Cached', link: 'https://example.com/kept', author: '', publishedTs: 1, summary: '', content: '', imageUrl: '', audioUrl: '' }]
  cache.set('articles:f1', { feedId: 'f1', fetchedAt: Date.now(), entries })
  cache.set('index', { articles: { f1: { fetchedAt: Date.now(), bytes: 100 } }, views: {} })
}

function fetchCalls(): Array<{ path: string, body?: unknown }> {
  return calls.filter(call => call.path === 'fetch')
}

describe('offline cold start', () => {
  it('persists the account library beside the article cache index', async () => {
    await boot()
    const index = cache.get('index') as { library?: RssLibrary }
    expect(index.library?.feeds[0]?.title).toBe('Example')
  })

  it('opens cached subscriptions and articles without fetching when the account is unreachable', async () => {
    seedCachedArticles()
    cache.set('index', {
      ...(cache.get('index') as object),
      library: JSON.parse(JSON.stringify(saved)),
      savedAt: 42,
    })
    loadFails = true
    vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)

    await useRss.getState().load()

    expect(useRss.getState().status).toBe('ready')
    expect(useRss.getState().library.feeds[0]?.title).toBe('Example')
    expect(useRss.getState().savedAt).toBe(42)
    expect(useRss.getState().articles.f1?.[0]?.title).toBe('Cached')
    expect(fetchCalls()).toHaveLength(0)
    expect(useRss.getState().offline).toBe(true)
    expect(useRss.getState().saveError).toBeNull()
  })

  it('reconciles with the account after connectivity returns', async () => {
    seedCachedArticles()
    cache.set('index', {
      ...(cache.get('index') as object),
      library: JSON.parse(JSON.stringify(saved)),
      savedAt: 42,
    })
    loadFails = true
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false)
    await useRss.getState().load()

    loadFails = false
    online.mockReturnValue(true)
    const newer = JSON.parse(JSON.stringify(saved)) as RssLibrary
    newer.feeds[0]!.title = 'Renamed on another device'
    cache.set('library', newer)
    window.dispatchEvent(new Event('online'))

    await vi.waitFor(() => expect(useRss.getState().library.feeds[0]?.title).toBe('Renamed on another device'))
    expect(useRss.getState().saveError).toBeNull()
    expect(useRss.getState().offline).toBe(false)
  })

  it('still reports a load error when no usable snapshot exists', async () => {
    cache.set('index', { articles: {}, views: {}, library: 'broken' })
    loadFails = true
    await useRss.getState().load()
    expect(useRss.getState().status).toBe('error')
  })
})

describe('keeping a subscription at the top', () => {
  function shelfLibrary(): void {
    const base = JSON.parse(JSON.stringify(saved)) as { feeds: unknown[] }
    base.feeds = [
      { ...feed, id: 'f1', url: 'https://a.test/feed', title: 'A', order: 0 },
      { ...feed, id: 'f2', url: 'https://b.test/feed', title: 'B', order: 1 },
      { ...feed, id: 'f3', url: 'https://c.test/feed', title: 'C', order: 2 },
    ]
    cache.set('library', base)
  }

  /** The shelf as the rail reads it: pinned first, then the arrangement the library carries. */
  function shown(): string[] {
    return useRss.getState().library.feeds
      .slice()
      .sort((a, b) => (Number(b.pinned) - Number(a.pinned)) || a.order - b.order)
      .map(item => item.id)
  }

  it('floats a pinned subscription to the head of its shelf', async () => {
    shelfLibrary()
    await boot()
    expect(shown()).toEqual(['f1', 'f2', 'f3'])
    useRss.getState().setPinned('f3', true)
    expect(shown()).toEqual(['f3', 'f1', 'f2'])
    const feeds = useRss.getState().library.feeds
    expect(feeds.find(item => item.id === 'f3')?.pinned).toBe(true)
    // The flag and the arrangement say the same thing, so a drag or a move-up cannot land elsewhere.
    expect(feeds.map(item => item.order)).toEqual([0, 1, 2])
    expect(feeds.map(item => item.id)).toEqual(['f3', 'f1', 'f2'])
  })

  it('lets the row back down behind the ones that stay pinned', async () => {
    shelfLibrary()
    await boot()
    useRss.getState().setPinned('f2', true)
    useRss.getState().setPinned('f3', true)
    // The pinned block keeps the order it was pinned in; the newest pin joins it at the end.
    expect(shown()).toEqual(['f2', 'f3', 'f1'])
    useRss.getState().setPinned('f2', false)
    expect(shown()).toEqual(['f3', 'f2', 'f1'])
    expect(useRss.getState().library.feeds.map(item => item.order)).toEqual([0, 1, 2])
  })

  it('saves the library the pin moved', async () => {
    shelfLibrary()
    await boot()
    calls.length = 0
    useRss.getState().setPinned('f1', true)
    await vi.waitFor(() => expect(calls.filter(call => call.path === 'patch').length).toBe(1), { timeout: 5000 })
    const sent = calls.filter(call => call.path === 'patch').at(-1)?.body as {
      feeds: { upsert: Array<{ id: string, pinned: boolean }> }
      marks: { upsert: unknown[] }
    }
    expect(sent.feeds.upsert.map(feed => [feed.id, feed.pinned])).toEqual([['f1', true]])
    expect(sent.marks.upsert).toEqual([])
  })

  it('does nothing at all when the subscription is already as asked', async () => {
    shelfLibrary()
    await boot()
    const before = JSON.stringify(useRss.getState().library)
    calls.length = 0
    useRss.getState().setPinned('f1', false)
    expect(JSON.stringify(useRss.getState().library)).toBe(before)
    await new Promise(resolve => setTimeout(resolve, 40))
    expect(calls.filter(call => call.path === 'save')).toHaveLength(0)
  })
})

describe('loading on a device', () => {
  it('loads server-stored articles when this device has no local blob', async () => {
    serverArticles = [{ id: 'remote', feedId: 'f1', title: 'From another device', link: 'https://example.com/remote', author: '', publishedTs: 1, summary: '', content: '<p>Remote body</p>', imageUrl: '', audioUrl: '' }]
    await useRss.getState().load()
    expect(useRss.getState().articles.f1?.[0]?.title).toBe('From another device')
    expect(cache.get('articles:f1')).toBeTruthy()
  })

  it('treats server articles as a preview and refreshes the full feed when the channel opens', async () => {
    serverArticles = [{ id: 'remote', feedId: 'f1', title: 'From another device', link: 'https://example.com/remote', author: '', publishedTs: 1, summary: '', content: '', imageUrl: '', audioUrl: '' }]
    fetchResults = [{ url: feed.url, status: 200, ok: true, xml: atom }]
    let releaseFetch = (): void => {}
    fetchWait = new Promise<void>((resolve) => { releaseFetch = resolve })
    await useRss.getState().load()
    expect(useRss.getState().articles.f1?.[0]?.title).toBe('From another device')
    expect(useRss.getState().fetchedAt.f1).toBe(0)
    const index = cache.get('index') as { articles: Record<string, { fetchedAt: number }> }
    expect(index.articles.f1?.fetchedAt).toBe(0)
    expect(fetchCalls()).toHaveLength(1)
    releaseFetch()
    await vi.waitFor(() => expect(useRss.getState().articles.f1?.map(entry => entry.title)).toEqual(['First', 'Second']))
    expect(useRss.getState().fetchedAt.f1).toBeGreaterThan(0)
  })

  it('drops the previous account library and pending save when the session user changes', async () => {
    sessionMock.id = 'alice'
    await boot()
    expect(useRss.getState().ownerId).toBe('alice')
    useRss.getState().setFeedTags('f1', ['alice'])
    calls.length = 0
    sessionMock.id = 'bob'
    await useRss.getState().flush()
    expect(calls.filter(call => call.path === 'save' || call.path === 'patch')).toHaveLength(0)
    cache.set('library', JSON.parse(JSON.stringify({ ...saved, feeds: [{ ...feed, id: 'f2', url: 'https://bob.example/feed.xml', title: 'Bob' }] })))
    await boot()
    expect(useRss.getState().ownerId).toBe('bob')
    expect(useRss.getState().library.feeds.map(item => item.id)).toEqual(['f2'])
    expect(useRss.getState().articles).toEqual({})
    expect(calls.filter(call => call.path === 'save' || call.path === 'patch').every(call => !JSON.stringify(call.body).includes('alice'))).toBe(true)
  })

  it('marks many entries as favourites and read later in one state update and one save', async () => {
    await boot()
    const ids = Array.from({ length: 60 }, (_, index) => `e${index}`)
    const listener = vi.fn()
    const unsubscribe = useRss.subscribe(listener)
    const writesBefore = indexWrites
    useRss.getState().markEntries(ids, { favorite: true, later: true })
    unsubscribe()
    expect(listener).toHaveBeenCalledTimes(1)
    expect(indexWrites - writesBefore).toBe(1)
    expect(useRss.getState().library.favorites.slice(0, 3)).toEqual(['e59', 'e58', 'e57'])
    expect(useRss.getState().library.readLater).toHaveLength(60)
    useRss.getState().markEntries(['e0', 'e1'], { favorite: false, later: false })
    expect(useRss.getState().library.favorites).not.toContain('e0')
    expect(useRss.getState().library.readLater).not.toContain('e1')
  })

  it('asks a feed for its articles when this device holds none', async () => {
    fetchResults = [{ url: feed.url, status: 200, ok: true, xml: atom }]
    await boot()
    await vi.waitFor(() => expect(useRss.getState().articles.f1).toHaveLength(2))
    const sent = fetchCalls().at(-1)?.body as Array<{ url: string, etag?: string, lastModified?: string }>
    expect(sent[0].url).toBe(feed.url)
    // The stored etag belongs to the account, not to this browser: sending it here is what made a
    // second device settle for `304` and an empty list forever.
    expect(sent[0].etag).toBeUndefined()
    expect(sent[0].lastModified).toBeUndefined()
  })

  it('loads every cached feed in a large merged channel', async () => {
    const base = JSON.parse(JSON.stringify(saved)) as RssLibrary
    base.feeds = []
    base.lastChannel = 'all'
    const articles: Record<string, unknown> = {}
    for (let index = 0; index < 81; index++) {
      const id = `f${index}`
      base.feeds.push({ ...feed, id, url: `https://example.test/${id}` })
      articles[id] = { fetchedAt: Date.now(), bytes: 10, count: 1 }
      cache.set(`articles:${id}`, { feedId: id, fetchedAt: Date.now(), entries: [{ id: `e${index}`, feedId: id, title: id, link: `https://example.test/${index}`, author: '', publishedTs: index, summary: '', content: '', imageUrl: '', audioUrl: '' }] })
    }
    cache.set('library', base)
    cache.set('index', { articles, views: {} })
    await boot()
    expect(Object.keys(useRss.getState().articles)).toHaveLength(81)
  })

  it('loads cached search rows in bounded parallel batches', async () => {
    const base = JSON.parse(JSON.stringify(saved)) as RssLibrary
    base.feeds = []
    base.lastChannel = 'all'
    const articles: Record<string, unknown> = {}
    for (let index = 0; index < 81; index++) {
      const id = `f${index}`
      base.feeds.push({ ...feed, id, url: `https://example.test/${id}` })
      articles[id] = { fetchedAt: Date.now(), bytes: 10, count: 1 }
      cache.set(`articles:${id}`, { feedId: id, fetchedAt: Date.now(), entries: [{ id: `e${index}`, feedId: id, title: id, link: `https://example.test/${index}`, author: '', publishedTs: index, summary: '', content: '', imageUrl: '', audioUrl: '' }] })
    }
    cache.set('library', base)
    cache.set('index', { articles, views: {} })
    await boot()
    articleLoadMaxActive = 0
    expect(await useRss.getState().loadAllCached()).toHaveLength(81)
    expect(articleLoadMaxActive).toBeGreaterThan(1)
    expect(articleLoadMaxActive).toBeLessThanOrEqual(20)
  })

  it('measures cached articles in UTF-8 bytes and records access time', async () => {
    const content = '<p>' + '文'.repeat(1000) + '</p>'
    cache.set('articles:f1', { feedId: 'f1', fetchedAt: Date.now() - 60_000, entries: [{ id: 'cjk', feedId: 'f1', title: '中文', link: 'https://example.com/cjk', author: '', publishedTs: 1, summary: '摘要', content, imageUrl: '', audioUrl: '' }] })
    cache.set('index', { articles: { f1: { fetchedAt: Date.now() - 60_000, bytes: 10 } }, views: {} })
    await boot()
    const meta = (cache.get('index') as { articles: Record<string, { bytes: number, body: number, accessedAt: number }> }).articles.f1
    expect(meta.bytes).toBeGreaterThan(content.length * 2)
    expect(meta.body).toBeGreaterThan(content.length * 2)
    expect(meta.accessedAt).toBeGreaterThanOrEqual(Date.now() - 5_000)
  })

  it('loads descendant folder feeds when the parent folder opens', async () => {
    const base = JSON.parse(JSON.stringify(saved)) as RssLibrary
    base.groups = [newGroup('g1', 'Parent', 0), newGroup('g2', 'Child', 1, 'g1')]
    base.feeds = [{ ...feed, id: 'f1', url: 'https://a.test/feed', groupId: 'g1' }, { ...feed, id: 'f2', url: 'https://b.test/feed', groupId: 'g2' }]
    base.lastChannel = 'group:g1'
    cache.set('library', base)
    for (const id of ['f1', 'f2']) {
      cache.set(`articles:${id}`, { feedId: id, fetchedAt: Date.now(), entries: [{ id: `e-${id}`, feedId: id, title: id, link: `https://example.test/${id}`, author: '', publishedTs: 1, summary: '', content: '', imageUrl: '', audioUrl: '' }] })
    }
    cache.set('index', { articles: { f1: { fetchedAt: Date.now(), bytes: 1 }, f2: { fetchedAt: Date.now(), bytes: 1 } }, views: {} })
    await boot()
    expect(useRss.getState().articles.f1).toHaveLength(1)
    expect(useRss.getState().articles.f2).toHaveLength(1)
  })

  it('sends the validator once the device does hold a copy', async () => {
    seedCachedArticles()
    fetchResults = [{ url: feed.url, status: 304, ok: true, etag: '"v1"' }]
    await boot()
    await useRss.getState().refresh(['f1'])
    const sent = fetchCalls().at(-1)?.body as Array<{ url: string, etag?: string, lastModified?: string }>
    expect(sent[0].etag).toBe('"v1"')
    expect(useRss.getState().articles.f1.map(entry => entry.id)).toEqual(['kept'])
  })

  it('restores the channel the reader left, and remembers the one they move to', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    expect(useRss.getState().channel).toEqual({ kind: 'feed', feedId: 'f1' })
    await useRss.getState().open({ kind: 'starred' })
    expect(useRss.getState().library.lastChannel).toBe('starred')
    await useRss.getState().flush()
    const patch = calls.filter(call => call.path === 'patch').at(-1)?.body as { state: { lastChannel: string } | null }
    expect(patch.state?.lastChannel).toBe('starred')
  })
})

describe('refreshing', () => {
  it('keeps the old articles and names the failure when a feed does not answer', async () => {
    seedCachedArticles()
    fetchResults = [{ url: feed.url, status: 0, ok: false, reason: 'timeout' }]
    await boot()
    await useRss.getState().refresh(['f1'], { force: true })
    const after = useRss.getState().library.feeds[0]
    expect(after.error).toMatch(/超时|timeout/i)
    expect(after.errorCount).toBeGreaterThanOrEqual(1)
    expect(useRss.getState().articles.f1.map(entry => entry.id)).toEqual(['kept'])
  })

  it('includes the HTTP status in a feed failure', async () => {
    seedCachedArticles()
    fetchResults = [{ url: feed.url, status: 503, ok: false, reason: 'http' }]
    await boot()
    await useRss.getState().refresh(['f1'], { force: true })
    expect(useRss.getState().library.feeds[0]?.error).toContain('503')
  })

  it('serializes overlapping refresh requests', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    calls.length = 0
    let release = (): void => {}
    fetchWait = new Promise<void>(resolve => { release = resolve })
    const first = useRss.getState().refresh(['f1'], { force: true })
    const second = useRss.getState().refresh(['f1'], { force: true })
    release()
    await Promise.all([first, second])
    expect(fetchMaxActive).toBe(1)
    expect(fetchCalls()).toHaveLength(2)
  })

  it('counts a missing feed result as a visible failure', async () => {
    fetchResults = []
    await boot()
    const result = await useRss.getState().refresh(['f1'], { force: true })
    expect(result.failed).toBe(1)
    expect(useRss.getState().library.feeds[0].error).not.toBe('')
  })

  it('continues refreshing other feeds when one cache write fails', async () => {
    const base = JSON.parse(JSON.stringify(saved)) as RssLibrary
    base.feeds = [
      { ...feed, id: 'f1', url: 'https://a.test/feed' },
      { ...feed, id: 'f2', url: 'https://b.test/feed' },
    ]
    base.lastChannel = 'all'
    cache.set('library', base)
    fetchResults = [
      { url: 'https://a.test/feed', status: 200, ok: true, xml: atom },
      { url: 'https://b.test/feed', status: 200, ok: true, xml: atom },
    ]
    failedArticleFeed = 'f1'
    await boot()
    await vi.waitFor(() => expect(useRss.getState().refreshing).toHaveLength(0))
    expect(useRss.getState().articles.f1).toBeUndefined()
    expect(useRss.getState().articles.f2).toHaveLength(2)
    expect(useRss.getState().library.feeds.find(item => item.id === 'f1')?.error).toMatch(/quota/)
  })

  it('waits out the backoff a failed refresh installed', async () => {
    fetchResults = [{ url: feed.url, status: 0, ok: false, reason: 'unreachable' }]
    await boot()
    await useRss.getState().refresh(['f1'], { force: true })
    const before = fetchCalls().length
    await useRss.getState().refresh(['f1'])
    expect(fetchCalls().length).toBe(before)
  })

  it('does not upload article text while AI is disabled', async () => {
    fetchResults = [{ url: feed.url, status: 200, ok: true, xml: atom }]
    await boot()
    await new Promise(resolve => setTimeout(resolve, 2100))
    expect(calls.filter(call => call.path === 'reading')).toHaveLength(0)
  })

  it('refreshes again after the configured interval', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    vi.useFakeTimers()
    try {
      RSS_SETTINGS.refreshIntervalMinutes = 5
      useRss.getState().syncRefreshSchedule()
      const before = fetchCalls().length
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(fetchCalls().length).toBeGreaterThan(before)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('moves marks and selection when a bridged article changes id', async () => {
    const bridged = (guid: string, sn: string): string => `<rss version="2.0"><channel><title>Bridged</title><item><title>One</title><link>https://mp.weixin.qq.com/s?__biz=abc&amp;mid=1&amp;idx=1&amp;sn=${sn}</link><guid>${guid}</guid><pubDate>Tue, 25 Nov 2026 12:00:00 GMT</pubDate><description>Body</description></item></channel></rss>`
    fetchResults = [{ url: feed.url, status: 200, ok: true, xml: bridged('old-guid', 'a') }]
    await boot()
    const oldId = useRss.getState().articles.f1[0].id
    useRss.getState().openEntry(oldId)
    useRss.getState().toggleFavorite(oldId)
    await useRss.getState().flush()
    fetchResults = [{ url: feed.url, status: 200, ok: true, xml: bridged('new-guid', 'b') }]
    await useRss.getState().refresh(['f1'], { force: true })
    const newId = useRss.getState().articles.f1[0].id
    expect(newId).not.toBe(oldId)
    expect(useRss.getState().library.readIds).toContain(newId)
    expect(useRss.getState().library.favorites).toContain(newId)
    expect(useRss.getState().library.readIds).not.toContain(oldId)
    expect(useRss.getState().view().entryId).toBe(newId)
  })

  it('keeps a reader-supplied title when the source refreshes', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    useRss.getState().renameFeed('f1', 'Custom name')
    await useRss.getState().flush()
    fetchResults = [{ url: feed.url, status: 200, ok: true, xml: atom }]
    await useRss.getState().refresh(['f1'], { force: true })
    expect(useRss.getState().library.feeds[0].title).toBe('Custom name')
    expect(useRss.getState().library.feeds[0].titleLocked).toBe(true)
  })

  it('writes the parsed articles to the device cache', async () => {
    fetchResults = [{ url: feed.url, status: 200, ok: true, xml: atom, etag: '"v2"' }]
    await boot()
    await useRss.getState().refresh(['f1'], { force: true })
    const stored = cache.get('articles:f1') as { entries: Array<{ title: string, content: string }> }
    expect(stored.entries.map(entry => entry.title)).toEqual(['First', 'Second'])
    expect(stored.entries[0].content).toContain('<p>Body one</p>')
    expect(useRss.getState().library.feeds[0].etag).toBe('"v2"')
  })

  it('invalidates the global search index after new articles arrive', async () => {
    seedCachedArticles()
    await boot()
    await useRss.getState().loadAllCached()
    expect(useRss.getState().allCached).not.toBeNull()
    fetchResults = [{ url: feed.url, status: 200, ok: true, xml: atom }]
    await useRss.getState().refresh(['f1'], { force: true })
    expect(useRss.getState().allCached).toBeNull()
  })

  it('tells a later load what this device now holds', async () => {
    fetchResults = [{ url: feed.url, status: 200, ok: true, xml: atom, etag: '"v2"' }]
    await boot()
    await useRss.getState().refresh(['f1'], { force: true })
    // The index is the only thing a cold load asks before it goes to the network. An article written
    // to the device and not recorded there is refetched in full on every visit, and the cache
    // accounting says the reader holds nothing.
    const index = cache.get('index') as { articles: Record<string, { fetchedAt: number, bytes: number }> }
    expect(index.articles.f1, 'the ledger names the feed whose articles were just stored').toBeTruthy()
    expect(index.articles.f1.bytes).toBeGreaterThan(0)
  })

  it('clears the bodies, keeps the rows, and drops the validators with them', async () => {
    fetchResults = [{ url: feed.url, status: 200, ok: true, xml: atom, etag: '"v2"' }]
    await boot()
    await useRss.getState().refresh(['f1'], { force: true })
    const written = cache.get('articles:f1') as { entries: Array<{ content: string }> }
    expect(written.entries[0].content).toContain('<p>Body one</p>')
    expect(await useRss.getState().clearBodies()).toBe(1)
    const kept = cache.get('articles:f1') as { entries: Array<{ title: string, content: string }> }
    expect(kept.entries.map(entry => entry.title)).toEqual(['First', 'Second'])
    expect(kept.entries.every(entry => entry.content === ''), 'only the text went').toBe(true)
    const meta = (cache.get('index') as { articles: Record<string, { bytes: number, body?: number, count?: number }> }).articles.f1
    expect(meta.body, 'the ledger stops counting text that is not there').toBe(0)
    expect(meta.count, 'and still counts the rows').toBe(2)
    expect(meta.bytes).toBeGreaterThan(0)
    // A validator left in place would answer 304 to a device that no longer holds what it promised,
    // and the bodies would never come back.
    expect(useRss.getState().library.feeds[0].etag).toBe('')
    expect(useRss.getState().cache.f1?.count).toBe(2)
  })
})

describe('the library a reader edits', () => {
  it('refuses an address it already carries, comparing the folded form', async () => {
    await boot()
    const result = await useRss.getState().addFeed('https://EXAMPLE.com/feed.xml')
    expect(result.ok).toBe(false)
    expect(result.error).toMatch(/already_subscribed|already subscribed|已经订阅/)
  })

  it('stores the address as written, not as folded', async () => {
    await boot()
    fetchResults = [{ url: 'https://www.example.com/blog/feed/', status: 200, ok: true, xml: atom }]
    const result = await useRss.getState().addFeed('https://www.example.com/blog/feed/')
    expect(result.ok).toBe(true)
    expect(result.feed?.url).toBe('https://www.example.com/blog/feed/')
  })

  it('rejects something that is not a feed without touching the library', async () => {
    await boot()
    fetchResults = [{ url: 'https://nope.example/', status: 200, ok: false, reason: 'not-a-feed' }]
    const result = await useRss.getState().addFeed('https://nope.example/')
    expect(result.ok).toBe(false)
    expect(useRss.getState().library.feeds).toHaveLength(1)
  })

  it('imports OPML without duplicating and files by folded group name', async () => {
    await boot()
    const added = await useRss.getState().importFeeds([
      { url: 'https://a.example/feed', title: 'A', group: 'Podcasts' },
      { url: 'https://b.example/feed', title: 'B', group: 'podcast' },
      { url: feed.url, title: 'dupe', group: '' },
    ])
    expect(added).toBe(2)
    const groups = useRss.getState().library.groups
    expect(groups).toHaveLength(1)
    expect(useRss.getState().library.feeds.filter(item => item.groupId === groups[0].id)).toHaveLength(2)
  })

  it('merges a rename onto a group that already answers to that name', async () => {
    await boot()
    const id = useRss.getState().addGroup('Tech')
    const other = useRss.getState().addGroup('Reading')
    useRss.getState().moveFeed('f1', other)
    useRss.getState().renameGroup(other, 'tech')
    const library = useRss.getState().library
    expect(library.groups.filter(group => group.id === id || group.id === other)).toHaveLength(1)
    expect(library.feeds[0].groupId).toBe(id)
  })

  it('does not merge a newly imported original name into a renamed folder', async () => {
    await boot()
    const renamed = useRss.getState().addGroup('Original')
    useRss.getState().renameGroup(renamed, 'Renamed')
    await useRss.getState().importFeeds([{ url: 'https://example.com/original', title: 'Original', group: 'Original' }])
    const groups = useRss.getState().library.groups
    expect(groups).toHaveLength(2)
    expect(groups.find(group => group.name === 'Renamed')?.id).toBe(renamed)
    expect(groups.find(group => group.name === 'Original')?.id).not.toBe(renamed)
  })

  it('drops the device cache with the subscription', async () => {
    cache.set('articles:f1', { feedId: 'f1', fetchedAt: 1, entries: [] })
    await boot()
    useRss.getState().removeFeed('f1')
    expect(useRss.getState().library.feeds).toHaveLength(0)
    expect(cache.get('articles:f1')).toBeUndefined()
    expect(useRss.getState().articles.f1).toBeUndefined()
  })
})

describe('marks', () => {
  it('keeps the newest read marks when the ceiling cuts', async () => {
    await boot()
    const library = useRss.getState().library
    library.readIds = Array.from({ length: 5000 }, (_, index) => `old${index}`)
    useRss.getState().markRead(['new1', 'new2'], true)
    const readIds = useRss.getState().library.readIds
    expect(readIds).toHaveLength(5000)
    expect(readIds.slice(0, 2)).toEqual(['new1', 'new2'])
    expect(readIds).not.toContain('old4999')
  })

  it('marks articles before a per-feed timestamp read and persists the watermark', async () => {
    fetchResults = [{ url: feed.url, status: 200, ok: true, xml: atom }]
    await boot()
    await vi.waitFor(() => expect(useRss.getState().articles.f1).toHaveLength(2))
    const [newer, older] = useRss.getState().articles.f1
    const feedId = newer.feedId
    useRss.setState(state => ({ library: { ...state.library, feeds: state.library.feeds.map(feed => ({ ...feed, id: feedId })) } }))
    const before = Math.floor((newer.publishedTs! + older.publishedTs!) / 2)
    useRss.getState().markReadBefore([feedId], before)
    expect(useRss.getState().library.feeds[0]?.readBefore).toBe(before)
    expect(useRss.getState().library.readIds).toContain(older.id)
    expect(useRss.getState().library.readIds).not.toContain(newer.id)
    await useRss.getState().flush()
    const server = parseRssLibrary(cache.get('library')).data
    expect(server?.feeds[0]?.readBefore).toBe(before)
  })

  it('un-reading removes the mark rather than adding a second one', async () => {
    await boot()
    useRss.getState().markRead(['a', 'b'], true)
    useRss.getState().markRead(['a'], false)
    expect(useRss.getState().library.readIds).toEqual(['b'])
  })

  it('opening an article marks it read when the setting says so', async () => {
    fetchResults = [{ url: feed.url, status: 200, ok: true, xml: atom }]
    await boot()
    await vi.waitFor(() => expect(useRss.getState().articles.f1).toHaveLength(2))
    const entry = useRss.getState().articles.f1[0]
    useRss.getState().openEntry(entry.id)
    expect(useRss.getState().library.readIds).toContain(entry.id)
    expect(useRss.getState().view().entryId).toBe(entry.id)
    expect(useRss.getState().library.opened[entry.id]).toBeTypeOf('number')
  })
})

describe('saving', () => {
  it('coalesces rapid scroll-position writes into one IndexedDB update', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    indexWrites = 0
    useRss.getState().setListTop(10)
    useRss.getState().setListTop(20)
    useRss.getState().setListTop(30)
    expect(indexWrites).toBe(0)
    await vi.waitFor(() => expect(indexWrites).toBe(1))
    const index = cache.get('index') as { views: Record<string, { listTop: number }> }
    expect(index.views['feed:f1']?.listTop).toBe(30)
  })

  it('persists an unsaved library snapshot without replacing the synced baseline', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    useRss.getState().toggleFavorite('e1')
    const index = cache.get('index') as { library?: RssLibrary, pendingLibrary?: RssLibrary }
    expect(index.pendingLibrary?.favorites).toContain('e1')
    expect(index.library?.favorites ?? []).not.toContain('e1')
  })

  it('reports when the only durable copy of pending marks cannot be written', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    indexWriteFails = true
    useRss.getState().toggleFavorite('e1')
    await vi.waitFor(() => expect(useRss.getState().saveError).toBeTruthy())
  })

  it('uses keepalive for a small leave flush', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    keepaliveCalls.length = 0
    useRss.getState().toggleFavorite('e1')
    await useRss.getState().flush({ keepalive: true })
    expect(keepaliveCalls).toContain(true)
  })

  it('replays a persisted pending snapshot after a reload', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    useRss.getState().toggleFavorite('e1')
    useRss.getState().reset()
    await useRss.getState().load()
    await vi.waitFor(() => expect(useRss.getState().refreshing).toHaveLength(0))
    expect(useRss.getState().library.favorites).toContain('e1')
    const server = parseRssLibrary(cache.get('library')).data
    expect(server?.favorites).toContain('e1')
  })

  it('restores a complete library backup and syncs it to the account', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    const restored = emptyLibrary()
    restored.feeds.push({ ...newFeed('f2', 'https://example.com/restored', 'Restored', 0), readBefore: 123 })
    restored.favorites = ['saved']
    await useRss.getState().restoreBackup({
      type: 'inkstone-rss-library', version: 2, exportedAt: new Date().toISOString(),
      library: restored, articles: [], includesContent: false,
    })
    expect(useRss.getState().library.feeds.map(item => item.id)).toEqual(['f2'])
    expect(useRss.getState().library.favorites).toEqual(['saved'])
    const server = parseRssLibrary(cache.get('library')).data
    expect(server?.feeds[0]?.id).toBe('f2')
    expect(server?.feeds[0]?.readBefore).toBe(123)
  })

  it('resets the reader position for a new article and clears it on close', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    useRss.getState().openEntry('e1')
    useRss.getState().setReaderTop(120)
    useRss.getState().openEntry('e2')
    expect(useRss.getState().view().readerTop).toBe(0)
    useRss.getState().closeEntry()
    expect(useRss.getState().view().entryId).toBe('')
    expect(useRss.getState().view().readerTop).toBe(0)
  })

  it('records scroll positions without publishing a new view to subscribers', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    useRss.getState().openEntry('e1')
    const views = useRss.getState().views
    let updates = 0
    const unsubscribe = useRss.subscribe(() => { updates++ })
    try {
      useRss.getState().setReaderTop(140)
      useRss.getState().setListTop(32)
      expect(useRss.getState().view().readerTop).toBe(140)
      expect(useRss.getState().view().listTop).toBe(32)
      expect(useRss.getState().views).toBe(views)
      expect(updates).toBe(0)
    }
    finally { unsubscribe() }
    useRss.getState().setFilter('unread')
    expect(useRss.getState().view().readerTop).toBe(140)
    expect(useRss.getState().view().listTop).toBe(32)
  })

  it('keeps a refused library pending and retries it with the next change', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    saveFails = true
    useRss.getState().toggleFavorite('e1')
    await useRss.getState().flush()
    expect(String(useRss.getState().saveError)).toMatch(/cannot be stored/)
    saveFails = false
    useRss.getState().toggleLater('e2')
    await useRss.getState().flush()
    expect(useRss.getState().saveError).toBeNull()
    const patch = (calls.filter(call => call.path === 'patch').at(-1)?.body) as {
      marks: { upsert: Array<{ kind: string, entryId: string }> }
    }
    expect(patch.marks.upsert.map(row => `${row.kind}:${row.entryId}`).sort()).toEqual(['later:e2', 'star:e1'])
    expect((cache.get('library') as RssLibrary).favorites).toEqual(['e1'])
  })

  it('flushes changes made while an earlier save is still in flight', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    await useRss.getState().flush()
    calls.length = 0
    let release = (): void => {}
    patchWait = new Promise<void>(resolve => { release = resolve })
    useRss.getState().toggleFavorite('e1')
    const first = useRss.getState().flush()
    useRss.getState().toggleFavorite('e2')
    const queued = useRss.getState().flush()
    release()
    await Promise.all([first, queued])
    await vi.waitFor(() => expect(calls.filter(call => call.path === 'patch')).toHaveLength(2))
    const writes = calls.filter(call => call.path === 'patch')
    expect(writes.at(-1)?.body).toMatchObject({ marks: { upsert: [{ kind: 'star', entryId: 'e2' }] } })
    expect((cache.get('library') as RssLibrary).favorites).toEqual(['e2', 'e1'])
  })

  it('sends one mark rather than the whole library', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    calls.length = 0
    useRss.getState().toggleFavorite('e1')
    await useRss.getState().flush()
    const writes = calls.filter(call => call.path === 'patch')
    expect(writes).toHaveLength(1)
    expect(calls.filter(call => call.path === 'save')).toHaveLength(0)
    const patch = writes[0].body as {
      feeds: { upsert: unknown[], remove: unknown[] }
      groups: { upsert: unknown[], remove: unknown[] }
      marks: { upsert: Array<{ kind: string, entryId: string, at: number }> }
    }
    expect(patch.feeds).toEqual({ upsert: [], remove: [] })
    expect(patch.groups).toEqual({ upsert: [], remove: [] })
    expect(patch.marks.upsert).toEqual([{ kind: 'star', entryId: 'e1', value: '', at: expect.any(Number) }])
  })

  it('sends nothing at all for a change that changed nothing', async () => {
    fetchResults = [{ url: feed.url, status: 304, ok: true }]
    await boot()
    calls.length = 0
    useRss.getState().setPaused('f1', false)
    useRss.getState().setPinned('f1', false)
    await useRss.getState().flush()
    expect(calls).toHaveLength(0)
  })

  it('batches several quick changes into one write', async () => {
    await boot()
    useRss.getState().toggleFavorite('a')
    useRss.getState().toggleFavorite('b')
    useRss.getState().toggleFavorite('c')
    await new Promise(resolve => window.setTimeout(resolve, 1200))
    await useRss.getState().flush()
    const writes = calls.filter(call => call.path === 'patch')
    expect(writes.length).toBeLessThanOrEqual(2)
    const marks = (writes.at(-1)?.body as { marks: { upsert: Array<{ entryId: string }> } }).marks
    expect(marks.upsert.map(row => row.entryId).sort()).toEqual(['a', 'b', 'c'])
  })
})


describe('folders, tags and dismissals', () => {
  /** Read through this: an action's own `library` is the value the store held when it was taken. */
  const s = () => useRss.getState()

  it('hides an article and brings it back', async () => {
    await boot()
    s().hideEntries(['e1'], true)
    expect(s().library.hiddenIds).toEqual(['e1'])
    s().hideEntries(['e1'], false)
    expect(s().library.hiddenIds).toEqual([])
  })

  it('refuses to put a folder inside one of its own children', async () => {
    await boot()
    const parent = s().addGroup('Parent')
    const child = s().addGroup('Child', parent)
    expect(s().library.groups.find(group => group.id === child)?.parentId).toBe(parent)
    const before = JSON.stringify(s().library.groups)
    s().moveGroupTo(parent, child)
    expect(JSON.stringify(s().library.groups)).toBe(before)
    s().moveGroupTo(child, parent)
    expect(s().library.groups.find(group => group.id === child)?.parentId).toBe(parent)
  })

  it('gives a nested folder its own id when the name is already taken at the top', async () => {
    await boot()
    const top = s().addGroup('Articles')
    const nested = s().addGroup('Articles', top)
    expect(nested).not.toBe(top)
    expect(s().library.groups).toHaveLength(2)
    s().moveFeedTo(feed.id, nested)
    expect(s().library.feeds[0].groupId).toBe(nested)
  })

  it('moves a deleted folder contents up one level, not out to the unfiled pile', async () => {
    await boot()
    const outer = s().addGroup('Outer')
    const inner = s().addGroup('Inner', outer)
    s().moveFeedTo(feed.id, inner)
    s().removeGroup(inner)
    expect(s().library.feeds[0].groupId).toBe(outer)
    expect(s().library.groups.find(group => group.id === outer)?.parentId).toBeNull()
  })

  it('reorders the shelf a feed was dropped into', async () => {
    await boot()
    fetchResults = [{ url: 'https://b.example.com/feed', status: 200, ok: true, xml: atom }]
    const added = await s().addFeed('https://b.example.com/feed', '')
    expect(added.ok).toBe(true)
    const second = added.feed!
    s().moveFeedTo(second.id, '', 0)
    const shelf = s().library.feeds.map(item => item.id)
    expect(shelf).toEqual([second.id, feed.id])
    expect(s().library.feeds.map(item => item.order)).toEqual([0, 1])
    s().moveFeedTo(second.id, '', 1)
    expect(s().library.feeds.map(item => item.id)).toEqual([feed.id, second.id])
    expect(s().library.feeds.map(item => item.order)).toEqual([0, 1])
  })

  it('truncates the tags a feed may carry', async () => {
    await boot()
    s().setFeedTags(feed.id, Array.from({ length: 40 }, (_, index) => `tag${index}`))
    expect(s().library.feeds[0].tags).toHaveLength(RSS_LIMITS.tagsPerFeed)
  })

  it('remembers a sort order per channel and falls back to the setting', async () => {
    await boot()
    expect(s().view().sort).toBe('newest')
    s().setSort('source')
    expect(s().view().sort).toBe('source')
    await s().open({ kind: 'starred' })
    expect(s().view().sort).toBe('newest')
  })

  it('keeps a platform filter per channel, and forgets one that is not a platform', async () => {
    await boot()
    expect(s().view().platform).toBe('all')
    s().setPlatform('wechat')
    expect(s().view().platform).toBe('wechat')
    await s().open({ kind: 'starred' })
    expect(s().view().platform, 'another channel starts unfiltered').toBe('all')
    // The index is device data an earlier build wrote: the channel that comes back is the one the
    // library remembers, and a value it does not know is dropped rather than trusted into the view.
    const seed = async (platform: string): Promise<void> => {
      await s().flush()
      cache.set('index', { articles: {}, views: { starred: { entryId: '', filter: 'all', query: '', sort: 'newest', platform, listTop: 0, readerTop: 0 } } })
      s().reset()
    }
    await seed('wechat')
    await boot()
    expect(s().channel.kind, 'the channel the library left off on').toBe('starred')
    expect(s().view().platform, 'a filter the reader left behind comes back with it').toBe('wechat')
    await seed('tiktok')
    await boot()
    expect(s().view().platform).toBe('all')
  })

  it('keeps a dismissed article out of the channel it was hidden from', async () => {
    fetchResults = [{ url: feed.url, status: 200, ok: true, xml: atom }]
    await boot()
    await s().open({ kind: 'feed', feedId: feed.id })
    const shown = channelEntries({ library: s().library, articles: s().articles }, s().channel)
    expect(shown.length).toBeGreaterThan(0)
    s().hideEntries([shown[0].id], true)
    const after = channelEntries({ library: s().library, articles: s().articles }, s().channel)
    expect(after.map(entry => entry.id)).not.toContain(shown[0].id)
  })
})

describe('importing a library', () => {
  it('rebuilds an OPML outline chain as nested folders', async () => {
    await boot()
    const added = await useRss.getState().importFeeds([
      { url: 'https://one.example.com/feed', title: 'One', group: 'Front end / Reading', groupPath: ['Front end', 'Reading'] },
      { url: 'https://two.example.com/feed', title: 'Two', group: 'Front end', groupPath: ['Front end'] },
      { url: 'https://three.example.com/feed', title: 'Three', group: '', groupPath: [] },
    ])
    expect(added).toBe(3)
    const library = useRss.getState().library
    const outer = library.groups.find(group => group.name === 'Front end')
    const inner = library.groups.find(group => group.name === 'Reading')
    expect(outer?.parentId).toBeNull()
    expect(inner?.parentId).toBe(outer?.id)
    const byUrl = new Map(library.feeds.map(feed => [feed.url, feed]))
    expect(byUrl.get('https://one.example.com/feed')?.groupId).toBe(inner?.id)
    expect(byUrl.get('https://two.example.com/feed')?.groupId).toBe(outer?.id)
    expect(byUrl.get('https://three.example.com/feed')?.groupId).toBe('')
  })

  it('reuses one folder when two outlines share a level', async () => {
    await boot()
    await useRss.getState().importFeeds([
      { url: 'https://a.example.com/feed', title: 'A', group: 'Tech', groupPath: ['Tech'] },
      { url: 'https://b.example.com/feed', title: 'B', group: 'tech ', groupPath: ['tech '] },
    ])
    expect(useRss.getState().library.groups).toHaveLength(1)
    const shelf = useRss.getState().library.groups[0].id
    const wanted = new Set(['https://a.example.com/feed', 'https://b.example.com/feed'])
    const imported = useRss.getState().library.feeds.filter(feed => wanted.has(feed.url))
    expect(imported).toHaveLength(2)
    expect(imported.every(feed => feed.groupId === shelf)).toBe(true)
  })
})

describe('what a model answered', () => {
  it('keeps both kinds against the article that asked', async () => {
    await boot()
    useRss.getState().rememberResult('e1', 'summary', '  A summary  ')
    expect(useRss.getState().results.e1?.summary).toBe('A summary')
    useRss.getState().rememberResult('e1', 'translation', 'A translation')
    expect(useRss.getState().results.e1?.translation).toBe('A translation')
    expect((cache.get('results') as Record<string, { summary?: string }>).e1.summary).toBe('A summary')
    useRss.getState().rememberResult('e1', 'summary', '   ')
    expect(useRss.getState().results.e1?.summary, 'an empty answer replaces nothing').toBe('A summary')
    useRss.getState().forgetResult('e1', 'summary')
    expect(useRss.getState().results.e1?.summary).toBeUndefined()
    expect(useRss.getState().results.e1?.translation, 'the other kind stays').toBe('A translation')
    useRss.getState().forgetResult('e1', 'translation')
    expect(useRss.getState().results.e1, 'the record goes with its last answer').toBeUndefined()
  })

  it('reads the device answers back, and drops the ones that do not parse', async () => {
    cache.set('results', {
      good: { summary: 'ok', at: 5 },
      undated: { summary: 'x' },
      textual: { summary: 'x', at: '5' },
      empty: { summary: '   ', at: 9 },
    })
    await boot()
    expect(useRss.getState().results.good?.summary).toBe('ok')
    expect(useRss.getState().results.undated, 'no timestamp means no trust').toBeUndefined()
    expect(useRss.getState().results.textual, 'a timestamp in another type is no timestamp at all').toBeUndefined()
    expect(useRss.getState().results.empty).toBeUndefined()
  })

  it('keeps the newest articles inside its ceiling', async () => {
    await boot()
    // One clock reading for all of them: answers written inside the same millisecond still have to
    // order themselves, or the trim keeps an arbitrary 200 and the reader loses the one they just asked for.
    const now = vi.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000)
    for (let index = 0; index < 205; index++) {
      useRss.getState().rememberResult(`e${index}`, 'summary', `answer ${index}`)
    }
    now.mockRestore()
    const results = useRss.getState().results
    expect(Object.keys(results).length).toBe(200)
    expect(results['e204']?.summary, 'the last one asked about is kept').toBe('answer 204')
    expect(results.e0, 'the oldest is the one that goes').toBeUndefined()
  })

  it('remembers which version the reader left the pane on', async () => {
    await boot()
    expect(useRss.getState().view().version).toBe('original')
    useRss.getState().setVersion('summary')
    expect(useRss.getState().view().version).toBe('summary')
    await useRss.getState().open({ kind: 'starred' })
    expect(useRss.getState().view().version, 'another channel opens on the article itself').toBe('original')
    await useRss.getState().flush()
    cache.set('index', { articles: {}, views: { starred: { entryId: '', filter: 'all', query: '', sort: 'newest', version: 'translation', platform: 'all', listTop: 0, readerTop: 0 } } })
    useRss.getState().reset()
    await boot()
    expect(useRss.getState().view().version).toBe('translation')
  })
})

describe('leaving the page', () => {
  it('sends the library the debounce was still holding', async () => {
    await boot()
    calls.length = 0
    useRss.getState().setPinned('f1', true)
    // The tab is being thrown away before the debounce has elapsed; `pagehide` is the event that still
    // fires then, and without this the pin was lost until the reader happened to change something else.
    window.dispatchEvent(new Event('pagehide'))
    await vi.waitFor(
      () => expect(calls.filter((call) => call.path === 'patch' || call.path === 'save')).toHaveLength(1),
      { timeout: 2_000 },
    )
  })
})
