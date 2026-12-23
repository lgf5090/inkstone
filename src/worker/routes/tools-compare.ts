/**
 * Compare tool API (`/api/tools/compare/*`).
 *
 * Uploads land in R2 under `tools/compare/<kind>/<user>/<assetId>` and only the metadata goes to D1,
 * so listing projects never reads bytes. Every route is scoped by the signed-in reader; the public
 * share surface lives in `tools-compare-public.ts` and takes the slug as its only grant.
 */
import { Hono, type Context } from 'hono'
import type { z } from 'zod'
import {
  AssetKindSchema,
  CreateProjectSchema,
  DirManifestSchema,
  ListProjectsQuerySchema,
  RunSchema,
  ShareRequestSchema,
  StatsQuerySchema,
  UpdateProjectSchema,
  assetLimit,
  mimeAllowed,
  normalizeMime,
  optionsFitsStorage,
  summaryFitsStorage,
} from '@shared/tools/compare/schemas'
import { TEXT_ENCODINGS } from '@shared/tools/compare/encoding'
import { PROJECT_LIMITS } from '@shared/tools/compare/types'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { sha256Hex } from '../lib/encoding'
import { contentDisposition } from '../lib/http-range'
import { createMinuteBudget } from '../lib/rate-limit'
import { newSlug } from '../lib/id'
import { requireAuth } from '../middleware/auth'
import { CompareStore } from '../tools/compare/store'
import { compareR2Key } from '../tools/compare/r2'

export const toolsCompareRoutes = new Hono<AppBindings>()

toolsCompareRoutes.use('*', requireAuth)

function getUserId(c: Context<AppBindings>): string {
  const user = c.get('user')
  const userId = user?.id || c.get('userId')
  if (!userId) throw ApiError.unauthenticated()
  return userId
}

function getStore(c: Context<AppBindings>): CompareStore {
  return new CompareStore(c.env.DB, getUserId(c))
}

async function parseBody<T>(c: Context<AppBindings>, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown
  try {
    raw = await c.req.json()
  } catch {
    throw ApiError.badRequest('Invalid JSON body')
  }
  const result = schema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw ApiError.badRequest(issue ? `${issue.path.join('.')}: ${issue.message}` : 'Validation failed')
  }
  return result.data
}

function parseQuery<T>(c: Context<AppBindings>, schema: z.ZodType<T>): T {
  const raw: Record<string, string> = {}
  for (const [key, value] of new URL(c.req.url).searchParams) raw[key] = value
  const result = schema.safeParse(raw)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw ApiError.badRequest(issue ? `${issue.path.join('.')}: ${issue.message}` : 'Invalid query')
  }
  return result.data
}

const uploadBudget = createMinuteBudget(30, 'Too many uploads in one minute, try again shortly')
const writeBudget = createMinuteBudget(60, 'Too many changes in one minute, try again shortly')
const runBudget = createMinuteBudget(60, 'Too many recorded comparisons in one minute, try again shortly')

/** Types a browser may render in place from our origin; anything else downloads as octet-stream. */
const INLINE_MIMES = new Set([
  'text/plain', 'text/markdown', 'application/json', 'application/xml',
  'image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif',
])
const BINARY_DOWNLOAD_MIME = 'application/octet-stream'

function r2(c: Context<AppBindings>): R2Bucket {
  if (!c.env.FILES) throw new ApiError(503, 'storage_unavailable', 'R2 storage is not configured')
  return c.env.FILES
}

/** A manifest is the one upload that is JSON rather than a file the reader picked directly. */
function assertManifest(text: string): void {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw ApiError.badRequest('The directory manifest is not valid JSON')
  }
  const result = DirManifestSchema.safeParse(parsed)
  if (!result.success) {
    const issue = result.error.issues[0]
    throw ApiError.badRequest(issue ? `Manifest: ${issue.path.join('.')} ${issue.message}` : 'The directory manifest is malformed')
  }
}

toolsCompareRoutes.post('/assets', async (c) => {
  const userId = getUserId(c)
  uploadBudget(userId)
  const contentType = c.req.header('Content-Type') ?? ''
  if (!/^multipart\/form-data/i.test(contentType)) {
    throw ApiError.badRequest('An upload has to be multipart/form-data')
  }
  const form = await c.req.formData()
  const kindResult = AssetKindSchema.safeParse(form.get('kind'))
  if (!kindResult.success) throw ApiError.badRequest('Unknown comparison kind')
  const kind = kindResult.data
  const file = form.get('file')
  if (!(file instanceof File)) throw ApiError.badRequest('No file uploaded')
  const limit = assetLimit(kind)
  if (file.size > limit) throw ApiError.tooLarge(`The file exceeds the ${Math.round(limit / 1024 / 1024)} MB limit for this kind`)
  if (file.size === 0) throw ApiError.badRequest('The file is empty')

  const mime = normalizeMime(file.type || 'application/octet-stream') || 'application/octet-stream'
  if (!mimeAllowed(kind, mime)) throw ApiError.badRequest(`This file type cannot be compared as ${kind}`)
  const bytes = new Uint8Array(await file.arrayBuffer())

  let encoding: string | null = null
  if (kind === 'text') {
    const declared = form.get('encoding')
    if (typeof declared === 'string' && (TEXT_ENCODINGS as readonly string[]).includes(declared)) encoding = declared
  }
  if (kind === 'dir') {
    let text: string
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(bytes)
    } catch {
      throw ApiError.badRequest('The directory manifest must be UTF-8 JSON')
    }
    assertManifest(text)
  }

  const assetId = crypto.randomUUID().replace(/-/g, '').slice(0, 24)
  const filename = (file.name || 'file').slice(0, 255)
  const key = compareR2Key(kind, userId, assetId, filename)
  const store = getStore(c)
  const stored = await store.createAsset({
    id: assetId,
    kind,
    filename,
    mime,
    size: bytes.byteLength,
    encoding,
    sha256: await sha256Hex(bytes),
    r2Key: key,
  })
  try {
    await r2(c).put(key, bytes, { httpMetadata: { contentType: mime } })
  } catch (err) {
    // Without bytes in R2 the metadata row would be a dangling asset; drop it before surfacing the error.
    await store.deleteAsset(assetId).catch(() => undefined)
    throw err
  }
  const { r2_key: _r2Key, ...data } = stored
  void _r2Key
  return c.json({ ok: true, data })
})

