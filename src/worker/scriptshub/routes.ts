/**
 * The authenticated ScriptsHub API (`/api/scriptshub/*`).
 *
 * The routes parse and validate; the store owns every statement. Two things are deliberately
 * outside the store because they reach another service: an asset upload writes R2 and then records
 * the object key, and a publication may ask the existing short-link module for an address instead of
 * inventing a second shortener.
 */

import { Hono, type Context } from 'hono'
import type { ZodType } from 'zod'
import { publicationUrlPath } from '@shared/scriptshub/path'
import { serializeScriptExport } from '@shared/scriptshub/import'
import {
  assetUploadSchema,
  emptyBodySchema,
  exportQuerySchema,
  folderCreateSchema,
  folderPatchSchema,
  publicationCreateSchema,
  publicationPatchSchema,
  scriptImportSchema,
  scriptshubIdSchema,
  scriptshubRevisionSchema,
  snippetBatchSchema,
  snippetCopySchema,
  snippetCreateSchema,
  snippetListQuerySchema,
  snippetPatchSchema,
  snippetSaveSchema,
  statsQuerySchema,
  tagCreateSchema,
  tagPatchSchema,
} from '@shared/scriptshub/validation'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readFormDataWithinLimit, readJson, readOptionalJson } from '../lib/request'
import { requireAuth } from '../middleware/auth'
import { newId } from '../lib/id'
import { ShortlinksStore } from '../tools/shortlinks/store'
import { ScriptsHubStore } from './store'

const BODY_MAX = 8 * 1024 * 1024
const ASSET_MAX_BYTES = 10 * 1024 * 1024
const ASSET_MIME = /^(image\/(?!svg)[a-z0-9.+-]+|application\/(pdf|zip|octet-stream)|text\/plain|application\/json)$/i

export const scriptshubRoutes = new Hono<AppBindings>()

function store(c: Context<AppBindings>): ScriptsHubStore {
  return new ScriptsHubStore(c.env.DB, c.get('userId'))
}

function parse<T>(schema: ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value)
  if (!result.success) {
    const issue = result.error.issues[0]
    const path = issue?.path.map(String).join('.')
    throw ApiError.badRequest(issue ? `${path ? `${path}: ` : ''}${issue.message}` : 'Validation failed')
  }
  return result.data
}

async function body<T>(c: Context<AppBindings>, schema: ZodType<T>, maxBytes: number): Promise<T> {
  return parse(schema, await readJson<unknown>(c, maxBytes))
}

function routeId(c: Context<AppBindings>): string {
  return parse(scriptshubIdSchema, c.req.param('id'))
}

function routeRevision(c: Context<AppBindings>): number {
  return parse(scriptshubRevisionSchema, c.req.param('version'))
}

scriptshubRoutes.use('*', requireAuth)

scriptshubRoutes.get('/overview', async (c) => c.json(await store(c).overview()))

scriptshubRoutes.get('/folders', async (c) => c.json({ folders: await store(c).listFolders() }))

scriptshubRoutes.post('/folders', async (c) => {
  const input = await body(c, folderCreateSchema, JSON_BODY_LIMITS.small)
  const folder = await store(c).createFolder({
    name: input.name,
    parentId: input.parentId ?? null,
    icon: input.icon,
    color: input.color,
  })
  return c.json(folder, 201)
})

scriptshubRoutes.patch('/folders/:id', async (c) => {
  const input = await body(c, folderPatchSchema, JSON_BODY_LIMITS.small)
  return c.json(await store(c).updateFolder(routeId(c), input))
})

scriptshubRoutes.delete('/folders/:id', async (c) => {
  await store(c).deleteFolder(routeId(c))
  return c.json({ ok: true })
})

scriptshubRoutes.get('/tags', async (c) => c.json({ tags: await store(c).listTags() }))

scriptshubRoutes.post('/tags', async (c) => {
  const input = await body(c, tagCreateSchema, JSON_BODY_LIMITS.small)
  return c.json(await store(c).createTag(input), 201)
})

scriptshubRoutes.patch('/tags/:id', async (c) => {
  const input = await body(c, tagPatchSchema, JSON_BODY_LIMITS.small)
  return c.json(await store(c).updateTag(routeId(c), input))
})

scriptshubRoutes.delete('/tags/:id', async (c) => {
  await store(c).deleteTag(routeId(c))
  return c.json({ ok: true })
})

function queryOf(c: Context<AppBindings>) {
  const query = parse(snippetListQuerySchema, c.req.query())
  return {
    search: query.search ?? '',
    folderId: query.folderId || null,
    tagId: query.tagId || null,
    quick: query.quick,
    sort: query.sort,
    limit: query.limit,
    offset: query.offset,
  }
}

