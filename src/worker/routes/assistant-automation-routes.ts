/** Automation and notification routes for the assistant API. */
import { Hono } from 'hono'
import { AUTOMATION_KINDS, MAX_AUTOMATION_MESSAGE_CHARS, MAX_AUTOMATION_TARGET_ID_CHARS } from '@shared/assistant'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { AutomationService } from '../assistant/automations'
import { optionalText, requiredId, store } from './assistant-route-support'
export const automationRoutes = new Hono<AppBindings>()
// --------------------------------------------------------------- automations

automationRoutes.get('/automations', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const [automations, runs] = await Promise.all([s.listAutomations(), s.listRuns(30)])
  return c.json({ automations, runs, timezone: settings.timezone })
})

automationRoutes.post('/automations', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.settings)
  if (typeof body.kind !== 'string' || !AUTOMATION_KINDS.includes(body.kind as (typeof AUTOMATION_KINDS)[number])) {
    throw ApiError.badRequest('Unknown automation kind.')
  }
  const message = optionalText(body.message, MAX_AUTOMATION_MESSAGE_CHARS) ?? ''
  const automation = await new AutomationService(s, settings).create({
    name: typeof body.name === 'string' ? body.name : message,
    kind: body.kind as (typeof AUTOMATION_KINDS)[number],
    message,
    schedule: body.schedule,
    enabled: body.enabled !== false,
    // Checked by the service, which owns the rules about which kinds may carry them and whose stores can
    // say whether the reader has the folder or the page. Shape only is tested here, so a body carrying
    // `"folderId": 42` is refused as the malformed request it is rather than reaching a query.
    targetFolderId: optionalTargetId(body.folderId, 'folderId'),
    targetNoteId: optionalTargetId(body.noteId, 'noteId'),
  })
  await s.recordActivity('automation.created', automation.name)
  return c.json({ automation }, 201)
})

/**
 * An optional folder or page target, taken as the opaque id it is.
 *
 * Not gated on `isValidId`, because the ownership lookup the service runs is the check that matters and
 * it is a scoped, parameterised read: an id of any shape that is not one of this account's rows answers
 * the same way, and a schedule whose target cannot be found is refused rather than dropped. The length
 * bound is here so a body cannot carry a paragraph in an id field.
 */
export function optionalTargetId(value: unknown, field: 'folderId' | 'noteId'): string | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw ApiError.badRequest(`${field} must be a folder or note id.`)
  const id = value.trim()
  if (!id) return null
  if (id.length > MAX_AUTOMATION_TARGET_ID_CHARS) throw ApiError.badRequest(`${field} is too long to be an id.`)
  return id
}

automationRoutes.patch('/automations/:id', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  const id = requiredId(c.req.param('id'))
  const body = await readJson<Record<string, unknown>>(c, JSON_BODY_LIMITS.settings)
  // The whitelist below is the whole of what a schedule may be edited into: a body naming a `noteId` or a
  // `folderId` is not a field this route reads, so a routine keeps the page it was made against and the
  // reader sees the target they still have rather than a half-moved one. See `AutomationService.update`.
  const automation = await new AutomationService(s, settings).update(id, {
    ...(body.name !== undefined ? { name: String(body.name) } : {}),
    ...(body.message !== undefined ? { message: String(body.message) } : {}),
    ...(body.schedule !== undefined ? { schedule: body.schedule } : {}),
    ...(body.enabled !== undefined ? { enabled: Boolean(body.enabled) } : {}),
  })
  return c.json({ automation })
})

automationRoutes.delete('/automations/:id', async (c) => {
  const s = store(c)
  const settings = await s.getSettings()
  await new AutomationService(s, settings).delete(requiredId(c.req.param('id')))
  return c.json({ deleted: true })
})

// ------------------------------------------------------------- notifications

automationRoutes.get('/notifications', async (c) => {
  const s = store(c)
  const [notifications, unread] = await Promise.all([
    s.listNotifications({ unreadOnly: c.req.query('unread') === '1', limit: 50 }),
    s.unreadCount(),
  ])
  return c.json({ notifications, unread })
})

automationRoutes.post('/notifications/read', async (c) => {
  const s = store(c)
  const body = await readJson<{ id?: unknown }>(c, JSON_BODY_LIMITS.small).catch(() => ({}) as Record<string, unknown>)
  await s.markRead(typeof body.id === 'string' ? body.id : undefined)
  return c.json({ unread: await s.unreadCount() })
})

automationRoutes.delete('/notifications/:id', async (c) => {
  const s = store(c)
  await s.deleteNotification(requiredId(c.req.param('id')))
  return c.json({ unread: await s.unreadCount() })
})
