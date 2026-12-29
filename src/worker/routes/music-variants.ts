/** Per-track variant bindings (accompaniment links, and later transcoded renditions). */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { MusicStore } from '../music/store'
import {
  deleteTrackVariant,
  getTrackVariant,
  listTrackVariants,
  setInstrumentalVariant,
  upsertTranscodeVariant,
} from '../music/repos/variants-repo'
import { text } from './music-library-shared'
import { logger } from '../lib/logger'

export const musicVariantRoutes = new Hono<AppBindings>()

export const MUSIC_TRANSCODE_QUALITIES = ['compact', 'standard', 'high'] as const

export function transcodeConfigured(env: AppBindings['Bindings']): boolean {
  return Boolean(env.MUSIC_TRANSCODE_WORKER_URL?.trim())
}

function validTranscodeQuality(value: unknown): typeof MUSIC_TRANSCODE_QUALITIES[number] {
  if (typeof value === 'string' && (MUSIC_TRANSCODE_QUALITIES as readonly string[]).includes(value)) {
    return value as typeof MUSIC_TRANSCODE_QUALITIES[number]
  }
  throw ApiError.badRequest('quality must be compact, standard or high')
}

function validTranscodeKey(userId: string, value: unknown): string {
  if (typeof value !== 'string') throw ApiError.badRequest('Transcoder response is missing r2Key')
  const key = value.trim()
  if (!key.startsWith(`music/transcode/${userId}/`) || key.includes('..') || key.length > 512) {
    throw ApiError.badRequest('Transcoder returned an invalid r2Key')
  }
  return key
}

musicVariantRoutes.get('/transcode/status', (c) => c.json({ configured: transcodeConfigured(c.env) }))

musicVariantRoutes.get('/tracks/:trackId/variants/transcode', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const variants = (await listTrackVariants(store, c.req.param('trackId') ?? ''))
    .filter((variant) => variant.kind === 'transcode')
  return c.json({ configured: transcodeConfigured(c.env), variants })
})

musicVariantRoutes.post('/tracks/:trackId/variants/transcode', async (c) => {
  const trackId = c.req.param('trackId') ?? ''
  const body = await readJson<{ quality?: unknown }>(c, 4 * 1024)
  const quality = validTranscodeQuality(body.quality)
  if (!transcodeConfigured(c.env)) {
    throw new ApiError(503, 'music_transcode_unconfigured', 'External music transcoder is not configured (MUSIC_TRANSCODE_WORKER_URL is empty).')
  }
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const track = await store.getTrack(trackId)
  if (!track) throw ApiError.notFound('That track does not exist')
  let response: Response
  try {
    const url = new URL('/transcode', c.env.MUSIC_TRANSCODE_WORKER_URL!.trim()).toString()
    response = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(c.env.MUSIC_TRANSCODE_WORKER_SECRET ? { Authorization: `Bearer ${c.env.MUSIC_TRANSCODE_WORKER_SECRET}` } : {}),
      },
      body: JSON.stringify({
        userId: store.userId,
        trackId: track.id,
        provider: track.provider,
        providerId: track.providerId,
        quality,
        preferredFormat: quality === 'high' ? 'aac' : 'opus',
      }),
      signal: AbortSignal.timeout(15_000),
    })
  } catch (error) {
    logger.warn('music/transcode', '[inkstone] External transcoder request failed:', error)
    throw new ApiError(502, 'music_transcode_failed', 'The external music transcoder could not be reached.')
  }
  if (!response.ok) {
    logger.warn('music/transcode', '[inkstone] External transcoder replied with error status:', response.status)
    throw new ApiError(502, 'music_transcode_failed', `The external music transcoder replied with HTTP ${response.status}.`)
  }
  const payload = await response.json().catch(() => null) as Record<string, unknown> | null
  if (!payload) throw new ApiError(502, 'music_transcode_failed', 'The external music transcoder returned invalid JSON.')
  const status = payload.status === 'ready' || payload.status === 'processing' || payload.status === 'failed'
    ? payload.status
    : 'pending'
  const variant = await upsertTranscodeVariant(store, {
    trackId,
    quality,
    status,
    ...(status === 'ready' ? {
      r2Key: validTranscodeKey(store.userId, payload.r2Key),
      format: text(payload.format, 32, 'Transcode format') || (quality === 'high' ? 'aac' : 'opus'),
      size: typeof payload.size === 'number' && Number.isFinite(payload.size) && payload.size >= 0 ? Math.trunc(payload.size) : null,
    } : {}),
    ...(status === 'failed' ? { error: text(payload.error, 300, 'Transcode error') || 'Transcode failed' } : {}),
  })
  return c.json({ variant }, status === 'ready' ? 200 : 202)
})

function kindOf(value: string | undefined): 'instrumental' {
  if (value === 'instrumental') return 'instrumental'
  throw ApiError.badRequest('Unsupported variant kind')
}

musicVariantRoutes.get('/tracks/:trackId/variants/:kind', async (c) => {
  const kind = kindOf(c.req.param('kind'))
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const variant = await getTrackVariant(store, c.req.param('trackId') ?? '', kind)
  return c.json({ variant })
})

musicVariantRoutes.put('/tracks/:trackId/variants/instrumental', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, 16 * 1024)
  const targetTrackId = text(body.targetTrackId, 256, 'Target track id', true)
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const variant = await setInstrumentalVariant(store, c.req.param('trackId') ?? '', targetTrackId)
  return c.json({ variant })
})

musicVariantRoutes.delete('/tracks/:trackId/variants/instrumental', async (c) => {
  const store = new MusicStore(c.env.DB, c.get('userId'))
  const removed = await deleteTrackVariant(store, c.req.param('trackId') ?? '', 'instrumental')
  return c.json({ removed })
})