scriptshubRoutes.get('/snippets', async (c) => c.json(await store(c).listSnippets(queryOf(c))))

scriptshubRoutes.post('/snippets', async (c) => {
  const input = await body(c, snippetCreateSchema, JSON_BODY_LIMITS.small)
  input.language ??= 'shell'
  return c.json(await store(c).createSnippet(input), 201)
})

scriptshubRoutes.get('/snippets/:id', async (c) => c.json(await store(c).getSnippet(routeId(c))))

scriptshubRoutes.patch('/snippets/:id', async (c) => {
  const input = await body(c, snippetPatchSchema, BODY_MAX)
  return c.json(await store(c).updateSnippet(routeId(c), input))
})

scriptshubRoutes.put('/snippets/:id', async (c) => {
  const input = await body(c, snippetSaveSchema, BODY_MAX)
  return c.json(await store(c).saveSnippet(routeId(c), input))
})

scriptshubRoutes.delete('/snippets/:id', async (c) => {
  const s = store(c)
  const id = routeId(c)
  const keys = c.env.FILES ? await s.assetKeysForSnippet(id) : []
  await s.deleteSnippet(id)
  if (c.env.FILES && keys.length) {
    const removal = c.env.FILES.delete(keys).catch((error: unknown) => {
      console.warn('[inkstone] scriptshub asset cleanup failed:', error instanceof Error ? error.message : error)
    })
    try {
      c.executionCtx.waitUntil(removal)
    } catch {
      void removal
    }
  }
  return c.json({ ok: true })
})

scriptshubRoutes.post('/snippets/batch', async (c) => {
  const input = await body(c, snippetBatchSchema, JSON_BODY_LIMITS.small)
  return c.json(await store(c).batch(input))
})

scriptshubRoutes.post('/snippets/:id/copies', async (c) => {
  const input = await body(c, snippetCopySchema, JSON_BODY_LIMITS.small)
  await store(c).recordCopy(routeId(c), input.fileId ?? null, input.surface ?? 'app')
  return c.json({ ok: true })
})

scriptshubRoutes.get('/snippets/:id/revisions', async (c) => c.json({ revisions: await store(c).listRevisions(routeId(c)) }))

scriptshubRoutes.get('/snippets/:id/revisions/:version', async (c) => {
  const version = routeRevision(c)
  return c.json(await store(c).readRevision(routeId(c), version))
})

scriptshubRoutes.post('/snippets/:id/revisions/:version/restore', async (c) => {
  const version = routeRevision(c)
  return c.json(await store(c).restoreRevision(routeId(c), version))
})

scriptshubRoutes.get('/publications', async (c) => c.json({ publications: await store(c).listPublications() }))

scriptshubRoutes.post('/snippets/:id/publications', async (c) => {
  const input = await body(c, publicationCreateSchema, JSON_BODY_LIMITS.small)
  const s = store(c)
  const created = await s.createPublication(routeId(c), input)
  let shortUrl: string | undefined
  if (input.createShortlink) {
    try {
      const absolute = new URL(publicationUrlPath(created.path), c.req.url).toString()
      const link = await new ShortlinksStore(c.env.DB, c.get('userId')).createLink({
        url: absolute,
        label: created.path,
        allow_duplicate: true,
        created_via: 'scriptshub',
      })
      const slug = link.slugs.find((entry) => entry.is_primary)?.slug ?? link.slugs[0]?.slug
      if (!slug) throw new Error('The short link answered without a slug')
      await s.setShortSlug(created.id, slug)
      created.shortSlug = slug
      shortUrl = `/l/${slug}`
    } catch (error) {
      // The publication is the durable promise; a short code is a convenience beside it. The route
      // says so rather than failing the publish the reader just asked for.
      console.warn('[inkstone] scriptshub shortlink creation failed:', error instanceof Error ? error.message : error)
    }
  }
  return c.json({ ...created, ...(shortUrl ? { shortUrl } : {}) }, 201)
})

scriptshubRoutes.patch('/publications/:id', async (c) => {
  const input = await body(c, publicationPatchSchema, JSON_BODY_LIMITS.small)
  return c.json(await store(c).updatePublication(routeId(c), input))
})

scriptshubRoutes.post('/publications/:id/token', async (c) => {
  const id = routeId(c)
  parse(emptyBodySchema, await readOptionalJson(c, JSON_BODY_LIMITS.small, {}))
  const result = await store(c).rotatePublicationToken(id)
  const absolute = new URL(publicationUrlPath(result.publication.path), c.req.url).toString()
  return c.json({ ...result, tokenUrl: `${absolute}?token=${encodeURIComponent(result.token)}` })
})

