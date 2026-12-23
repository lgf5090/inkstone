/**
 * The YouTube Data API client and the deployment's quota ledger.
 *
 * The API key belongs to the deployment, so every reader spends one shared daily budget. Every
 * endpoint draws from that budget at Google's official cost (search costs 100 units); `ytFetch`
 * records each request it actually puts on the wire, successful or not, and the routes preflight a
 * composite call against the ledger before spending it. Upstream responses are capped and must be
 * JSON; refusals are translated into the app's own `ApiError` vocabulary so no route has to read
 * upstream status codes.
 */
import {
  YOUTUBE_QUOTA_COSTS,
  youtubeSearchDailyLimit,
  parseDuration,
  type YouTubeChannel,
  type YouTubeComment,
  type YouTubePlaylist,
  type YouTubeVideo,
} from '@shared/youtube/model'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { NO_REDIRECT } from '../lib/no-redirect'
import { readStreamTextWithinLimit } from '../lib/request'
import { youtubeDeploymentConfig } from './config'
import { resolveYouTubeApiKey, resolveYouTubeLimits } from './settings'

const FETCH_TIMEOUT_MS = 15_000
const MAX_RESPONSE_BYTES = 4 * 1024 * 1024

/**
 * Budget rows hold committed usage plus in-flight reservations. Endpoint rows hold only requests
 * that received a response. Keeping the budget in separate rows makes each reservation a conditional
 * write, so concurrent callers cannot spend the same remaining capacity.
 */
export const YOUTUBE_QUOTA_UNITS_BUDGET_ROW = '__budget__:units'
export const YOUTUBE_QUOTA_SEARCH_BUDGET_ROW = '__budget__:search'

export type YouTubeEndpoint =
  | 'search'
  | 'videos'
  | 'channels'
  | 'playlists'
  | 'playlistItems'
  | 'commentThreads'
  | 'comments'

export interface YouTubeQuotaCost {
  /** Number of `search.list` calls in this reservation, for the soft search-call ceiling. */
  search: number
  /** Shared daily units, including the 100 units each search call costs. */
  units: number
}

export interface YouTubeQuotaReservation {
  date: string
  remaining: YouTubeQuotaCost
  config: YouTubeConfig
}

export interface YouTubeConfig {
  key: string
  base: string
  region: string | null
  limit: number
}

type JsonObject = Record<string, unknown>

/** Whether a key is present at all; the quota panel answers this without probing upstream. */
export async function youtubeConfigured(env: Env, db: D1Database): Promise<boolean> {
  return Boolean(await resolveYouTubeApiKey(env, db))
}

/** The resolved configuration for a real upstream call; a missing key is the 503 the API promises. */
export async function youtubeConfig(env: Env, db: D1Database, keyOverride?: string): Promise<YouTubeConfig> {
  const key = keyOverride ?? await resolveYouTubeApiKey(env, db)
  if (!key) {
    throw new ApiError(503, 'youtube_not_configured', 'The YouTube API key is not configured on this deployment')
  }
  const { base } = youtubeDeploymentConfig(env)
  const { region, limit } = await resolveYouTubeLimits(env, db)
  return { key, base, region, limit }
}

function asObject(value: unknown): JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as JsonObject
    : {}
}

