/** HTTP adapter for note webhook management. */
import { Hono } from 'hono'

import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { isValidId } from '../lib/id'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { createNoteWebhook, deleteNoteWebhook, listNoteWebhooks, regenerateNoteWebhookSecret, updateNoteWebhook } from '../notes/webhooks'

export const notesWebhookRoutes = new Hono<AppBindings>()

notesWebhookRoutes.get('/webhooks', async (c) => c.json({ webhooks: await listNoteWebhooks(c.env.DB, c.get('userId')) }))

notesWebhookRoutes.post('/webhooks', async (c) => {
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small)
  const result = await createNoteWebhook(c.env, c.get('userId'), body)
  return c.json(result, 201)
})

notesWebhookRoutes.patch('/webhooks/:id', async (c) => {
  const id = c.req.param('id')
  if (!isValidId(id)) throw ApiError.badRequest('Webhook id is not valid')
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.small)
  const webhook = await updateNoteWebhook(c.env.DB, c.get('userId'), id, body)
  if (!webhook) throw ApiError.notFound('Webhook not found')
  return c.json({ webhook })
})

notesWebhookRoutes.delete('/webhooks/:id', async (c) => {
  const id = c.req.param('id')
  if (!isValidId(id)) throw ApiError.badRequest('Webhook id is not valid')
  if (!await deleteNoteWebhook(c.env.DB, c.get('userId'), id)) throw ApiError.notFound('Webhook not found')
  return c.json({ ok: true })
})

notesWebhookRoutes.post('/webhooks/:id/secret', async (c) => {
  const id = c.req.param('id')
  if (!isValidId(id)) throw ApiError.badRequest('Webhook id is not valid')
  const result = await regenerateNoteWebhookSecret(c.env, c.get('userId'), id)
  if (!result) throw ApiError.notFound('Webhook not found')
  return c.json(result)
})