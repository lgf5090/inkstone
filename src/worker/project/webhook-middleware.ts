import type { Context } from 'hono'
import type { AppBindings } from '../env'
import { projectWebhookEvent } from '@shared/project/integrations'
import { deliverProjectWebhook, enqueueProjectWebhookEvents } from './webhooks'
import { dispatchProjectSlackEvent } from './integrations'
import { projectWriteTargetIds } from './write-target'

export async function projectWebhookMiddleware(c: Context<AppBindings>, next: () => Promise<void>): Promise<void> {
  await next()
  const method = c.req.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS' || !c.res.ok) return
  const target = c.get('projectWriteTarget')
  if (!target) return
  const path = c.req.path
  if (path.includes('/webhooks') || path.includes('/tokens')) return
  const now = c.get('projectWriteNow') ?? Date.now()
  const { targetId } = await projectWriteTargetIds(c, target)
  const event = projectWebhookEvent(method, path)
  const delivery = enqueueProjectWebhookEvents(c.env.DB, target.boardId, event, {
    boardId: target.boardId, event, targetId, method, path, at: now,
  }, now).then((ids) => Promise.all(ids.map((id) => deliverProjectWebhook(c.env.DB, c.env, id, Date.now()))))
  delivery.catch((error: unknown) => {
    console.warn('[inkstone] project webhook dispatch failed:', error instanceof Error ? error.message : error)
  })
  try { c.executionCtx?.waitUntil(delivery) } catch { /* no ExecutionContext in tests */ }
  if (event.startsWith('card.')) {
    const slack = dispatchProjectSlackEvent(c.env.DB, c.env, target.boardId, event, targetId)
    slack.catch((error: unknown) => console.warn('[inkstone] project Slack dispatch failed:', error instanceof Error ? error.message : error))
    try { c.executionCtx?.waitUntil(slack) } catch { /* no ExecutionContext in tests */ }
  }
}