/** Export routes for saved GitHub gists. */
import type { Hono } from 'hono'
import { EXPORT_TTL_MS } from '@shared/development/github/limits'
import { GithubExportSchema } from '@shared/development/github/schemas'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { contentDisposition } from '../lib/http-range'
import { newId } from '../lib/id'
import { assertExportStorage, buildGistExport, cleanupExpiredExports, deleteExportObject, deleteExportObjectBestEffort, EXPORT_CONTENT_TYPES, exportFileView, gistExportFilename, putGistExport, readExportObject } from '../development/github/r2'
import { deleteExport, findExport, findGist, insertExport, listExports, listGistTags } from '../development/github/store'
import { SMALL_BODY_LIMIT, exportPathId, githubNotFound, gistPathId, listBudget, parseBody, userIdOf, writeBudget } from './development-github-support'

export function registerGithubExportRoutes(router: Hono<AppBindings>): void {
  router.post('/gists/:id/exports', async (c) => {
    await writeBudget.spend(c.env, userIdOf(c))
    const userId = userIdOf(c)
    const id = gistPathId(c)
    const body = await parseBody(c, GithubExportSchema, SMALL_BODY_LIMIT)
    assertExportStorage(c.env)
    await cleanupExpiredExports(c.env, c.env.DB, userId)
    const gist = await findGist(c.env.DB, userId, id)
    if (!gist) throw githubNotFound('Gist not found')
    const tags = await listGistTags(c.env.DB, userId)
    const exportId = newId()
    const createdAt = Date.now()
    const filename = gistExportFilename(gist.id, body.format)
    const content = buildGistExport(body.format, {
      gist,
      tags: tags.filter((tag) => gist.tagIds.includes(tag.id)),
    })
    const written = await putGistExport(c.env, {
      userId,
      exportId,
      format: body.format,
      content,
    })
    let inserted = false
    try {
      inserted = await insertExport(c.env.DB, userId, {
        id: exportId,
        filename,
        format: body.format,
        r2Key: written.key,
        size: written.size,
        createdAt,
      })
    } catch (error) {
      await deleteExportObjectBestEffort(c.env, written.key)
      throw error
    }
    if (!inserted) {
      await deleteExportObjectBestEffort(c.env, written.key)
      throw new ApiError(429, 'too_many_attempts', 'Export storage quota reached')
    }
    return c.json({
      ok: true,
      data: { export: exportFileView(exportId, filename, body.format, written.size, createdAt) },
    })
  })

  router.get('/exports', async (c) => {
    const userId = userIdOf(c)
    await listBudget.spend(c.env, userId)
    assertExportStorage(c.env)
    await cleanupExpiredExports(c.env, c.env.DB, userId)
    const exports = await listExports(c.env.DB, userId)
    return c.json({
      ok: true,
      data: {
        exports: exports.map((record) =>
          exportFileView(record.id, record.filename, record.format, record.size, record.createdAt),
        ),
      },
    })
  })

  router.get('/exports/:id', async (c) => {
    const userId = userIdOf(c)
    const id = exportPathId(c)
    assertExportStorage(c.env)
    const record = await findExport(c.env.DB, userId, id)
    if (!record) throw githubNotFound('Export not found')
    if (record.createdAt + EXPORT_TTL_MS < Date.now()) {
      await deleteExportObject(c.env, record.r2Key)
      await deleteExport(c.env.DB, userId, id)
      throw githubNotFound('Export not found')
    }
    const object = await readExportObject(c.env, record.r2Key)
    return new Response(object.body, {
      status: 200,
      headers: {
        'Content-Type': EXPORT_CONTENT_TYPES[record.format],
        'Content-Length': String(object.size),
        'Content-Disposition': contentDisposition('application/octet-stream', record.filename),
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox; form-action 'none'; base-uri 'none'",
      },
    })
  })

  router.delete('/exports/:id', async (c) => {
    await writeBudget.spend(c.env, userIdOf(c))
    const userId = userIdOf(c)
    const id = exportPathId(c)
    assertExportStorage(c.env)
    const record = await findExport(c.env.DB, userId, id)
    if (!record) throw githubNotFound('Export not found')
    await deleteExportObject(c.env, record.r2Key)
    await deleteExport(c.env.DB, userId, id)
    return c.json({ ok: true, data: { ok: true } })
  })
}
