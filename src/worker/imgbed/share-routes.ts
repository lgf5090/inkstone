import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { hashPassword, validateNewPassword } from '../lib/password'
import { imgbedFileScope, requireImgbedActor } from './auth'
import { parseShareExpiry } from './share-access'
import { createFileShare, listFileShares, revokeFileShare, rotateFileShare } from './shares'
import { getFile } from './store'
import { imgbedNoStoreMiddleware } from './response-headers'

export const imgbedShareRoutes = new Hono<AppBindings>()

imgbedShareRoutes.use('*', imgbedNoStoreMiddleware)

imgbedShareRoutes.get('/manage/shares', async (c) => {
  const actor = await requireImgbedActor(c, 'manage')
  const fileId = new URL(c.req.url).searchParams.get('fileId') ?? ''
  if (!fileId) throw ApiError.badRequest('fileId is required')
  if (!await getFile(c.env.DB, fileId, false, imgbedFileScope(actor))) throw ApiError.notFound('File not found')
  return c.json({ shares: await listFileShares(c.env.DB, fileId) })
})

imgbedShareRoutes.post('/manage/shares', async (c) => {
  const actor = await requireImgbedActor(c, 'manage')
  const body = await c.req.json().catch(() => null) as { fileId?: unknown; password?: unknown; expiresAt?: unknown } | null
  if (typeof body?.fileId !== 'string' || !body.fileId) throw ApiError.badRequest('fileId is required')
  if (!await getFile(c.env.DB, body.fileId, false, imgbedFileScope(actor))) throw ApiError.notFound('File not found')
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

imgbedShareRoutes.post('/manage/shares/:id/rotate', async (c) => {
  const actor = await requireImgbedActor(c, 'manage')
  const share = await c.env.DB.prepare('SELECT file_id FROM imgbed_share_tokens WHERE id = ?1').bind(c.req.param('id')).first<{ file_id: string }>()
  if (!share || !await getFile(c.env.DB, share.file_id, false, imgbedFileScope(actor))) throw ApiError.notFound('Share not found')
  const result = await rotateFileShare(c.env.DB, c.req.param('id'))
  if (!result) throw ApiError.notFound('Share not found')
  return c.json({ share: result.share, token: result.token, url: `/imgbed/share/${result.token}` }, 201)
})

imgbedShareRoutes.delete('/manage/shares/:id', async (c) => {
  const actor = await requireImgbedActor(c, 'manage')
  const share = await c.env.DB.prepare('SELECT file_id FROM imgbed_share_tokens WHERE id = ?1').bind(c.req.param('id')).first<{ file_id: string }>()
  if (!share || !await getFile(c.env.DB, share.file_id, false, imgbedFileScope(actor))) throw ApiError.notFound('Share not found')
  if (!await revokeFileShare(c.env.DB, c.req.param('id'))) throw ApiError.notFound('Share not found')
  return c.json({ ok: true })
})