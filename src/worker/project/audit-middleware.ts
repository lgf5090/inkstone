import type { Context } from 'hono'
import type { AppBindings } from '../env'
import { JSON_BODY_LIMITS, readStreamTextWithinLimit } from '../lib/request'
import { recordProjectActivity } from './enhance'
import { recordProjectActivityChanges, type ProjectAuditSnapshot } from './audit'
import { readProjectAuditSnapshots } from './audit-snapshots'
import { PROJECT_D1_BATCH_STATEMENT_LIMIT } from './d1'
import { collectProjectAuditChanges, isAuditRecord, projectAuditTargets } from './routes-support'
import { projectWriteResponsePayload, projectWriteTargetIds } from './write-target'

export async function projectAuditMiddleware(c: Context<AppBindings>, next: () => Promise<void>): Promise<void> {
  const method = c.req.method.toUpperCase()
  const isRead = method === 'GET' || method === 'HEAD' || method === 'OPTIONS'
  const skipCapture = isRead || /^\/api\/project\/(boards\/import(?:-account)?$|boards\/[^/]+\/files$)/.test(c.req.path)
  if (!skipCapture) {
    const raw = await readStreamTextWithinLimit(c.req.raw.clone().body, JSON_BODY_LIMITS.project)
    let input: unknown
    try {
      input = raw ? JSON.parse(raw) as unknown : undefined
    } catch {
      input = undefined
    }
    c.set('projectAuditInput', input)
    let batchTooLarge = false
    if (/^\/api\/project\/boards\/[^/]+\/batch$/.test(c.req.path) && isAuditRecord(input)) {
      const cards = Array.isArray(input.cards) ? input.cards : []
      const statementCount = cards.reduce((count, row) => {
        if (!isAuditRecord(row) || !isAuditRecord(row.patch)) return count
        const values = isAuditRecord(row.patch.values) ? row.patch.values : {}
        return count + 1 + Object.keys(values).length
      }, 0) + (Array.isArray(input.contents) ? input.contents.length : 0) + (Array.isArray(input.views) ? input.views.length : 0)
      batchTooLarge = statementCount > PROJECT_D1_BATCH_STATEMENT_LIMIT
    }
    const oversized = raw === null || new TextEncoder().encode(raw).byteLength > JSON_BODY_LIMITS.project
    const targets = oversized || batchTooLarge ? [] : projectAuditTargets(c.req.path, method, input)
    const snapshots: ProjectAuditSnapshot[] = await readProjectAuditSnapshots(c, targets)
    c.set('projectAuditBefore', snapshots)
  }
  await next()
  if (isRead || !c.res.ok) return
  const target = c.get('projectWriteTarget')
  if (!target) return
  const now = c.get('projectWriteNow') ?? Date.now()
  const { targetId } = await projectWriteTargetIds(c, target)
  const payload = await projectWriteResponsePayload(c)
  const actor = c.get('userId') ?? c.get('user')?.id ?? ''
  const path = target.path
  const record = (async () => {
    const changes = await collectProjectAuditChanges(c, payload).catch((error: unknown) => {
      console.warn('[inkstone] project activity diff failed:', error instanceof Error ? error.message : error)
      return []
    })
    const activityId = await recordProjectActivity(c.env.DB, target.boardId, actor, method.toLowerCase(), targetId, `${method} ${path} board=${target.boardId} target=${targetId}`, now)
    await recordProjectActivityChanges(c.env.DB, activityId, target.boardId, actor, changes, now)
  })()
  record.catch((error: unknown) => console.warn('[inkstone] project activity record failed:', error instanceof Error ? error.message : error))
  try { c.executionCtx?.waitUntil(record) } catch { /* no ExecutionContext in tests */ }
}