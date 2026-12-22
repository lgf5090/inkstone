/**
 * The YouTube upstream routes: discover, channel, playlist, video and comment reads.
 *
 * Every handler reserves the deployment's real upstream cost before fetching from the shared daily
 * unit budget; search costs 100 units and also spends a per-account attempt budget, because one
 * reader holding a refresh button should not empty the day. Composite calls reserve all their steps
 * together and release any steps they do not reach.
 */
import { Hono, type Context } from 'hono'
import {
  YOUTUBE_QUOTA_COSTS,
  YOUTUBE_SEARCH_COST,
  isSortKey,
  isTimeRange,
  rangeCutoff,
  type SortKey,
  type TimeRange,
  type YouTubeVideo,
} from '@shared/youtube/model'
import {
  isSafePageToken,
  isYoutubeId,
  normalizeQuery,
} from '@shared/youtube/validate'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'
import {
  channelFromItem,
  channelIdFromSearchItem,
  commentFromItem,
  playlistFromItem,
  playlistItemVideoId,
  releaseYouTubeQuota,
  reserveYouTubeQuota,
  searchItemVideoId,
  videoFromItem,
  videoFromSearchItem,
  ytFetch,
  YouTubeCommentsDisabledError,
  type YouTubeQuotaCost,
  type YouTubeQuotaReservation,
} from './upstream'
import { resolveYouTubeLimits } from './settings'
import { YOUTUBE_API_RATE_LIMIT, YOUTUBE_SEARCH_RATE_LIMIT } from './limits'

export const youtubeUpstreamRoutes = new Hono<AppBindings>()

type Ctx = Context<AppBindings>

const SEARCH_PAGE_SIZE = 20
const POPULAR_PAGE_SIZE = 50
const PLAYLIST_PAGE_SIZE = 20
const CHANNEL_PLAYLIST_PAGE_SIZE = 25
const MAX_CHANNEL_REFERENCE_LENGTH = 512
const POPULAR_CACHE_TTL_SECONDS = 300

const SHARED_COST = (endpoint: keyof typeof YOUTUBE_QUOTA_COSTS): YouTubeQuotaCost => ({
  search: 0,
  units: YOUTUBE_QUOTA_COSTS[endpoint] ?? 1,
})
const POPULAR_COST = SHARED_COST('videos')
const SEARCH_PAGE_COST: YouTubeQuotaCost = {
  search: 1,
  units: YOUTUBE_SEARCH_COST + (YOUTUBE_QUOTA_COSTS.videos ?? 1),
}
const CHANNEL_LOOKUP_COST = SHARED_COST('channels')
const CHANNEL_SEARCH_FALLBACK_COST: YouTubeQuotaCost = {
  search: 1,
  units: YOUTUBE_SEARCH_COST + (YOUTUBE_QUOTA_COSTS.channels ?? 1),
}
const CHANNEL_VIDEOS_COST: YouTubeQuotaCost = {
  search: 0,
  units: (YOUTUBE_QUOTA_COSTS.channels ?? 1)
    + (YOUTUBE_QUOTA_COSTS.playlistItems ?? 1)
    + (YOUTUBE_QUOTA_COSTS.videos ?? 1),
}
const CHANNEL_PLAYLISTS_COST = SHARED_COST('playlists')
const PLAYLIST_VIDEOS_COST: YouTubeQuotaCost = {
  search: 0,
  units: (YOUTUBE_QUOTA_COSTS.playlistItems ?? 1) + (YOUTUBE_QUOTA_COSTS.videos ?? 1),
}
const VIDEO_COST = SHARED_COST('videos')

const VIDEO_PART = 'snippet,statistics,contentDetails'
const CHANNEL_PART = 'snippet,statistics,contentDetails'

interface VideoListPage {
  items: YouTubeVideo[]
  total: number
  nextPageToken: string | null
  prevPageToken: string | null
}

function itemsOf(data: Record<string, unknown>): unknown[] {
  return Array.isArray(data.items) ? data.items : []
}

