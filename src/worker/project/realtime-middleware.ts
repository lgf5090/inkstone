import type { Context } from 'hono'
import type { AppBindings } from '../env'
import { broadcastProjectChange } from './realtime'
import { originOf } from '../lib/notify'
import { projectWriteTargetIds } from './write-target'

export async function projectRealtimeMiddleware(c: Context<AppBindings>, next: () => Promise<void>): Promise<void> {
  await next()
  const method = c.req.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS' || !c.res.ok) return
  const target = c.get('projectWriteTarget')
  if (!target) return
  const now = c.get('projectWriteNow') ?? Date.now()
  const { targetId, cardId } = await projectWriteTargetIds(c, target)
  const task = broadcastProjectChange(c.env, target.boardId, now, originOf(c), {
    entity: target.entity,
    ...(cardId ? { cardId } : {}),
    ...(target.entity === 'comment' ? { commentId: targetId } : {}),
  }, (t) => {
    try { c.executionCtx?.waitUntil(t) } catch { /* no ExecutionContext in tests */ }
  })
  task.catch((error: unknown) => console.warn('[inkstone] project fan-out failed:', error instanceof Error ? error.message : error))
}