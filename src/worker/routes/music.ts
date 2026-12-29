/**
 * The `/api/music` surface.
 *
 * Everything here needs a session, including the health probe, because music is an account feature:
 * no unauthenticated caller may learn which provider a deployment uses. Content reads go through a
 * provider built per request from the account's stored cookie ciphertext; the plaintext cookie exists
 * only inside that provider instance and is never returned by a route.
 *
 * Static child routers are mounted on the same prefix. Their handlers receive this module's provider
 * factory and error translation by argument instead of importing them back, so routes never form an
 * import cycle and the provider seam stays in one place.
 */
import { Hono, type Context } from 'hono'
import { musicTrackKey, type MusicTrack } from '@shared/music/model'
import { rankConfidentLyricCandidates, rankLyricCandidates } from '@shared/music/lyric-match'
import { enabledLyricSearchSources, searchLyricCandidatesAcrossSources } from '../music/lyric-match-service'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { logger } from '../lib/logger'
import { requireAuth } from '../middleware/auth'
import { MusicStore } from '../music/store'
import { MUSIC_DEPRECATION_SUNSET } from '../music/deprecation'
import { selectMusicStorage } from '../music/storage'
import { musicProviderFor, mountIdOfTrack } from '../music/providers/account'
import { encryptMusicCookie } from '../lib/crypto'
import { readJson } from '../lib/request'
import {
  accountIdentityOf,
  chargeAccountCookieBudget,
  parseCookieProvider,
  providerCookieOf,
} from './music-account'
import {
  MusicRecognizeError,
  isValidRecognizeFingerprint,
  matchRecognizedSources,
  recognitionEnabled,
  recognizeBucketSec,
  requestNeteaseRecognition,
  spendRecognitionBudget,
} from '../music/recognize-afp'
import { MUSIC_SOURCE_IDS, isMusicSourceId, musicSourceCapabilities, musicSourceEnabled, type MusicSourceId } from '../music/providers/capabilities'
import { MusicProviderError, type MusicProvider } from '../music/providers/types'
import { createMusicDiscoveryRoutes } from './music-discovery'
import { createMusicCommentsRoutes } from './music-comments'
import { musicDriveRoutes } from './music-drive'
import { musicLibraryRoutes } from './music-library'
import { musicFavoritesRoutes } from './music-favorites'
import { musicHistoryRoutes } from './music-history'
import { musicSyncRoutes } from './music-sync'
import { musicPlaylistRoutes } from './music-playlists'
import { musicPlaylistMemberRoutes } from './music-playlist-members'
import { musicListeningRoutes } from './music-listening'
import { createMusicAccountRoutes } from './music-account'
import { musicDownloadRoutes } from './music-downloads'
import { musicFileRoutes } from './music-files'
import { musicSettingsRoutes } from './music-settings'
import { musicUploadRoutes } from './music-uploads'
import { musicScrobbleRoutes } from './music-scrobble'

type Ctx = Context<AppBindings>

export interface MusicProviderRequestOptions {
  /** Login flows must start from an empty jar rather than merging the account already stored. */
  anonymous?: boolean
  source?: MusicSourceId
  /** Selects a specific Subsonic mount instead of the first active one. */
  mountId?: string
}

const LYRIC_MATCH_SEARCH_LIMIT = 20
const LYRIC_AUTO_MATCH_CANDIDATE_LIMIT = 3
const MANUAL_LYRIC_MAX_BYTES = 256 * 1024

async function resolveLyricTrack(c: Ctx, trackId: string): Promise<{
  store: MusicStore
  trackStore: MusicStore
  track: MusicTrack
}> {
  if (!trackId || trackId.length > 128) throw ApiError.notFound('That track does not exist')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const localTrack = await store.getTrack(trackId) ?? await store.findTrackByProviderId(trackId)
  const access = localTrack ? { ownerId: c.get('userId') } : await store.resolveTrackAccess(trackId)
  if (!access) throw ApiError.notFound('That track does not exist')
  const trackStore = access.ownerId === c.get('userId') ? store : new MusicStore(c.env.DB, access.ownerId)
  const track = await trackStore.getTrack(trackId) ?? await trackStore.findTrackByProviderId(trackId)
  if (!track) throw ApiError.notFound('That track does not exist')
  return { store, trackStore, track }
}