function textToken(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function pageTotal(data: Record<string, unknown>, fallback: number): number {
  const info = data.pageInfo
  if (info !== null && typeof info === 'object' && !Array.isArray(info)) {
    const total = Number((info as Record<string, unknown>).totalResults)
    if (Number.isFinite(total)) return total
  }
  return fallback
}

function pageToken(c: Ctx): string | null {
  const raw = c.req.query('pageToken') ?? ''
  if (!raw) return null
  if (!isSafePageToken(raw)) throw ApiError.badRequest('The page token is not valid')
  return raw
}

function searchOrder(c: Ctx): SortKey {
  const raw = c.req.query('order') ?? ''
  if (!raw) return 'relevance'
  if (!isSortKey(raw)) throw ApiError.badRequest('The order is not one of the supported sort keys')
  return raw
}

function searchRange(c: Ctx): TimeRange {
  const raw = c.req.query('range') ?? ''
  if (!raw) return 'week'
  if (!isTimeRange(raw)) throw ApiError.badRequest('The time range is not supported')
  return raw
}

function commentOrder(c: Ctx): 'relevance' | 'time' {
  const raw = c.req.query('order') ?? ''
  if (!raw) return 'relevance'
  if (raw !== 'relevance' && raw !== 'time') throw ApiError.badRequest('The comment order is not supported')
  return raw
}

function commentParentId(c: Ctx): string | null {
  const raw = c.req.query('parentId') ?? ''
  if (!raw) return null
  if (!isSafePageToken(raw)) throw ApiError.badRequest('The parent comment id is not valid')
  return raw
}

const POPULAR_CATEGORIES = new Set(['10', '20', '17', '23', '27', '28', '22', '1'])

function popularCategory(c: Ctx): string | null {
  const raw = c.req.query('videoCategoryId') ?? ''
  if (!raw) return null
  if (!POPULAR_CATEGORIES.has(raw)) throw ApiError.badRequest('The video category is not valid')
  return raw
}

/** The RFC 3339 boundary a range chip means; `all` has none. */
function publishedAfter(c: Ctx, range: TimeRange): string | null {
  const raw = c.req.query('after') ?? ''
  if (raw) {
    const time = Date.parse(raw)
    if (!Number.isFinite(time) || time > Date.now() + 5 * 60_000) {
      throw ApiError.badRequest('The published-after boundary is not valid')
    }
    return new Date(time).toISOString()
  }
  const cutoff = rangeCutoff(range, Date.now())
  return cutoff === null ? null : new Date(cutoff).toISOString()
}

function videoIdParam(c: Ctx): string {
  const id = c.req.param('id') ?? ''
  if (!isYoutubeId(id)) throw ApiError.badRequest('The video id is not valid')
  return id
}

async function withQuota<T>(
  c: Ctx,
  cost: YouTubeQuotaCost,
  run: (reservation: YouTubeQuotaReservation) => Promise<T>,
): Promise<T> {
  const reservation = await reserveYouTubeQuota(c.env, c.env.DB, cost)
  try {
    return await run(reservation)
  }
  finally {
    await releaseYouTubeQuota(c.env.DB, reservation)
  }
}

async function guardUpstream(c: Ctx): Promise<void> {
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{
      key: `youtube-api:${c.get('userId')}`,
      ...YOUTUBE_API_RATE_LIMIT,
    }]),
    'Too many YouTube requests',
  )
}

/** One search per ten minutes is cheap; ten is the ceiling, and the lockout is short. */
async function guardSearch(c: Ctx): Promise<void> {
  await assertAttemptBudget(
    () => consumeAttemptBudget(c.env.DB, [{
      key: `youtube-search:${c.get('userId')}`,
      ...YOUTUBE_SEARCH_RATE_LIMIT,
    }]),
    'Too many searches',
  )
}

/** Fill a page of ids with statistics and duration in one `videos.list` request. */
async function videoDetails(
  c: Ctx,
  reservation: YouTubeQuotaReservation,
  ids: readonly string[],
): Promise<Map<string, YouTubeVideo>> {
  const details = new Map<string, YouTubeVideo>()
  if (!ids.length) return details
  const data = await ytFetch(c.env, c.env.DB, 'videos', {
    part: VIDEO_PART,
    id: ids.join(','),
    maxResults: String(ids.length),
  }, reservation)
  for (const item of itemsOf(data)) {
    const video = videoFromItem(item)
    if (video.id) details.set(video.id, video)
  }
  return details
}

/**
 * One page of a playlist's videos.
 *
 * The page the upstream returns is the order the reader expects; a video `videos.list` omits (made
 * private, deleted) is dropped rather than shown with invented statistics.
 */
async function playlistVideoPage(
  c: Ctx,
  reservation: YouTubeQuotaReservation,
  playlistId: string,
  token: string | null,
): Promise<VideoListPage> {
  const params: Record<string, string> = {
    part: 'snippet,contentDetails',
    playlistId,
    maxResults: String(PLAYLIST_PAGE_SIZE),
  }
  if (token) params.pageToken = token
  const data = await ytFetch(c.env, c.env.DB, 'playlistItems', params, reservation)
  const ids = itemsOf(data).map(playlistItemVideoId).filter((id) => id.length > 0)
  const details = await videoDetails(c, reservation, ids)
  const items = ids
    .map((id) => details.get(id))
    .filter((video): video is YouTubeVideo => video !== undefined)
  return {
    items,
    total: pageTotal(data, items.length),
    nextPageToken: textToken(data.nextPageToken),
    prevPageToken: textToken(data.prevPageToken),
  }
}

