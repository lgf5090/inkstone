import { Hono, type Context } from 'hono'
import { getCookie } from 'hono/cookie'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { verifyPassword } from '../lib/password'
import { parseSearchQuery, type ImgbedFile } from '@shared/imgbed/model'
import { parseSecuritySettings, type ImgbedSecuritySettings } from '@shared/imgbed/settings'
import { getFile, getSettingsGroup, listFiles, randomFile } from './store'
import { listPublicTopTags } from './imgbed-store-query'
import { requestClientIp } from '../lib/request'
import { checkRateLimit } from '../lib/rate-limit'
import { imgbedMetric } from './metrics'
import { fileAccessDecision, publicDirectoryAllowed } from './access'
import { getAlbumFiles, resolveAlbumShare } from './albums'
import { listTagColors } from './tags'
import { GUEST_CLAIM_COOKIE, readGuestClaimCookie } from './guest-claims'
import { resolveFileShare } from './shares'
import {
  isShareToken,
  issueShareCookie,
  readShareCookie,
  shareIsUnlocked,
} from './share-access'

export const imgbedPublicRoutes = new Hono<AppBindings>()
export const imgbedRandomRoutes = new Hono<AppBindings>()

function allowedDirectories(value: string): string[] {
  return String(value ?? '').split(',').map((entry) => entry.trim()).filter(Boolean)
}

function sharedFileAllowed(c: Context<AppBindings>, file: ImgbedFile, access: ImgbedSecuritySettings['access']): boolean {
  const url = new URL(c.req.url)
  return fileAccessDecision({
    file, access,
    referer: c.req.header('referer') ?? null,
    requestHost: url.hostname,
    admin: false,
    fetchDest: c.req.header('sec-fetch-dest') ?? null,
  }).allowed
}

imgbedPublicRoutes.get('/public/config', async (c) => {
  const others = await getSettingsGroup(c.env.DB, 'others')
  if (!others.publicBrowse.enabled) return c.json({ enabled: false, allowedDirs: [] })
  return c.json({
    enabled: true,
    allowedDirs: allowedDirectories(others.publicBrowse.allowedDir),
  })
})

imgbedPublicRoutes.get('/public/upload-config', async (c) => {
  const [page, upload] = await Promise.all([
    getSettingsGroup(c.env.DB, 'page'),
    getSettingsGroup(c.env.DB, 'upload'),
  ])
  const claim = await readGuestClaimCookie(c)
  const hasGuestCookie = Boolean(getCookie(c, GUEST_CLAIM_COOKIE))
  const enabled = claim ? true : !hasGuestCookie && upload.guestUpload.enabled
  if (!enabled) {
    return c.json({ enabled: false, claimInvalid: hasGuestCookie && !claim }, 200, { 'Cache-Control': 'private, no-store' })
  }
  return c.json({
    enabled: true,
    folder: claim?.folder ?? upload.guestUpload.folder,
    guestClaim: claim ? { folder: claim.folder, quotaBytes: claim.quotaBytes, expiresAt: claim.expiresAt } : null,
    claimInvalid: false,
    maxFileSizeMB: upload.maxFileSizeMB,
    chunkThresholdMB: upload.chunkThresholdMB,
    allowedFileTypes: upload.allowedFileTypes,
    watermark: upload.watermark,
    channel: page.defaultUploadChannel,
    nameType: page.defaultNameType,
  }, 200, { 'Cache-Control': 'private, no-store' })
})

imgbedPublicRoutes.get('/public/share', async (c) => {
  const token = new URL(c.req.url).searchParams.get('token') ?? ''
  if (!isShareToken(token)) throw ApiError.notFound('Share not found')
  const share = await resolveFileShare(c.env.DB, token)
  if (!share) throw ApiError.notFound('Share not found')
  const unlocked = await shareIsUnlocked(c.env.DB, await readShareCookie(c, share.tokenHash), share)
  if (!unlocked) {
    return c.json({ passwordRequired: true, expiresAt: share.expiresAt }, 200, { 'Cache-Control': 'private, no-store' })
  }
  const file = await getFile(c.env.DB, share.fileId)
  if (!file) throw ApiError.notFound('File not found')
  const security = parseSecuritySettings(await getSettingsGroup(c.env.DB, 'security'))
  if (!sharedFileAllowed(c, file, security.access)) throw ApiError.forbidden('File access denied')
  return c.json({
    passwordRequired: false,
    expiresAt: share.expiresAt,
    file: publicFile(file),
  }, 200, { 'Cache-Control': 'private, no-store' })
})

