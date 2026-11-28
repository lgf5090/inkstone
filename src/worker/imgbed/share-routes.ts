import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { hashPassword, validateNewPassword } from '../lib/password'
import { requireImgbedActor } from './auth'
import { parseShareExpiry } from './share-access'
import { createFileShare, listFileShares, revokeFileShare } from './shares'
import { fileExists } from './store'

export const imgbedShareRoutes = new Hono<AppBindings>()

imgbedShareRoutes.get('/manage/shares', async (c) => {
  await requireImgbedActor(c, 'manage')
  const fileId = new URL(c.req.url).searchParams.get('fileId') ?? ''
  if (!fileId) throw ApiError.badRequest('fileId is required')
  return c.json({ shares: await listFileShares(c.env.DB, fileId) })
})

imgbedShareRoutes.post('/manage/shares', async (c) => {
  await requireImgbedActor(c, 'manage')
  const body = await c.req.json().catch(() => null) as { fileId?: unknown; password?: unknown; expiresAt?: unknown } | null
  if (typeof body?.fileId !== 'string' || !body.fileId) throw ApiError.badRequest('fileId is required')
  if (!await fileExists(c.env.DB, body.fileId)) throw ApiError.notFound('File not found')
  if (body.password !== undefined && typeof body.password !== 'string') throw ApiError.badRequest('password must be a string')
  const password = body.password ?? ''
  if (password && validateNewPassword(password)) throw ApiError.badRequest('password_length')
  const expiry = parseShareExpiry(body.expiresAt)
  if (!expiry.ok) throw ApiError.badRequest('expiresAt must be a future timestamp within one year')
  const result = await createFileShare(c.env.DB, {
    fileId: body.fileId,
    passwordHash: password ? await hashPassword(password) : '',
    expiresAt: expiry.value,
  })
  return c.json({
    share: result.share,
    token: result.token,
    url: `/imgbed/share/${result.token}`,
  }, 201)
})

imgbedShareRoutes.delete('/manage/shares/:id', async (c) => {
  await requireImgbedActor(c, 'manage')
  if (!await revokeFileShare(c.env.DB, c.req.param('id'))) throw ApiError.notFound('Share not found')
  return c.json({ ok: true })
})
