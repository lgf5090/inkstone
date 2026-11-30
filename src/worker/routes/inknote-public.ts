import { Hono } from 'hono'
import { INKNOTE_LIMITS } from '@shared/inknote/constants'
import type { AppBindings } from '../env'
import { hasAttachmentStorage, readAttachmentObjectStream } from '../attachments/backend'
import { inknoteAssetById } from '../inknote/assets'
import {
  findInknoteShareByToken,
  readInknotePublicShare,
  saveInknoteSharedPage,
  sharedInknoteAssetIds,
} from '../inknote/shares'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { readJson } from '../lib/request'

const PAGE_BODY_LIMIT = INKNOTE_LIMITS.pageContentMaxBytes * 6 + 64 * 1024

export const inknotePublicRoutes = new Hono<AppBindings>()

inknotePublicRoutes.get('/shares/:token', async (c) => {
  return c.json(await readInknotePublicShare(c.env.DB, c.req.param('token')), 200, { 'Cache-Control': 'no-store' })
})

inknotePublicRoutes.put('/shares/:token/pages/:pageId', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, PAGE_BODY_LIMIT)
  if (typeof body.content !== 'string') throw ApiError.badRequest('content must be a serialized page string')
  if (typeof body.baseRev !== 'number' || !Number.isInteger(body.baseRev) || body.baseRev < 1) {
    throw ApiError.badRequest('baseRev must be a positive integer')
  }
  const pageId = c.req.param('pageId')
  if (!isValidId(pageId)) throw ApiError.badRequest('pageId must be a 26-character id')
  const saved = await saveInknoteSharedPage(c.env.DB, c.req.param('token'), pageId, body.content, body.baseRev)
  return c.json(saved, 200, { 'Cache-Control': 'no-store' })
})

inknotePublicRoutes.get('/shares/:token/assets/:assetId', async (c) => {
  const share = await findInknoteShareByToken(c.env.DB, c.req.param('token'))
  if (!share) throw ApiError.notFound('Share not found')
  const assetId = c.req.param('assetId')
  if (!isValidId(assetId)) throw ApiError.notFound('Asset not found')
  if (!(await sharedInknoteAssetIds(c.env.DB, share)).has(assetId)) throw ApiError.notFound('Asset not found')
  const row = await inknoteAssetById(c.env.DB, share.user_id, assetId)
  if (!row || !hasAttachmentStorage(c.env, row.storage)) throw ApiError.notFound('Asset not found')
  const object = await readAttachmentObjectStream(c.env, row.storage, row.object_key)
  if (!object) throw ApiError.notFound('Asset data is missing')
  return new Response(object.body as BodyInit, {
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': row.mime,
      'Content-Length': String(row.size),
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(row.filename)}`,
      'X-Content-Type-Options': 'nosniff',
    },
  })
})
