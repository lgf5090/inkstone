/**
 * Discovery reads: home, search, playlists, albums, artists, toplists, MVs and podcasts.
 *
 * Every handler is a thin adapter over one provider call: query strings are parsed and bounded here,
 * pagination is converted to an offset once, and the provider's answer crosses the wire unchanged.
 * The provider is injected by `music.ts`, which also owns the rate budget and the error translation.
 *
 * Registration order matters: Hono matches in order, so `/playlists/categories` is claimed before
 * `/playlists/:id` and cannot be read as a playlist whose id is "categories".
 */
import { Hono, type Context } from 'hono'
import type { MusicPlaylistSummary, MusicSearchResult } from '@shared/music/api'
import type { MusicFmMode, MusicSearchType } from '@shared/music/model'
import { MUSIC_FM_MODES, MUSIC_SEARCH_TYPES } from '@shared/music/model'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readOptionalJson } from '../lib/request'
import { MusicStore, musicPageOffset, normalizeMusicLimit, normalizeMusicPage } from '../music/store'
import { PodcastWatchStore } from '../music/podcast-watch-store'
import { cancelPodcastAutoCache } from '../music/podcast-updates'
import type {
  MusicAlbumQuery,
  MusicArtistQuery,
  MusicMvQuery,
  MusicPageQuery,
  MusicPlaylistQuery,
  MusicProvider,
  MusicRadioListQuery,
} from '../music/providers/types'
import type { MusicRouteDeps } from './music'
import { logger } from '../lib/logger'

const KEYWORDS_MAX = 200
const ID_MAX = 128
const HOME_CACHE_TTL_SECONDS = 60
const AREAS = ['ALL', 'ZH', 'EA', 'KR', 'JP'] as const
const MV_AREA: Record<string, string> = {
  ALL: '',
  ZH: '\u5185\u5730',
  EA: '\u6e2f\u53f0',
  US: '\u6b27\u7f8e',
  JP: '\u65e5\u672c',
  KR: '\u97e9\u56fd',
}
type AlbumArea = (typeof AREAS)[number]

function isSearchType(value: string): value is MusicSearchType {
  return (MUSIC_SEARCH_TYPES as readonly string[]).includes(value)
}

function isAlbumArea(value: string): value is AlbumArea {
  return (AREAS as readonly string[]).includes(value)
}

function numberParam(value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') return undefined
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed > 0 ? Math.trunc(parsed) : undefined
}

function boundedId(raw: string | undefined, label: string): string {
  const id = (raw ?? '').trim()
  if (!id) throw ApiError.badRequest(`A ${label} id is required`)
  if (id.length > ID_MAX) throw ApiError.badRequest(`That ${label} id is too long`)
  return id
}

