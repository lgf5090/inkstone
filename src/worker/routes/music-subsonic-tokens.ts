/** Session-authenticated management of dedicated OpenSubsonic access tokens. */
import { Hono } from 'hono'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import type { AppBindings } from '../env'
import {
  createSubsonicToken,
  getSubsonicAccountUser,
  listSubsonicTokens,
  revokeSubsonicToken,
} from '../music/subsonic-auth'

const SMALL_BODY_LIMIT = 8 * 1024

export const musicSubsonicTokenRoutes = new Hono<AppBindings>()

musicSubsonicTokenRoutes.get('/', async (c) => {
  const userId = c.get('userId')
  const account = await getSubsonicAccountUser(c.env, userId)
  return c.json({
    username: account?.username ?? '',
    endpoint: '/api/subsonic/rest',
    items: await listSubsonicTokens(c.env, userId),
  })
})

musicSubsonicTokenRoutes.post('/', async (c) => {
  const body = await readJson<{ name?: unknown }>(c, SMALL_BODY_LIMIT)
  const item = await createSubsonicToken(c.env, c.get('userId'), body.name)
  return c.json({ item }, 201)
})

musicSubsonicTokenRoutes.delete('/:id', async (c) => {
  const id = c.req.param('id') ?? ''
  if (!id || id.length > 64) throw ApiError.badRequest('A valid token id is required')
  const removed = await revokeSubsonicToken(c.env, c.get('userId'), id)
  if (!removed) throw ApiError.notFound('That Subsonic token does not exist')
  return c.json({ removed: true })
})
