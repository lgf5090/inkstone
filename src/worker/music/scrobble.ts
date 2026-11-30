import { md5 } from '@noble/hashes/legacy.js'
import type { Env } from '../env'
import { ApiError } from '../lib/errors'
import { readStreamTextWithinLimit } from '../lib/request'
import { decryptMusicScrobbleToken, encryptMusicScrobbleToken } from '../lib/crypto'
import { MusicStore } from './store'

export type MusicScrobbleProvider = 'lastfm' | 'listenbrainz'
export type MusicScrobbleKind = 'now-playing' | 'scrobble'
export type MusicScrobbleStatus = 'pending' | 'sent' | 'failed' | 'auth_failed'

export interface MusicScrobbleAccount {
  provider: MusicScrobbleProvider
  enabled: boolean
  updatedAt: number
}

export interface MusicScrobblePayload {
  title: string
  artists: string[]
  album: string
}

export interface MusicScrobbleEvent {
  eventId: string
  trackId: string
  provider: MusicScrobbleProvider
  kind: MusicScrobbleKind
  playedAt: number
  durationMs: number
  payload: MusicScrobblePayload
  status: MusicScrobbleStatus
  attempts: number
  nextRetryAt: number | null
  lastError: string
  createdAt: number
  updatedAt: number
}

export interface MusicScrobbleEventInput {
  trackId: string
  eventId: string
  kind: MusicScrobbleKind
  playedAt: number
  durationMs: number
}

export interface MusicScrobbleDrainResult {
  sent: number
  failed: number
  authFailed: number
}

interface AccountRow {
  provider: MusicScrobbleProvider
  token_ciphertext: string
  enabled: number
  updated_at: number
}

interface EventRow {
  user_id: string
  event_id: string
  track_id: string
  provider: MusicScrobbleProvider
  kind: MusicScrobbleKind
  played_at: number
  duration_ms: number
  payload_json: string
  status: MusicScrobbleStatus
  attempts: number
  next_retry_at: number | null
  last_error: string
  created_at: number
  updated_at: number
}

const LASTFM_API = 'https://ws.audioscrobbler.com/2.0/'
const LASTFM_AUTHORIZE = 'https://www.last.fm/api/auth/'
const LISTENBRAINZ_API = 'https://api.listenbrainz.org'
const OUTBOUND_TIMEOUT_MS = 10_000
const MAX_RESPONSE_BYTES = 64 * 1024
const DRAIN_LIMIT = 100
const RETRY_BASE_MS = 60_000
const RETRY_MAX_MS = 6 * 60 * 60_000
const MAX_FUTURE_SKEW_MS = 5 * 60_000
const MAX_DURATION_MS = 24 * 60 * 60_000
const EVENT_ID = /^[A-Za-z0-9._:-]{1,128}$/
const LASTFM_AUTH_ERRORS = new Set([4, 8, 9, 10, 13, 14, 15, 16, 26, 27])

type ScrobbleFetcher = typeof fetch

export class ScrobbleUpstreamError extends Error {
  constructor(readonly code: string, readonly authFailed = false) {
    super(code)
    this.name = 'ScrobbleUpstreamError'
  }
}

function lastfmConfig(env: Env): { apiKey: string, apiSecret: string } {
  const apiKey = env.LASTFM_API_KEY?.trim() ?? ''
  const apiSecret = env.LASTFM_API_SECRET?.trim() ?? ''
  if (!apiKey || !apiSecret) {
    throw new ApiError(503, 'server_misconfigured', 'Last.fm scrobbling is not configured')
  }
  return { apiKey, apiSecret }
}

function bytesToHex(bytes: Uint8Array): string {
  let out = ''
  for (const byte of bytes) out += byte.toString(16).padStart(2, '0')
  return out
}

/** Last.fm signs the sorted key/value concatenation, followed by the shared secret. */
export function signLastfmParams(params: Record<string, string>, apiSecret: string): string {
  const signature = Object.entries(params)
    .filter(([key]) => key !== 'format' && key !== 'api_sig')
    .sort(([left], [right]) => left < right ? -1 : left > right ? 1 : 0)
    .map(([key, value]) => `${key}${value}`)
    .join('')
  return bytesToHex(md5(new TextEncoder().encode(`${signature}${apiSecret}`)))
}