imgbedPublicRoutes.post('/public/share/unlock', async (c) => {
  const body = await c.req.json().catch(() => null) as { token?: unknown; password?: unknown } | null
  if (!isShareToken(body?.token)) throw ApiError.notFound('Share not found')
  const share = await resolveFileShare(c.env.DB, body.token)
  if (!share || !share.passwordHash) throw ApiError.notFound('Share not found')
  if (typeof body.password !== 'string') throw ApiError.badRequest('password is required')
  const limit = checkRateLimit(`imgbed-share-password:${share.tokenHash}:${requestClientIp(c.req.raw, c.env.TRUSTED_PROXY_CIDRS)}`, 5, 60_000)
  if (!limit.ok) {
    return c.json({ error: { code: 'too_many_attempts', message: 'Too many password attempts' } }, 429, {
      'Retry-After': String(limit.retryAfterSec),
      'Cache-Control': 'private, no-store',
    })
  }
  if (!await verifyPassword(body.password, share.passwordHash)) {
    throw new ApiError(401, 'invalid_credentials', 'Incorrect password')
  }
  await issueShareCookie(c, share, share.tokenHash)
  return c.json({ ok: true }, 200, { 'Cache-Control': 'private, no-store' })
})

imgbedPublicRoutes.get('/public/album', async (c) => {
  const token = new URL(c.req.url).searchParams.get('token') ?? ''
  if (!isShareToken(token)) throw ApiError.notFound('Album share not found')
  const share = await resolveAlbumShare(c.env.DB, token)
  if (!share) throw ApiError.notFound('Album share not found')
  const unlocked = await shareIsUnlocked(c.env.DB, await readShareCookie(c, share.tokenHash), share)
  if (!unlocked) {
    return c.json({ passwordRequired: true, expiresAt: share.expiresAt }, 200, { 'Cache-Control': 'private, no-store' })
  }
  const security = parseSecuritySettings(await getSettingsGroup(c.env.DB, 'security'))
  const files = (await getAlbumFiles(c.env.DB, share.id)).filter((file) => sharedFileAllowed(c, file, security.access))
  return c.json({
    passwordRequired: false,
    expiresAt: share.expiresAt,
    album: { id: share.id, name: share.name, description: share.description, coverFileId: files.some((file) => file.id === share.coverFileId) ? share.coverFileId : null, fileCount: files.length },
    files: files.map((file) => publicFile(file)),
  }, 200, { 'Cache-Control': 'private, no-store' })
})

imgbedPublicRoutes.post('/public/album/unlock', async (c) => {
  const body = await c.req.json().catch(() => null) as { token?: unknown; password?: unknown } | null
  if (!isShareToken(body?.token)) throw ApiError.notFound('Album share not found')
  const share = await resolveAlbumShare(c.env.DB, body.token)
  if (!share || !share.passwordHash) throw ApiError.notFound('Album share not found')
  if (typeof body.password !== 'string') throw ApiError.badRequest('password is required')
  const limit = checkRateLimit(`imgbed-album-password:${share.tokenHash}:${requestClientIp(c.req.raw, c.env.TRUSTED_PROXY_CIDRS)}`, 5, 60_000)
  if (!limit.ok) {
    return c.json({ error: { code: 'too_many_attempts', message: 'Too many password attempts' } }, 429, {
      'Retry-After': String(limit.retryAfterSec),
      'Cache-Control': 'private, no-store',
    })
  }
  if (!await verifyPassword(body.password, share.passwordHash)) {
    throw new ApiError(401, 'invalid_credentials', 'Incorrect password')
  }
  await issueShareCookie(c, share, share.tokenHash)
  return c.json({ ok: true }, 200, { 'Cache-Control': 'private, no-store' })
})

