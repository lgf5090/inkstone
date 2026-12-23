import { Hono } from 'hono'
import { zipSync } from 'fflate'
import type { AppBindings, Env } from '../env'
import { requireAuth } from '../middleware/auth'
import { ApiError } from '../lib/errors'
import { readJson } from '../lib/request'
import { newId } from '../lib/id'
import { sha256Hex, toBase64 } from '../lib/encoding'
import { createMinuteBudget } from '../lib/rate-limit'
import {
  IconAssetPatchSchema,
  IconBatchSchema,
  IconBulkImportSchema,
  IconCollectionInputSchema,
  IconCollectionPatchSchema,
  IconExportCreateSchema,
  IconExportPresetCreateSchema,
  IconJobCreateSchema,
  IconLimitsPatchSchema,
  IconListQuerySchema,
  IconSettingsPatchSchema,
  IconTagInputSchema,
  IconTagPatchSchema,
  IconUsageSchema,
  IconUrlImportSchema,
  IconIconifySearchSchema,
  IconIconifyPickSchema,
  IconTransformSchema,
  IconShareCreateSchema,
  IconTokenCreateSchema,
} from '@shared/development/icons/schemas'
import {
  ICON_EXPORT_MAX_BYTES,
  ICON_EXPORT_MAX_ITEMS,
  ICON_EXPORT_TTL_MS,
  ICON_FORMATS,
  ICON_JOB_RATE_LIMIT,
} from '@shared/development/icons/limits'
import type { IconExport, IconJobOptions, IconOptimizeResult } from '@shared/development/icons/types'
import {
  assertCollectionOwned,
  bootstrap,
  createCollection,
  createExportRow,
  createJob,
  createTag,
  deleteAsset,
  deleteCollection,
  deleteTag,
  ensureLimits,
  ensureSettings,
  findAssetBySha,
  findExportDownload,
  getAsset,
  getAssetsByIds,
  getJob,
  getJobItems,
  heartbeatJob,
  jobOutputRows,
  listAssets,
  listAssetsMissingThumb,
  listExports,
  listImports,
  listJobs,
  recordUsage,
  replaceAssetSvg,
  requestJobCancel,
  resetJobForRetry,
  setAsset,
  setAssetTags,
  setAssetThumbKey,
  setState,
  stats,
  updateCollection,
  updateLimits,
  updateSettings,
  updateTag,
  usageFor,
} from '../development/icons/store'
import {
  deleteIconObject,
  getIconObject,
  iconObjectKey,
  iconPublicUrl,
  iconThumbKey,
  objectHeaders,
  putIconObject,
  userShard,
} from '../development/icons/r2'
import { extractSvgMarkup, optimizeSvgText, readSvgGeometry, sanitizeSvgText, transformSvgText } from '../development/icons/svg-sanitize'
import type { SvgTransformOptions } from '../development/icons/svg-sanitize'
import { webpThumbnail } from '../development/icons/raster'
import { buildExportArtifacts, finalizeBrowserJob, renderAssetPng } from '../development/icons/convert'
import { enqueueIconJob, iconQueueAvailable } from '../development/icons/queue'
import { uploadJobOutputs, uploadSpriteOutputs } from '../development/icons/icon-browser-uploads'
import {
  cancelBulkImport,
  collectionStats,
  createBulkImport,
  failedItems,
  getBulkImport,
  stepBulkImport,
} from '../development/icons/bulk-import'
import { reconcileIconObjects } from '../development/icons/reconcile'
import { importIconFromUrl, replaceStoredAsset, storeIconBytes } from '../development/icons/upload-ingest'
import { pickIconifyIcons, searchIconify } from '../development/icons/iconify'
import { listAssetRevisions, restoreAssetRevision, snapshotAssetRevision } from '../development/icons/revisions'
import { listDeletedAssets, purgeDeletedAsset, purgeExpiredTrash, restoreDeletedAsset } from '../development/icons/trash'
import { buildFrameworkFiles } from '@shared/development/icons/framework-export'
import { buildIcns, buildIconsPdf, svgToAndroidVector, xcodeContentsJson } from '@shared/development/icons/platform-export'
import { encodeRaster, rasterizeSvgPixels } from '../development/icons/raster'
import { svgFingerprint, svgFingerprintsSimilar } from '@shared/development/icons/quality'
import { createCollectionShare, deleteCollectionShare, listCollectionShares, renderShareHtml, renderSharePasswordHtml, resolveShare } from '../development/icons/shares'
import { createIconToken, iconTokenFromAuthorization, listIconTokens, resolveIconToken, revokeIconToken } from '../development/icons/tokens'
import { suggestIconQueries } from '@shared/development/icons/search-syntax'
import { createExportPreset, deleteExportPreset, listExportPresets } from '../development/icons/presets'
import { buildIconsOpenApi } from '@shared/development/icons/openapi'
import { USER_COLUMNS, rowToUser, type UserRow } from '../lib/user-row'

export const developmentIconsRoutes = new Hono<AppBindings>()

const jobBudget = createMinuteBudget(ICON_JOB_RATE_LIMIT, 'Too many conversion tasks were created')
const uploadBudget = createMinuteBudget(30, 'Too many icon uploads were attempted')
const batchBudget = createMinuteBudget(30, 'Too many batch operations were requested')
const exportBudget = createMinuteBudget(8, 'Too many exports were created')
const importBudget = createMinuteBudget(10, 'Too many import tasks were started')
const importStepBudget = createMinuteBudget(240, 'Too many import steps were requested')
const writeBudget = createMinuteBudget(120, 'Too many icon changes were requested')
const usageBudget = createMinuteBudget(300, 'Too many usage events were recorded')
const readBudget = createMinuteBudget(600, 'Too many icon requests were made')

function publicObjectUrl(key: string): string {
  return iconPublicUrl(key)
}

function assertContentLength(c: { req: { header: (name: string) => string | undefined } }, limit: number): void {
  const raw = c.req.header('content-length')
  if (!raw) return
  const length = Number(raw)
  if (Number.isFinite(length) && length > limit) throw new ApiError(413, 'icons_file_too_large', 'The request body is too large')
}

function objectContentType(format: string): string {
  if (format === 'svg') return 'image/svg+xml'
  if (format === 'jpg') return 'image/jpeg'
  if (format === 'ico') return 'image/x-icon'
  return `image/${format}`
}

function spriteContentType(file: string): string {
  if (file.endsWith('.svg')) return 'image/svg+xml'
  if (file.endsWith('.png')) return 'image/png'
  if (file.endsWith('.json')) return 'application/json'
  if (file.endsWith('.css')) return 'text/css'
  return 'text/x-scss'
}