interface ChannelLookup {
  param: 'id' | 'forHandle' | 'forUsername'
  value: string
  /** A handle is never resolved through search: `forHandle` is authoritative. */
  searchable: boolean
}

const CHANNEL_ID_PATTERN = /^UC[A-Za-z0-9_-]{22}$/
const HANDLE_PATTERN = /^@([A-Za-z0-9._-]{1,64})$/
const CHANNEL_URL_ID_PATTERN = /^\/channel\/(UC[A-Za-z0-9_-]{22})\/?$/
const CHANNEL_URL_HANDLE_PATTERN = /^\/@([A-Za-z0-9._-]{1,64})\/?$/
const CHANNEL_URL_USER_PATTERN = /^\/user\/([^/]+)\/?$/
const CHANNEL_URL_CUSTOM_PATTERN = /^\/c\/([^/]+)\/?$/
const YOUTUBE_HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com'])

function parseYouTubeUrl(input: string): URL | null {
  const candidate = /^https?:\/\//i.test(input) ? input : `https://${input}`
  let url: URL
  try {
    url = new URL(candidate)
  }
  catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  return YOUTUBE_HOSTS.has(url.hostname.toLowerCase()) ? url : null
}

function decodedSegment(value: string): string {
  try {
    return decodeURIComponent(value)
  }
  catch {
    return value
  }
}

/**
 * What a channel reference names, in the order the reference app resolves it.
 *
 * A raw `UC...` id is an id, `@handle` is a handle, a `youtube.com` address contributes the id or
 * handle it holds, and everything else is a legacy username.
 */
function parseChannelLookup(input: string): ChannelLookup {
  if (CHANNEL_ID_PATTERN.test(input)) return { param: 'id', value: input, searchable: false }

  const handle = HANDLE_PATTERN.exec(input)
  if (handle) return { param: 'forHandle', value: handle[1]!, searchable: false }
  // A malformed handle is still a handle reference; searching for it would waste a daily search
  // call on a value the user meant as `@name`.
  if (input.startsWith('@')) throw ApiError.badRequest('The channel handle is not valid')

  const url = parseYouTubeUrl(input)
  if (url) {
    const byId = CHANNEL_URL_ID_PATTERN.exec(url.pathname)
    if (byId) return { param: 'id', value: byId[1]!, searchable: false }
    const byHandle = CHANNEL_URL_HANDLE_PATTERN.exec(url.pathname)
    if (byHandle) return { param: 'forHandle', value: byHandle[1]!, searchable: false }
    const legacy = CHANNEL_URL_USER_PATTERN.exec(url.pathname) ?? CHANNEL_URL_CUSTOM_PATTERN.exec(url.pathname)
    if (legacy) return { param: 'forUsername', value: decodedSegment(legacy[1]!), searchable: true }
    throw ApiError.badRequest('The YouTube channel address is not one this app can read')
  }

  if (/^https?:\/\//i.test(input) || /youtube\.com/i.test(input)) {
    throw ApiError.badRequest('The YouTube channel address is not one this app can read')
  }
  return { param: 'forUsername', value: input, searchable: true }
}

function channelLookupParams(lookup: ChannelLookup): Record<string, string> {
  return { part: CHANNEL_PART, [lookup.param]: lookup.value }
}

/**
 * The one search fallback a channel reference may take.
 *
 * It runs only after the direct lookup answered nothing, reserves one search call plus the shared
 * unit for the resolving `channels.list`, and returns the complete channel row.
 */
async function channelFromSearch(
  c: Ctx,
  reservation: YouTubeQuotaReservation,
  query: string,
): Promise<unknown | null> {
  const data = await ytFetch(c.env, c.env.DB, 'search', {
    part: 'snippet',
    type: 'channel',
    q: query,
    maxResults: '1',
  }, reservation)
  const id = channelIdFromSearchItem(itemsOf(data)[0])
  if (!id || !isYoutubeId(id)) return null
  const found = await ytFetch(c.env, c.env.DB, 'channels', { part: CHANNEL_PART, id }, reservation)
  return itemsOf(found)[0] ?? null
}

