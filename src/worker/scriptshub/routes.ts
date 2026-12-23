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
import { contentDisposition } from '@shared/scriptshub/publication'
import { serializeMasscodeExport, serializeScriptExport, serializeVsCodeExport } from '@shared/scriptshub/import'
import {
  assetUploadSchema,
  emptyBodySchema,
  exportQuerySchema,
  folderCreateSchema,
  folderPatchSchema,
  folderReorderSchema,
  publicationCreateSchema,
  publicationPatchSchema,
  revisionPatchSchema,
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
import { createScriptsHubShortlink, disableScriptsHubShortlink, enableScriptsHubShortlink, updateScriptsHubShortlink } from './publication-links'
import { ASSET_MAX_BYTES, validateAssetContent } from './assets'
import { ScriptsHubStore } from './store'

const BODY_MAX = 8 * 1024 * 1024
const ASSET_MIME = /^(image\/(?!svg)[a-z0-9.+-]+|application\/(pdf|zip|octet-stream)|text\/plain|application\/json)$/i

export const scriptshubRoutes = new Hono<AppBindings>()

function store(c: Context<AppBindings>): ScriptsHubStore {
  return new ScriptsHubStore(c.env.DB, c.get('userId'))
}

async function disableShortlinks(c: Context<AppBindings>, slugs: readonly (string | null)[]): Promise<void> {
  await Promise.all([...new Set(slugs.filter((slug): slug is string => Boolean(slug)))].map((slug) =>
    disableScriptsHubShortlink(c.env, c.get('userId'), slug).catch((error: unknown) => {
      console.warn('[inkstone] scriptshub shortlink disable failed:', error instanceof Error ? error.message : error)
    }),
  ))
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
  const folder = await store(c).createFolder(input)
  return c.json(folder, 201)
})

scriptshubRoutes.post('/folders/reorder', async (c) => {
  const input = await body(c, folderReorderSchema, JSON_BODY_LIMITS.small)
  await store(c).reorderFolders(input.parentId ?? null, input.ids)
  return c.json({ ok: true })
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
  const s = store(c)
  const id = routeId(c)
  const before = await s.publicationsForSnippet(id)
  const saved = await s.saveSnippet(id, input)
  const removed = before.filter((entry) => !saved.publications.some((current) => current.id === entry.id))
  await disableShortlinks(c, removed.map((entry) => entry.shortSlug))
  return c.json(saved)
})

scriptshubRoutes.delete('/snippets/:id', async (c) => {
  const s = store(c)
  const id = routeId(c)
  const publications = await s.publicationsForSnippet(id)
  await s.deleteSnippet(id)
  await disableShortlinks(c, publications.map((entry) => entry.shortSlug))
  return c.json({ ok: true })
})

scriptshubRoutes.post('/snippets/:id/restore', async (c) => {
  return c.json(await store(c).restoreSnippet(routeId(c)))
})

function discardStoredAssets(c: Context<AppBindings>, keys: readonly string[]): void {
  if (!c.env.FILES || !keys.length) return
  const removal = c.env.FILES.delete([...keys]).catch((error: unknown) => {
    console.warn('[inkstone] scriptshub asset cleanup failed:', error instanceof Error ? error.message : error)
  })
  try {
    c.executionCtx.waitUntil(removal)
  } catch {
    void removal
  }
}

scriptshubRoutes.delete('/trash', async (c) => {
  const s = store(c)
  const [keys, publications] = await Promise.all([
    c.env.FILES ? s.trashAssetKeys() : Promise.resolve([]),
    s.publicationsForTrash(),
  ])
  const purged = await s.purgeTrash()
  await disableShortlinks(c, publications.map((entry) => entry.shortSlug))
  discardStoredAssets(c, keys)
  return c.json({ purged })
})

scriptshubRoutes.delete('/snippets/:id/purge', async (c) => {
  const s = store(c)
  const id = routeId(c)
  const keys = c.env.FILES ? await s.assetKeysForSnippet(id) : []
  const publications = await s.publicationsForSnippet(id)
  await s.purgeSnippet(id)
  await disableShortlinks(c, publications.map((entry) => entry.shortSlug))
  discardStoredAssets(c, keys)
  return c.json({ ok: true })
})