developmentIconsRoutes.get('/share/:token', async (c) => {
  const token = c.req.param('token')
  if (!/^[a-f0-9]{36}$/.test(token)) return c.html('<!DOCTYPE html><html><body>Share link not found</body></html>', 404)
  const password = c.req.query('password')
  const query = c.req.query('q') ?? ''
  try {
    const resolved = await resolveShare(c.env, token, password, query)
    const response = c.html(renderShareHtml(resolved, '', query))
    response.headers.set('Content-Security-Policy', "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'self'; frame-ancestors *")
    response.headers.set('X-Content-Type-Options', 'nosniff')
    response.headers.set('Referrer-Policy', 'no-referrer')
    response.headers.set('Cache-Control', 'no-store')
    return response
  } catch (error) {
    if (error instanceof ApiError) {
      if (error.code === 'icons_share_password_required' || error.code === 'icons_share_password_invalid') {
        const response = c.html(renderSharePasswordHtml(), error.status)
        response.headers.set('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors *")
        response.headers.set('Cache-Control', 'no-store')
        return response
      }
      return c.html('<!DOCTYPE html><html><body>Share link unavailable</body></html>', error.status)
    }
    throw error
  }
})

developmentIconsRoutes.use('*', async (c, next) => {
  if (!c.get('userId')) {
    const token = iconTokenFromAuthorization(c.req.header('Authorization'))
    if (token) {
      const uid = await resolveIconToken(c.env.DB, token)
      if (uid) {
        const row = await c.env.DB.prepare(`SELECT ${USER_COLUMNS} FROM users WHERE id = ?1`).bind(uid).first<UserRow>()
        if (row) {
          c.set('user', rowToUser(row))
          c.set('userId', uid)
        }
      }
    }
  }
  await next()
})

developmentIconsRoutes.use('*', requireAuth)

function userId(c: { get: (key: 'userId') => string }): string {
  return c.get('userId')
}

function isOwner(c: { get: (key: 'user') => { role: string } }): boolean {
  return c.get('user').role === 'owner'
}

developmentIconsRoutes.get('/objects/:format/:shard/:h2/:h4/:file', async (c) => {
  const format = c.req.param('format')
  const shard = c.req.param('shard')
  const h2 = c.req.param('h2')
  const h4 = c.req.param('h4')
  const file = c.req.param('file')
  if (![...ICON_FORMATS, 'ico'].includes(format)) throw ApiError.badRequest('Unsupported object format')
  if (!/^u[0-9a-f]{8}$/.test(shard) || !/^[0-9a-f]{2}$/.test(h2) || !/^[0-9a-f]{2}$/.test(h4)) throw ApiError.badRequest('Invalid object path')
  if (!/^[0-9a-f]{64}(?:-[a-z0-9]+(?:-[a-z0-9]+)*)?\.(?:svg|png|jpg|webp|ico)$/.test(file)) throw ApiError.badRequest('Invalid object name')
  const key = `development/icons/${format}/${shard}/${h2}/${h4}/${file}`
  const object = await getIconObject(c.env, key)
  if (!object) throw ApiError.notFound('The icon object was not found')
  const etag = file.split('.')[0] ?? file
  const headers = objectHeaders(objectContentType(format), etag)
  if (c.req.header('if-none-match') === headers.get('ETag')) return new Response(null, { status: 304, headers })
  return new Response(object.body, { headers })
})

developmentIconsRoutes.get('/sprite/:shard/:setHash/:file', async (c) => {
  const shard = c.req.param('shard')
  const setHash = c.req.param('setHash')
  const file = c.req.param('file')
  if (!/^u[0-9a-f]{8}$/.test(shard) || !/^[0-9a-f]{64}$/.test(setHash)) throw ApiError.badRequest('Invalid sprite path')
  if (!/^sprite(?:@2x)?\.(?:svg|png|json|css|scss)$/.test(file)) throw ApiError.badRequest('Invalid sprite name')
  const key = `development/icons/sprite/${shard}/${setHash}/${file}`
  const object = await getIconObject(c.env, key)
  if (!object) throw ApiError.notFound('The sprite was not found')
  const headers = objectHeaders(spriteContentType(file), setHash)
  if (c.req.header('if-none-match') === headers.get('ETag')) return new Response(null, { status: 304, headers })
  return new Response(object.body, { headers })
})

developmentIconsRoutes.get('/bootstrap', async (c) => c.json({ ok: true, data: await bootstrap(c.env.DB, userId(c), isOwner(c)) }))

developmentIconsRoutes.get('/assets', async (c) => {
  const url = new URL(c.req.url)
  const parsed = IconListQuerySchema.safeParse(Object.fromEntries(url.searchParams))
  if (!parsed.success) throw ApiError.badRequest('The icon query is not valid')
  const data = await listAssets(c.env.DB, userId(c), parsed.data)
  return c.json({ ok: true, data })
})

developmentIconsRoutes.get('/assets/:id', async (c) => c.json({ ok: true, data: await getAsset(c.env.DB, userId(c), c.req.param('id')) }))

developmentIconsRoutes.post('/assets', async (c) => {
  uploadBudget(userId(c))
  const settings = await ensureSettings(c.env.DB, userId(c))
  assertContentLength(c, Math.max(settings.maxSvgBytes, settings.maxRasterBytes) + 128 * 1024)
  const form = await c.req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) throw ApiError.badRequest('A file is required')
  const raw = new Uint8Array(await file.arrayBuffer())
  const rawCollectionId = form.get('collectionId')
  const providedName = form.get('name')
  const optimizeFlag = form.get('optimize')
  const stored = await storeIconBytes(c, userId(c), {
    raw,
    mime: file.type.toLowerCase(),
    filename: file.name,
    collectionIdRaw: typeof rawCollectionId === 'string' ? rawCollectionId : null,
    optimize: optimizeFlag === '1' || optimizeFlag === 'true',
    providedName: typeof providedName === 'string' ? providedName : '',
  })
  return c.json({ ok: true, data: stored.result }, stored.created ? 201 : 200)
})

developmentIconsRoutes.post('/imports/url', async (c) => {
  importBudget(userId(c))
  assertContentLength(c, 32 * 1024)
  const body = IconUrlImportSchema.parse(await readJson<unknown>(c, 32 * 1024))
  const stored = await importIconFromUrl(c, userId(c), body)
  return c.json({ ok: true, data: stored.result }, stored.created ? 201 : 200)
})

developmentIconsRoutes.patch('/assets/:id', async (c) => {
  writeBudget(userId(c))
  const patch = IconAssetPatchSchema.parse(await readJson<unknown>(c, 64 * 1024))
  await setAsset(c.env.DB, userId(c), c.req.param('id'), patch)
  return c.json({ ok: true, data: await getAsset(c.env.DB, userId(c), c.req.param('id')) })
})

async function deleteAssetObjects(c: { env: Env }, deleted: { r2Key: string; thumbKey: string | null }): Promise<void> {
  await deleteIconObject(c.env, deleted.r2Key)
  if (deleted.thumbKey) {
    await deleteIconObject(c.env, deleted.thumbKey)
    await deleteIconObject(c.env, deleted.thumbKey.replace(/-w96\.webp$/, '-w192.webp'))
  }
}

