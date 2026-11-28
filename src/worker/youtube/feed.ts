/**
 * Quota-free uploads for saved YouTube channels.
 *
 * The request address is never supplied by the caller: ownership is checked first, then the official
 * channel Atom URL is constructed. RSS fetching supplies the timeout, redirect and bounded-body
 * primitives; RSS parsing supplies the XML/JSON normalization. This service adds the narrower host
 * policy, per-channel Cache API entries, bounded fan-out and isolated failures.
 */
import { isBlockedTarget } from '@shared/ai-proxy-guard'
import {
  YOUTUBE_FEED_MAX_CHANNELS,
  YOUTUBE_FEED_HOSTS,
  assertYouTubeFeedXml,
  parseCachedYouTubeFeedChannel,
  parseYouTubeFeedDocument,
  youtubeChannelFeedUrl,
  YouTubeFeedParseError,
  type YouTubeFeedChannel,
  type YouTubeFeedError,
  type YouTubeFeedResponse,
} from '@shared/youtube/feed'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { NO_REDIRECT, isRedirectResponse } from '../lib/no-redirect'
import { readStreamTextWithinLimit } from '../lib/request'
import { FETCH_TIMEOUT_MS, MAX_FEED_BYTES, READER_AGENT } from '../lib/rss-fetch'
import { parseServerFeed } from '../lib/rss-parse'
import { assertAttemptBudget, consumeAttemptBudget } from '../lib/throttle'

const FEED_CONCURRENCY = 4
const FEED_CACHE_TTL_SECONDS = 300
const MAX_FEED_RESPONSE_BYTES = 1024 * 1024
const FEED_ACCEPT = 'application/atom+xml, application/xml, text/xml, application/feed+json, application/json, */*'
const FEED_CONTENT_TYPE = /^(?:application\/(?:atom\+xml|xml|feed\+json|json)|text\/xml)(?:\s*;|$)/i
const FEED_RATE_LIMIT = { maxAttempts: 120, windowMs: 10 * 60 * 1000, lockMs: 2 * 60 * 1000 } as const

/** Both the initial URL and every redirect must be the exact official feed for this channel. */
export function assertYouTubeFeedUrl(value: string, channelId: string): URL {
  const expected = youtubeChannelFeedUrl(channelId)
  let url: URL
  try {
    url = new URL(value)
  }
  catch {
    throw new YouTubeFeedParseError('Invalid YouTube feed URL')
  }
  if (url.href !== expected || !(YOUTUBE_FEED_HOSTS as readonly string[]).includes(url.hostname)
    || url.protocol !== 'https:' || url.username || url.password || url.port
    || isBlockedTarget(url.hostname)) {
    throw new YouTubeFeedParseError('Blocked YouTube feed URL')
  }
  return url
}

function failure(code: YouTubeFeedError['code'], message: string, status: number | null = null): YouTubeFeedError {
  return { code, message, status }
}

function channelFailure(channelId: string, error: YouTubeFeedError): YouTubeFeedChannel {
  return { channelId, title: channelId, items: [], skipped: 0, cached: false, error }
}

function cacheKey(channelId: string): Request {
  return new Request(`https://inkstone.invalid/youtube/feed/${channelId}`)
}

async function cancelBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel()
  }
  catch (error) {
    // Best-effort connection cleanup; the refusal below is the error the caller needs to see.
    console.warn('[youtube] feed body cancellation failed', error)
  }
}

async function readCached(cache: CacheStorage | undefined, channelId: string): Promise<YouTubeFeedChannel | null> {
  if (!cache) return null
  try {
    const response = await cache.match(cacheKey(channelId))
    if (!response) return null
    const parsed = parseCachedYouTubeFeedChannel(await response.json(), channelId)
    if (!parsed) console.warn('[youtube] discarded malformed feed cache entry', channelId)
    return parsed
  }
  catch (error) {
    console.warn('[youtube] feed cache read failed', channelId, error)
    return null
  }
}

async function writeCached(cache: CacheStorage | undefined, channel: YouTubeFeedChannel): Promise<void> {
  if (!cache || channel.error) return
  try {
    await cache.put(cacheKey(channel.channelId), Response.json(channel, {
      headers: { 'Cache-Control': `public, max-age=${FEED_CACHE_TTL_SECONDS}` },
    }))
  }
  catch (error) {
    // Caching is best-effort; a successful upstream read is still a successful channel result.
    console.warn('[youtube] feed cache write failed', channel.channelId, error)
  }
}