async function jsonBodyOf(c: Ctx): Promise<Record<string, unknown>> {
  try {
    const value = await c.req.json<unknown>()
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object')
    return value as Record<string, unknown>
  } catch {
    throw ApiError.badRequest('The request body must be a JSON object')
  }
}

/** What a child router may use from this module without importing it at runtime. */
export interface MusicRouteDeps {
  provider(c: Ctx, options?: MusicProviderRequestOptions): Promise<MusicProvider>
  translate(error: unknown): unknown
}

/**
 * Turn a provider refusal into the API's own vocabulary without copying its payload.
 *
 * The upstream response can name a user, a song or a session state; the client only needs a stable
 * code and the provider's own English sentence. Bodies stay in the worker.
 */
export function musicProviderErrorToApiError(error: unknown): unknown {
  if (!(error instanceof MusicProviderError)) {
    return new ApiError(
      502,
      'music_provider_unavailable',
      error instanceof Error && error.message ? error.message : 'The music provider failed',
    )
  }
  const message = error.message || 'The music provider failed'
  if (error.code === 'source_unavailable') {
    return new ApiError(502, 'music_source_unavailable', message)
  }
  if (error.code === 'auth_required') {
    // A provider session is not the Inkstone session: 401 here would make the client sign the
    // reader out of the app. 409 names the reconnect action without touching the account session.
    return new ApiError(409, 'music_provider_auth_required', message)
  }
  if (error.code === 'not_found' || error.status === 404) {
    return ApiError.notFound(message)
  }
  if (error.code === 'unsupported') return new ApiError(409, 'music_source_unsupported', message)
  if (error.code === 'source_disabled') return new ApiError(403, 'music_source_disabled', message)
  if (error.code === 'mount_required') return new ApiError(409, 'music_mount_required', message)
  if (error.code === 'server_misconfigured') {
    return new ApiError(500, 'internal', 'The music provider is not configured correctly')
  }
  if (error.status === 400) return ApiError.badRequest(message)
  if (error.status === 401) {
    return new ApiError(409, 'music_provider_auth_required', message)
  }
  return new ApiError(502, 'music_provider_unavailable', message)
}

/**
 * Build the provider for this request.
 *
 * The stored cookie is ciphertext; a vault that cannot open it degrades to anonymous reads (public
 * catalogue and non-VIP playback still work) and logs why, rather than presenting the account as
 * connected. Login routes ask for `anonymous` because a QR scan or a pasted cookie must not be mixed
 * with whatever session was stored before.
 */
async function providerFor(c: Ctx, options: MusicProviderRequestOptions = {}): Promise<MusicProvider> {
  const rawSource = c.req.query('source')
  let source: MusicSourceId | undefined = options.source
  if (rawSource && !isMusicSourceId(rawSource)) {
    throw ApiError.badRequest('The music source is not supported')
  }
  if (rawSource) source = rawSource as MusicSourceId
  return await musicProviderFor(c.env, c.get('userId'), {
    anonymous: options.anonymous,
    ...(source ? { source } : {}),
    ...(options.mountId ? { mountId: options.mountId } : {}),
  })
}

export const musicRoutes = new Hono<AppBindings>()

musicRoutes.use('*', requireAuth)