async function optimizeStoredAsset(c: { env: Env }, userIdValue: string, id: string, mode: 'safe' | 'aggressive'): Promise<IconOptimizeResult> {
  const [row] = await getAssetsByIds(c.env.DB, userIdValue, [id])
  if (!row) throw ApiError.notFound('The icon was not found')
  if (row.format !== 'svg') throw ApiError.badRequest('Only SVG icons can be optimized')
  const settings = await ensureSettings(c.env.DB, userIdValue)
  const object = await getIconObject(c.env, row.r2Key)
  if (!object) throw ApiError.notFound('The icon object was not found')
  const source = await object.text()
  const optimized = optimizeSvgText(source, settings.maxSvgBytes, mode)
  if (optimized.after >= optimized.before) {
    return { before: optimized.before, after: optimized.after, saved: 0, changed: false, asset: await getAsset(c.env.DB, userIdValue, id) }
  }
  const sanitized = sanitizeSvgText(optimized.svg, settings.maxSvgBytes)
  const content = new TextEncoder().encode(sanitized)
  const sha256 = await sha256Hex(content)
  const duplicate = await findAssetBySha(c.env.DB, userIdValue, 'svg', sha256)
  if (duplicate && duplicate !== id) throw ApiError.conflict('An identical icon already exists')
  const geometry = readSvgGeometry(sanitized)
  const width = geometry.width ?? 24
  const height = geometry.height ?? 24
  const viewBox = geometry.viewBox ?? `0 0 ${width} ${height}`
  const shard = await userShard(userIdValue)
  const key = iconObjectKey('svg', shard, sha256)
  await putIconObject(c.env, key, content, 'image/svg+xml')
  let thumbKey: string | null = null
  try {
    const thumb = await webpThumbnail(c.env, content, 'image/svg+xml', 96)
    if (thumb) {
      const key96 = iconThumbKey(shard, sha256, 96)
      await putIconObject(c.env, key96, thumb, 'image/webp')
      thumbKey = key96
      const thumb2x = await webpThumbnail(c.env, content, 'image/svg+xml', 192)
      if (thumb2x) await putIconObject(c.env, iconThumbKey(shard, sha256, 192), thumb2x, 'image/webp')
    }
  } catch (error) {
    console.warn('[inkstone] icon thumbnail generation failed:', error)
  }
  await snapshotAssetRevision(c.env.DB, userIdValue, id, `optimize:${mode}`)
  await replaceAssetSvg(c.env.DB, userIdValue, id, {
    sha256, bytes: content.byteLength, r2Key: key, thumbKey, width, height, viewBox,
  })
  return {
    before: optimized.before,
    after: content.byteLength,
    saved: Math.max(0, optimized.before - content.byteLength),
    changed: true,
    asset: await getAsset(c.env.DB, userIdValue, id),
  }
}

developmentIconsRoutes.post('/assets/:id/optimize', async (c) => {
  writeBudget(userId(c))
  const body = await readJson<{ mode?: string }>(c, 16 * 1024).catch(() => ({ mode: 'safe' }))
  const mode = body?.mode === 'aggressive' ? 'aggressive' : 'safe'
  return c.json({ ok: true, data: await optimizeStoredAsset(c, userId(c), c.req.param('id'), mode) })
})

async function deriveStoredAsset(c: { env: Env }, userIdValue: string, id: string, options: SvgTransformOptions) {
  const [row] = await getAssetsByIds(c.env.DB, userIdValue, [id])
  if (!row) throw ApiError.notFound('The icon was not found')
  if (row.format !== 'svg') throw ApiError.badRequest('Only SVG icons can be restyled')
  const settings = await ensureSettings(c.env.DB, userIdValue)
  const object = await getIconObject(c.env, row.r2Key)
  if (!object) throw ApiError.notFound('The icon object was not found')
  const transformed = transformSvgText(await object.text(), settings.maxSvgBytes, options)
  const stored = await storeIconBytes(c, userIdValue, {
    raw: new TextEncoder().encode(transformed),
    mime: 'image/svg+xml',
    filename: `${row.name}-styled.svg`,
    collectionIdRaw: row.collectionId,
    license: row.license,
    sourceUrl: row.sourceUrl,
    providedName: `${row.name}-styled`,
  })
  return stored.result
}

developmentIconsRoutes.post('/assets/:id/derive', async (c) => {
  writeBudget(userId(c))
  const body = IconTransformSchema.parse(await readJson<unknown>(c, 16 * 1024))
  const result = await deriveStoredAsset(c, userId(c), c.req.param('id'), body)
  return c.json({ ok: true, data: result }, result.deduped ? 200 : 201)
})

developmentIconsRoutes.get('/assets/:id/duplicates', async (c) => {
  readBudget(userId(c))
  const uid = userId(c)
  const [current] = await getAssetsByIds(c.env.DB, uid, [c.req.param('id')])
  if (!current) throw ApiError.notFound('The icon was not found')
  const { results: rows } = await c.env.DB.prepare(
    `SELECT id, name, format, width, height, bytes, sha256, view_box, r2_key
       FROM development_icons_assets
      WHERE user_id=?1 AND id<>?2
      ORDER BY created_at DESC LIMIT 200`,
  ).bind(uid, current.id).all<{ id: string; name: string; format: string; width: number | null; height: number | null; bytes: number; sha256: string; view_box: string | null; r2_key: string }>()
  const currentName = current.name.trim().toLowerCase()
  const sameSha: { id: string; name: string; format: string }[] = []
  const sameName: { id: string; name: string; format: string }[] = []
  const similar: { id: string; name: string; format: string }[] = []
  let fingerprint = ''
  if (current.format === 'svg') {
    const currentObject = await getIconObject(c.env, current.r2Key)
    if (currentObject) fingerprint = svgFingerprint(await currentObject.text())
  }
  const candidateSvgs = rows.filter((row) => row.format === 'svg' && row.sha256 !== current.sha256).slice(0, 120)
  const candidatePrints = await Promise.all(candidateSvgs.map(async (row) => {
    try {
      const object = await getIconObject(c.env, row.r2_key)
      return { row, print: object ? svgFingerprint(await object.text()) : '' }
    } catch (error) {
      console.warn('[inkstone] duplicate fingerprint failed:', error)
      return { row, print: '' }
    }
  }))
  const similarIds = new Set<string>()
  for (const item of candidatePrints) {
    if (fingerprint && item.print && svgFingerprintsSimilar(fingerprint, item.print)) {
      similarIds.add(item.row.id)
      similar.push({ id: item.row.id, name: item.row.name, format: item.row.format })
    }
  }
  for (const row of rows) {
    const entry = { id: row.id, name: row.name, format: row.format }
    if (row.sha256 === current.sha256) sameSha.push(entry)
    if (row.name.trim().toLowerCase() === currentName) sameName.push(entry)
  }
  return c.json({ ok: true, data: { sameSha, sameName, similar: similar.slice(0, 40) } })
})

developmentIconsRoutes.get('/assets/:id/revisions', async (c) => {
  readBudget(userId(c))
  return c.json({ ok: true, data: await listAssetRevisions(c.env.DB, userId(c), c.req.param('id')) })
})

developmentIconsRoutes.post('/assets/:id/revisions/:revisionId/restore', async (c) => {
  writeBudget(userId(c))
  await restoreAssetRevision(c.env.DB, userId(c), c.req.param('id'), c.req.param('revisionId'))
  return c.json({ ok: true, data: await getAsset(c.env.DB, userId(c), c.req.param('id')) })
})

developmentIconsRoutes.post('/assets/:id/replace', async (c) => {
  uploadBudget(userId(c))
  const settings = await ensureSettings(c.env.DB, userId(c))
  assertContentLength(c, Math.max(settings.maxSvgBytes, settings.maxRasterBytes) + 128 * 1024)
  const form = await c.req.formData()
  const file = form.get('file')
  if (!(file instanceof File)) throw ApiError.badRequest('A file is required')
  const raw = new Uint8Array(await file.arrayBuffer())
  const optimizeFlag = form.get('optimize')
  const nameFlag = form.get('name')
  const replaced = await replaceStoredAsset(c, userId(c), c.req.param('id'), {
    raw,
    mime: file.type.toLowerCase(),
    filename: file.name,
    optimize: optimizeFlag === '1' || optimizeFlag === 'true',
    providedName: typeof nameFlag === 'string' ? nameFlag : '',
  })
  return c.json({ ok: true, data: replaced })
})