youtubeUpstreamRoutes.get('/discover', async (c) => {
  const query = normalizeQuery(c.req.query('q'))
  const token = pageToken(c)

  if (!query) {
    const category = popularCategory(c)
    const { region } = await resolveYouTubeLimits(c.env, c.env.DB)
    const cache = typeof caches === 'undefined' ? null : caches.default
    const cacheKey = new Request(`https://inkstone.invalid/youtube/popular/${region ?? 'default'}/${category ?? 'all'}`)
    let cached: Response | null | undefined = null
    if (cache) {
      try {
        cached = await cache.match(cacheKey)
      }
      catch (error) {
        console.warn('[youtube] popular cache read failed', error)
      }
    }
    if (cached) {
      return c.json(await cached.json(), 200, { 'X-YouTube-Cache': 'hit' })
    }
    await guardUpstream(c)
    return withQuota(c, POPULAR_COST, async (reservation) => {
      const params: Record<string, string> = {
        part: VIDEO_PART,
        chart: 'mostPopular',
        maxResults: String(POPULAR_PAGE_SIZE),
      }
      if (region) params.regionCode = region
      if (category) params.videoCategoryId = category
      const data = await ytFetch(c.env, c.env.DB, 'videos', params, reservation)
      const items = itemsOf(data).map(videoFromItem)
      const body = {
        items,
        total: pageTotal(data, items.length),
        nextPageToken: null,
        prevPageToken: null,
        mode: 'popular',
      }
      const response = c.json(body)
      if (cache) {
        try {
          await cache.put(cacheKey, Response.json(body, {
            headers: { 'Cache-Control': `public, max-age=${POPULAR_CACHE_TTL_SECONDS}` },
          }))
        }
        catch (error) {
          console.warn('[youtube] popular cache write failed', error)
        }
      }
      return response
    })
  }

  const order = searchOrder(c)
  const range = searchRange(c)
  const after = publishedAfter(c, range)
  await guardUpstream(c)
  await guardSearch(c)
  return withQuota(c, SEARCH_PAGE_COST, async (reservation) => {
    const params: Record<string, string> = {
      part: 'snippet',
      type: 'video',
      q: query,
      order,
      maxResults: String(SEARCH_PAGE_SIZE),
    }
    if (token) params.pageToken = token
    if (after) params.publishedAfter = after

    const data = await ytFetch(c.env, c.env.DB, 'search', params, reservation)
    const found = itemsOf(data)
    const ids = found.map(searchItemVideoId).filter((id) => id.length > 0)
    const details = await videoDetails(c, reservation, ids)
    const items: YouTubeVideo[] = []
    for (const item of found) {
      const id = searchItemVideoId(item)
      if (!id) continue
      items.push(details.get(id) ?? videoFromSearchItem(item))
    }
    return c.json({
      items,
      total: pageTotal(data, items.length),
      nextPageToken: textToken(data.nextPageToken),
      prevPageToken: textToken(data.prevPageToken),
      mode: 'search',
    })
  })
})

youtubeUpstreamRoutes.get('/channels/:id', async (c) => {
  const reference = (c.req.param('id') ?? '').trim()
  if (!reference) throw ApiError.badRequest('A channel id, handle or address is required')
  if (reference.length > MAX_CHANNEL_REFERENCE_LENGTH) {
    throw ApiError.badRequest('That channel reference is too long')
  }
  await guardUpstream(c)

  return withQuota(c, CHANNEL_LOOKUP_COST, async (reservation) => {
    const lookup = parseChannelLookup(reference)
    const data = await ytFetch(c.env, c.env.DB, 'channels', channelLookupParams(lookup), reservation)
    let item = itemsOf(data)[0]
    if (!item && lookup.searchable) {
      await guardSearch(c)
      return withQuota(c, CHANNEL_SEARCH_FALLBACK_COST, async (fallbackReservation) => {
        item = await channelFromSearch(c, fallbackReservation, lookup.value)
        if (!item) throw new ApiError(404, 'youtube_not_found', 'Channel not found')
        return c.json({ channel: channelFromItem(item) })
      })
    }
    if (!item) throw new ApiError(404, 'youtube_not_found', 'Channel not found')
    return c.json({ channel: channelFromItem(item) })
  })
})

