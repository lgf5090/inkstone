import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { readFormDataWithinLimit, readJson } from '../lib/request'
import { createTaxonomy, deleteTaxonomy, listTaxonomy, updateTaxonomy } from './taxonomy'
import { deleteMedia, deleteMediaBatch, listMedia, MEDIA_MAX_BYTES, uploadMedia } from './media'
import { deletePage, getPage, getPageByNote, listPages, savePage, savePageNote, setPagePublished } from './pages'
import {
  deleteAlbumPhoto,
  deleteCollectionItem,
  deleteCompassEntry,
  listAlbumPhotos,
  listCompassEntries,
  listCollectionItems,
  saveAlbumPhoto,
  saveCollectionItem,
  saveCompassEntry,
} from './collections'
import { recordBlogAudit } from './audit-store'
import { BlogError } from './errors'
import { mapContentError, queryInt, userId } from './admin-route-utils'

export const blogAdminContentRoutes = new Hono<AppBindings>()

blogAdminContentRoutes.get('/taxonomy', async (c) => {
  return c.json(await listTaxonomy(c.env.DB, userId(c)))
})

blogAdminContentRoutes.post('/taxonomy/:kind', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 64 * 1024)
  try {
    const item = await createTaxonomy(c.env.DB, id, c.req.param('kind'), {
      name: typeof payload.name === 'string' ? payload.name : '',
      slug: typeof payload.slug === 'string' ? payload.slug : undefined,
      description: typeof payload.description === 'string' ? payload.description : '',
      color: typeof payload.color === 'string' ? payload.color : null,
      status: typeof payload.status === 'string' ? payload.status : undefined,
    })
    await recordBlogAudit(c.env.DB, id, 'taxonomy.create', 'taxonomy', item.id, { kind: item.kind, name: item.name })
    return c.json(item, 201)
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.patch('/taxonomy/:kind/:id', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 64 * 1024)
  try {
    await updateTaxonomy(c.env.DB, id, c.req.param('kind'), c.req.param('id'), {
      name: typeof payload.name === 'string' ? payload.name : '',
      slug: typeof payload.slug === 'string' ? payload.slug : undefined,
      description: typeof payload.description === 'string' ? payload.description : '',
      color: typeof payload.color === 'string' ? payload.color : null,
      status: typeof payload.status === 'string' ? payload.status : undefined,
    })
    await recordBlogAudit(c.env.DB, id, 'taxonomy.update', 'taxonomy', c.req.param('id'), { kind: c.req.param('kind') })
    return c.json({ ok: true })
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.delete('/taxonomy/:kind/:id', async (c) => {
  const id = userId(c)
  try {
    await deleteTaxonomy(c.env.DB, id, c.req.param('kind'), c.req.param('id'))
    await recordBlogAudit(c.env.DB, id, 'taxonomy.delete', 'taxonomy', c.req.param('id'), { kind: c.req.param('kind') })
    return c.json({ ok: true })
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.get('/media', async (c) => {
  return c.json(await listMedia(
    c.env.DB,
    userId(c),
    queryInt(c, 'page', 1, 1, Number.MAX_SAFE_INTEGER),
    queryInt(c, 'limit', 30, 1, 100),
    c.req.query('kind') ?? '',
    (c.req.query('q') ?? '').trim().slice(0, 200),
  ))
})

blogAdminContentRoutes.post('/media', async (c) => {
  const id = userId(c)
  try {
    const body = await readFormDataWithinLimit(c.req, MEDIA_MAX_BYTES + 1024 * 1024)
    const file = body.get('file')
    if (!(file instanceof File)) throw new BlogError('media_missing')
    const item = await uploadMedia(c.env, c.env.DB, id, file)
    await recordBlogAudit(c.env.DB, id, 'media.upload', 'media', item.id, { filename: item.filename, size: item.size })
    return c.json(item, 201)
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.post('/media/bulk-delete', async (c) => {
  const id = userId(c)
  const body = await readJson<{ ids?: unknown }>(c, 64 * 1024)
  if (!Array.isArray(body.ids) || body.ids.length === 0 || body.ids.length > 100
    || body.ids.some((value) => typeof value !== 'string' || value.length === 0 || value.length > 64)) {
    throw ApiError.badRequest('Provide between 1 and 100 media ids')
  }
  const ids = [...new Set(body.ids as string[])]
  const result = await deleteMediaBatch(c.env, c.env.DB, id, ids)
  for (const mediaId of result.deleted) {
    await recordBlogAudit(c.env.DB, id, 'media.delete', 'media', mediaId, { bulk: true })
  }
  return c.json(result)
})

blogAdminContentRoutes.delete('/media/:id', async (c) => {
  const id = userId(c)
  try {
    await deleteMedia(c.env, c.env.DB, id, c.req.param('id'))
    await recordBlogAudit(c.env.DB, id, 'media.delete', 'media', c.req.param('id'), {})
    return c.json({ ok: true })
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.get('/pages', async (c) => {
  return c.json({ items: await listPages(c.env.DB, userId(c)) })
})

blogAdminContentRoutes.get('/pages/:id', async (c) => {
  const page = await getPage(c.env.DB, userId(c), c.req.param('id'))
  if (!page) throw ApiError.notFound('Page not found')
  return c.json(page)
})

blogAdminContentRoutes.post('/pages', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 1024 * 1024)
  try {
    const page = await savePage(c.env.DB, id, null, {
      title: typeof payload.title === 'string' ? payload.title : '',
      slug: typeof payload.slug === 'string' ? payload.slug : undefined,
      kind: typeof payload.kind === 'string' ? payload.kind : 'custom',
      body: typeof payload.body === 'string' ? payload.body : '',
      publish: payload.publish === true,
    })
    await recordBlogAudit(c.env.DB, id, 'page.create', 'page', page.id, { slug: page.slug })
    return c.json(page, 201)
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.patch('/pages/:id', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 1024 * 1024)
  try {
    const existing = await getPage(c.env.DB, id, c.req.param('id'))
    if (!existing) throw new BlogError('page_missing')
    const page = await savePage(c.env.DB, id, existing.id, {
      title: typeof payload.title === 'string' ? payload.title : existing.title,
      slug: typeof payload.slug === 'string' ? payload.slug : existing.slug,
      kind: typeof payload.kind === 'string' ? payload.kind : existing.kind,
      body: typeof payload.body === 'string' ? payload.body : undefined,
      publish: typeof payload.publish === 'boolean' ? payload.publish : undefined,
    })
    await recordBlogAudit(c.env.DB, id, 'page.update', 'page', page.id, { slug: page.slug })
    return c.json(page)
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.delete('/pages/:id', async (c) => {
  const id = userId(c)
  try {
    await deletePage(c.env.DB, id, c.req.param('id'))
    await recordBlogAudit(c.env.DB, id, 'page.delete', 'page', c.req.param('id'), {})
    return c.json({ ok: true })
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.get('/collections/:kind', async (c) => {
  return c.json({ items: await listCollectionItems(c.env.DB, userId(c), c.req.param('kind')) })
})

blogAdminContentRoutes.post('/collections/:kind', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 64 * 1024)
  try {
    const item = await saveCollectionItem(c.env.DB, id, c.req.param('kind'), null, payload)
    await recordBlogAudit(c.env.DB, id, 'collection.create', item.kind, item.id, { title: item.title })
    return c.json(item, 201)
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.patch('/collections/:kind/:id', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 64 * 1024)
  try {
    const item = await saveCollectionItem(c.env.DB, id, c.req.param('kind'), c.req.param('id'), payload)
    await recordBlogAudit(c.env.DB, id, 'collection.update', item.kind, item.id, { title: item.title })
    return c.json(item)
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.delete('/collections/:kind/:id', async (c) => {
  const id = userId(c)
  try {
    await deleteCollectionItem(c.env.DB, id, c.req.param('kind'), c.req.param('id'))
    await recordBlogAudit(c.env.DB, id, 'collection.delete', c.req.param('kind'), c.req.param('id'), {})
    return c.json({ ok: true })
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.get('/collections/albums/:id/photos', async (c) => {
  return c.json({ items: await listAlbumPhotos(c.env.DB, userId(c), c.req.param('id')) })
})

blogAdminContentRoutes.post('/collections/albums/:id/photos', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 16 * 1024)
  try {
    const photo = await saveAlbumPhoto(c.env.DB, id, c.req.param('id'), null, payload)
    await recordBlogAudit(c.env.DB, id, 'album.photo_add', 'album', c.req.param('id'), { photoId: photo.id })
    return c.json(photo, 201)
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.patch('/collections/albums/:id/photos/:photoId', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 16 * 1024)
  try {
    return c.json(await saveAlbumPhoto(c.env.DB, id, c.req.param('id'), c.req.param('photoId'), payload))
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.delete('/collections/albums/:id/photos/:photoId', async (c) => {
  const id = userId(c)
  try {
    await deleteAlbumPhoto(c.env.DB, id, c.req.param('id'), c.req.param('photoId'))
    await recordBlogAudit(c.env.DB, id, 'album.photo_remove', 'album', c.req.param('id'), { photoId: c.req.param('photoId') })
    return c.json({ ok: true })
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.get('/collections/compass/:id/entries', async (c) => {
  return c.json({ items: await listCompassEntries(c.env.DB, userId(c), c.req.param('id')) })
})

blogAdminContentRoutes.post('/collections/compass/:id/entries', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 16 * 1024)
  try {
    await saveCompassEntry(c.env.DB, id, c.req.param('id'), null, payload)
    return c.json({ items: await listCompassEntries(c.env.DB, id, c.req.param('id')) }, 201)
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.patch('/collections/compass/:id/entries/:entryId', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 16 * 1024)
  try {
    await saveCompassEntry(c.env.DB, id, c.req.param('id'), c.req.param('entryId'), payload)
    return c.json({ items: await listCompassEntries(c.env.DB, id, c.req.param('id')) })
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.delete('/collections/compass/:id/entries/:entryId', async (c) => {
  const id = userId(c)
  try {
    await deleteCompassEntry(c.env.DB, id, c.req.param('id'), c.req.param('entryId'))
    return c.json({ ok: true })
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.post('/pages/:id/note', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 8 * 1024)
  const noteId = typeof payload.noteId === 'string' && payload.noteId ? payload.noteId : null
  try {
    const page = await savePageNote(c.env.DB, id, c.req.param('id'), noteId)
    await recordBlogAudit(c.env.DB, id, 'page.note', 'page', page.id, { noteId })
    return c.json(page)
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.post('/pages/:id/publish', async (c) => {
  const id = userId(c)
  const payload = await readJson<Record<string, unknown>>(c, 8 * 1024)
  try {
    const publishedAt = typeof payload.publishedAt === 'number' && Number.isFinite(payload.publishedAt) ? Math.trunc(payload.publishedAt) : undefined
    const page = await setPagePublished(c.env.DB, id, c.req.param('id'), payload.published === true, Date.now(), publishedAt)
    await recordBlogAudit(c.env.DB, id, 'page.publish', 'page', page.id, { published: page.publishedAt !== null })
    return c.json(page)
  } catch (error) {
    mapContentError(error)
  }
})

blogAdminContentRoutes.get('/pages/by-note/:noteId', async (c) => {
  const page = await getPageByNote(c.env.DB, userId(c), c.req.param('noteId'))
  if (!page) throw ApiError.notFound('Page not found')
  return c.json(page)
})