async function fetchChannel(channelId: string, cache: CacheStorage | undefined): Promise<YouTubeFeedChannel> {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS)
  const feedUrl = youtubeChannelFeedUrl(channelId)
  try {
    const url = assertYouTubeFeedUrl(feedUrl, channelId)
    const response = await fetch(url, {
      headers: { accept: FEED_ACCEPT, 'user-agent': READER_AGENT },
      redirect: NO_REDIRECT,
      signal,
    })
    if (isRedirectResponse(response)) {
      const location = response.headers.get('location')
      await cancelBody(response)
      let trusted = false
      if (location) {
        try {
          trusted = assertYouTubeFeedUrl(new URL(location, url).href, channelId).href === feedUrl
        }
        catch {
          trusted = false
        }
      }
      return channelFailure(channelId, failure(
        trusted ? 'unreachable' : 'blocked',
        trusted ? 'The YouTube feed redirected to itself' : 'The YouTube feed redirected to an untrusted address',
        response.status,
      ))
    }
    if (!response.ok) {
      await cancelBody(response)
      return channelFailure(channelId, failure('http', 'The YouTube channel feed could not be reached', response.status))
    }
    const contentType = response.headers.get('content-type') ?? ''
    if (!FEED_CONTENT_TYPE.test(contentType)) {
      await cancelBody(response)
      return channelFailure(channelId, failure('invalid-feed', 'The YouTube channel feed did not answer with XML or JSON', response.status))
    }
    const declared = Number(response.headers.get('content-length') ?? '0')
    if (Number.isFinite(declared) && declared > MAX_FEED_BYTES) {
      await cancelBody(response)
      return channelFailure(channelId, failure('too-large', 'The YouTube channel feed is too large', response.status))
    }
    const text = await readStreamTextWithinLimit(response.body, MAX_FEED_BYTES)
    if (text === null) return channelFailure(channelId, failure('too-large', 'The YouTube channel feed is too large', response.status))
    try {
      if (/xml/i.test(contentType)) assertYouTubeFeedXml(text)
      const parsed = parseServerFeed(text, `youtube:${channelId}`, url.href)
      const channel = { ...parseYouTubeFeedDocument(parsed, channelId), cached: false, error: null }
      await writeCached(cache, channel)
      return channel
    }
    catch (error) {
      const message = error instanceof YouTubeFeedParseError ? error.message : 'The YouTube channel feed is not readable'
      return channelFailure(channelId, failure('invalid-feed', message, response.status))
    }
  }
  catch (error) {
    const timedOut = signal.aborted || (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError'))
    const message = timedOut ? 'The YouTube channel feed timed out' : 'The YouTube channel feed could not be reached'
    return channelFailure(channelId, failure(timedOut ? 'timeout' : 'unreachable', message))
  }
}

async function savedChannelIds(db: D1Database, userId: string, requested: readonly string[] | undefined): Promise<{ ids: string[], truncated: boolean }> {
  if (requested === undefined) {
    const rows = await db.prepare(
      'SELECT id FROM youtube_channels WHERE user_id = ?1 ORDER BY pinned DESC, sort_order ASC, id ASC LIMIT ?2',
    ).bind(userId, YOUTUBE_FEED_MAX_CHANNELS + 1).all<{ id: string }>()
    return { ids: rows.results.slice(0, YOUTUBE_FEED_MAX_CHANNELS).map(row => row.id), truncated: rows.results.length > YOUTUBE_FEED_MAX_CHANNELS }
  }
  if (requested.length === 0) return { ids: [], truncated: false }
  if (requested.length > YOUTUBE_FEED_MAX_CHANNELS) throw ApiError.badRequest('At most 25 YouTube channels may be requested')
  const ids = [...new Set(requested)]
  const placeholders = ids.map((_, index) => `?${index + 2}`).join(',')
  const rows = await db.prepare(
    `SELECT id FROM youtube_channels WHERE user_id = ?1 AND id IN (${placeholders})`,
  ).bind(userId, ...ids).all<{ id: string }>()
  const owned = new Set(rows.results.map(row => row.id))
  if (owned.size !== ids.length) throw ApiError.notFound('One or more YouTube channels are not saved')
  return { ids, truncated: false }
}

/** Read only channels owned by this account; one failed upstream never rejects its neighbours. */
export async function readYouTubeFeed(env: Env, userId: string, requested?: readonly string[]): Promise<YouTubeFeedResponse> {
  const { ids, truncated } = await savedChannelIds(env.DB, userId, requested)
  const cache = typeof caches === 'undefined' ? undefined : caches.default
  const channels: Array<YouTubeFeedChannel | undefined> = new Array(ids.length)
  const misses: number[] = []
  for (let index = 0; index < ids.length; index++) {
    const channelId = ids[index]!
    const cached = await readCached(cache, channelId)
    if (cached) channels[index] = cached
    else misses.push(index)
  }
  if (misses.length) {
    await assertAttemptBudget(() => consumeAttemptBudget(env.DB, [{
      key: `youtube-feed:${userId}`,
      ...FEED_RATE_LIMIT,
      amount: misses.length,
    }]), 'Too many YouTube feed requests')
  }
  let cursor = 0
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = misses[cursor++]
      if (index === undefined) return
      channels[index] = await fetchChannel(ids[index]!, cache)
    }
  }
  await Promise.all(Array.from({ length: Math.min(FEED_CONCURRENCY, misses.length) }, worker))
  const completed = channels.filter((channel): channel is YouTubeFeedChannel => channel !== undefined)
  const bytes = new TextEncoder().encode(JSON.stringify({ channels: completed, truncated })).byteLength
  if (bytes > MAX_FEED_RESPONSE_BYTES) throw ApiError.tooLarge('The YouTube subscription feed is too large')
  return { channels: completed, truncated }
}