scriptshubRoutes.delete('/publications/:id', async (c) => {
  await store(c).deletePublication(routeId(c))
  return c.json({ ok: true })
})

scriptshubRoutes.get('/stats', async (c) => {
  const query = parse(statsQuerySchema, c.req.query())
  return c.json(query.timeZone
    ? await store(c).stats(query.range ?? '30d', query.timeZone)
    : await store(c).stats(query.range ?? '30d'))
})

scriptshubRoutes.get('/snippets/:id/assets', async (c) => c.json({ assets: await store(c).listAssets(routeId(c)) }))

scriptshubRoutes.post('/snippets/:id/assets', async (c) => {
  const snippetId = routeId(c)
  if (!c.env.FILES) throw new ApiError(503, 'storage_unavailable', 'Asset storage is not configured')
  const s = store(c)
  await s.getSnippet(snippetId)
  const form = await readFormDataWithinLimit({ raw: c.req.raw }, ASSET_MAX_BYTES + 512 * 1024)
  const { file: upload } = parse(assetUploadSchema, Object.fromEntries(form.entries()))
  const name = upload.name.replace(/[\\/]/g, '_').trim().slice(0, 128)
  if (!name) throw ApiError.badRequest('The file needs a name')
  const type = upload.type || 'application/octet-stream'
  if (!ASSET_MIME.test(type)) throw new ApiError(415, 'bad_request', 'This asset type cannot be stored')
  if (upload.size > ASSET_MAX_BYTES) throw ApiError.tooLarge('An asset may hold at most 10 MB')
  const id = newId()
  const extension = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase().replace(/[^a-z0-9]/g, '') : ''
  const folder = type.startsWith('image/') ? 'images' : 'files'
  const key = `scriptshub/${folder}/${c.get('userId')}/${id}${extension ? `.${extension}` : ''}`
  const bytes = await upload.arrayBuffer()
  await c.env.FILES.put(key, bytes, {
    httpMetadata: { contentType: type, contentDisposition: `inline; filename="${name.replace(/["\\]/g, '_')}"` },
  })
  await s.createAsset({ snippetId, id, fileName: name, contentType: type, byteSize: upload.size, r2Key: key })
  return c.json({
    asset: { id, snippetId, fileName: name, contentType: type, byteSize: upload.size, createdAt: Date.now() },
  }, 201)
})

scriptshubRoutes.get('/assets/:id', async (c) => {
  const id = routeId(c)
  if (!c.env.FILES) throw new ApiError(503, 'storage_unavailable', 'Asset storage is not configured')
  const row = await store(c).assetRow(id)
  if (!row) throw ApiError.notFound('Asset not found')
  const object = await c.env.FILES.get(row.r2_key)
  if (!object) throw ApiError.notFound('Asset not found')
  return new Response(object.body, {
    headers: {
      'Content-Type': row.content_type,
      'Content-Length': String(row.byte_size),
      'Content-Disposition': `inline; filename="${row.file_name.replace(/["\\]/g, '_')}"`,
      'Cache-Control': 'private, max-age=3600',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})

scriptshubRoutes.delete('/assets/:id', async (c) => {
  const row = await store(c).deleteAsset(routeId(c))
  if (!row) throw ApiError.notFound('Asset not found')
  if (c.env.FILES) {
    const removal = c.env.FILES.delete(row.r2_key).catch((error: unknown) => {
      console.warn('[inkstone] scriptshub asset delete failed:', error instanceof Error ? error.message : error)
    })
    try {
      c.executionCtx.waitUntil(removal)
    } catch {
      void removal
    }
  }
  return c.json({ ok: true })
})

scriptshubRoutes.post('/import', async (c) => {
  const input = await body(c, scriptImportSchema, BODY_MAX)
  return c.json(await store(c).importEntries(input.entries, input.conflict, input.folderId ?? null))
})

scriptshubRoutes.get('/export', async (c) => {
  const query = parse(exportQuerySchema, c.req.query())
  const format = query.format ?? 'generic'
  const entries = await store(c).exportEntries()
  if (format === 'masscode') {
    return c.json(entries.map((entry) => ({
      name: entry.title,
      description: entry.description,
      tags: entry.tags,
      content: entry.files.map((file) => ({ language: file.language, value: file.content })),
    })))
  }
  if (format === 'vscode') {
    const out: Record<string, { scope?: string; body: string[]; description?: string }> = {}
    for (const entry of entries) {
      const file = entry.files[0]
      if (!file) continue
      out[entry.title] = {
        scope: file.language,
        body: file.content.split('\n'),
        ...(entry.description ? { description: entry.description } : {}),
      }
    }
    return c.json(out)
  }
  return new Response(serializeScriptExport(entries), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="scriptshub.json"' },
  })
})