musicRoutes.get('/health', async (c) => {
  const account = await new MusicStore(c.env.DB, c.get('userId')).getAccount('netease')
  const upstream = c.env.MUSIC_UPSTREAM_API ? 'external' : 'native'
  return c.json({
    // `MusicHealth` freezes the provider axis as native/external; `account` mirrors its netease flag
    // for readers of the older plan shape. No URL, key or cookie crosses this boundary.
    provider: upstream,
    storage: selectMusicStorage(c.env) ?? 'none',
    netease: Boolean(account),
    upstream: upstream === 'external',
    account: { netease: Boolean(account) },
    deprecations: {
      fields: ['netease', 'upstream', 'account'],
      replacement: { netease: 'provider', upstream: 'provider', account: null },
      sunset: MUSIC_DEPRECATION_SUNSET,
    },
  })
})

/**
 * One track's lyrics, cached for a month.
 *
 * The cache is keyed by provider identity rather than by the local row id so a re-imported track
 * finds the same lyric. A provider that has no lyric is answered as "no lyrics", not as a failed
 * request: the player keeps playing.
 */
musicRoutes.get('/library/lyrics/:trackId', async (c) => {
  const trackId = c.req.param('trackId') ?? ''
  if (!trackId || trackId.length > 128) throw ApiError.notFound('That track does not exist')
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const localTrack = await store.getTrack(trackId) ?? await store.findTrackByProviderId(trackId)
  const access = localTrack ? { ownerId: c.get('userId') } : await store.resolveTrackAccess(trackId)
  if (!access) throw ApiError.notFound('That track does not exist')
  const trackStore = access.ownerId === c.get('userId') ? store : new MusicStore(c.env.DB, access.ownerId)
  const track = await trackStore.getTrack(trackId) ?? await trackStore.findTrackByProviderId(trackId)
  if (!track) throw ApiError.notFound('That track does not exist')
  const cached = await store.getLyric(musicTrackKey(track.provider, track.providerId))
  if (cached) return c.json(cached)
  if (!isMusicSourceId(track.provider)) {
    throw new ApiError(404, 'music_lyrics_unavailable', 'No lyrics are available for this track')
  }

  try {
    const provider = await providerFor(c, {
      source: track.provider as MusicSourceId,
      ...(track.provider === 'subsonic' ? { mountId: mountIdOfTrack(track.providerId, track.providerMeta) } : {}),
    })
    const payload = await provider.lyrics(track.providerId)
    if (!payload.lyric) throw new ApiError(404, 'music_lyrics_unavailable', 'No lyrics are available for this track')
    const settings = await store.getSettings()
    if (settings?.cacheLyrics === false) {
      return c.json({ ...payload.lyric, fetchedAt: Date.now() })
    }
    const saved = await store.saveLyric({
      trackKey: payload.lyric.trackKey,
      source: payload.lyric.source,
      lrc: payload.lyric.lrc,
      tlyric: payload.lyric.tlyric,
      yrc: payload.lyric.yrc,
      roma: payload.lyric.roma,
    })
    return c.json(saved)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw musicProviderErrorToApiError(error)
  }
})

/**
 * Match one local song's title and complete artist set against the online catalogue, then cache the
 * lyric under the local track key. This deliberately calls only search and lyrics: matching lyrics
 * never unlocks audio, downloads or any paid provider capability.
 */
