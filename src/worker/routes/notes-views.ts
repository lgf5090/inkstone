/** HTTP adapter for saved note property views and property key management. */
import { Hono } from 'hono'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { commitChange } from '../lib/notify'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { rewriteQueueStatement } from '../db/writes'
import {
  createNoteView,
  deleteNoteView,
  listNoteViews,
  listPropertyKeys,
  noteViewRows,
  updateNoteView,
  updatePropertyPref,
  validatePropertyRewriteKey,
} from '../notes/note-views'

export const notesViewsRoutes = new Hono<AppBindings>()

async function smallBody(c: Parameters<typeof readJson>[0]): Promise<Record<string, unknown>> {
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small)
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw ApiError.badRequest('body must be a JSON object')
  return body
}

notesViewsRoutes.get('/views', async (c) => {
  const views = await listNoteViews(c.env.DB, c.get('userId'))
  return c.json({ views })
})

notesViewsRoutes.post('/views', async (c) => {
  const body = await smallBody(c)
  const view = await createNoteView(c.env.DB, c.get('userId'), { name: body.name, config: body.config })
  await commitChange(c, 'note-view', view.id, 'upsert')
  return c.json({ view }, 201)
})

notesViewsRoutes.patch('/views/:id', async (c) => {
  const id = c.req.param('id')
  if (!isValidId(id)) throw ApiError.badRequest('Invalid view id')
  const body = await smallBody(c)
  const view = await updateNoteView(c.env.DB, c.get('userId'), id, { name: body.name, config: body.config })
  await commitChange(c, 'note-view', view.id, 'upsert')
  return c.json({ view })
})

notesViewsRoutes.delete('/views/:id', async (c) => {
  const id = c.req.param('id')
  if (!isValidId(id)) throw ApiError.badRequest('Invalid view id')
  await deleteNoteView(c.env.DB, c.get('userId'), id)
  await commitChange(c, 'note-view', id, 'delete')
  return c.json({ ok: true })
})

notesViewsRoutes.get('/views/:id/rows', async (c) => {
  const id = c.req.param('id')
  if (!isValidId(id)) throw ApiError.badRequest('Invalid view id')
  const cursor = (c.req.query('cursor') ?? '').trim()
  const rawLimit = Number(c.req.query('limit'))
  const limit = Number.isFinite(rawLimit) ? Math.min(Math.max(Math.trunc(rawLimit), 1), 100) : 50
  return c.json(await noteViewRows(c.env.DB, c.get('userId'), id, cursor, limit))
})

notesViewsRoutes.get('/property-keys', async (c) => {
  const keys = await listPropertyKeys(c.env.DB, c.get('userId'))
  return c.json({ keys })
})

notesViewsRoutes.patch('/property-keys', async (c) => {
  const body = await smallBody(c)
  const pref = await updatePropertyPref(c.env.DB, c.get('userId'), {
    key: body.key,
    hidden: body.hidden,
    alias: body.alias,
    orderKey: body.orderKey,
  })
  await commitChange(c, 'property', pref.keyKey, 'upsert')
  return c.json({ pref })
})

notesViewsRoutes.post('/property-keys/rename', async (c) => {
  const userId = c.get('userId')
  const body = await smallBody(c)
  const from = validatePropertyRewriteKey(body.from, 'from')
  const to = validatePropertyRewriteKey(body.to, 'to')
  const fromKey = from.toLocaleLowerCase()
  const toKey = to.toLocaleLowerCase()
  if (fromKey === toKey) throw ApiError.badRequest('from and to must differ')
  const existing = await c.env.DB
    .prepare(`SELECT hidden, alias, order_key FROM note_property_prefs WHERE user_id = ? AND key = ?`)
    .bind(userId, fromKey)
    .first<{ hidden: number; alias: string; order_key: string }>()
  const statements = [rewriteQueueStatement(c.env.DB, userId, 'property-rename', fromKey, from, to)]
  if (existing) {
    statements.push(
      c.env.DB
        .prepare(
          `INSERT INTO note_property_prefs (user_id, key, hidden, alias, order_key)
           VALUES (?, ?, ?, ?, ?)
           ON CONFLICT(user_id, key) DO UPDATE SET hidden = excluded.hidden, alias = excluded.alias, order_key = excluded.order_key`,
        )
        .bind(userId, toKey, existing.hidden, existing.alias, existing.order_key),
      c.env.DB.prepare(`DELETE FROM note_property_prefs WHERE user_id = ? AND key = ?`).bind(userId, fromKey),
    )
  }
  await c.env.DB.batch(statements)
  await commitChange(c, 'property', fromKey, 'upsert')
  return c.json({ queued: true }, 202)
})

notesViewsRoutes.post('/property-keys/delete', async (c) => {
  const userId = c.get('userId')
  const body = await smallBody(c)
  const key = validatePropertyRewriteKey(body.key, 'key')
  const keyKey = key.toLocaleLowerCase()
  await c.env.DB.batch([
    rewriteQueueStatement(c.env.DB, userId, 'property-delete', keyKey, key, ''),
    c.env.DB.prepare(`DELETE FROM note_property_prefs WHERE user_id = ? AND key = ?`).bind(userId, keyKey),
  ])
  await commitChange(c, 'property', keyKey, 'delete')
  return c.json({ queued: true }, 202)
})