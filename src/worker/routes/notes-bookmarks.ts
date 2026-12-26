/** HTTP adapter for generalized note bookmarks. */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { commitChange } from '../lib/notify'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import {
  createNoteBookmark,
  deleteNoteBookmark,
  listNoteBookmarks,
  reorderNoteBookmarks,
  updateNoteBookmark,
} from '../notes/bookmarks'

export const notesBookmarksRoutes = new Hono<AppBindings>()

async function smallBody(c: Parameters<typeof readJson>[0]): Promise<Record<string, unknown>> {
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw ApiError.badRequest('body must be a JSON object')
  return body
}

notesBookmarksRoutes.get('/bookmarks', async (c) => {
  const bookmarks = await listNoteBookmarks(c.env.DB, c.get('userId'))
  return c.json({ bookmarks })
})

notesBookmarksRoutes.post('/bookmarks', async (c) => {
  const body = await smallBody(c)
  const bookmark = await createNoteBookmark(c.env.DB, c.get('userId'), {
    kind: body.kind,
    ref: body.ref,
    title: body.title,
    groupName: body.groupName,
    orderKey: body.orderKey,
  })
  await commitChange(c, 'bookmark', bookmark.id, 'upsert')
  return c.json({ bookmark }, 201)
})

notesBookmarksRoutes.patch('/bookmarks/reorder', async (c) => {
  const body = await smallBody(c)
  const ids = body.ids
  const updated = await reorderNoteBookmarks(c.env.DB, c.get('userId'), ids)
  const first = Array.isArray(ids) && typeof ids[0] === 'string' ? ids[0] : 'reorder'
  await commitChange(c, 'bookmark', first, 'upsert')
  return c.json({ ok: true, updated })
})

notesBookmarksRoutes.patch('/bookmarks/:id', async (c) => {
  const id = c.req.param('id')
  if (!isValidId(id)) throw ApiError.badRequest('Invalid bookmark id')
  const body = await smallBody(c)
  const bookmark = await updateNoteBookmark(c.env.DB, c.get('userId'), id, {
    title: body.title,
    groupName: body.groupName,
    orderKey: body.orderKey,
  })
  await commitChange(c, 'bookmark', bookmark.id, 'upsert')
  return c.json({ bookmark })
})

notesBookmarksRoutes.delete('/bookmarks/:id', async (c) => {
  const id = c.req.param('id')
  if (!isValidId(id)) throw ApiError.badRequest('Invalid bookmark id')
  await deleteNoteBookmark(c.env.DB, c.get('userId'), id)
  await commitChange(c, 'bookmark', id, 'delete')
  return c.json({ ok: true })
})