musicRoutes.get('/library/lyrics/:trackId/candidates', async (c) => {
  const trackId = c.req.param('trackId') ?? ''
  const { track } = await resolveLyricTrack(c, trackId)
  if (track.provider === 'netease' || track.kind !== 'song') {
    throw new ApiError(409, 'music_lyric_match_unsupported', 'Only local songs can match online lyrics')
  }
  const manualQuery = (c.req.query('q') ?? '').trim()
  const keywords = (manualQuery || [track.title, ...track.artists.map((artist) => artist.name)].join(' ')).trim()
  if (!keywords) throw ApiError.badRequest('A lyric search query is required')
  const parsedLimit = Number(c.req.query('limit') ?? 10)
  const limit = Number.isFinite(parsedLimit) ? Math.min(20, Math.max(1, Math.trunc(parsedLimit))) : 10
  try {
    const sources = MUSIC_SOURCE_IDS.filter((source) => (
      musicSourceEnabled(c.env, source)
      && musicSourceCapabilities(source).search
      && musicSourceCapabilities(source).lyrics
    ))
    const settled = await Promise.allSettled(sources.map(async (source) => {
      const provider = await musicProviderFor(c.env, c.get('userId'), { source })
      return await provider.search({
        type: 'song',
        keywords,
        limit: LYRIC_MATCH_SEARCH_LIMIT,
        offset: 0,
      })
    }))
    const tracks = settled.flatMap((entry) => entry.status === 'fulfilled' ? entry.value.tracks : [])
    if (tracks.length === 0 && settled.every((entry) => entry.status === 'rejected')) {
      throw settled[0]?.status === 'rejected' ? settled[0].reason : new Error('No lyric source is available')
    }
    return c.json({ items: rankLyricCandidates(track, tracks).slice(0, limit) })
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw musicProviderErrorToApiError(error)
  }
})

/** High-confidence multi-source auto-match: writes only a candidate that passes shared hard gates. */
musicRoutes.post('/library/lyrics/:trackId/match', async (c) => {
  const trackId = c.req.param('trackId') ?? ''
  const { store, track } = await resolveLyricTrack(c, trackId)
  if (track.kind !== 'song' || ['netease', 'qq', 'kugou', 'kuwo', 'migu', 'bilibili'].includes(track.provider)) {
    throw new ApiError(409, 'music_lyric_match_unsupported', 'Only local songs can match online lyrics')
  }
  const keywords = [track.title, ...track.artists.map((artist) => artist.name)].join(' ').trim()
  if (!keywords) return c.json({ matched: false, lyric: null, reason: 'no_query', candidates: [] })
  try {
    const outcome = await searchLyricCandidatesAcrossSources({
      track,
      sources: enabledLyricSearchSources(c.env),
      keywords,
      search: async (source, searchKeywords, limit) => {
        const provider = await providerFor(c, { source })
        const result = await provider.search({ type: 'song', keywords: searchKeywords, limit, offset: 0 })
        return result.tracks
      },
    })
    const confident = rankConfidentLyricCandidates(track, outcome.items)
    const settings = await store.getSettings()
    const trackKey = musicTrackKey(track.provider, track.providerId)
    const reason = outcome.items.length === 0
      ? (outcome.searchedSources.length === 0 ? 'source_unavailable' : 'no_candidates')
      : 'low_confidence'

    for (const candidate of confident.slice(0, LYRIC_AUTO_MATCH_CANDIDATE_LIMIT)) {
      if (!isMusicSourceId(candidate.provider)) continue
      try {
        const provider = await providerFor(c, {
          source: candidate.provider,
          ...(candidate.provider === 'subsonic' ? { mountId: mountIdOfTrack(candidate.providerId) } : {}),
        })
        const payload = await provider.lyrics(candidate.providerId)
        const lyric = payload.lyric
        if (!lyric || (!lyric.lrc && !lyric.tlyric && !lyric.yrc)) continue
        if (settings?.cacheLyrics === false) {
          return c.json({
            matched: true,
            candidate,
            candidates: outcome.items,
            lyric: {
              lrc: lyric.lrc,
              tlyric: lyric.tlyric,
              yrc: lyric.yrc,
              ...(lyric.roma ? { roma: lyric.roma } : {}),
              source: lyric.source || candidate.provider,
              fetchedAt: Date.now(),
            },
          })
        }
        const saved = await store.saveLyric({
          trackKey,
          source: lyric.source || candidate.provider,
          lrc: lyric.lrc,
          tlyric: lyric.tlyric,
          yrc: lyric.yrc,
          ...(lyric.roma ? { roma: lyric.roma } : {}),
        })
        return c.json({
          matched: true,
          candidate,
          candidates: outcome.items,
          lyric: {
            lrc: saved.lrc,
            tlyric: saved.tlyric,
            yrc: saved.yrc,
            ...(saved.roma ? { roma: saved.roma } : {}),
            source: saved.source,
            fetchedAt: saved.fetchedAt,
          },
        })
      } catch (error) {
        if (error instanceof ApiError) throw error
        logger.warn('routes/music', '[inkstone] Candidate lyric fetch failed during auto match; trying next candidate:', error)
      }
    }
    return c.json({ matched: false, lyric: null, reason, candidates: outcome.items })
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw musicProviderErrorToApiError(error)
  }
})