youtubeUpstreamRoutes.get('/channels/:id/videos', async (c) => {
  const channelId = c.req.param('id') ?? ''
  if (!isYoutubeId(channelId)) throw ApiError.badRequest('The channel id is not valid')
  const token = pageToken(c)
  await guardUpstream(c)
  return withQuota(c, CHANNEL_VIDEOS_COST, async (reservation) => {
    const data = await ytFetch(c.env, c.env.DB, 'channels', { part: 'contentDetails', id: channelId }, reservation)
    const uploads = channelFromItem(itemsOf(data)[0]).uploadsPlaylistId
    if (!uploads) throw new ApiError(404, 'youtube_not_found', 'The channel has no uploads playlist')

    const page = await playlistVideoPage(c, reservation, uploads, token)
    return c.json(page)
  })
})

youtubeUpstreamRoutes.get('/channels/:id/playlists', async (c) => {
  const channelId = c.req.param('id') ?? ''
  if (!isYoutubeId(channelId)) throw ApiError.badRequest('The channel id is not valid')
  const token = pageToken(c)
  await guardUpstream(c)
  return withQuota(c, CHANNEL_PLAYLISTS_COST, async (reservation) => {
    const params: Record<string, string> = {
      part: 'snippet,contentDetails',
      channelId,
      maxResults: String(CHANNEL_PLAYLIST_PAGE_SIZE),
    }
    if (token) params.pageToken = token
    const data = await ytFetch(c.env, c.env.DB, 'playlists', params, reservation)
    const items = itemsOf(data).map(playlistFromItem)
    return c.json({
      items,
      total: pageTotal(data, items.length),
      nextPageToken: textToken(data.nextPageToken),
      prevPageToken: textToken(data.prevPageToken),
    })
  })
})

youtubeUpstreamRoutes.get('/playlists/:id', async (c) => {
  const playlistId = c.req.param('id') ?? ''
  if (!isYoutubeId(playlistId)) throw ApiError.badRequest('The playlist id is not valid')
  await guardUpstream(c)
  return withQuota(c, SHARED_COST('playlists'), async (reservation) => {
    const data = await ytFetch(c.env, c.env.DB, 'playlists', {
      part: 'snippet,contentDetails',
      id: playlistId,
      maxResults: '1',
    }, reservation)
    const item = itemsOf(data)[0]
    if (!item) throw new ApiError(404, 'youtube_not_found', 'Playlist not found')
    return c.json({ playlist: playlistFromItem(item) })
  })
})

youtubeUpstreamRoutes.get('/playlists/:id/videos', async (c) => {
  const playlistId = c.req.param('id') ?? ''
  if (!isYoutubeId(playlistId)) throw ApiError.badRequest('The playlist id is not valid')
  const token = pageToken(c)
  await guardUpstream(c)
  return withQuota(c, PLAYLIST_VIDEOS_COST, async (reservation) => {
    const page = await playlistVideoPage(c, reservation, playlistId, token)
    return c.json(page)
  })
})

youtubeUpstreamRoutes.get('/videos/:id', async (c) => {
  const id = videoIdParam(c)
  await guardUpstream(c)
  return withQuota(c, VIDEO_COST, async (reservation) => {
    const data = await ytFetch(c.env, c.env.DB, 'videos', {
      part: VIDEO_PART,
      id,
      maxResults: '1',
    }, reservation)
    const item = itemsOf(data)[0]
    if (!item) throw new ApiError(404, 'youtube_not_found', 'Video not found')
    return c.json({ video: videoFromItem(item) })
  })
})

youtubeUpstreamRoutes.get('/videos/:id/comments', async (c) => {
  const videoId = videoIdParam(c)
  const parentId = commentParentId(c)
  const token = pageToken(c)
  const order = parentId ? 'relevance' : commentOrder(c)
  await guardUpstream(c)
  const cost = SHARED_COST(parentId ? 'comments' : 'commentThreads')
  return withQuota(c, cost, async (reservation) => {
    const params: Record<string, string> = parentId
      ? {
          part: 'snippet',
          parentId,
          maxResults: String(SEARCH_PAGE_SIZE),
        }
      : {
          part: 'snippet',
          videoId,
          maxResults: String(SEARCH_PAGE_SIZE),
          order,
        }
    if (token) params.pageToken = token

    let data: Record<string, unknown>
    try {
      data = await ytFetch(c.env, c.env.DB, parentId ? 'comments' : 'commentThreads', params, reservation)
    }
    catch (error) {
      if (error instanceof YouTubeCommentsDisabledError) {
        return c.json({ items: [], total: 0, nextPageToken: null, commentsDisabled: true })
      }
      throw error
    }

    const items = itemsOf(data).map(commentFromItem)
    return c.json({
      items,
      total: pageTotal(data, items.length),
      nextPageToken: textToken(data.nextPageToken),
      commentsDisabled: false,
    })
  })
})