developmentIconsRoutes.get('/trash', async (c) => {
  readBudget(userId(c))
  return c.json({ ok: true, data: await listDeletedAssets(c.env.DB, userId(c)) })
})

developmentIconsRoutes.post('/assets/:id/restore', async (c) => {
  writeBudget(userId(c))
  await restoreDeletedAsset(c.env.DB, userId(c), c.req.param('id'))
  return c.json({ ok: true, data: await getAsset(c.env.DB, userId(c), c.req.param('id')) })
})

developmentIconsRoutes.delete('/trash/:id', async (c) => {
  writeBudget(userId(c))
  const deleted = await purgeDeletedAsset(c.env.DB, userId(c), c.req.param('id'))
  if (!deleted) throw ApiError.notFound('The deleted icon was not found')
  await deleteAssetObjects(c, deleted)
  return c.json({ ok: true, data: { purged: true } })
})

developmentIconsRoutes.delete('/assets/:id', async (c) => {
  writeBudget(userId(c))
  await deleteAsset(c.env.DB, userId(c), c.req.param('id'))
  return c.json({ ok: true, data: { deleted: true } })
})

developmentIconsRoutes.post('/assets/batch', async (c) => {
  batchBudget(userId(c))
  const body = IconBatchSchema.parse(await readJson<unknown>(c, 64 * 1024))
  if (body.action === 'move' && body.collectionId) await assertCollectionOwned(c.env.DB, userId(c), body.collectionId)
  const results: { id: string; ok: boolean; error?: string }[] = []
  for (const id of body.ids) {
    try {
      if (body.action === 'delete') {
        await deleteAsset(c.env.DB, userId(c), id)
      } else if (body.action === 'move') {
        await setAsset(c.env.DB, userId(c), id, { collectionId: body.collectionId })
      } else if (body.action === 'tag') {
        await setAssetTags(c.env.DB, userId(c), id, body.tagIds)
      } else if (body.action === 'meta') {
        const patch: Record<string, unknown> = {}
        if (body.license !== undefined) patch.license = body.license
        if (body.author !== undefined) patch.author = body.author
        if (body.sourceUrl !== undefined) patch.sourceUrl = body.sourceUrl
        await setAsset(c.env.DB, userId(c), id, patch)
      } else if (body.action === 'optimize') {
        await optimizeStoredAsset(c, userId(c), id, body.mode)
      } else if (body.action === 'transform') {
        await deriveStoredAsset(c, userId(c), id, { mode: body.mode, color: body.color, stroke: body.stroke, size: body.size })
      } else {
        await setState(c.env.DB, userId(c), id, {
          favorited: body.action === 'favorite' ? true : body.action === 'unfavorite' ? false : undefined,
          pinned: body.action === 'pin' ? true : body.action === 'unpin' ? false : undefined,
        })
      }
      results.push({ id, ok: true })
    } catch (error) {
      results.push({ id, ok: false, error: error instanceof Error ? error.message : 'Failed' })
    }
  }
  return c.json({ ok: true, data: { results } })
})

developmentIconsRoutes.post('/assets/:id/usage', async (c) => {
  usageBudget(userId(c))
  const body = IconUsageSchema.parse(await readJson<unknown>(c, 8 * 1024))
  const day = new Date().toISOString().slice(0, 10)
  await recordUsage(c.env.DB, userId(c), c.req.param('id'), body.action, day)
  return c.json({ ok: true, data: { recorded: true } })
})

developmentIconsRoutes.get('/suggestions', async (c) => {
  readBudget(userId(c))
  const prefix = (c.req.query('q') ?? '').trim().slice(0, 80)
  const boot = await bootstrap(c.env.DB, userId(c))
  return c.json({ ok: true, data: { suggestions: suggestIconQueries({ prefix, tags: boot.tags.map((tag) => tag.name), limit: 12 }) } })
})

developmentIconsRoutes.get('/stats', async (c) => {
  readBudget(userId(c))
  const rawDays = Number(new URL(c.req.url).searchParams.get('days') ?? 365)
  const days = Number.isFinite(rawDays) ? Math.min(365, Math.max(1, Math.trunc(rawDays))) : 365
  return c.json({ ok: true, data: await stats(c.env.DB, userId(c), days) })
})

developmentIconsRoutes.get('/collections', async (c) => c.json({ ok: true, data: (await bootstrap(c.env.DB, userId(c))).collections }))

developmentIconsRoutes.post('/collections', async (c) => {
  writeBudget(userId(c))
  const body = IconCollectionInputSchema.parse(await readJson<unknown>(c, 32 * 1024))
  return c.json({ ok: true, data: await createCollection(c.env.DB, userId(c), body) }, 201)
})

developmentIconsRoutes.get('/collections/:id/stats', async (c) => c.json({ ok: true, data: await collectionStats(c.env, userId(c), c.req.param('id')) }))

developmentIconsRoutes.patch('/collections/:id', async (c) => {
  writeBudget(userId(c))
  const body = IconCollectionPatchSchema.parse(await readJson<unknown>(c, 32 * 1024))
  await updateCollection(c.env.DB, userId(c), c.req.param('id'), body)
  return c.json({ ok: true, data: { updated: true } })
})

developmentIconsRoutes.delete('/collections/:id', async (c) => {
  writeBudget(userId(c))
  await deleteCollection(c.env.DB, userId(c), c.req.param('id'))
  return c.json({ ok: true, data: { deleted: true } })
})

developmentIconsRoutes.get('/collections/:id/license-report', async (c) => {
  readBudget(userId(c))
  const collectionId = c.req.param('id')
  const found = await c.env.DB.prepare(`SELECT id, name, license FROM development_icons_collections WHERE user_id = ?1 AND id = ?2`).bind(userId(c), collectionId).first<{ id: string; name: string; license: string }>()
  if (!found) throw ApiError.notFound('The collection was not found')
  const { results } = await c.env.DB.prepare(
    `SELECT id, name, license, author, source_url, format FROM development_icons_assets WHERE user_id = ?1 AND collection_id = ?2 AND deleted_at IS NULL ORDER BY name_key, id`,
  ).bind(userId(c), collectionId).all<{ id: string; name: string; license: string; author: string; source_url: string; format: string }>()
  const groups = new Map<string, number>()
  for (const row of results) {
    const key = row.license.trim() || 'UNLICENSED'
    groups.set(key, (groups.get(key) ?? 0) + 1)
  }
  return c.json({
    ok: true,
    data: {
      collection: { id: found.id, name: found.name, license: found.license },
      total: results.length,
      unlicensed: results.filter((row) => !row.license.trim()).length,
      licenses: [...groups.entries()].map(([license, count]) => ({ license, count })).sort((a, b) => b.count - a.count),
      assets: results.map((row) => ({ id: row.id, name: row.name, format: row.format, license: row.license, author: row.author, sourceUrl: row.source_url })),
    },
  })
})

developmentIconsRoutes.post('/collections/:id/shares', async (c) => {
  writeBudget(userId(c))
  const body = IconShareCreateSchema.parse(await readJson<unknown>(c, 16 * 1024))
  const created = await createCollectionShare(c.env.DB, userId(c), c.req.param('id'), body)
  const url = `${new URL(c.req.url).origin}/api/development/icons/share/${created.token}`
  return c.json({ ok: true, data: { share: created.share, token: created.token, url } }, 201)
})

developmentIconsRoutes.get('/shares', async (c) => {
  readBudget(userId(c))
  return c.json({ ok: true, data: await listCollectionShares(c.env.DB, userId(c)) })
})