async function requestJson(
  url: string,
  init: RequestInit,
  fetcher: ScrobbleFetcher,
): Promise<{ response: Response, body: Record<string, unknown> | null }> {
  let response: Response
  try {
    response = await fetcher(url, {
      ...init,
      redirect: 'manual',
      signal: AbortSignal.timeout(OUTBOUND_TIMEOUT_MS),
    })
  } catch (error) {
    if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
      throw new ScrobbleUpstreamError('upstream_timeout')
    }
    throw new ScrobbleUpstreamError('upstream_network')
  }
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => undefined)
    throw new ScrobbleUpstreamError('upstream_redirect_refused')
  }
  const text = await readStreamTextWithinLimit(response.body, MAX_RESPONSE_BYTES)
  if (text === null) throw new ScrobbleUpstreamError('upstream_response_too_large')
  let body: Record<string, unknown> | null = null
  if (text) {
    try {
      const parsed: unknown = JSON.parse(text)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        body = parsed as Record<string, unknown>
      }
    } catch {
      body = null
    }
  }
  return { response, body }
}

function lastfmPost(
  params: Record<string, string>,
  config: { apiKey: string, apiSecret: string },
  fetcher: ScrobbleFetcher,
  signed: boolean,
): Promise<{ response: Response, body: Record<string, unknown> | null }> {
  const body = new URLSearchParams({ ...params, api_key: config.apiKey, format: 'json' })
  if (signed) body.set('api_sig', signLastfmParams(Object.fromEntries(body), config.apiSecret))
  return requestJson(LASTFM_API, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body,
  }, fetcher)
}

function assertLastfmOk(result: { response: Response, body: Record<string, unknown> | null }): void {
  const error = result.body?.error
  if (result.response.ok && error === undefined) return
  const code = typeof error === 'number' ? error : Number(error)
  throw new ScrobbleUpstreamError(
    Number.isFinite(code) ? `lastfm_${code}` : `lastfm_http_${result.response.status}`,
    LASTFM_AUTH_ERRORS.has(code),
  )
}

export async function createLastfmAuthorization(env: Env, fetcher: ScrobbleFetcher = fetch): Promise<{
  token: string
  authorizationUrl: string
}> {
  const config = lastfmConfig(env)
  const result = await lastfmPost({ method: 'auth.getToken' }, config, fetcher, false)
  assertLastfmOk(result)
  const token = result.body?.token
  if (typeof token !== 'string' || !token || token.length > 512) {
    throw new ScrobbleUpstreamError('lastfm_invalid_response')
  }
  const query = new URLSearchParams({ api_key: config.apiKey, token })
  return { token, authorizationUrl: `${LASTFM_AUTHORIZE}?${query.toString()}` }
}

export async function exchangeLastfmSession(
  env: Env,
  token: string,
  fetcher: ScrobbleFetcher = fetch,
): Promise<string> {
  const config = lastfmConfig(env)
  const trimmed = token.trim()
  if (!trimmed || trimmed.length > 512 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw ApiError.badRequest('A valid Last.fm authorization token is required')
  }
  const result = await lastfmPost({ method: 'auth.getSession', token: trimmed }, config, fetcher, true)
  assertLastfmOk(result)
  const session = result.body?.session
  const key = session && typeof session === 'object' && !Array.isArray(session)
    ? (session as Record<string, unknown>).key
    : null
  if (typeof key !== 'string' || !key || key.length > 512) {
    throw new ScrobbleUpstreamError('lastfm_invalid_response')
  }
  return key
}

export async function validateListenBrainzToken(token: string, fetcher: ScrobbleFetcher = fetch): Promise<void> {
  const trimmed = token.trim()
  if (!trimmed || trimmed.length > 4 * 1024 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
    throw ApiError.badRequest('A valid ListenBrainz token is required')
  }
  const result = await requestJson(`${LISTENBRAINZ_API}/1/auth/token`, {
    method: 'GET',
    headers: { Authorization: `Token ${trimmed}`, Accept: 'application/json' },
  }, fetcher)
  if (result.response.status === 401 || result.response.status === 403 || result.body?.valid === false) {
    throw new ScrobbleUpstreamError('listenbrainz_invalid_token', true)
  }
  if (!result.response.ok || result.body?.valid !== true) {
    throw new ScrobbleUpstreamError(`listenbrainz_http_${result.response.status}`)
  }
}