musicRoutes.post('/library/lyrics/:trackId/apply', async (c) => {
  const trackId = c.req.param('trackId') ?? ''
  const { store, track } = await resolveLyricTrack(c, trackId)
  const body = await jsonBodyOf(c)
  const providerId = typeof body.providerId === 'string' ? body.providerId.trim() : ''
  const providerName = typeof body.provider === 'string' ? body.provider.trim() : ''
  if (!providerId || providerId.length > 128) throw ApiError.badRequest('A provider lyric id is required')
  try {
    if (providerName && !isMusicSourceId(providerName)) {
      throw new ApiError(409, 'music_lyric_match_unsupported', 'That lyrics source is not available')
    }
    const provider = await providerFor(c, {
      ...(providerName ? { source: providerName as MusicSourceId } : {}),
      ...(providerName === 'subsonic' ? { mountId: mountIdOfTrack(providerId) } : {}),
    })
    const payload = await provider.lyrics(providerId)
    const lyric = payload.lyric
    if (!lyric || (!lyric.lrc && !lyric.tlyric && !lyric.yrc)) {
      throw new ApiError(404, 'music_lyrics_unavailable', 'No lyrics are available for the matched track')
    }
    const settings = await store.getSettings()
    if (settings?.cacheLyrics === false) {
      return c.json({
        lrc: lyric.lrc,
        tlyric: lyric.tlyric,
        yrc: lyric.yrc,
        source: lyric.source || provider.id,
        fetchedAt: Date.now(),
      })
    }
    const saved = await store.saveLyric({
      trackKey: musicTrackKey(track.provider, track.providerId),
      source: lyric.source || provider.id,
      lrc: lyric.lrc,
      tlyric: lyric.tlyric,
      yrc: lyric.yrc,
      ...(lyric.roma ? { roma: lyric.roma } : {}),
    })
    return c.json({
      lrc: saved.lrc,
      tlyric: saved.tlyric,
      yrc: saved.yrc,
      source: saved.source,
      fetchedAt: saved.fetchedAt,
    })
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw musicProviderErrorToApiError(error)
  }
})

musicRoutes.put('/library/lyrics/:trackId/manual', async (c) => {
  const trackId = c.req.param('trackId') ?? ''
  const { store, track } = await resolveLyricTrack(c, trackId)
  const body = await jsonBodyOf(c)
  const content = typeof body.content === 'string' ? body.content.replace(/^\uFEFF/, '').trim() : ''
  if (!content) throw ApiError.badRequest('Lyric content is required')
  if (new TextEncoder().encode(content).byteLength > MANUAL_LYRIC_MAX_BYTES) {
    throw ApiError.tooLarge('Lyrics exceed the 256 KB limit')
  }
  const saved = await store.saveLyric({
    trackKey: musicTrackKey(track.provider, track.providerId),
    source: 'manual',
    lrc: content,
    tlyric: '',
    yrc: '',
  })
  return c.json({
    lrc: saved.lrc,
    tlyric: saved.tlyric,
    yrc: saved.yrc,
    ...(saved.roma ? { roma: saved.roma } : {}),
    source: saved.source,
    fetchedAt: saved.fetchedAt,
  })
})