developmentIconsRoutes.delete('/shares/:id', async (c) => {
  writeBudget(userId(c))
  await deleteCollectionShare(c.env.DB, userId(c), c.req.param('id'))
  return c.json({ ok: true, data: { deleted: true } })
})

developmentIconsRoutes.get('/openapi.json', async (c) => {
  readBudget(userId(c))
  return c.json(buildIconsOpenApi(new URL(c.req.url).origin))
})

developmentIconsRoutes.get('/tokens', async (c) => {
  readBudget(userId(c))
  return c.json({ ok: true, data: await listIconTokens(c.env.DB, userId(c)) })
})

developmentIconsRoutes.post('/tokens', async (c) => {
  writeBudget(userId(c))
  const body = IconTokenCreateSchema.parse(await readJson<unknown>(c, 8 * 1024))
  return c.json({ ok: true, data: await createIconToken(c.env.DB, userId(c), body.name) }, 201)
})

developmentIconsRoutes.delete('/tokens/:id', async (c) => {
  writeBudget(userId(c))
  await revokeIconToken(c.env.DB, userId(c), c.req.param('id'))
  return c.json({ ok: true, data: { revoked: true } })
})

developmentIconsRoutes.get('/tags', async (c) => c.json({ ok: true, data: (await bootstrap(c.env.DB, userId(c))).tags }))

developmentIconsRoutes.post('/tags', async (c) => {
  writeBudget(userId(c))
  const body = IconTagInputSchema.parse(await readJson<unknown>(c, 16 * 1024))
  return c.json({ ok: true, data: await createTag(c.env.DB, userId(c), body) }, 201)
})

developmentIconsRoutes.patch('/tags/:id', async (c) => {
  writeBudget(userId(c))
  const body = IconTagPatchSchema.parse(await readJson<unknown>(c, 16 * 1024))
  await updateTag(c.env.DB, userId(c), c.req.param('id'), body)
  return c.json({ ok: true, data: { updated: true } })
})

developmentIconsRoutes.delete('/tags/:id', async (c) => {
  writeBudget(userId(c))
  await deleteTag(c.env.DB, userId(c), c.req.param('id'))
  return c.json({ ok: true, data: { deleted: true } })
})

developmentIconsRoutes.get('/settings', async (c) => c.json({ ok: true, data: { settings: await ensureSettings(c.env.DB, userId(c)), limits: await ensureLimits(c.env.DB), usage: await usageFor(c.env.DB, userId(c)) } }))

developmentIconsRoutes.patch('/settings', async (c) => {
  writeBudget(userId(c))
  const body = IconSettingsPatchSchema.parse(await readJson<unknown>(c, 16 * 1024))
  return c.json({ ok: true, data: await updateSettings(c.env.DB, userId(c), body) })
})

developmentIconsRoutes.patch('/settings/global', async (c) => {
  if (!isOwner(c)) throw ApiError.forbidden('Only the owner can change deployment limits')
  writeBudget(userId(c))
  const body = IconLimitsPatchSchema.parse(await readJson<unknown>(c, 16 * 1024))
  return c.json({ ok: true, data: await updateLimits(c.env.DB, body) })
})

developmentIconsRoutes.get('/jobs', async (c) => c.json({ ok: true, data: await listJobs(c.env.DB, userId(c)) }))

developmentIconsRoutes.post('/jobs', async (c) => {
  const body = IconJobCreateSchema.parse(await readJson<unknown>(c, 64 * 1024))
  jobBudget(userId(c))
  const execution = iconQueueAvailable(c.env) ? 'queue' : 'browser'
  const job = await createJob(c.env.DB, userId(c), body.assetIds, body.options, execution)
  if (execution === 'queue') await enqueueIconJob(c.env, userId(c), job.id)
  return c.json({ ok: true, data: job }, 202)
})

developmentIconsRoutes.get('/jobs/:id', async (c) => c.json({ ok: true, data: await getJob(c.env.DB, userId(c), c.req.param('id')) }))

developmentIconsRoutes.get('/jobs/:id/items', async (c) => c.json({ ok: true, data: await getJobItems(c.env.DB, userId(c), c.req.param('id')) }))

developmentIconsRoutes.post('/jobs/:id/heartbeat', async (c) => {
  writeBudget(userId(c))
  const status = await heartbeatJob(c.env.DB, userId(c), c.req.param('id'))
  return c.json({ ok: true, data: { status } })
})

developmentIconsRoutes.post('/jobs/:id/cancel', async (c) => {
  writeBudget(userId(c))
  await requestJobCancel(c.env.DB, userId(c), c.req.param('id'))
  return c.json({ ok: true, data: { canceled: true } })
})

developmentIconsRoutes.post('/jobs/:id/retry', async (c) => {
  writeBudget(userId(c))
  const job = await getJob(c.env.DB, userId(c), c.req.param('id'))
  await resetJobForRetry(c.env.DB, userId(c), job.id)
  if (job.mode === 'queue') await enqueueIconJob(c.env, userId(c), job.id)
  return c.json({ ok: true, data: { queued: true, mode: job.mode } })
})

developmentIconsRoutes.get('/jobs/:id/manifest', async (c) => {
  const job = await getJob(c.env.DB, userId(c), c.req.param('id'))
  const outputs = await jobOutputRows(c.env.DB, userId(c), job.id)
  return c.json({
    ok: true,
    data: {
      job,
      items: await getJobItems(c.env.DB, userId(c), job.id),
      files: outputs.map((row) => ({ name: row.name, bytes: row.bytes, url: publicObjectUrl(row.r2Key) })),
    },
  })
})

developmentIconsRoutes.post('/jobs/:id/finish', async (c) => {
  writeBudget(userId(c))
  const status = await finalizeBrowserJob(c.env, userId(c), c.req.param('id'))
  return c.json({ ok: true, data: { status, job: await getJob(c.env.DB, userId(c), c.req.param('id')) } })
})

developmentIconsRoutes.post('/jobs/:id/items/:assetId/outputs', async (c) => {
  uploadBudget(userId(c))
  assertContentLength(c, 8 * 1024 * 1024)
  const job = await getJob(c.env.DB, userId(c), c.req.param('id'))
  const form = await c.req.formData()
  const data = await uploadJobOutputs(c.env, userId(c), job, c.req.param('assetId'), form)
  return c.json({ ok: true, data })
})

developmentIconsRoutes.post('/jobs/:id/sprite', async (c) => {
  uploadBudget(userId(c))
  assertContentLength(c, 16 * 1024 * 1024)
  const job = await getJob(c.env.DB, userId(c), c.req.param('id'))
  const form = await c.req.formData()
  const data = await uploadSpriteOutputs(c.env, userId(c), job, form)
  return c.json({ ok: true, data })
})

developmentIconsRoutes.get('/exports', async (c) => c.json({ ok: true, data: await listExports(c.env.DB, userId(c)) }))

function safeName(name: string, fallback: string): string {
  return name.replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || fallback
}

developmentIconsRoutes.get('/presets', async (c) => {
  readBudget(userId(c))
  return c.json({ ok: true, data: await listExportPresets(c.env.DB, userId(c)) })
})

developmentIconsRoutes.post('/presets', async (c) => {
  writeBudget(userId(c))
  const body = IconExportPresetCreateSchema.parse(await readJson<unknown>(c, 32 * 1024))
  return c.json({ ok: true, data: await createExportPreset(c.env.DB, userId(c), body) }, 201)
})

