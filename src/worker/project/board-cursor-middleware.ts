import type { Context } from 'hono'
import type { AppBindings } from '../env'
import { touchProjectBoard } from './bundle'
import { resolveProjectWriteTarget } from './write-target'

export async function projectBoardCursorMiddleware(c: Context<AppBindings>, next: () => Promise<void>): Promise<void> {
  await next()
  const method = c.req.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS' || !c.res.ok) return
  const target = await resolveProjectWriteTarget(c)
  if (!target) return
  c.set('projectWriteTarget', target)
  const now = Date.now()
  c.set('projectWriteNow', now)
  await touchProjectBoard(c.env.DB, target.boardId, now).catch((error: unknown) => {
    console.warn('[inkstone] project board cursor bump failed:', error instanceof Error ? error.message : error)
  })
}