musicRoutes.delete('/library/lyrics/:trackId', async (c) => {
  const trackId = c.req.param('trackId') ?? ''
  const { store, track } = await resolveLyricTrack(c, trackId)
  const cleared = await store.deleteLyric(musicTrackKey(track.provider, track.providerId))
  return c.json({ cleared })
})

musicRoutes.post('/library/lyrics/:trackId/restore-embedded', async (c) => {
  const trackId = c.req.param('trackId') ?? ''
  const { store, track } = await resolveLyricTrack(c, trackId)
  const restored = await store.restoreEmbeddedLyric(musicTrackKey(track.provider, track.providerId))
  if (!restored) throw new ApiError(404, 'music_lyrics_unavailable', 'No embedded lyric backup is available')
  return c.json(restored)
})

const deps: MusicRouteDeps = {
  provider: providerFor,
  translate: musicProviderErrorToApiError,
}

// Each child router carries a `use('*')` guard. Mounted at `/`, any one of them would answer a path
// it does not own with its own 404 before the next router saw the request, so every router gets a
// prefix and discovery is the only app left at the root, registered last.
musicRoutes.get('/providers', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const mounts = (await store.listMounts()).filter((mount) => mount.kind === 'subsonic' && mount.status === 'active')
  const items = await Promise.all(MUSIC_SOURCE_IDS.map(async (id) => {
    const supportsCookie = id === 'netease' || id === 'qq' || id === 'kugou' || id === 'bilibili'
    const account = supportsCookie ? await store.getAccount(id) : null
    return {
      id,
      enabled: musicSourceEnabled(c.env, id),
      capabilities: musicSourceCapabilities(id),
      connected: id === 'subsonic' ? mounts.length > 0 : Boolean(account),
    }
  }))
  return c.json({ items })
})

const ACCOUNT_COOKIE_BODY_LIMIT = 16 * 1024

/** Generic per-provider account surface: QQ, KuGou and Bilibili cookies share the encrypted slot. */
musicRoutes.get('/accounts/:provider', async (c) => {
  const provider = parseCookieProvider(c.req.param('provider'))
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const stored = await store.getAccount(provider)
  if (!stored) return c.json({ account: null })
  if (provider !== 'netease') return c.json({ account: stored })
  try {
    const active = await providerFor(c, { source: 'netease' })
    const status = await active.accountStatus()
    if (!status.account) {
      await store.markAccountStatus('expired', 'netease')
      return c.json({ account: await store.getAccount('netease') })
    }
    const account = await store.saveAccount({
      provider: 'netease',
      accountId: status.account.accountId,
      nickname: status.account.nickname,
      avatarUrl: status.account.avatarUrl,
      status: 'connected',
    })
    return c.json({ account })
  } catch (error) {
    if (error instanceof MusicProviderError && error.code === 'auth_required') {
      await store.markAccountStatus('expired', 'netease')
      return c.json({ account: await store.getAccount('netease') })
    }
    throw musicProviderErrorToApiError(error)
  }
})

musicRoutes.put('/accounts/:provider/cookie', async (c) => {
  const provider = parseCookieProvider(c.req.param('provider'))
  const userId = c.get('userId')
  await chargeAccountCookieBudget(c.env, userId)
  const body = await readJson<Record<string, unknown>>(c, ACCOUNT_COOKIE_BODY_LIMIT)
  const cookie = providerCookieOf(provider, body)
  try {
    let identity = accountIdentityOf(provider, cookie)
    let normalizedCookie = cookie
    if (provider === 'netease') {
      const anonymous = await deps.provider(c, { anonymous: true, source: 'netease' })
      const session = await anonymous.loginCookie(cookie)
      identity = {
        accountId: session.account.accountId,
        nickname: session.account.nickname,
        avatarUrl: session.account.avatarUrl,
      }
      normalizedCookie = session.cookie
    }
    const ciphertext = await encryptMusicCookie(c.env, userId, normalizedCookie)
    const account = await new MusicStore(c.env.DB, userId).saveAccount({
      provider,
      accountId: identity.accountId,
      nickname: identity.nickname,
      avatarUrl: identity.avatarUrl,
      cookieCiphertext: ciphertext,
      status: 'connected',
    })
    return c.json(account)
  } catch (error) {
    throw musicProviderErrorToApiError(error)
  }
})