function asString(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function asNumber(value: unknown): number {
  const parsed = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(parsed) ? parsed : 0
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : []
}

function videoThumbnails(snippet: JsonObject): Pick<YouTubeVideo, 'thumbnailUrl' | 'thumbnailHighUrl'> {
  const thumbs = asObject(snippet.thumbnails)
  const medium = asString(asObject(thumbs.medium).url)
  const small = asString(asObject(thumbs.default).url)
  const high = asString(asObject(thumbs.high).url)
  const standard = medium || small
  return { thumbnailUrl: standard, thumbnailHighUrl: high || standard }
}

/** The id a `search.list` video result names, which may be a bare id or wrapped in `{ videoId }`. */
export function searchItemVideoId(item: unknown): string {
  const id = asObject(item).id
  return typeof id === 'string' ? id : asString(asObject(id).videoId)
}

/** The channel a `search.list type=channel` result names. */
export function channelIdFromSearchItem(item: unknown): string {
  return asString(asObject(asObject(item).snippet).channelId)
}

/** A `playlistItems.list` entry's video id, from either place the API puts it. */
export function playlistItemVideoId(item: unknown): string {
  const row = asObject(item)
  return asString(asObject(asObject(row.snippet).resourceId).videoId)
    || asString(asObject(row.contentDetails).videoId)
}

/** A video as `videos.list` describes it: statistics and duration included. */
export function videoFromItem(item: unknown): YouTubeVideo {
  const row = asObject(item)
  const snippet = asObject(row.snippet)
  const statistics = asObject(row.statistics)
  const content = asObject(row.contentDetails)
  const live = asObject(row.liveStreamingDetails)
  const started = asString(live.actualStartTime)
  const ended = asString(live.actualEndTime)

  return {
    id: asString(row.id),
    title: asString(snippet.title),
    description: asString(snippet.description),
    publishedAt: asString(snippet.publishedAt),
    channelId: asString(snippet.channelId),
    channelTitle: asString(snippet.channelTitle),
    ...videoThumbnails(snippet),
    duration: parseDuration(asString(content.duration)),
    viewCount: asNumber(statistics.viewCount),
    likeCount: asNumber(statistics.likeCount),
    commentCount: asNumber(statistics.commentCount),
    tags: asArray(snippet.tags).filter((tag): tag is string => typeof tag === 'string'),
    categoryId: asString(snippet.categoryId),
    isLive: snippet.liveBroadcastContent === 'live' || Boolean(started && !ended),
    liveBroadcastContent: snippet.liveBroadcastContent === 'live' || snippet.liveBroadcastContent === 'upcoming'
      ? snippet.liveBroadcastContent
      : 'none',
  }
}

/**
 * A search result before `videos.list` has filled it in.
 *
 * Search has no statistics and no duration, so the fields the upstream does not carry are zero or
 * empty rather than invented; the caller replaces this with the detailed row whenever one exists.
 */
export function videoFromSearchItem(item: unknown): YouTubeVideo {
  const row = asObject(item)
  const snippet = asObject(row.snippet)
  return {
    id: searchItemVideoId(item),
    title: asString(snippet.title),
    description: asString(snippet.description),
    publishedAt: asString(snippet.publishedAt),
    channelId: asString(snippet.channelId),
    channelTitle: asString(snippet.channelTitle),
    ...videoThumbnails(snippet),
    duration: '',
    viewCount: 0,
    likeCount: 0,
    commentCount: 0,
    tags: [],
    categoryId: '',
    isLive: snippet.liveBroadcastContent === 'live',
    liveBroadcastContent: snippet.liveBroadcastContent === 'live' || snippet.liveBroadcastContent === 'upcoming'
      ? snippet.liveBroadcastContent
      : 'none',
  }
}

export function channelFromItem(item: unknown): YouTubeChannel {
  const row = asObject(item)
  const snippet = asObject(row.snippet)
  const statistics = asObject(row.statistics)
  const content = asObject(row.contentDetails)
  const thumbs = asObject(snippet.thumbnails)
  const small = asString(asObject(thumbs.default).url)
  const medium = asString(asObject(thumbs.medium).url)
  const hidden = statistics.hiddenSubscriberCount === true

  return {
    id: asString(row.id),
    title: asString(snippet.title),
    description: asString(snippet.description),
    customUrl: typeof snippet.customUrl === 'string' ? snippet.customUrl : null,
    thumbnailUrl: small || medium,
    subscriberCount: hidden ? -1 : asNumber(statistics.subscriberCount),
    videoCount: asNumber(statistics.videoCount),
    uploadsPlaylistId: asString(asObject(content.relatedPlaylists).uploads),
    publishedAt: asString(snippet.publishedAt),
  }
}

export function playlistFromItem(item: unknown): YouTubePlaylist {
  const row = asObject(item)
  const snippet = asObject(row.snippet)
  const content = asObject(row.contentDetails)
  const thumbs = asObject(snippet.thumbnails)
  const medium = asString(asObject(thumbs.medium).url)
  const small = asString(asObject(thumbs.default).url)

  return {
    id: asString(row.id),
    title: asString(snippet.title),
    description: asString(snippet.description),
    channelId: asString(snippet.channelId),
    channelTitle: asString(snippet.channelTitle),
    thumbnailUrl: medium || small,
    itemCount: asNumber(content.itemCount),
    publishedAt: asString(snippet.publishedAt),
  }
}

export function commentFromItem(item: unknown): YouTubeComment {
  const row = asObject(item)
  const thread = asObject(row.snippet)
  const top = asObject(thread.topLevelComment)
  const snippet = Object.keys(top).length ? asObject(top.snippet) : thread

  return {
    id: asString(top.id) || asString(row.id),
    videoId: asString(snippet.videoId),
    authorDisplayName: asString(snippet.authorDisplayName),
    authorProfileImageUrl: asString(snippet.authorProfileImageUrl),
    textDisplay: asString(snippet.textDisplay),
    textOriginal: asString(snippet.textOriginal),
    likeCount: asNumber(snippet.likeCount),
    publishedAt: asString(snippet.publishedAt),
    updatedAt: asString(snippet.updatedAt),
    replyCount: asNumber(thread.totalReplyCount),
  }
}

const QUOTA_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Los_Angeles',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

/** The Pacific calendar date whose quota bucket is active at `now`. */
export function youtubeQuotaDate(now: number = Date.now()): string {
  const parts = QUOTA_DATE_FORMATTER.formatToParts(now)
  const value = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((part) => part.type === type)?.value ?? ''
  return `${value('year')}-${value('month')}-${value('day')}`
}

/**
 * Add one responded request to the endpoint breakdown.
 *
 * This runs after the request was sent, so a failure here says the accounting is incomplete, not
 * that the reader's call failed; the route must still answer. The warning is the only trace, which
 * is why it names the endpoint and never the key or the response.
 */
export async function recordQuotaUsage(
  db: D1Database,
  endpoint: YouTubeEndpoint,
  date: string = youtubeQuotaDate(),
): Promise<void> {
  try {
    await db.prepare(
      `INSERT INTO youtube_quota_usage (date, endpoint, units, count) VALUES (?, ?, ?, 1)
       ON CONFLICT(date, endpoint) DO UPDATE SET units = units + excluded.units, count = count + 1`,
    )
      .bind(date, endpoint, YOUTUBE_QUOTA_COSTS[endpoint] ?? 1)
      .run()
  }
  catch (error) {
    console.warn('[youtube] quota usage could not be recorded', endpoint, error)
  }
}

function endpointQuotaCost(endpoint: YouTubeEndpoint): YouTubeQuotaCost {
  return {
    search: endpoint === 'search' ? 1 : 0,
    units: YOUTUBE_QUOTA_COSTS[endpoint] ?? 1,
  }
}

/**
 * Atomically reserve shared units and the search-call soft ceiling for a composite call.
 *
 * Both budget rows are seeded from responded usage once per day. A single conditional UPDATE then
 * changes both rows or neither, so two concurrent searches or shared calls cannot overspend.
 */
export async function reserveYouTubeQuota(
  env: Env,
  db: D1Database,
  cost: YouTubeQuotaCost,
): Promise<YouTubeQuotaReservation> {
  const config = await youtubeConfig(env, db)
  const date = youtubeQuotaDate()
  const searchLimit = youtubeSearchDailyLimit(config.limit)
  const [, , reservation] = await db.batch([
    db.prepare(
      `INSERT OR IGNORE INTO youtube_quota_usage (date, endpoint, units, count)
       SELECT ?, ?, COALESCE(SUM(units), 0), 0
         FROM youtube_quota_usage
        WHERE date = ? AND endpoint NOT GLOB '__budget__*'`,
    ).bind(date, YOUTUBE_QUOTA_UNITS_BUDGET_ROW, date),
    db.prepare(
      `INSERT OR IGNORE INTO youtube_quota_usage (date, endpoint, units, count)
       SELECT ?, ?, COALESCE(SUM(count), 0), 0
         FROM youtube_quota_usage
        WHERE date = ? AND endpoint = 'search'`,
    ).bind(date, YOUTUBE_QUOTA_SEARCH_BUDGET_ROW, date),
    db.prepare(
      `UPDATE youtube_quota_usage
          SET units = units + CASE endpoint WHEN ? THEN ? ELSE ? END
        WHERE date = ? AND endpoint IN (?, ?)
          AND (SELECT units FROM youtube_quota_usage
                WHERE date = ? AND endpoint = ?) + ? <= ?
          AND (SELECT units FROM youtube_quota_usage
                WHERE date = ? AND endpoint = ?) + ? <= ?`,
    ).bind(
      YOUTUBE_QUOTA_SEARCH_BUDGET_ROW,
      cost.search,
      cost.units,
      date,
      YOUTUBE_QUOTA_SEARCH_BUDGET_ROW,
      YOUTUBE_QUOTA_UNITS_BUDGET_ROW,
      date,
      YOUTUBE_QUOTA_SEARCH_BUDGET_ROW,
      cost.search,
      searchLimit,
      date,
      YOUTUBE_QUOTA_UNITS_BUDGET_ROW,
      cost.units,
      config.limit,
    ),
  ])

  if ((reservation.meta.changes ?? 0) !== 2) {
    const rows = await db.prepare(
      `SELECT endpoint, units FROM youtube_quota_usage
        WHERE date = ? AND endpoint IN (?, ?)`,
    )
      .bind(date, YOUTUBE_QUOTA_SEARCH_BUDGET_ROW, YOUTUBE_QUOTA_UNITS_BUDGET_ROW)
      .all<{ endpoint: string; units: number }>()
    const used = new Map((rows.results ?? []).map((row) => [row.endpoint, asNumber(row.units)]))
    const searchUsed = used.get(YOUTUBE_QUOTA_SEARCH_BUDGET_ROW) ?? 0
    const unitsUsed = used.get(YOUTUBE_QUOTA_UNITS_BUDGET_ROW) ?? 0
    const searchExceeded = searchUsed + cost.search > searchLimit
    throw new ApiError(
      429,
      'youtube_quota_exceeded',
      searchExceeded
        ? 'The YouTube search quota for today is used up'
        : 'The YouTube API quota for today is used up',
      {
        reason: 'quotaExceeded',
        used: unitsUsed,
        limit: config.limit,
        cost: cost.units,
        searchUsed,
        searchLimit,
        searchCost: cost.search,
      },
    )
  }

  return { date, remaining: { ...cost }, config }
}

/** Mark one request as committed; its budget reservation stays in the ledger as real usage. */
function consumeQuotaReservation(reservation: YouTubeQuotaReservation, endpoint: YouTubeEndpoint): void {
  const cost = endpointQuotaCost(endpoint)
  if (reservation.remaining.search < cost.search || reservation.remaining.units < cost.units) {
    throw new ApiError(500, 'internal', 'The YouTube quota reservation is incomplete')
  }
  reservation.remaining.search -= cost.search
  reservation.remaining.units -= cost.units
}

/**
 * Return only the unused part of a reservation. Subtracting a delta, rather than rebuilding the
 * budget from endpoint totals, cannot overwrite another request's in-flight reservation.
 */
export async function releaseYouTubeQuota(
  db: D1Database,
  reservation: YouTubeQuotaReservation,
): Promise<void> {
  const refund = { ...reservation.remaining }
  reservation.remaining.search = 0
  reservation.remaining.units = 0
  if (refund.search === 0 && refund.units === 0) return
  try {
    await db.prepare(
      `UPDATE youtube_quota_usage
          SET units = MAX(0, units - CASE endpoint WHEN ? THEN ? ELSE ? END)
        WHERE date = ? AND endpoint IN (?, ?)`,
    )
      .bind(
        YOUTUBE_QUOTA_SEARCH_BUDGET_ROW,
        refund.search,
        refund.units,
        reservation.date,
        YOUTUBE_QUOTA_SEARCH_BUDGET_ROW,
        YOUTUBE_QUOTA_UNITS_BUDGET_ROW,
      )
      .run()
  }
  catch (error) {
    console.warn('[youtube] unused quota reservation could not be released', reservation.date, error)
  }
}

function isJsonContentType(value: string): boolean {
  const type = value.split(';', 1)[0]?.trim().toLowerCase() ?? ''
  return type === 'application/json' || type.endsWith('+json')
}

async function readJsonObject(response: Response): Promise<JsonObject | null> {
  let text: string | null
  try {
    text = await readStreamTextWithinLimit(response.body, MAX_RESPONSE_BYTES)
  }
  catch {
    return null
  }
  if (text === null) return null
  try {
    const parsed: unknown = JSON.parse(text)
    return parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as JsonObject
      : null
  }
  catch {
    return null
  }
}

function redact(message: string, key: string): string {
  return message.replaceAll(key, '[redacted]')
}

export class YouTubeCommentsDisabledError extends Error {
  constructor(message = 'Comments are disabled for this video') {
    super(message)
    this.name = 'YouTubeCommentsDisabledError'
  }
}

function upstreamRefusal(status: number, body: JsonObject | null, key: string): ApiError | YouTubeCommentsDisabledError {
  const error = asObject(body?.error)
  const first = asObject(asArray(error.errors)[0])
  const message = redact(asString(error.message), key)
  const reason = asString(first.reason)

  if (status === 403 && reason === 'commentsDisabled') {
    return new YouTubeCommentsDisabledError(message || undefined)
  }
  if (status === 403 || status === 429) {
    const effective = reason || (status === 429 ? 'rateLimitExceeded' : '')
    if (effective === 'quotaExceeded' || effective === 'rateLimitExceeded' || status === 429) {
      return new ApiError(
        429,
        'youtube_quota_exceeded',
        message || 'The YouTube API quota is exhausted',
        { reason: effective },
      )
    }
  }
  if (reason === 'keyInvalid' || reason === 'keyExpired' || reason === 'accessNotConfigured') {
    return new ApiError(
      503,
      'youtube_not_configured',
      message || 'The YouTube API key is invalid or cannot access the YouTube Data API',
      { reason },
    )
  }
  if (status === 404) {
    return new ApiError(404, 'youtube_not_found', message || 'The YouTube resource was not found')
  }
  if (status >= 500) {
    return new ApiError(502, 'youtube_upstream', message || 'The YouTube API failed')
  }
  return new ApiError(502, 'youtube_upstream', message || `The YouTube API refused the request (${status})`)
}

/**
 * One upstream request: key injected, timeout enforced, body capped, refusal translated.
 *
 * The endpoint breakdown is written once a response arrives and before its answer is interpreted,
 * so a quota-refused request is counted too. A request that never got a response — a timeout or a
 * network failure — is not counted, and neither is one refused for a missing key: no units were
 * spent upstream. The route's finally block releases those unused reservations.
 */
export async function ytFetch(
  env: Env,
  db: D1Database,
  endpoint: YouTubeEndpoint,
  params: Record<string, string>,
  reservation: YouTubeQuotaReservation,
  keyOverride?: string,
): Promise<JsonObject> {
  const config = keyOverride === undefined
    ? reservation.config
    : await youtubeConfig(env, db, keyOverride)
  const url = new URL(`${config.base}/${endpoint}`)
  for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value)
  url.searchParams.set('key', config.key)

  let response: Response
  try {
    response = await fetch(url, { redirect: NO_REDIRECT, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) })
  }
  catch (error) {
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    throw new ApiError(
      502,
      'youtube_upstream',
      timedOut ? 'The YouTube API did not answer within 15 seconds' : 'The YouTube API could not be reached',
    )
  }
  consumeQuotaReservation(reservation, endpoint)
  await recordQuotaUsage(db, endpoint, reservation.date)

  const contentType = response.headers.get('content-type') ?? ''
  if (!isJsonContentType(contentType)) {
    // A body this client refuses is released rather than left for the runtime to drain; a refusal
    // that is not JSON cannot be classified, so it is reported as an upstream failure.
    await response.body?.cancel().catch(() => undefined)
    throw new ApiError(502, 'youtube_upstream', 'The YouTube API did not answer with JSON')
  }

  const body = await readJsonObject(response)
  if (!response.ok) throw upstreamRefusal(response.status, body, config.key)
  if (!body) throw new ApiError(502, 'youtube_upstream', 'The YouTube API answered with an unreadable body')
  return body
}