export async function saveMusicScrobbleAccount(
  env: Env,
  userId: string,
  provider: MusicScrobbleProvider,
  token: string,
): Promise<MusicScrobbleAccount> {
  const tokenCiphertext = await encryptMusicScrobbleToken(env, userId, token)
  const now = Date.now()
  await env.DB.prepare(
    `INSERT INTO music_scrobble_account
       (user_id, provider, token_ciphertext, enabled, created_at, updated_at)
     VALUES (?1, ?2, ?3, 1, ?4, ?4)
     ON CONFLICT(user_id) DO UPDATE SET
       provider = excluded.provider,
       token_ciphertext = excluded.token_ciphertext,
       enabled = 1,
       updated_at = excluded.updated_at`,
  ).bind(userId, provider, tokenCiphertext, now).run()
  return { provider, enabled: true, updatedAt: now }
}

export async function getMusicScrobbleAccount(db: D1Database, userId: string): Promise<MusicScrobbleAccount | null> {
  const row = await db.prepare(
    'SELECT provider, enabled, updated_at FROM music_scrobble_account WHERE user_id = ?1',
  ).bind(userId).first<Pick<AccountRow, 'provider' | 'enabled' | 'updated_at'>>()
  return row ? { provider: row.provider, enabled: row.enabled === 1, updatedAt: row.updated_at } : null
}

export async function deleteMusicScrobbleAccount(db: D1Database, userId: string): Promise<void> {
  await db.prepare('DELETE FROM music_scrobble_account WHERE user_id = ?1').bind(userId).run()
}

async function loadCredential(env: Env, userId: string): Promise<{
  provider: MusicScrobbleProvider
  token: string
} | null> {
  const row = await env.DB.prepare(
    `SELECT provider, token_ciphertext, enabled, updated_at
       FROM music_scrobble_account WHERE user_id = ?1`,
  ).bind(userId).first<AccountRow>()
  if (!row || row.enabled !== 1) return null
  const token = await decryptMusicScrobbleToken(env, userId, row.token_ciphertext)
  return token ? { provider: row.provider, token } : null
}

export function parseMusicScrobbleEventInput(value: unknown, now = Date.now()): MusicScrobbleEventInput {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw ApiError.badRequest('A scrobble event object is required')
  }
  const body = value as Record<string, unknown>
  const trackId = typeof body.trackId === 'string' ? body.trackId.trim() : ''
  const eventId = typeof body.eventId === 'string' ? body.eventId.trim() : ''
  if (!trackId || trackId.length > 128) throw ApiError.badRequest('A valid trackId is required')
  if (!EVENT_ID.test(eventId)) throw ApiError.badRequest('A valid eventId is required')
  if (body.kind !== 'now-playing' && body.kind !== 'scrobble') {
    throw ApiError.badRequest('kind must be now-playing or scrobble')
  }
  if (typeof body.playedAt !== 'number' || !Number.isSafeInteger(body.playedAt)
    || body.playedAt <= 0 || body.playedAt > now + MAX_FUTURE_SKEW_MS) {
    throw ApiError.badRequest('playedAt must be a current or past millisecond timestamp')
  }
  if (typeof body.durationMs !== 'number' || !Number.isSafeInteger(body.durationMs)
    || body.durationMs <= 0 || body.durationMs > MAX_DURATION_MS) {
    throw ApiError.badRequest('durationMs must be between 1 and 24 hours')
  }
  return {
    trackId,
    eventId,
    kind: body.kind,
    playedAt: body.playedAt,
    durationMs: body.durationMs,
  }
}