toolsCompareRoutes.get('/assets/:id/content', async (c) => {
  const asset = await getStore(c).getAsset(c.req.param('id'))
  if (!asset) throw ApiError.notFound('Attachment not found')
  const object = await r2(c).get(asset.r2_key)
  if (!object) throw ApiError.notFound('Attachment content is missing')
  const contentType = INLINE_MIMES.has(asset.mime) ? asset.mime : BINARY_DOWNLOAD_MIME
  return new Response(object.body, {
    headers: {
      'Content-Type': contentType,
      'Content-Length': String(object.size),
      'Content-Disposition': contentDisposition(contentType, asset.filename),
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox",
    },
  })
})

toolsCompareRoutes.get('/projects', async (c) => {
  const query = parseQuery(c, ListProjectsQuerySchema)
  const data = await getStore(c).listProjects({
    limit: query.limit ?? 20,
    offset: query.offset ?? 0,
    kind: query.kind ?? null,
    search: query.search?.trim() || null,
  })
  return c.json({ ok: true, data })
})

toolsCompareRoutes.post('/projects', async (c) => {
  writeBudget(getUserId(c))
  const input = await parseBody(c, CreateProjectSchema)
  if (input.options && !optionsFitsStorage(input.options)) throw ApiError.badRequest('The comparison options are too large')
  if (!summaryFitsStorage(input.summary)) throw ApiError.badRequest('The comparison summary is too large')
  const project = await getStore(c).createProject(input)
  return c.json({ ok: true, data: project })
})

toolsCompareRoutes.get('/projects/:id', async (c) => {
  const project = await getStore(c).getProject(Number(c.req.param('id')))
  if (!project) throw ApiError.notFound('Comparison not found')
  return c.json({ ok: true, data: project })
})

toolsCompareRoutes.patch('/projects/:id', async (c) => {
  writeBudget(getUserId(c))
  const patch = await parseBody(c, UpdateProjectSchema)
  if (patch.summary && !summaryFitsStorage(patch.summary)) throw ApiError.badRequest('The comparison summary is too large')
  const project = await getStore(c).updateProject(Number(c.req.param('id')), patch)
  return c.json({ ok: true, data: project })
})

toolsCompareRoutes.delete('/projects/:id', async (c) => {
  writeBudget(getUserId(c))
  const keys = await getStore(c).deleteProject(Number(c.req.param('id')))
  if (keys.length) await r2(c).delete(keys)
  return c.json({ ok: true, data: { removed: keys.length } })
})

toolsCompareRoutes.post('/projects/:id/share', async (c) => {
  writeBudget(getUserId(c))
  const store = getStore(c)
  const id = Number(c.req.param('id'))
  const project = await store.getProject(id)
  if (!project) throw ApiError.notFound('Comparison not found')
  const now = Math.floor(Date.now() / 1000)
  let days: number = PROJECT_LIMITS.shareDays
  const body = await c.req.text()
  if (body.trim()) {
    let raw: unknown
    try {
      raw = JSON.parse(body)
    } catch {
      throw ApiError.badRequest('Invalid JSON body')
    }
    const parsed = ShareRequestSchema.safeParse(raw)
    if (!parsed.success) {
      const issue = parsed.error.issues[0]
      throw ApiError.badRequest(issue ? `${issue.path.join('.')}: ${issue.message}` : 'Validation failed')
    }
    if (parsed.data.expiresInDays !== undefined) days = parsed.data.expiresInDays
  }
  if (project.share_slug && (project.share_expires_at === null || project.share_expires_at > now)) {
    return c.json({ ok: true, data: { slug: project.share_slug, expires_at: project.share_expires_at } })
  }
  const expiresAt = now + days * 86_400
  for (let attempt = 0; attempt < 5; attempt++) {
    const slug = newSlug()
    try {
      await store.setShareSlug(id, slug, expiresAt)
      return c.json({ ok: true, data: { slug, expires_at: expiresAt } })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      // Only a collision on the unique index is worth retrying; anything else is a real failure.
      if (!/UNIQUE|constraint/i.test(message)) throw err
    }
  }
  throw new ApiError(500, 'internal', 'Could not allocate a share address')
})

toolsCompareRoutes.delete('/projects/:id/share', async (c) => {
  writeBudget(getUserId(c))
  const store = getStore(c)
  const id = Number(c.req.param('id'))
  const project = await store.getProject(id)
  if (!project) throw ApiError.notFound('Comparison not found')
  const removed = await store.clearShareSlug(id)
  return c.json({ ok: true, data: { shared: false, removed } })
})

toolsCompareRoutes.post('/runs', async (c) => {
  runBudget(getUserId(c))
  const input = await parseBody(c, RunSchema)
  await getStore(c).recordRun(input)
  return c.json({ ok: true, data: { recorded: true } })
})

toolsCompareRoutes.get('/stats', async (c) => {
  const query = parseQuery(c, StatsQuerySchema)
  const stats = await getStore(c).stats(query.range)
  return c.json({ ok: true, data: stats })
})
