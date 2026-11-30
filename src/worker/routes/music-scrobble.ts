import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { createMinuteBudget } from '../lib/rate-limit'
import { readJson } from '../lib/request'
import {
  createLastfmAuthorization,
  deleteMusicScrobbleAccount,
  enqueueMusicScrobble,
  exchangeLastfmSession,
  getMusicScrobbleAccount,
  listMusicScrobbles,
  parseMusicScrobbleEventInput,
  retryMusicScrobble,
  saveMusicScrobbleAccount,
  ScrobbleUpstreamError,
  validateListenBrainzToken,
  type MusicScrobbleProvider,
} from '../music/scrobble'

const BODY_LIMIT = 8 * 1024
const accountBudget = createMinuteBudget(20, 'Too many scrobble account changes. Try again in a minute.')
const authorizationBudget = createMinuteBudget(20, 'Too many Last.fm authorization attempts. Try again in a minute.')
const eventBudget = createMinuteBudget(300, 'Too many scrobble events. Try again in a minute.')
const retryBudget = createMinuteBudget(60, 'Too many scrobble retries. Try again in a minute.')

function tokenOf(value: unknown): string {
  const token = typeof value === 'string' ? value.trim() : ''
  if (!token || token.length > 4 * 1024 || /[\u0000-\u001f\u007f]/.test(token)) {
    throw ApiError.badRequest('A valid token is required')
  }
  return token
}

function upstreamError(error: unknown, provider: MusicScrobbleProvider): ApiError {
  if (error instanceof ScrobbleUpstreamError && error.authFailed) {
    return ApiError.conflict(`${provider === 'lastfm' ? 'Last.fm' : 'ListenBrainz'} rejected that credential`)
  }
  return new ApiError(
    502,
    'music_provider_unavailable',
    `${provider === 'lastfm' ? 'Last.fm' : 'ListenBrainz'} could not complete the request`,
  )
}

export const musicScrobbleRoutes = new Hono<AppBindings>()

musicScrobbleRoutes.get('/', async (c) => {
  const userId = c.get('userId')
  const [account, events] = await Promise.all([
    getMusicScrobbleAccount(c.env.DB, userId),
    listMusicScrobbles(c.env.DB, userId),
  ])
  return c.json({ account, events })
})

musicScrobbleRoutes.put('/account', async (c) => {
  accountBudget(c.get('userId'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  if (body.provider !== 'off' && body.provider !== 'lastfm' && body.provider !== 'listenbrainz') {
    throw ApiError.badRequest('provider must be off, lastfm or listenbrainz')
  }
  if (body.provider === 'off') {
    await deleteMusicScrobbleAccount(c.env.DB, c.get('userId'))
    return c.json({ account: null })
  }
  const token = tokenOf(body.token)
  if (body.provider === 'lastfm') {
    if (!c.env.LASTFM_API_KEY?.trim() || !c.env.LASTFM_API_SECRET?.trim()) {
      throw new ApiError(503, 'server_misconfigured', 'Last.fm scrobbling is not configured')
    }
  } else {
    try {
      await validateListenBrainzToken(token)
    } catch (error) {
      throw upstreamError(error, 'listenbrainz')
    }
  }
  const account = await saveMusicScrobbleAccount(c.env, c.get('userId'), body.provider, token)
  return c.json({ account })
})

musicScrobbleRoutes.post('/lastfm/token', async (c) => {
  authorizationBudget(c.get('userId'))
  try {
    return c.json(await createLastfmAuthorization(c.env))
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw upstreamError(error, 'lastfm')
  }
})

musicScrobbleRoutes.post('/lastfm/session', async (c) => {
  authorizationBudget(c.get('userId'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  try {
    const sessionKey = await exchangeLastfmSession(c.env, tokenOf(body.token))
    const account = await saveMusicScrobbleAccount(c.env, c.get('userId'), 'lastfm', sessionKey)
    return c.json({ account })
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw upstreamError(error, 'lastfm')
  }
})

musicScrobbleRoutes.post('/events', async (c) => {
  eventBudget(c.get('userId'))
  const body = await readJson<Record<string, unknown>>(c, BODY_LIMIT)
  const input = parseMusicScrobbleEventInput(body)
  return c.json({ event: await enqueueMusicScrobble(c.env, c.get('userId'), input) })
})

musicScrobbleRoutes.post('/events/:eventId/retry', async (c) => {
  retryBudget(c.get('userId'))
  const eventId = c.req.param('eventId') ?? ''
  return c.json({ event: await retryMusicScrobble(c.env.DB, c.get('userId'), eventId) })
})