export async function enqueueMusicScrobble(
  env: Env,
  userId: string,
  input: MusicScrobbleEventInput,
): Promise<MusicScrobbleEvent> {
  const account = await getMusicScrobbleAccount(env.DB, userId)
  if (!account?.enabled) throw ApiError.conflict('Scrobbling is not enabled for this account')
  const track = await new MusicStore(env.DB, userId).getTrack(input.trackId)
  if (!track) throw ApiError.notFound('That track does not exist')
  const payload: MusicScrobblePayload = {
    title: track.title,
    artists: track.artists.map((artist) => artist.name).filter(Boolean),
    album: track.album,
  }
  const now = Date.now()
  await env.DB.prepare(
    `INSERT OR IGNORE INTO music_scrobble
       (user_id, event_id, track_id, provider, kind, played_at, duration_ms, payload_json,
        status, attempts, next_retry_at, last_error, created_at, updated_at)
     VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, 'pending', 0, NULL, '', ?9, ?9)`,
  ).bind(
    userId, input.eventId, input.trackId, account.provider, input.kind, input.playedAt,
    input.durationMs, JSON.stringify(payload), now,
  ).run()
  const event = await env.DB.prepare(
    'SELECT * FROM music_scrobble WHERE user_id = ?1 AND event_id = ?2',
  ).bind(userId, input.eventId).first<EventRow>()
  if (!event) throw new Error('music_scrobble_enqueue_failed')
  return eventFromRow(event)
}

export async function listMusicScrobbles(db: D1Database, userId: string): Promise<MusicScrobbleEvent[]> {
  const rows = await db.prepare(
    'SELECT * FROM music_scrobble WHERE user_id = ?1 ORDER BY created_at DESC, event_id DESC LIMIT 200',
  ).bind(userId).all<EventRow>()
  return rows.results.map(eventFromRow)
}

export async function retryMusicScrobble(db: D1Database, userId: string, eventId: string): Promise<MusicScrobbleEvent> {
  if (!EVENT_ID.test(eventId)) throw ApiError.badRequest('A valid eventId is required')
  const row = await db.prepare(
    'SELECT * FROM music_scrobble WHERE user_id = ?1 AND event_id = ?2',
  ).bind(userId, eventId).first<EventRow>()
  if (!row) throw ApiError.notFound('That scrobble event does not exist')
  if (row.status !== 'failed' && row.status !== 'auth_failed') {
    throw ApiError.conflict('Only failed scrobble events can be retried')
  }
  const now = Date.now()
  await db.prepare(
    `UPDATE music_scrobble
        SET status = 'pending', attempts = 0, next_retry_at = NULL, last_error = '', updated_at = ?3
      WHERE user_id = ?1 AND event_id = ?2`,
  ).bind(userId, eventId, now).run()
  const updated = await db.prepare(
    'SELECT * FROM music_scrobble WHERE user_id = ?1 AND event_id = ?2',
  ).bind(userId, eventId).first<EventRow>()
  if (!updated) throw new Error('music_scrobble_retry_failed')
  return eventFromRow(updated)
}

