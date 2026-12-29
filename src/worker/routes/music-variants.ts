/** Per-track variant bindings (accompaniment links, and later transcoded renditions). */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { MusicStore } from '../music/store'
import { deleteTrackVariant, getTrackVariant, setInstrumentalVariant } from '../music/repos/variants-repo'
import { text } from './music-library-shared'

export const musicVariantRoutes = new Hono<AppBindings>()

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