developmentIconsRoutes.delete('/presets/:id', async (c) => {
  writeBudget(userId(c))
  await deleteExportPreset(c.env.DB, userId(c), c.req.param('id'))
  return c.json({ ok: true, data: { deleted: true } })
})

developmentIconsRoutes.post('/exports', async (c) => {
  exportBudget(userId(c))
  const body = IconExportCreateSchema.parse(await readJson<unknown>(c, 64 * 1024))
  const uniqueIds = [...new Set(body.assetIds)]
  if (uniqueIds.length > ICON_EXPORT_MAX_ITEMS) throw ApiError.badRequest('The batch limit was exceeded')
  const assets = await getAssetsByIds(c.env.DB, userId(c), uniqueIds)
  if (assets.length !== uniqueIds.length) throw ApiError.notFound('Some icons were not found for the export')
  const isArtifactFormat = body.format === 'png' || body.format === 'ico' || body.format === 'sprite_svg' || body.format === 'sprite_png'
  if (!isArtifactFormat && body.options) throw ApiError.badRequest('The export format does not accept options')
  const options = body.options ?? defaultOptionsFor(body.format)
  if (isArtifactFormat && options.kind !== body.format) throw ApiError.badRequest('The export options do not match the format')
  const usage = await usageFor(c.env.DB, userId(c))
  const exportId = newId()
  const shard = await userShard(userId(c))
  const files: Record<string, Uint8Array> = {}
  let bytes: Uint8Array
  let extension: string = body.format
  let contentType = 'application/octet-stream'
  const licenses = { generatedAt: new Date().toISOString(), assets: assets.map((asset) => ({ id: asset.id, name: asset.name, license: asset.license, author: asset.author, sourceUrl: asset.sourceUrl })) }

  if (body.format === 'css_mask' || body.format === 'data_urls') {
    const usedNames = new Set<string>()
    const entries: { id: string; name: string; dataUrl?: string; file?: string }[] = []
    const cssRules: string[] = []
    for (const asset of assets) {
      const object = await getIconObject(c.env, asset.r2Key)
      if (!object) continue
      const content = new Uint8Array(await object.arrayBuffer())
      const base = safeName(asset.name, asset.id)
      let file = base
      let counter = 2
      while (usedNames.has(file)) file = `${base}-${counter++}`
      usedNames.add(file)
      const filename = asset.format === 'svg' ? `${file}.svg` : `${file}.${asset.format}`
      const dataUrl = `data:${asset.mime};base64,${toBase64(content)}`
      if (body.format === 'css_mask') {
        if (asset.format !== 'svg') continue
        files[`icons/${filename}`] = content
        cssRules.push(`.icon-${file} { display: inline-block; width: 1em; height: 1em; background-color: currentColor; -webkit-mask: url("./icons/${filename}") center / contain no-repeat; mask: url("./icons/${filename}") center / contain no-repeat; }`)
        entries.push({ id: asset.id, name: asset.name, file: `icons/${filename}` })
      } else {
        entries.push({ id: asset.id, name: asset.name, dataUrl })
      }
    }
    if (!entries.length) throw ApiError.badRequest('The export contains no supported icons')
    if (body.format === 'css_mask') files['icons.css'] = new TextEncoder().encode(cssRules.join('\n'))
    else {
      files['data-urls.json'] = new TextEncoder().encode(JSON.stringify(entries, null, 2))
      files['data-urls.md'] = new TextEncoder().encode(['| Name | Data URL |', '| --- | --- |', ...entries.map((entry) => `| ${entry.name.replace(/\|/g, '\\|')} | \`${entry.dataUrl}\` |`)].join('\n'))
    }
    files['manifest.json'] = new TextEncoder().encode(JSON.stringify({ generatedAt: new Date().toISOString(), format: body.format, entries }, null, 2))
    files['LICENSES.json'] = new TextEncoder().encode(JSON.stringify(licenses, null, 2))
    bytes = zipSync(files)
    extension = 'zip'
    contentType = 'application/zip'
  } else if (body.format === 'licenses') {
    const escapeCsv = (value: string): string => /[",\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
    const rows = ['id,name,license,author,sourceUrl', ...assets.map((asset) => [asset.id, asset.name, asset.license, asset.author, asset.sourceUrl].map(escapeCsv).join(','))]
    files['LICENSES.csv'] = new TextEncoder().encode(rows.join('\n'))
    files['LICENSES.json'] = new TextEncoder().encode(JSON.stringify(licenses, null, 2))
    bytes = zipSync(files)
    extension = 'zip'
    contentType = 'application/zip'
  } else if (body.format === 'pdf') {
    const pages: { width: number; height: number; rgba: Uint8Array }[] = []
    for (const asset of assets) {
      if (asset.format !== 'svg') continue
      const object = await getIconObject(c.env, asset.r2Key)
      if (!object) continue
      const pixels = await rasterizeSvgPixels(await object.text(), 512)
      pages.push({ width: pixels.width, height: pixels.height, rgba: pixels.rgba })
    }
    if (!pages.length) throw ApiError.badRequest('PDF export requires SVG icons')
    bytes = await buildIconsPdf(pages)
    extension = 'pdf'
    contentType = 'application/pdf'
  } else if (body.format === 'webp' || body.format === 'avif') {
    const mime = body.format === 'webp' ? 'image/webp' : 'image/avif'
    const entries: { id: string; name: string; file: string }[] = []
    const usedNames = new Set<string>()
    for (const asset of assets) {
      const png = await renderAssetPng(c.env, asset, 256)
      const encoded = await encodeRaster(c.env, png, 256, mime)
      if (!encoded) throw ApiError.badRequest(`${body.format.toUpperCase()} export requires the Cloudflare Images binding`)
      const base = safeName(asset.name, asset.id)
      let file = base
      let counter = 2
      while (usedNames.has(file)) file = `${base}-${counter++}`
      usedNames.add(file)
      files[`${file}.${body.format}`] = encoded
      entries.push({ id: asset.id, name: asset.name, file: `${file}.${body.format}` })
    }
    files['manifest.json'] = new TextEncoder().encode(JSON.stringify({ generatedAt: new Date().toISOString(), format: body.format, entries }, null, 2))
    files['LICENSES.json'] = new TextEncoder().encode(JSON.stringify(licenses, null, 2))
    bytes = zipSync(files)
    extension = 'zip'
    contentType = 'application/zip'
  } else if (body.format === 'icns') {
    const entries: { id: string; name: string; file: string }[] = []
    const usedNames = new Set<string>()
    const types = [
      { size: 16, type: 'icp4' },
      { size: 32, type: 'icp5' },
      { size: 64, type: 'icp6' },
      { size: 128, type: 'ic07' },
      { size: 256, type: 'ic08' },
      { size: 512, type: 'ic09' },
    ] as const
    for (const asset of assets) {
      const images = await Promise.all(types.map(async (entry) => ({ type: entry.type, png: await renderAssetPng(c.env, asset, entry.size) })))
      const base = safeName(asset.name, asset.id)
      let file = base
      let counter = 2
      while (usedNames.has(file)) file = `${base}-${counter++}`
      usedNames.add(file)
      files[`${file}.icns`] = buildIcns(images)
      entries.push({ id: asset.id, name: asset.name, file: `${file}.icns` })
    }
    files['manifest.json'] = new TextEncoder().encode(JSON.stringify({ generatedAt: new Date().toISOString(), format: body.format, entries }, null, 2))
    files['LICENSES.json'] = new TextEncoder().encode(JSON.stringify(licenses, null, 2))
    bytes = zipSync(files)
    extension = 'zip'
    contentType = 'application/zip'
  } else if (body.format === 'android_vector') {
    const entries: { id: string; name: string; file: string }[] = []
    const usedNames = new Set<string>()
    for (const asset of assets) {
      if (asset.format !== 'svg') continue
      const object = await getIconObject(c.env, asset.r2Key)
      if (!object) continue
      let vector: string
      try {
        vector = svgToAndroidVector(await object.text())
      } catch {
        continue
      }
      const base = safeName(asset.name, asset.id)
      let file = base
      let counter = 2
      while (usedNames.has(file)) file = `${base}-${counter++}`
      usedNames.add(file)
      files[`res/drawable/${file}.xml`] = new TextEncoder().encode(vector)
      entries.push({ id: asset.id, name: asset.name, file: `res/drawable/${file}.xml` })
    }
    if (!entries.length) throw ApiError.badRequest('Android Vector export requires SVG icons')
    files['manifest.json'] = new TextEncoder().encode(JSON.stringify({ generatedAt: new Date().toISOString(), format: body.format, entries }, null, 2))
    files['LICENSES.json'] = new TextEncoder().encode(JSON.stringify(licenses, null, 2))
    bytes = zipSync(files)
    extension = 'zip'
    contentType = 'application/zip'
  } else if (body.format === 'xcode_image_set') {
    const entries: { id: string; name: string; files: string[] }[] = []
    const usedNames = new Set<string>()
    for (const asset of assets) {
      const sizes = [24, 48, 72]
      const rendered = await Promise.all(sizes.map((size) => renderAssetPng(c.env, asset, size)))
      const base = safeName(asset.name, asset.id)
      let folder = base
      let counter = 2
      while (usedNames.has(folder)) folder = `${base}-${counter++}`
      usedNames.add(folder)
      const names = sizes.map((size) => `${folder}.imageset/icon-${size}.png`)
      sizes.forEach((size, index) => {
        files[`${folder}.imageset/icon-${size}.png`] = rendered[index]!
      })
      files[`${folder}.imageset/Contents.json`] = new TextEncoder().encode(xcodeContentsJson([
        { filename: 'icon-24.png', scale: '1x' },
        { filename: 'icon-48.png', scale: '2x' },
        { filename: 'icon-72.png', scale: '3x' },
      ]))
      entries.push({ id: asset.id, name: asset.name, files: names })
    }
    if (!entries.length) throw ApiError.badRequest('Xcode Image Set export requires renderable icons')
    files['manifest.json'] = new TextEncoder().encode(JSON.stringify({ generatedAt: new Date().toISOString(), format: body.format, entries }, null, 2))
    files['LICENSES.json'] = new TextEncoder().encode(JSON.stringify(licenses, null, 2))
    bytes = zipSync(files)
    extension = 'zip'
    contentType = 'application/zip'
  } else if (body.format === 'framework') {
    const framework = body.framework ?? 'react'
    const entries: { id: string; name: string; viewBox: string; body: string; license: string; sourceUrl: string }[] = []
    for (const asset of assets) {
      if (asset.format !== 'svg') continue
      const object = await getIconObject(c.env, asset.r2Key)
      if (!object) continue
      const markup = extractSvgMarkup(await object.text())
      entries.push({ id: asset.id, name: asset.name, viewBox: markup.viewBox, body: markup.body, license: asset.license, sourceUrl: asset.sourceUrl })
    }
    if (!entries.length) throw ApiError.badRequest('Framework export requires SVG icons')
    const generated = buildFrameworkFiles(framework, entries, new Date().toISOString())
    for (const [path, textContent] of Object.entries(generated)) files[path] = new TextEncoder().encode(textContent)
    files['manifest.json'] = new TextEncoder().encode(JSON.stringify({ generatedAt: new Date().toISOString(), format: body.format, framework, assets: entries.map((entry) => entry.id) }, null, 2))
    bytes = zipSync(files)
    extension = 'zip'
    contentType = 'application/zip'
  } else if (body.format === 'svg' || body.format === 'zip') {
    for (const asset of assets) {
      const object = await getIconObject(c.env, asset.r2Key)
      if (!object) continue
      files[`${safeName(asset.name, asset.id)}.${asset.format}`] = new Uint8Array(await object.arrayBuffer())
    }
    if (body.format === 'svg' && assets.length === 1) {
      const asset = assets[0]!
      const object = await getIconObject(c.env, asset.r2Key)
      if (!object) throw ApiError.notFound('The icon object was not found')
      bytes = new Uint8Array(await object.arrayBuffer())
      extension = asset.format
      contentType = asset.format === 'svg' ? 'image/svg+xml' : asset.format === 'jpg' ? 'image/jpeg' : `image/${asset.format}`
    } else {
      files['manifest.json'] = new TextEncoder().encode(JSON.stringify({ generatedAt: new Date().toISOString(), assets: assets.map((asset) => ({ id: asset.id, name: asset.name, format: asset.format })) }, null, 2))
      files['LICENSES.json'] = new TextEncoder().encode(JSON.stringify(licenses, null, 2))
      bytes = zipSync(files)
      extension = 'zip'
      contentType = 'application/zip'
    }
  } else {
    const artifacts = await buildExportArtifacts(c.env, userId(c), assets, options)
    if ((body.format === 'png' || body.format === 'ico') && artifacts.files.length === 1) {
      bytes = artifacts.files[0]!.bytes
      extension = body.format === 'png' ? 'png' : 'ico'
      contentType = artifacts.files[0]!.contentType
    } else {
      for (const artifact of artifacts.files) {
        const asset = assets.find((entry) => Object.values(artifacts.perAsset[entry.id] ?? {}).includes(publicObjectUrl(artifact.key)))
        const folder = body.format === 'png' ? 'png' : body.format === 'ico' ? 'ico' : 'sprite'
        files[`${folder}/${asset ? safeName(asset.name, asset.id) : artifact.name}.${extensionFor(artifact.contentType)}`] = artifact.bytes
      }
      files['manifest.json'] = new TextEncoder().encode(JSON.stringify({ generatedAt: new Date().toISOString(), format: body.format, options, shared: artifacts.shared, assets: artifacts.perAsset }, null, 2))
      files['LICENSES.json'] = new TextEncoder().encode(JSON.stringify(licenses, null, 2))
      bytes = zipSync(files)
      extension = 'zip'
      contentType = 'application/zip'
    }
  }

  if (Object.keys(files).length > ICON_EXPORT_MAX_ITEMS * 8 + 16) throw new ApiError(413, 'icons_file_too_large', 'The export contains too many files')
  if (bytes.byteLength > ICON_EXPORT_MAX_BYTES) throw new ApiError(413, 'icons_file_too_large', 'The export exceeds the size limit')
  if (usage.usedBytes + bytes.byteLength > usage.quotaBytes) {
    throw new ApiError(413, 'icons_quota_exceeded', 'The icon storage quota is exceeded')
  }
  const key = `development/icons/${body.format}/u${shard}/${exportId}.${extension}`
  await putIconObject(c.env, key, bytes, contentType, 'private, no-store')
  const data: IconExport = await createExportRow(c.env.DB, userId(c), {
    format: body.format,
    filename: `icons-${exportId}.${extension}`,
    r2Key: key,
    bytes: bytes.byteLength,
    assetCount: assets.length,
    expiresAt: Date.now() + ICON_EXPORT_TTL_MS,
  })
  return c.json({ ok: true, data }, 201)
})

function extensionFor(contentType: string): string {
  if (contentType === 'image/png') return 'png'
  if (contentType === 'image/x-icon') return 'ico'
  if (contentType === 'image/svg+xml') return 'svg'
  if (contentType === 'text/css') return 'css'
  if (contentType === 'text/x-scss') return 'scss'
  if (contentType === 'application/json') return 'json'
  return 'bin'
}

function defaultOptionsFor(format: string): IconJobOptions {
  if (format === 'png') return { kind: 'png', sizes: [24, 48, 96, 192, 512] }
  if (format === 'ico') return { kind: 'ico', sizes: [16, 32, 48, 256] }
  if (format === 'sprite_svg') return { kind: 'sprite_svg', padding: 2 }
  return { kind: 'sprite_png', padding: 2, scales: [1], scss: false }
}

developmentIconsRoutes.get('/exports/:id/download', async (c) => {
  const row = await findExportDownload(c.env.DB, userId(c), c.req.param('id'))
  if (!row) throw new ApiError(404, 'icons_export_expired', 'The export was not found')
  if (row.expires_at < Date.now()) throw new ApiError(404, 'icons_export_expired', 'The export has expired')
  const object = await getIconObject(c.env, row.r2_key)
  if (!object) throw new ApiError(404, 'icons_not_found', 'The export object was not found')
  const headers = new Headers()
  headers.set('Content-Type', object.httpMetadata?.contentType ?? 'application/octet-stream')
  headers.set('Content-Disposition', `attachment; filename="${row.filename.replace(/[^\w.-]+/g, '')}"`)
  headers.set('Cache-Control', 'private, no-store')
  headers.set('X-Content-Type-Options', 'nosniff')
  headers.set('Content-Security-Policy', "default-src 'none'; sandbox")
  return new Response(object.body, { headers })
})

developmentIconsRoutes.post('/imports/iconify/search', async (c) => {
  importBudget(userId(c))
  assertContentLength(c, 8 * 1024)
  const body = IconIconifySearchSchema.parse(await readJson<unknown>(c, 8 * 1024))
  return c.json({ ok: true, data: await searchIconify(c.env, body.query, body.prefix, body.limit) })
})

developmentIconsRoutes.post('/imports/iconify/pick', async (c) => {
  importBudget(userId(c))
  assertContentLength(c, 16 * 1024)
  const body = IconIconifyPickSchema.parse(await readJson<unknown>(c, 16 * 1024))
  return c.json({ ok: true, data: await pickIconifyIcons(c, userId(c), body) })
})

developmentIconsRoutes.get('/imports', async (c) => c.json({ ok: true, data: await listImports(c.env.DB, userId(c)) }))

developmentIconsRoutes.post('/imports/bulk', async (c) => {
  importBudget(userId(c))
  const body = IconBulkImportSchema.parse(await readJson<unknown>(c, 4 * 1024))
  try {
    return c.json({ ok: true, data: await createBulkImport(c.env, userId(c), body.prefix, body.mode) }, 201)
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw new ApiError(422, 'icons_import_incomplete', error instanceof Error ? error.message : 'The import could not start')
  }
})

developmentIconsRoutes.post('/imports/:id/step', async (c) => {
  importStepBudget(userId(c))
  return c.json({ ok: true, data: await stepBulkImport(c.env, userId(c), c.req.param('id')) })
})

developmentIconsRoutes.post('/imports/:id/cancel', async (c) => {
  writeBudget(userId(c))
  await cancelBulkImport(c.env, userId(c), c.req.param('id'))
  return c.json({ ok: true, data: null })
})

developmentIconsRoutes.get('/imports/:id/items', async (c) => {
  const status = c.req.query('status')
  if (status !== 'failed') throw ApiError.badRequest('Only failed import items can be listed')
  const limitRaw = Number(c.req.query('limit') ?? 50)
  const limit = Number.isFinite(limitRaw) ? Math.min(200, Math.max(1, Math.trunc(limitRaw))) : 50
  return c.json({ ok: true, data: await failedItems(c.env, userId(c), c.req.param('id'), limit) })
})

developmentIconsRoutes.get('/imports/:id', async (c) => {
  const found = await getBulkImport(c.env, userId(c), c.req.param('id'))
  if (!found) throw new ApiError(404, 'icons_not_found', 'The import was not found')
  return c.json({ ok: true, data: found })
})

developmentIconsRoutes.post('/maintenance/reconcile', async (c) => {
  if (!isOwner(c)) throw ApiError.forbidden('Only the owner can run reconciliation')
  writeBudget(userId(c))
  const body = await readJson<{ limit?: number }>(c, 4 * 1024).catch(() => ({}) as { limit?: number })
  const rawLimit = Number(body.limit ?? 2000)
  const limit = Number.isFinite(rawLimit) ? Math.min(5000, Math.max(1, Math.trunc(rawLimit))) : 2000
  return c.json({ ok: true, data: await reconcileIconObjects(c.env, limit) })
})

developmentIconsRoutes.post('/maintenance/trash', async (c) => {
  if (!isOwner(c)) throw ApiError.forbidden('Only the owner can purge the trash')
  writeBudget(userId(c))
  const removed = await purgeExpiredTrash(c.env.DB, userId(c), Date.now() - 30 * 24 * 60 * 60 * 1000)
  for (const item of removed) await deleteAssetObjects(c, item)
  return c.json({ ok: true, data: { purged: removed.length } })
})

developmentIconsRoutes.post('/maintenance/thumbnails', async (c) => {
  if (!isOwner(c)) throw ApiError.forbidden('Only the owner can backfill thumbnails')
  writeBudget(userId(c))
  const body = await readJson<{ limit?: number }>(c, 4 * 1024).catch(() => ({}) as { limit?: number })
  const rawLimit = Number(body.limit ?? 50)
  const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(1, Math.trunc(rawLimit))) : 50
  const rowsToDo = await listAssetsMissingThumb(c.env.DB, limit)
  let processed = 0
  let failed = 0
  for (let index = 0; index < rowsToDo.length; index += 8) {
    const slice = rowsToDo.slice(index, index + 8)
    const results = await Promise.all(slice.map(async (row) => {
      try {
        const shard = await userShard(row.userId)
        const key = iconThumbKey(shard, row.sha256, 96)
        const existing = await getIconObject(c.env, key)
        if (existing) {
          await setAssetThumbKey(c.env.DB, row.userId, row.id, key)
          return true
        }
        const object = await getIconObject(c.env, row.r2_key)
        if (!object) throw new Error('missing object')
        const bytes = new Uint8Array(await object.arrayBuffer())
        const thumb = await webpThumbnail(c.env, bytes, row.mime, 96)
        if (!thumb) throw new Error('thumbnail unavailable')
        await putIconObject(c.env, key, thumb, 'image/webp')
        const thumb2x = await webpThumbnail(c.env, bytes, row.mime, 192)
        if (thumb2x) await putIconObject(c.env, iconThumbKey(shard, row.sha256, 192), thumb2x, 'image/webp')
        await setAssetThumbKey(c.env.DB, row.userId, row.id, key)
        return true
      } catch {
        return false
      }
    }))
    for (const ok of results) {
      if (ok) processed += 1
      else failed += 1
    }
  }
  return c.json({ ok: true, data: { processed, failed, remaining: Math.max(0, rowsToDo.length - processed - failed) } })
})