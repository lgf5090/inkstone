import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { hashPassword, validateNewPassword } from '../lib/password'
import { requireImgbedActor } from './auth'
import { checkRateLimit } from '../lib/rate-limit'
import { requestClientIp } from '../lib/request'
import {
  createGuestClaim,
  getActiveGuestClaim,
  issueGuestClaimCookie,
  listGuestClaims,
  revokeAlbumGuestClaims,
  revokeGuestClaim,
  validateGuestClaimInput,
} from './guest-claims'
import {
  addAlbumFiles,
  createAlbum,
  createAlbumShare,
  deleteAlbum,
  getAlbum,
  getAlbumFiles,
  listAlbums,
  removeAlbumFiles,
  reorderAlbumFiles,
  revokeAlbumShare,
  rotateAlbumShare,
  setAlbumCover,
  updateAlbum,
} from './albums'
import { parseShareExpiry } from './share-access'
import { imgbedNoStoreMiddleware } from './response-headers'

export const imgbedAlbumRoutes = new Hono<AppBindings>()

imgbedAlbumRoutes.use('*', imgbedNoStoreMiddleware)

function albumName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const name = value.trim()
  return name && name.length <= 80 ? name : null
}

function albumDescription(value: unknown): string | null {
  return typeof value === 'string' && value.length <= 500 ? value : null
}

async function requireAlbum(c: Parameters<typeof requireImgbedActor>[0], id: string) {
  await requireImgbedActor(c, 'manage')
  const album = await getAlbum(c.env.DB, id)
  if (!album) throw ApiError.notFound('Album not found')
  return album
}

imgbedAlbumRoutes.get('/manage/albums', async (c) => {
  await requireImgbedActor(c, 'manage')
  return c.json({ albums: await listAlbums(c.env.DB) })
})

imgbedAlbumRoutes.post('/manage/albums', async (c) => {
  await requireImgbedActor(c, 'manage')
  const body = await c.req.json().catch(() => null) as { name?: unknown; description?: unknown } | null
  const name = albumName(body?.name)
  if (!name) throw ApiError.badRequest('name is required and must be at most 80 characters')
  const description = albumDescription(body?.description ?? '')
  if (description === null) throw ApiError.badRequest('description must be at most 500 characters')
  return c.json({ album: await createAlbum(c.env.DB, name, description) }, 201)
})

imgbedAlbumRoutes.get('/manage/albums/:id', async (c) => {
  const album = await requireAlbum(c, c.req.param('id'))
  return c.json({ album, files: await getAlbumFiles(c.env.DB, album.id) })
})

imgbedAlbumRoutes.patch('/manage/albums/:id', async (c) => {
  const id = c.req.param('id')
  await requireAlbum(c, id)
  const body = await c.req.json().catch(() => null) as { name?: unknown; description?: unknown } | null
  const patch: { name?: string; description?: string } = {}
  if (body?.name !== undefined) {
    const name = albumName(body.name)
    if (!name) throw ApiError.badRequest('name must be at most 80 characters')
    patch.name = name
  }
  if (body?.description !== undefined) {
    const description = albumDescription(body.description)
    if (description === null) throw ApiError.badRequest('description must be at most 500 characters')
    patch.description = description
  }
  if (!Object.keys(patch).length) throw ApiError.badRequest('name or description is required')
  await updateAlbum(c.env.DB, id, patch)
  return c.json({ album: await getAlbum(c.env.DB, id) })
})

imgbedAlbumRoutes.delete('/manage/albums/:id', async (c) => {
  const id = c.req.param('id')
  await requireAlbum(c, id)
  await revokeAlbumGuestClaims(c.env.DB, id)
  await deleteAlbum(c.env.DB, id)
  return c.json({ ok: true })
})

imgbedAlbumRoutes.post('/manage/albums/:id/files', async (c) => {
  const id = c.req.param('id')
  await requireAlbum(c, id)
  const body = await c.req.json().catch(() => null) as { ids?: unknown } | null
  const ids = Array.isArray(body?.ids) ? body.ids.filter((value): value is string => typeof value === 'string') : []
  if (!ids.length) throw ApiError.badRequest('ids are required')
  if (ids.length > 100) throw ApiError.tooLarge('Add at most 100 files at once')
  const added = await addAlbumFiles(c.env.DB, id, ids)
  return c.json({ added, album: await getAlbum(c.env.DB, id) })
})

imgbedAlbumRoutes.delete('/manage/albums/:id/files', async (c) => {
  const id = c.req.param('id')
  await requireAlbum(c, id)
  const body = await c.req.json().catch(() => null) as { ids?: unknown } | null
  const ids = Array.isArray(body?.ids) ? body.ids.filter((value): value is string => typeof value === 'string') : []
  if (!ids.length) throw ApiError.badRequest('ids are required')
  if (ids.length > 100) throw ApiError.tooLarge('Remove at most 100 files at once')
  const removed = await removeAlbumFiles(c.env.DB, id, ids)
  return c.json({ removed, album: await getAlbum(c.env.DB, id) })
})

imgbedAlbumRoutes.put('/manage/albums/:id/files/order', async (c) => {
  const id = c.req.param('id')
  await requireAlbum(c, id)
  const body = await c.req.json().catch(() => null) as { ids?: unknown } | null
  if (!Array.isArray(body?.ids) || body.ids.length > 500 || body.ids.some((value) => typeof value !== 'string' || !value)) {
    throw ApiError.badRequest('ids must contain the complete album file list')
  }
  const ids = body.ids as string[]
  if (!await reorderAlbumFiles(c.env.DB, id, ids)) throw ApiError.conflict('Album membership changed; reload before ordering')
  return c.json({ album: await getAlbum(c.env.DB, id), files: await getAlbumFiles(c.env.DB, id) })
})