export function createMusicDiscoveryRoutes(deps: MusicRouteDeps): Hono<AppBindings> {
  const routes = new Hono<AppBindings>()

  interface PageQuery extends MusicPageQuery {
    page: number
  }

  function pageOf(c: Context<AppBindings>): PageQuery {
    const page = normalizeMusicPage(c.req.query('page'))
    const limit = normalizeMusicLimit(c.req.query('limit'))
    return { page, limit, offset: musicPageOffset(page, limit) }
  }

  /**
   * Upstream refuses the hot shelf without a category, so an unfiltered request answers with the
   * editorial recommendation instead of an empty first page.
   */
  async function radioPage(
    provider: MusicProvider,
    query: MusicRadioListQuery,
  ): Promise<Awaited<ReturnType<MusicProvider['radioHot']>>> {
    if (query.categoryId) return provider.radioHot(query)
    const items = await provider.radioRecommend()
    return { items, total: items.length, hasMore: false }
  }

  async function guarded(
    c: Context<AppBindings>,
    run: (provider: MusicProvider) => Promise<Response>,
  ): Promise<Response> {
    try {
      return await run(await deps.provider(c))
    } catch (error) {
      throw deps.translate(error)
    }
  }

  async function cachedGuarded(
    c: Context<AppBindings>,
    ttlSeconds: number,
    run: (provider: MusicProvider) => Promise<Response>,
  ): Promise<Response> {
    const cache = typeof caches === 'undefined' ? null : caches.default
    if (!cache) return await guarded(c, run)
    const url = new URL(c.req.url)
    const key = new Request(`https://inkstone-music-cache.invalid${url.pathname}${url.search}`)
    try {
      const hit = await cache.match(key)
      if (hit) return hit
    } catch (error) {
      logger.warn('routes/music-discovery', '[inkstone] Music discovery cache could not be read:', error)
    }
    const response = await guarded(c, run)
    if (response.ok) {
      try {
        const cached = response.clone()
      cached.headers.set('Cache-Control', `public, max-age=${ttlSeconds}`)
      await cache.put(key, cached)
      } catch (error) {
        logger.warn('routes/music-discovery', '[inkstone] Music discovery cache could not be written:', error)
      }
    }
    return response
  }

  /**
   * The home shelf for one account, cached for a minute in the colo cache.
   *
   * The key carries the caller and the connected provider account row (id, status and update time),
   * so two readers never share a personalised shelf and connecting or reconnecting an account misses
   * the old entry. Upstream failures are thrown by `guarded` and never reach the cache.
   */
  async function cachedHome(
    c: Context<AppBindings>,
    run: (provider: MusicProvider) => Promise<Response>,
  ): Promise<Response> {
    const cache = typeof caches === 'undefined' ? null : caches.default
    if (!cache) return await guarded(c, run)
    const userId = c.get('userId')
    const account = await new MusicStore(c.env.DB, userId).getAccount('netease')
    const session = account ? `${account.accountId}:${account.status}:${account.updatedAt}` : 'anonymous'
    const key = new Request(
      `https://inkstone-music-cache.invalid/api/music/discovery/home/${encodeURIComponent(userId)}?session=${encodeURIComponent(session)}`,
    )
    try {
      const hit = await cache.match(key)
      if (hit) return hit
    } catch (error) {
      logger.warn('routes/music-discovery', '[inkstone] Music home cache could not be read:', error)
    }
    const response = await guarded(c, run)
    if (response.ok) {
      try {
        const cached = response.clone()
        cached.headers.set('Cache-Control', `public, max-age=${HOME_CACHE_TTL_SECONDS}`)
        await cache.put(key, cached)
      } catch (error) {
        logger.warn('routes/music-discovery', '[inkstone] Music home cache could not be written:', error)
      }
    }
    return response
  }

  routes.get('/home', (c) => cachedHome(c, async (provider) => c.json(await provider.home())))

  routes.get('/daily', (c) => guarded(c, async (provider) => c.json({ tracks: await provider.dailyTracks() })))

  routes.get('/home/fm', (c) => {
    const raw = c.req.query('mode') ?? 'DEFAULT'
    if (!(MUSIC_FM_MODES as readonly string[]).includes(raw)) {
      throw ApiError.badRequest('The FM mode is not supported')
    }
    const mode = raw as MusicFmMode
    return guarded(c, async (provider) => c.json({ tracks: await provider.personalFm(mode) }))
  })

  routes.post('/radio/heart', async (c) => {
    const body = await readOptionalJson<{ providerId?: unknown; startProviderId?: unknown }>(c, 8 * 1024, {})
    const providerId = boundedId(typeof body.providerId === 'string' ? body.providerId : '', 'track')
    const startProviderId = typeof body.startProviderId === 'string' && body.startProviderId
      ? boundedId(body.startProviderId, 'track')
      : providerId
    return guarded(c, async (provider) => {
      const playlistId = await provider.likedPlaylistId()
      if (!playlistId) {
        throw new ApiError(409, 'music_heart_unavailable', 'The liked-songs playlist is not available for this account')
      }
      const tracks = await provider.heartMode({ songId: providerId, startSongId: startProviderId, playlistId })
      return c.json({ tracks })
    })
  })

  routes.get('/user/:id', (c) => {
    const id = boundedId(c.req.param('id'), 'user')
    return guarded(c, async (provider) => c.json(await provider.userProfile(id)))
  })

  routes.post('/home/fm/trash', async (c) => {
    const body = await readOptionalJson<{ trackId?: unknown; providerId?: unknown }>(c, 8 * 1024, {})
    const raw = typeof body.providerId === 'string'
      ? body.providerId
      : typeof body.trackId === 'string' ? body.trackId : ''
    const providerId = boundedId(raw, 'track')
    return guarded(c, async (provider) => {
      await provider.fmTrash(providerId)
      return c.json({ ok: true })
    })
  })

  routes.get('/search', (c) => {
    const type = c.req.query('type') ?? 'song'
    if (!isSearchType(type)) throw ApiError.badRequest('The search type is not supported')
    const keywords = (c.req.query('q') ?? '').trim()
    if (!keywords) throw ApiError.badRequest('The q parameter is required')
    if (keywords.length > KEYWORDS_MAX) {
      throw ApiError.badRequest(`The search query is longer than ${KEYWORDS_MAX} characters`)
    }
    return guarded(c, async (provider) => {
      const page = pageOf(c)
      const result: MusicSearchResult = await provider.search({ type, keywords, ...page })
      return c.json(result)
    })
  })

  routes.get('/search/suggest', (c) => {
    const keywords = (c.req.query('q') ?? '').trim()
    if (!keywords) return c.json({ items: [] })
    if (keywords.length > KEYWORDS_MAX) {
      throw ApiError.badRequest(`The search query is longer than ${KEYWORDS_MAX} characters`)
    }
    return guarded(c, async (provider) => {
      const suggestion = await provider.suggest(keywords)
      return c.json({ items: suggestion.items })
    })
  })

  routes.get('/search/hot', (c) => cachedGuarded(c, 300, async (provider) => {
    const hot = await provider.searchHot()
    // The client renders keyword strings; the score only ordered the list upstream.
    return c.json({ defaultKeyword: hot.defaultKeyword, items: hot.items.map((item) => item.keyword) })
  }))

  routes.get('/playlists/categories', (c) => cachedGuarded(c, 300, async (provider) => (
    c.json({ items: await provider.playlistCategories() })
  )))

  routes.get('/playlists', (c) => {
    const kind = c.req.query('kind')
    const resolvedKind: MusicPlaylistQuery['kind'] =
      kind === 'recommended' || kind === 'highquality' ? kind : 'hot'
    const order = c.req.query('order') === 'new' ? 'new' : 'hot'
    return cachedGuarded(c, 300, async (provider) => {
      const query: MusicPlaylistQuery = {
        ...pageOf(c),
        kind: resolvedKind,
        category: c.req.query('cat') || undefined,
        order,
        before: numberParam(c.req.query('before')),
      }
      return c.json(await provider.playlists(query))
    })
  })

  routes.get('/playlists/:id', (c) => {
    const id = boundedId(c.req.param('id'), 'playlist')
    if (c.req.query('provider') === 'local') {
      return guarded(c, async () => {
        const page = pageOf(c)
        const caller = new MusicStore(c.env.DB, c.get('userId'))
        const access = await caller.resolvePlaylistAccess(id)
        if (!access) throw ApiError.notFound('That playlist does not exist')
        const store = access.ownerId === c.get('userId') ? caller : new MusicStore(c.env.DB, access.ownerId)
        const playlist = await store.getPlaylist(id)
        if (!playlist) throw ApiError.notFound('That playlist does not exist')
        const items = await store.listPlaylistItems(id, { page: page.page, limit: page.limit })
        if (!items) throw ApiError.notFound('That playlist does not exist')
        const summary: MusicPlaylistSummary = {
          id: playlist.id,
          provider: playlist.provider,
          providerId: playlist.providerId,
          name: playlist.name,
          description: playlist.description,
          coverUrl: playlist.coverUrl,
          trackCount: playlist.trackCount,
        }
        return c.json({
          playlist: summary,
          tracks: items.items.map((item) => item.track),
          total: items.total,
          hasMore: items.hasMore,
        })
      })
    }
    return guarded(c, async (provider) => {
      const page = pageOf(c)
      return c.json(await provider.playlist(id, page))
    })
  })

  routes.get('/albums/newest', (c) => cachedGuarded(c, 300, async (provider) => (
    c.json(await provider.albums({ ...pageOf(c), kind: 'newest' }))
  )))

  routes.get('/albums/new', (c) => {
    const area = c.req.query('area') ?? 'ALL'
    if (!isAlbumArea(area)) throw ApiError.badRequest('The album area is not supported')
    return cachedGuarded(c, 300, async (provider) => {
      const query: MusicAlbumQuery = { ...pageOf(c), kind: 'new', area }
      return c.json(await provider.albums(query))
    })
  })

  routes.get('/albums/:id', (c) => {
    const id = boundedId(c.req.param('id'), 'album')
    return guarded(c, async (provider) => {
      const page = pageOf(c)
      // Both Netease adapters return the complete album in one upstream answer. Page that answer here
      // rather than ignoring the client's page/limit and drawing a pager over the same full list.
      const detail = await provider.album(id)
      const total = Math.max(detail.total, detail.tracks.length)
      const tracks = detail.tracks.slice(page.offset, page.offset + page.limit)
      return c.json({
        ...detail,
        tracks,
        total,
        hasMore: page.offset + tracks.length < total,
      })
    })
  })

  routes.get('/artists/:id/songs', (c) => {
    const id = boundedId(c.req.param('id'), 'artist')
    const order = c.req.query('order') === 'time' ? 'time' : 'hot'
    return guarded(c, async (provider) => {
      const page = pageOf(c)
      const items = await provider.artistSongs(id, order, page)
      return c.json({
        items,
        total: page.offset + items.length,
        hasMore: items.length >= page.limit,
      })
    })
  })

  routes.post('/artists/:id/follow', async (c) => {
    const id = boundedId(c.req.param('id'), 'artist')
    const body = await readOptionalJson<{ follow?: unknown }>(c, 8 * 1024, {})
    if (typeof body.follow !== 'boolean') throw ApiError.badRequest('follow must be a boolean')
    const follow = body.follow
    return guarded(c, async (provider) => {
      await provider.artistFollow(id, follow)
      return c.json({ followed: follow })
    })
  })

  routes.get('/artists/:id/events', (c) => {
    const id = boundedId(c.req.param('id'), 'artist')
    const beforeRaw = c.req.query('before')
    const before = beforeRaw === undefined || beforeRaw === '' ? null : numberParam(beforeRaw)
    if (beforeRaw !== undefined && beforeRaw !== '' && before === undefined) {
      throw ApiError.badRequest('The before cursor is not valid')
    }
    return guarded(c, async (provider) => {
      const limit = normalizeMusicLimit(c.req.query('limit'), 20)
      return c.json(await provider.artistEvents(id, before ?? null, limit))
    })
  })

  routes.get('/artists/:id/albums', (c) => {
    const id = boundedId(c.req.param('id'), 'artist')
    return guarded(c, async (provider) => {
      const page = pageOf(c)
      const query: MusicArtistQuery = {
        id,
        albumLimit: page.limit,
        albumOffset: page.offset,
        songLimit: 1,
      }
      const detail = await provider.artist(query)
      return c.json({
        items: detail.albums,
        total: detail.albumTotal,
        hasMore: detail.albumHasMore,
      })
    })
  })

  routes.get('/artists/:id', (c) => {
    const id = boundedId(c.req.param('id'), 'artist')
    return guarded(c, async (provider) => {
      const query: MusicArtistQuery = {
        id,
        albumLimit: normalizeMusicLimit(c.req.query('limit'), 30),
        albumOffset: 0,
        songLimit: 50,
      }
      return c.json(await provider.artist(query))
    })
  })

  routes.get('/toplists', (c) => cachedGuarded(c, 300, async (provider) => (
    c.json({ items: await provider.toplists() })
  )))

  routes.get('/toplists/:id', (c) => {
    const id = boundedId(c.req.param('id'), 'toplist')
    return guarded(c, async (provider) => {
      const page = pageOf(c)
      // A toplist is a Netease playlist; the detail endpoint is the same call.
      return c.json(await provider.playlist(id, page))
    })
  })

  routes.get('/mvs', (c) => {
    // The Netease MV filter expects its own Chinese tag labels; the app's public axis uses stable
    // ASCII names so a translated screen never changes what the request means.
    const area = MV_AREA[c.req.query('area') ?? 'ALL'] ?? ''
    const type = c.req.query('type') === 'ALL' || !c.req.query('type') ? '' : c.req.query('type')!
    const order = c.req.query('order') === 'new' ? '\u6700\u65b0' : ''
    return cachedGuarded(c, 300, async (provider) => {
      const query: MusicMvQuery = { ...pageOf(c), area, type, order }
      return c.json(await provider.mvList(query))
    })
  })

  routes.get('/mvs/:id', (c) => {
    const id = boundedId(c.req.param('id'), 'MV')
    return guarded(c, async (provider) => c.json(await provider.mvDetail(id)))
  })

  routes.get('/podcasts/categories', (c) => cachedGuarded(c, 300, async (provider) => (
    c.json({ items: await provider.radioCategories() })
  )))

  routes.get('/podcasts/recommend', (c) => cachedGuarded(c, 300, async (provider) => (
    c.json({ items: await provider.radioRecommend() })
  )))

  routes.get('/podcasts/today', (c) => cachedGuarded(c, 300, async (provider) => (
    c.json({ tracks: await provider.radioToday() })
  )))

  routes.get('/radio/categories', (c) => cachedGuarded(c, 300, async (provider) => (
    c.json({ items: await provider.radioCategories() })
  )))

  routes.get('/radio/recommend', (c) => cachedGuarded(c, 300, async (provider) => (
    c.json({ items: await provider.radioRecommend() })
  )))

  routes.get('/radio/today', (c) => cachedGuarded(c, 300, async (provider) => (
    c.json({ tracks: await provider.radioToday() })
  )))

  routes.get('/radio/hot', (c) => cachedGuarded(c, 300, async (provider) => {
    const query = {
      ...pageOf(c),
      categoryId: c.req.query('cat') || c.req.query('categoryId') || undefined,
    }
    return c.json(await radioPage(provider, query))
  }))

  routes.get('/radio/subscriptions', (c) => guarded(c, async (provider) => {
    const page = pageOf(c)
    return c.json(await provider.radioSubscriptions(page))
  }))

  routes.get('/podcasts', (c) => cachedGuarded(c, 300, async (provider) => {
    const query = {
      ...pageOf(c),
      categoryId: c.req.query('cat') || c.req.query('categoryId') || undefined,
      toplistType: c.req.query('type') === 'hot' ? 'hot' as const : undefined,
    }
    return c.json(await radioPage(provider, query))
  }))

  routes.post('/podcasts/:id/subscribe', async (c) => {
    const id = boundedId(c.req.param('id'), 'podcast')
    const body = await readOptionalJson<{ subscribe?: unknown }>(c, 8 * 1024, {})
    const subscribe = body.subscribe !== false
    return guarded(c, async (provider) => {
      await provider.radioSubscribe(id, subscribe)
      const store = new MusicStore(c.env.DB, c.get('userId'))
      if (subscribe) {
        const detail = await provider.radio(id, { limit: 1, offset: 0 })
        await store.createSubscription({
          kind: 'radio',
          providerId: detail.radio.id,
          name: detail.radio.name,
          coverUrl: detail.radio.coverUrl,
        })
      } else {
        const subscriptions = await store.listSubscriptions()
        const local = subscriptions.find((entry) => entry.kind === 'radio' && entry.providerId === id)
        if (local) {
          await cancelPodcastAutoCache(c.env, c.get('userId'), local.providerId)
          await store.deleteSubscription(local.id)
          await new PodcastWatchStore(c.env.DB, c.get('userId')).delete(local.id)
        }
      }
      return c.json({ ok: true })
    })
  })

  routes.get('/podcasts/:id/programs', (c) => {
    const id = boundedId(c.req.param('id'), 'podcast')
    return guarded(c, async (provider) => {
      const page = pageOf(c)
      return c.json(await provider.radio(id, page))
    })
  })

  routes.get('/podcasts/:id', (c) => {
    const id = boundedId(c.req.param('id'), 'podcast')
    return guarded(c, async (provider) => {
      const page = pageOf(c)
      return c.json(await provider.radio(id, page))
    })
  })

  return routes
}