musicRoutes.delete('/accounts/:provider', async (c) => {
  const provider = parseCookieProvider(c.req.param('provider'))
  await new MusicStore(c.env.DB, c.get('userId')).deleteAccount(provider)
  return c.json({ ok: true })
})

const RECOGNIZE_BODY_MAX_BYTES = 256 * 1024

musicRoutes.post('/recognize', async (c) => {
  if (!recognitionEnabled(c.env)) {
    throw new ApiError(403, 'music_recognition_disabled', 'Recognition is disabled on this deployment')
  }
  const userId = c.get('userId')
  spendRecognitionBudget(userId)
  const text = await c.req.text()
  if (text.length > RECOGNIZE_BODY_MAX_BYTES) {
    throw ApiError.tooLarge('The recognition payload is too large')
  }
  let body: Record<string, unknown>
  try {
    const value = JSON.parse(text) as unknown
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('not object')
    body = value as Record<string, unknown>
  } catch {
    throw new ApiError(400, 'music_recognition_invalid', 'The recognition request is invalid')
  }
  const fingerprint = typeof body.fingerprint === 'string' ? body.fingerprint.trim() : ''
  const durationMs = typeof body.durationMs === 'number' ? body.durationMs : Number.NaN
  const bucketSec = recognizeBucketSec(durationMs)
  if (!isValidRecognizeFingerprint(fingerprint) || bucketSec === null) {
    throw new ApiError(400, 'music_recognition_invalid', 'The audio fingerprint is invalid')
  }
  try {
    const hit = await requestNeteaseRecognition(fingerprint, bucketSec)
    if (!hit) return c.json({ matched: false, best: null, candidates: [], durationMs: 0 })
    let candidates: Awaited<ReturnType<typeof matchRecognizedSources>> = []
    try {
      candidates = await matchRecognizedSources(c.env, userId, hit.meta, hit.directId)
    } catch (error) {
      if (!(error instanceof MusicRecognizeError) || error.code !== 'no_source') throw error
    }
    return c.json({ matched: true, best: hit.meta, candidates, durationMs: hit.durationMs })
  } catch (error) {
    if (error instanceof MusicRecognizeError && error.code === 'no_source') {
      return c.json({ matched: false, best: null, candidates: [], durationMs: 0 })
    }
    throw new ApiError(502, 'music_recognition_unavailable', 'Music recognition is temporarily unavailable')
  }
})

musicRoutes.route('/library', musicLibraryRoutes)
musicRoutes.route('/library', musicFavoritesRoutes)
musicRoutes.route('/library', musicHistoryRoutes)
musicRoutes.route('/library', musicPlaylistRoutes)
musicRoutes.route('/library', musicPlaylistMemberRoutes)
musicRoutes.route('/library', musicListeningRoutes)
musicRoutes.route('/library/scrobble', musicScrobbleRoutes)
musicRoutes.route('/account', createMusicAccountRoutes(deps))
musicRoutes.route('/media', musicFileRoutes)
musicRoutes.route('/uploads', musicUploadRoutes)
musicRoutes.route('/downloads', musicDownloadRoutes)
musicRoutes.route('/drive', musicDriveRoutes)
musicRoutes.route('/settings', musicSettingsRoutes)
musicRoutes.route('/', createMusicCommentsRoutes(deps))
musicRoutes.route('/', createMusicDiscoveryRoutes(deps))
musicRoutes.route('/', musicSyncRoutes)