scriptshubRoutes.post('/snippets/batch', async (c) => {
  const input = await body(c, snippetBatchSchema, JSON_BODY_LIMITS.small)
  const s = store(c)
  const publications = input.action === 'delete' ? await s.publicationsForSnippets(input.ids) : []
  const result = await s.batch(input)
  await disableShortlinks(c, publications.map((entry) => entry.shortSlug))
  return c.json(result)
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

scriptshubRoutes.patch('/snippets/:id/revisions/:version', async (c) => {
  const input = await body(c, revisionPatchSchema, JSON_BODY_LIMITS.small)
  return c.json(await store(c).setRevisionProtected(routeId(c), routeRevision(c), input.isProtected))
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
  if (input.createShortlink && created.visibility === 'public') {
    try {
      const slug = await createScriptsHubShortlink(c.env, c.get('userId'), new URL(c.req.url).origin, created.path)
      await s.setShortSlug(created.id, slug)
      created.shortSlug = slug
      created.shortlinkActive = true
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
  const s = store(c)
  const before = await s.publicationById(routeId(c))
  const updated = await s.updatePublication(routeId(c), input)
  try {
    if (before?.shortSlug && updated.visibility === 'token') {
      await disableScriptsHubShortlink(c.env, c.get('userId'), before.shortSlug)
      // The upstream short link is gone; drop the slug so the summary stops advertising it.
      await s.setShortSlug(updated.id, null)
      updated.shortSlug = null
      updated.shortlinkActive = false
    } else if (before?.shortSlug) {
      if (before.path !== updated.path) {
        await updateScriptsHubShortlink(c.env, c.get('userId'), before.shortSlug, new URL(c.req.url).origin, updated.path)
      }
      if (before.visibility === 'token') {
        await enableScriptsHubShortlink(c.env, c.get('userId'), before.shortSlug)
      }
    }
    if (input.createShortlink && updated.visibility === 'public' && !updated.shortSlug) {
      const slug = await createScriptsHubShortlink(c.env, c.get('userId'), new URL(c.req.url).origin, updated.path)
      await s.setShortSlug(updated.id, slug)
      updated.shortSlug = slug
      updated.shortlinkActive = true
    }
  } catch (error) {
    // The publication update has already committed; a shortlink sync failure is logged for repair
    // rather than reported as a failed save.
    console.warn('[inkstone] scriptshub shortlink sync failed:', error instanceof Error ? error.message : error)
  }
  return c.json(updated)
})

scriptshubRoutes.post('/publications/:id/token', async (c) => {
  const id = routeId(c)
  parse(emptyBodySchema, await readOptionalJson(c, JSON_BODY_LIMITS.small, {}))
  const s = store(c)
  const result = await s.rotatePublicationToken(id)
  if (result.publication.shortSlug) {
    await disableScriptsHubShortlink(c.env, c.get('userId'), result.publication.shortSlug).then(() => s.setShortSlug(id, null)).catch((error: unknown) => {
      console.warn('[inkstone] scriptshub shortlink disable failed:', error instanceof Error ? error.message : error)
    })
    result.publication.shortSlug = null
    result.publication.shortlinkActive = false
  }
  const absolute = new URL(publicationUrlPath(result.publication.path), c.req.url).toString()
  return c.json({ ...result, tokenUrl: `${absolute}?token=${encodeURIComponent(result.token)}` })
})

scriptshubRoutes.delete('/publications/:id', async (c) => {
  const s = store(c)
  const before = await s.publicationById(routeId(c))
  await s.deletePublication(routeId(c))
  if (before?.shortSlug) {
    await disableScriptsHubShortlink(c.env, c.get('userId'), before.shortSlug).catch((error: unknown) => {
      console.warn('[inkstone] scriptshub shortlink disable failed:', error instanceof Error ? error.message : error)
    })
  }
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
  const state = await s.snippetState(snippetId)
  if (!state) throw ApiError.notFound('Snippet not found')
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
  const bytes = new Uint8Array(await upload.arrayBuffer())
  validateAssetContent(name, type, bytes)
  await c.env.FILES.put(key, bytes, {
    httpMetadata: {
      contentType: type,
      contentDisposition: contentDisposition(name, type.startsWith('image/') ? 'inline' : 'attachment'),
    },
  })
  try {
    await s.createAsset({ snippetId, id, fileName: name, contentType: type, byteSize: upload.size, r2Key: key })
  } catch (error) {
    await c.env.FILES.delete(key).catch((cleanupError: unknown) => {
      console.warn('[inkstone] scriptshub asset upload rollback failed:', cleanupError instanceof Error ? cleanupError.message : cleanupError)
    })
    throw error
  }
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
      'Content-Disposition': contentDisposition(row.file_name, row.content_type.startsWith('image/') ? 'inline' : 'attachment'),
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
  let ids: string[] | undefined
  if (query.ids) {
    const parts = query.ids.split(',').map((id) => id.trim()).filter(Boolean)
    if (!parts.length || parts.length > 100 || parts.some((id) => !scriptshubIdSchema.safeParse(id).success)) {
      throw ApiError.badRequest('Invalid snippet id list')
    }
    ids = parts
  }
  const entries = await store(c).exportEntries(ids)
  if (format === 'masscode') return c.json(JSON.parse(serializeMasscodeExport(entries)))
  if (format === 'vscode') return c.json(JSON.parse(serializeVsCodeExport(entries)))
  return new Response(serializeScriptExport(entries), {
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Content-Disposition': 'attachment; filename="scriptshub.json"' },
  })
})