function eventFromRow(row: EventRow): MusicScrobbleEvent {
  let payload: MusicScrobblePayload = { title: '', artists: [], album: '' }
  try {
    const parsed: unknown = JSON.parse(row.payload_json)
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const value = parsed as Record<string, unknown>
      payload = {
        title: typeof value.title === 'string' ? value.title : '',
        artists: Array.isArray(value.artists)
          ? value.artists.filter((artist): artist is string => typeof artist === 'string')
          : [],
        album: typeof value.album === 'string' ? value.album : '',
      }
    }
  } catch {
    // The payload is server-written. A corrupt row stays listable without exposing its raw JSON.
  }
  return {
    eventId: row.event_id,
    trackId: row.track_id,
    provider: row.provider,
    kind: row.kind,
    playedAt: row.played_at,
    durationMs: row.duration_ms,
    payload,
    status: row.status,
    attempts: row.attempts,
    nextRetryAt: row.next_retry_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

async function deliver(
  env: Env,
  row: EventRow,
  credential: { provider: MusicScrobbleProvider, token: string },
  fetcher: ScrobbleFetcher,
): Promise<void> {
  const payload = eventFromRow(row).payload
  if (credential.provider === 'lastfm') {
    const config = lastfmConfig(env)
    const artist = payload.artists.join(', ')
    const common: Record<string, string> = {
      method: row.kind === 'now-playing' ? 'updateNowPlaying' : 'scrobble',
      sk: credential.token,
    }
    if (payload.album) common[row.kind === 'now-playing' ? 'album' : 'album[0]'] = payload.album
    if (row.kind === 'now-playing') {
      common.artist = artist
      common.track = payload.title
      common.duration = String(Math.max(1, Math.floor(row.duration_ms / 1000)))
    } else {
      common['artist[0]'] = artist
      common['track[0]'] = payload.title
      common['timestamp[0]'] = String(Math.floor(row.played_at / 1000))
      common['duration[0]'] = String(Math.max(1, Math.floor(row.duration_ms / 1000)))
    }
    assertLastfmOk(await lastfmPost(common, config, fetcher, true))
    return
  }

  const result = await requestJson(`${LISTENBRAINZ_API}/1/submit-listens`, {
    method: 'POST',
    headers: {
      Authorization: `Token ${credential.token}`,
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      listen_type: row.kind === 'now-playing' ? 'playing' : 'single',
      listens: [{
        listened_at: Math.floor(row.played_at / 1000),
        track_metadata: {
          artist_name: payload.artists.join(', '),
          track_name: payload.title,
          ...(payload.album ? { release_name: payload.album } : {}),
          additional_info: { duration_ms: row.duration_ms },
        },
      }],
    }),
  }, fetcher)
  if (result.response.status === 401 || result.response.status === 403) {
    throw new ScrobbleUpstreamError('listenbrainz_auth_failed', true)
  }
  if (!result.response.ok || result.body?.status !== 'ok') {
    throw new ScrobbleUpstreamError(`listenbrainz_http_${result.response.status}`)
  }
}

function retryAt(attempts: number): number {
  return Date.now() + Math.min(RETRY_MAX_MS, RETRY_BASE_MS * (2 ** Math.max(0, attempts - 1)))
}

export async function drainMusicScrobbles(
  env: Env,
  now = Date.now(),
  limit = DRAIN_LIMIT,
  fetcher: ScrobbleFetcher = fetch,
): Promise<MusicScrobbleDrainResult> {
  const boundedLimit = Math.max(1, Math.min(500, Math.floor(limit)))
  const rows = await env.DB.prepare(
    `SELECT * FROM music_scrobble
      WHERE status IN ('pending', 'failed') AND (next_retry_at IS NULL OR next_retry_at <= ?1)
      ORDER BY created_at, event_id LIMIT ?2`,
  ).bind(now, boundedLimit).all<EventRow>()
  const result: MusicScrobbleDrainResult = { sent: 0, failed: 0, authFailed: 0 }
  for (const row of rows.results) {
    try {
      const credential = await loadCredential(env, row.user_id)
      if (!credential || credential.provider !== row.provider) {
        throw new ScrobbleUpstreamError('scrobble_credential_unavailable', true)
      }
      await deliver(env, row, credential, fetcher)
      const updatedAt = Date.now()
      await env.DB.prepare(
        `UPDATE music_scrobble
            SET status = 'sent', attempts = attempts + 1, next_retry_at = NULL,
                last_error = '', updated_at = ?3
          WHERE user_id = ?1 AND event_id = ?2`,
      ).bind(row.user_id, row.event_id, updatedAt).run()
      result.sent += 1
    } catch (error) {
      const authFailed = error instanceof ScrobbleUpstreamError && error.authFailed
      const code = error instanceof ScrobbleUpstreamError ? error.code : 'scrobble_internal_error'
      const attempts = row.attempts + 1
      const updatedAt = Date.now()
      await env.DB.prepare(
        `UPDATE music_scrobble
            SET status = ?3, attempts = ?4, next_retry_at = ?5, last_error = ?6, updated_at = ?7
          WHERE user_id = ?1 AND event_id = ?2`,
      ).bind(
        row.user_id, row.event_id, authFailed ? 'auth_failed' : 'failed', attempts,
        authFailed ? null : retryAt(attempts), code, updatedAt,
      ).run()
      if (authFailed) result.authFailed += 1
      else result.failed += 1
    }
  }
  return result
}