imgbedPublicRoutes.get('/public/list', async (c) => {
  const limit = checkRateLimit(`imgbed-public-list:${requestClientIp(c.req.raw, c.env.TRUSTED_PROXY_CIDRS)}`, 240, 60_000)
  if (!limit.ok) {
    if (limit.firstBlock) imgbedMetric('warn', 'rate_limit.blocked', { route: 'public-list', retryAfterSec: limit.retryAfterSec })
    return c.json({ error: 'Too many requests' }, 429, { 'Retry-After': String(limit.retryAfterSec), 'Access-Control-Allow-Origin': '*' })
  }
  const others = await getSettingsGroup(c.env.DB, 'others')
  if (!others.publicBrowse.enabled) {
    return c.json({ error: 'Public browse is disabled' }, 403)
  }
  const security = parseSecuritySettings(await getSettingsGroup(c.env.DB, 'security'))
  const url = new URL(c.req.url)
  let dir = (url.searchParams.get('dir') ?? '').replace(/\.\./g, '_').replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  if (dir.startsWith('/')) dir = dir.slice(1)
  if (dir && !dir.endsWith('/')) dir += '/'
  const allowed = allowedDirectories(others.publicBrowse.allowedDir)
  const root = dir === ''
  const rootEntryAllowed = allowed.some((entry) => {
    const normalized = entry.replace(/^\/+|\/+$/g, '')
    return normalized === '*' || normalized === ''
  })
  if (!(root && allowed.length > 0) && !publicDirectoryAllowed(dir.replace(/\/$/, ''), others.publicBrowse.allowedDir)) {
    return c.json({ error: 'Directory not allowed' }, 403)
  }
  const search = parseSearchQuery(url.searchParams.get('search') ?? '')
  const type = url.searchParams.get('type') ?? ''
  const recursive = url.searchParams.get('recursive') === 'true'
  const start = Math.max(0, Number(url.searchParams.get('start') ?? 0))
  const count = Math.max(1, Math.min(200, Number(url.searchParams.get('count') ?? 50)))
  const sort = url.searchParams.get('sort')
  const sortOrder = url.searchParams.get('sortOrder')
  const result = await listFiles(c.env.DB, {
    dir, start, count, search: search.keywords, recursive,
    includeTags: search.includeTags,
    excludeTags: search.excludeTags,
    tagPrefix: url.searchParams.get('tag') ?? undefined,
    fileType: type ? [type] : undefined,
    accessStatus: ['normal'],
    galleryPublishedOnly: true,
    sort: sort === 'size' || sort === 'fileName' || sort === 'rawName' ? sort : 'time',
    sortOrder: sortOrder === 'asc' ? 'asc' : 'desc',
    afterCreatedAt: url.searchParams.has('afterCreatedAt') ? Number(url.searchParams.get('afterCreatedAt')) : undefined,
    afterId: url.searchParams.get('afterId') ?? undefined,
    ...(security.access.whiteListMode ? { listType: ['White'] } : {}),
  })
  const hideRootFiles = root && allowed.length > 0 && !rootEntryAllowed
  const directories = result.directories.filter((entry) => publicDirectoryAllowed(entry.replace(/\/$/, ''), others.publicBrowse.allowedDir))
  const visibleFiles = hideRootFiles ? [] : result.files
  const topTags = others.publicBrowse.showTags
    ? await listPublicTopTags(c.env.DB, allowed, security.access.whiteListMode)
    : []
  const tagColors = others.publicBrowse.showTags
    ? await listTagColors(c.env.DB, [...topTags.map((entry) => entry.tag), ...visibleFiles.flatMap((file) => file.tags)])
    : {}
  return c.json({
    files: visibleFiles.map((file) => publicFile(file, others.publicBrowse.showOriginalNames, others.publicBrowse.showTags)),
    directories,
    tags: topTags,
    totalCount: hideRootFiles ? 0 : result.totalCount,
    returnedCount: hideRootFiles ? 0 : result.returnedCount,
    allowedDirs: allowed,
    tagColors,
    fromCache: false,
  }, 200, { 'Cache-Control': 'public, max-age=60', 'Access-Control-Allow-Origin': '*' })
})

function publicFile(file: ImgbedFile, showOriginalNames = false, showTags = false) {
  return {
    name: file.id,
    displayName: showOriginalNames ? file.fileName : file.id,
    tags: showTags ? file.tags : undefined,
    metadata: {
      FileType: file.fileType,
      TimeStamp: file.createdAt,
      UpdatedAt: file.updatedAt,
      FileSize: (file.sizeBytes / 1024 / 1024).toFixed(2),
      Width: file.width,
      Height: file.height,
    },
  }
}

interface DeviceInfo { mode: 'client-hints' | 'user-agent' | null; ratio?: number; mobile?: boolean }

function detectDevice(c: { req: { header: (name: string) => string | undefined } }): DeviceInfo {
  const width = Number(c.req.header('sec-ch-viewport-width') ?? 0)
  const height = Number(c.req.header('sec-ch-viewport-height') ?? 0)
  if (width > 0 && height > 0) return { mode: 'client-hints', ratio: width / height }
  const ua = c.req.header('user-agent') ?? ''
  if (ua) return { mode: 'user-agent', mobile: /Mobile|Android|iPhone|iPad|iPod|webOS|BlackBerry|Opera Mini|IEMobile/i.test(ua) }
  return { mode: null }
}