imgbedAlbumRoutes.put('/manage/albums/:id/cover', async (c) => {
  const id = c.req.param('id')
  await requireAlbum(c, id)
  const body = await c.req.json().catch(() => null) as { fileId?: unknown } | null
  if (body?.fileId !== null && (typeof body?.fileId !== 'string' || !body.fileId)) {
    throw ApiError.badRequest('fileId must be an album file id or null')
  }
  if (!await setAlbumCover(c.env.DB, id, body?.fileId ?? null)) throw ApiError.badRequest('Cover file must belong to the album')
  return c.json({ album: await getAlbum(c.env.DB, id) })
})

imgbedAlbumRoutes.get('/manage/albums/:id/guest-claims', async (c) => {
  const id = c.req.param('id')
  await requireAlbum(c, id)
  return c.json({ claims: await listGuestClaims(c.env.DB, id) }, 200, { 'Cache-Control': 'private, no-store' })
})

imgbedAlbumRoutes.post('/manage/albums/:id/guest-claims', async (c) => {
  const id = c.req.param('id')
  await requireAlbum(c, id)
  const actor = await requireImgbedActor(c, 'manage')
  const body = await c.req.json().catch(() => null) as { folder?: unknown; quotaMB?: unknown; expiresAt?: unknown } | null
  const input = validateGuestClaimInput(body ?? {})
  if (!input) throw ApiError.badRequest('folder, quotaMB and a future expiresAt within one year are required')
  const created = await createGuestClaim(c.env.DB, id, { ...input, createdBy: actor.userId })
  return c.json({
    token: created.token,
    url: `/imgbed/guest?claim=${created.token}`,
    claim: {
      tokenPrefix: created.claim.tokenPrefix,
      folder: created.claim.folder,
      quotaBytes: created.claim.quotaBytes,
      expiresAt: created.claim.expiresAt,
      createdAt: created.claim.createdAt,
      status: 'active',
      usedBytes: 0,
      reservedBytes: 0,
      uploadedFiles: 0,
    },
  }, 201, { 'Cache-Control': 'private, no-store' })
})

imgbedAlbumRoutes.delete('/manage/albums/:id/guest-claims/:prefix', async (c) => {
  const id = c.req.param('id')
  await requireAlbum(c, id)
  if (!await revokeGuestClaim(c.env.DB, id, c.req.param('prefix'))) throw ApiError.notFound('Guest claim not found')
  return c.json({ ok: true }, 200, { 'Cache-Control': 'private, no-store' })
})

imgbedAlbumRoutes.post('/public/guest-claims/redeem', async (c) => {
  const ip = requestClientIp(c.req.raw, c.env.TRUSTED_PROXY_CIDRS)
  const limit = checkRateLimit(`imgbed-guest-claim:${ip}`, 5, 60_000)
  if (!limit.ok) {
    return c.json({ error: { code: 'too_many_attempts', message: 'Too many claim attempts' } }, 429, {
      'Retry-After': String(limit.retryAfterSec),
      'Cache-Control': 'private, no-store',
    })
  }
  const body = await c.req.json().catch(() => null) as { code?: unknown } | null
  const claim = await getActiveGuestClaim(c.env.DB, typeof body?.code === 'string' ? body.code : '')
  if (!claim) throw ApiError.notFound('Guest claim not found')
  const sessionExpiresAt = await issueGuestClaimCookie(c, claim)
  return c.json({
    folder: claim.folder,
    quotaBytes: claim.quotaBytes,
    expiresAt: claim.expiresAt,
    sessionExpiresAt,
  }, 200, { 'Cache-Control': 'private, no-store' })
})

imgbedAlbumRoutes.post('/manage/albums/:id/share', async (c) => {
  const id = c.req.param('id')
  await requireAlbum(c, id)
  const body = await c.req.json().catch(() => null) as { password?: unknown; expiresAt?: unknown } | null
  if (body?.password !== undefined && typeof body.password !== 'string') throw ApiError.badRequest('password must be a string')
  const password = typeof body?.password === 'string' ? body.password : ''
  if (password && validateNewPassword(password)) throw ApiError.badRequest('password_length')
  const expiry = parseShareExpiry(body?.expiresAt)
  if (!expiry.ok) throw ApiError.badRequest('expiresAt must be a future timestamp within one year')
  const token = await createAlbumShare(c.env.DB, id, {
    passwordHash: password ? await hashPassword(password) : '',
    expiresAt: expiry.value,
  })
  return c.json({ token, url: `/imgbed/album/${token}`, album: await getAlbum(c.env.DB, id) }, 201)
})

imgbedAlbumRoutes.post('/manage/albums/:id/share/rotate', async (c) => {
  const id = c.req.param('id')
  await requireAlbum(c, id)
  const token = await rotateAlbumShare(c.env.DB, id)
  if (!token) throw ApiError.notFound('Public share not found')
  return c.json({ token, url: `/imgbed/album/${token}`, album: await getAlbum(c.env.DB, id) }, 201)
})

imgbedAlbumRoutes.delete('/manage/albums/:id/share', async (c) => {
  const id = c.req.param('id')
  await requireAlbum(c, id)
  if (!await revokeAlbumShare(c.env.DB, id)) throw ApiError.notFound('Public share not found')
  return c.json({ ok: true, album: await getAlbum(c.env.DB, id) })
})