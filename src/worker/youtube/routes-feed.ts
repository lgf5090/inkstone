/** Read-only subscription uploads, mounted at `/api/youtube/feed` behind session authentication. */
import { Hono } from 'hono'
import { YOUTUBE_CHANNEL_ID_RE, YOUTUBE_FEED_MAX_CHANNELS } from '@shared/youtube/feed'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readYouTubeFeed } from './feed'

export const youtubeFeedRoutes = new Hono<AppBindings>()

function requestedChannels(raw: string | undefined): string[] | undefined {
  if (raw === undefined) return undefined
  if (!raw || raw.length > 1_024) throw ApiError.badRequest('channelIds must be a comma-separated list of saved channel ids')
  const ids = raw.split(',').map(id => id.trim())
  if (ids.length > YOUTUBE_FEED_MAX_CHANNELS || ids.some(id => !YOUTUBE_CHANNEL_ID_RE.test(id))) {
    throw ApiError.badRequest('channelIds must contain at most 25 valid YouTube channel ids')
  }
  return [...new Set(ids)]
}

youtubeFeedRoutes.get('/', async (c) => {
  const result = await readYouTubeFeed(c.env, c.get('userId'), requestedChannels(c.req.query('channelIds')))
  return c.json({
    channels: result.channels.map((channel) => ({ ...channel, error: channel.error ?? null })),
    truncated: result.truncated,
  }, { headers: { 'Cache-Control': 'private, no-store' } })
})