function resolveOrientation(device: DeviceInfo): string {
  if (device.mode === 'client-hints' && device.ratio !== undefined) {
    if (device.ratio > 1.1) return 'landscape'
    if (device.ratio < 0.9) return 'portrait'
    return 'square'
  }
  if (device.mode === 'user-agent') return device.mobile ? 'portrait' : 'landscape'
  return ''
}

imgbedRandomRoutes.get('/random', async (c) => {
  const limit = checkRateLimit(`imgbed-random:${requestClientIp(c.req.raw, c.env.TRUSTED_PROXY_CIDRS)}`, 120, 60_000)
  if (!limit.ok) {
    if (limit.firstBlock) imgbedMetric('warn', 'rate_limit.blocked', { route: 'random', retryAfterSec: limit.retryAfterSec })
    return c.json({ error: 'Too many requests' }, 429, { 'Retry-After': String(limit.retryAfterSec), 'Access-Control-Allow-Origin': '*' })
  }
  const others = await getSettingsGroup(c.env.DB, 'others')
  if (!others.randomImageAPI.enabled) return c.json({ error: 'Random is disabled' }, 403, { 'Access-Control-Allow-Origin': '*' })
  const security = parseSecuritySettings(await getSettingsGroup(c.env.DB, 'security'))
  const url = new URL(c.req.url)
  let dir = (url.searchParams.get('dir') ?? '').replace(/\.\./g, '_').replace(/\\/g, '/').replace(/\/{2,}/g, '/')
  if (dir.startsWith('/')) dir = dir.slice(1)
  dir = dir.replace(/\/$/, '')
  if (dir && !publicDirectoryAllowed(dir, others.randomImageAPI.allowedDir)) {
    return c.json({ error: 'Directory not allowed' }, 403, { 'Access-Control-Allow-Origin': '*' })
  }
  const content = (url.searchParams.get('content') ?? 'image').split(',').map((item) => item.trim()).filter(Boolean)
  const orientationParam = url.searchParams.get('orientation') ?? ''
  const device = detectDevice(c)
  const orientation = ['landscape', 'portrait', 'square'].includes(orientationParam)
    ? orientationParam as 'landscape' | 'portrait' | 'square'
    : orientationParam === 'auto' ? resolveOrientation(device) as 'landscape' | 'portrait' | 'square' | '' : ''
  const allowed = allowedDirectories(others.randomImageAPI.allowedDir)
  const allAllowed = allowed.some((entry) => entry.replace(/^\/+|\/+$/g, '') === '*')
  const allowedDirs = allowed.map((entry) => entry.replace(/^\/+|\/+$/g, '')).filter((entry) => entry && entry !== '*')
  const whiteList = security.access.whiteListMode ? { listType: ['White'] } : {}
  const query = (targetDir: string, targetOrientation: string | undefined) => ({
    dir: targetDir,
    fileType: content,
    accessStatus: ['normal'],
    ...whiteList,
    ...(targetOrientation ? { orientation: targetOrientation as 'landscape' | 'portrait' | 'square' } : {}),
  })
  const pick = async (targetOrientation: string | undefined): Promise<ImgbedFile | null> => {
    if (dir) return randomFile(c.env.DB, query(dir, targetOrientation))
    if (!allowed.length) return null
    if (allAllowed) return randomFile(c.env.DB, query('', targetOrientation))
    const candidates = allowedDirs.toSorted(() => Math.random() - 0.5)
    for (const candidate of candidates) {
      const file = await randomFile(c.env.DB, query(candidate, targetOrientation))
      if (file) return file
    }
    return null
  }
  let file = await pick(orientation || undefined)
  if (!file && orientationParam === 'auto') file = await pick(undefined)
  const headers: Record<string, string> = { 'Cache-Control': 'no-store', 'Access-Control-Allow-Origin': '*' }
  if (orientationParam === 'auto') {
    headers['Accept-CH'] = 'Sec-CH-Viewport-Width, Sec-CH-Viewport-Height'
    headers.Vary = 'Sec-CH-Viewport-Width, Sec-CH-Viewport-Height, User-Agent'
  }
  if (!file) return c.json({}, 200, headers)
  const path = `${url.origin}/imgbed/file/${file.id.split('/').map(encodeURIComponent).join('/')}`
  if (url.searchParams.get('type') === 'img') return Response.redirect(path, 302)
  return url.searchParams.get('form') === 'text' ? c.text(path, 200, headers) : c.json({ url: path }, 200, headers)
})
