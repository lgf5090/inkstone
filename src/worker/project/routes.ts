import { registerProjectCardRoutes } from './routes-cards'
import { projectPublicRoutes, registerProjectCategoryRoutes } from './routes-public'
import { registerProjectBoardRoutes } from './routes-boards'
import { registerProjectBoardSettingsRoutes } from './routes-board-settings'
import { registerProjectCardDetailRoutes } from './routes-card-detail'
import { Hono } from 'hono'

import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readStreamTextWithinLimit } from '../lib/request'
import { requireAuth } from '../middleware/auth'

import { originOf } from '../lib/notify'
import { broadcastProjectChange } from './realtime'

import { projectUserId } from './auth'
import { projectWebhookEvent } from '@shared/project/integrations'
import type { ProjectRealtimeEntity } from '@shared/types'
import { recordProjectActivityChanges, type ProjectAuditSnapshot } from './audit'
import { claimProjectWriteReceipt, completeProjectWriteReceipt, discardProjectWriteReceipt, projectWriteFingerprint, PROJECT_WRITE_CLAIM_TTL_MS, readProjectWriteReceipt } from './idempotency'
import { projectTokenFromAuthorization, verifyProjectApiToken } from './tokens'
import { deliverProjectWebhook, enqueueProjectWebhookEvents } from './webhooks'

import { PROJECT_D1_BATCH_STATEMENT_LIMIT } from './d1'

import { touchProjectBoard } from './bundle'

import { recordProjectActivity } from './enhance'

import { dispatchProjectSlackEvent } from './integrations'
import { TOKEN_ACCOUNT_EXPORT_PATH, TOKEN_SESSION_ONLY_PATH, assertProjectReceiptAccess, assertProjectTokenBodyScope, collectProjectAuditChanges, isAuditRecord, projectAuditTargets, projectWriteBoardId, projectWriteOwnerRequired, projectWriteRequiredRole } from './routes-support'
import { projectD1Budget } from './d1-budget'
import { readProjectAuditSnapshots } from './audit-snapshots'
export const projectRoutes = new Hono<AppBindings>()

projectRoutes.use('*', projectD1Budget)

/**
 * Machine clients authenticate with a hashed, board-scoped token instead of a cookie. Setting
 * `userId` lets every existing route reuse `requireBoard`; the scope and board checks below are the
 * extra boundaries a token needs, and the management endpoints stay session-only so a token can
 * never mint another token or add an outbound target.
 */
projectRoutes.use('*', async (c, next) => {
  const secret = projectTokenFromAuthorization(c.req.header('Authorization'))
  if (!secret) return next()
  const auth = await verifyProjectApiToken(c.env.DB, secret, Date.now())
  if (!auth) throw ApiError.unauthenticated('Invalid API token')
  const path = c.req.path
  if (TOKEN_SESSION_ONLY_PATH.test(path) || TOKEN_ACCOUNT_EXPORT_PATH.test(path)
    || (c.req.method.toUpperCase() === 'DELETE' && /^\/api\/project\/boards\/[^/]+$/.test(path))) {
    throw ApiError.forbidden('This operation requires a browser session')
  }
  if (auth.scope === 'read' && !['GET', 'HEAD', 'OPTIONS'].includes(c.req.method.toUpperCase())) {
    throw ApiError.forbidden('This token is read-only')
  }
  if (auth.boardId) {
    let boardId = /^\/api\/project\/boards\/([^/]+)(?:\/|$)/.exec(path)?.[1]
    if (!boardId) {
      const child = /^\/api\/project\/(cards|views|contents|comments|files)\/([^/]+)/.exec(path)
      if (child) {
        const table = {
          cards: 'project_cards', views: 'project_views', contents: 'project_card_contents',
          comments: 'project_comments', files: 'project_attachments',
        }[child[1] as 'cards' | 'views' | 'contents' | 'comments' | 'files']
        const row = await c.env.DB.prepare(`SELECT board_id FROM ${table} WHERE id = ?1`).bind(child[2]).first<{ board_id: string }>()
        boardId = row?.board_id
      }
    }
    if (boardId !== auth.boardId) throw ApiError.notFound('Board not found')
    await assertProjectTokenBodyScope(c, auth.boardId)
  }
  c.set('userId', auth.userId)
  c.set('projectTokenId', auth.id)
  await next()
})

projectRoutes.use('*', requireAuth)

/**
 * A queued offline write replays under the key it was minted with. A pending claim prevents concurrent
 * duplicate execution; a completed receipt is replayed only after its original resource role is checked
 * again, and only for the same method, path and request body.
 */
const PROJECT_IDEMPOTENT_BODY_LIMIT = 64 * 1024
const PROJECT_SECRET_RESPONSE_PATH = /^\/api\/project\/(?:tokens(?:\/|$)|boards\/[^/]+\/(?:webhooks|integrations)(?:\/|$))/

async function readProjectIdempotentBody(stream: ReadableStream<Uint8Array> | null | undefined): Promise<string | null> {
  if (!stream) return ''
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  let released = false
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      total += value.byteLength
      if (total > PROJECT_IDEMPOTENT_BODY_LIMIT) {
        void reader.cancel('payload_too_large').catch(() => undefined)
        reader.releaseLock()
        released = true
        return null
      }
      chunks.push(value)
    }
  } finally {
    if (!released) reader.releaseLock()
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

projectRoutes.use('*', async (c, next) => {
  const key = c.req.header('Idempotency-Key')
  const method = c.req.method.toUpperCase()
  const url = new URL(c.req.url)
  if (!key || !/^[A-Za-z0-9_-]{8,64}$/.test(key) || method === 'GET' || method === 'HEAD' || method === 'OPTIONS'
    || (method === 'POST' && PROJECT_SECRET_RESPONSE_PATH.test(url.pathname))) {
    await next()
    return
  }
  if (!/^application\/json(?:\s*;|$)/i.test(c.req.header('Content-Type') ?? '')) {
    await next()
    return
  }
  const declared = c.req.header('Content-Length')
  if (declared !== undefined && Number(declared) > PROJECT_IDEMPOTENT_BODY_LIMIT) {
    await next()
    return
  }
  const userId = projectUserId(c)
  const body = await readProjectIdempotentBody(c.req.raw.clone().body)
  if (body === null) {
    await next()
    return
  }
  const bodyBytes = new TextEncoder().encode(body)
  const bodyHash = await projectWriteFingerprint(bodyBytes)
  const path = `${url.pathname}${url.search}`
  const boardId = await projectWriteBoardId(c)
  const ownerRequired = projectWriteOwnerRequired(c, body)
  const requiredRole = projectWriteRequiredRole(c, boardId)

  let claimed = false
  for (let attempt = 0; attempt < 2; attempt += 1) {
    claimed = await claimProjectWriteReceipt(c.env.DB, userId, key, {
      method,
      path,
      bodyHash,
      boardId,
      requiredRole,
      ownerRequired,
    }, Date.now())
    if (claimed) break
    const stored = await readProjectWriteReceipt(c.env.DB, userId, key)
    if (stored?.state === 'legacy' || (stored?.state === 'pending' && Date.now() - stored.createdAt > PROJECT_WRITE_CLAIM_TTL_MS)) {
      await discardProjectWriteReceipt(c.env.DB, userId, key)
      continue
    }
    if (!stored || stored.state !== 'complete') throw ApiError.conflict('Idempotency key is already in progress')
    if (stored.method !== method || stored.path !== path || stored.bodyHash !== bodyHash) {
      throw ApiError.conflict('Idempotency key was already used for a different request')
    }
    await assertProjectReceiptAccess(c, stored, body)
    return new Response(stored.body, {
      status: stored.status,
      headers: { 'Content-Type': 'application/json' },
    })
  }
  if (!claimed) throw ApiError.conflict('Idempotency key is already in progress')

  try {
    await next()
    if (!c.res.ok || !(c.res.headers.get('content-type') ?? '').includes('application/json')) {
      await discardProjectWriteReceipt(c.env.DB, userId, key)
      return
    }
    const responseBody = await c.res.clone().text()
    if (responseBody.length > 64 * 1024) {
      await discardProjectWriteReceipt(c.env.DB, userId, key)
      return
    }
    await completeProjectWriteReceipt(c.env.DB, userId, key, c.res.status, responseBody, Date.now())
  } catch (error) {
    await discardProjectWriteReceipt(c.env.DB, userId, key)
    throw error
  }
})

projectRoutes.use('*', async (c, next) => {
  const method = c.req.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS' || /^\/api\/project\/(boards\/import(?:-account)?$|boards\/[^/]+\/files$)/.test(c.req.path)) {
    await next()
    return
  }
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
  await next()
})

/**
 * After any successful board-scoped write, tell every member's sync hub so open boards refetch. The
 * board id comes from the path for /boards/:id and from a row lookup for the child entities; routes
 * that own no board (categories, subscriptions, import) fall through untouched.
 */
projectRoutes.use('*', async (c, next) => {
  await next()
  const method = c.req.method.toUpperCase()
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS' || !c.res.ok) return
  const path = c.req.path
  let boardId: string | undefined
  let targetId = ''
  let entity: ProjectRealtimeEntity = 'card'
  let cardId: string | undefined
  const boardMatch = /^\/api\/project\/boards\/([^/]+)(?:\/|$)/.exec(path)
  if (boardMatch && boardMatch[1] !== 'import' && boardMatch[1] !== 'from-template') {
    boardId = boardMatch[1]
    targetId = boardMatch[1]
    entity = 'board'
  } else {
    const child = /^\/api\/project\/(cards|views|contents|comments)\/([^/]+)/.exec(path)
    if (child) {
      const table = { cards: 'project_cards', views: 'project_views', contents: 'project_card_contents', comments: 'project_comments' }[child[1] as 'cards' | 'views' | 'contents' | 'comments']
      const row = await c.env.DB.prepare(`SELECT board_id FROM ${table} WHERE id = ?1`).bind(child[2]).first<{ board_id: string }>()
      boardId = row?.board_id
      targetId = child[2]
      if (child[1] === 'cards') cardId = child[2]
      if (child[1] === 'comments') entity = 'comment'
      else if (child[1] === 'contents') entity = 'content'
      else if (child[1] === 'views') entity = 'view'
    }
  }
  if (!boardId) return
  if (/\/presence$/.test(path)) return
  const cardMatch = /^\/api\/project\/cards\/([^/]+)/.exec(path)
  if (cardMatch) cardId = cardMatch[1]
  if (path.includes('/comments')) entity = 'comment'
  else if (path.includes('/contents')) entity = 'content'
  else if (path.includes('/views')) entity = 'view'
  else if (path.includes('/cards')) entity = 'card'
  // Per-reader preferences are not board content: bumping the cursor would make every other tab
  // refetch, and recording them would fill the activity feed with the act of choosing a tab.
  if (/\/(default-view|card-marks)$/.test(path)) return
  const now = Date.now()
  // Every board-scoped write advances the board's stamp, which is the cursor open tabs poll. Child
  // edits, deletes and moves would otherwise leave it behind and a second tab would never converge.
  await touchProjectBoard(c.env.DB, boardId, now).catch((error: unknown) => {
    console.warn('[inkstone] project board cursor bump failed:', error instanceof Error ? error.message : error)
  })
  const actor = c.get('userId') ?? c.get('user')?.id ?? ''
  let payload: Record<string, unknown> | null = null
  if ((c.res.headers.get('content-type') ?? '').includes('application/json')) {
    payload = await c.res.clone().json().catch((error: unknown) => {
      console.warn('[inkstone] project activity response read failed:', error instanceof Error ? error.message : error)
      return null
    }) as Record<string, unknown> | null
    for (const value of Object.values(payload ?? {})) {
      if (value && typeof value === 'object') {
        if (typeof (value as { id?: unknown }).id === 'string') targetId = (value as { id: string }).id
        if (typeof (value as { cardId?: unknown }).cardId === 'string') cardId = (value as { cardId: string }).cardId
      }
    }
  }
  const record = (async () => {
    const changes = await collectProjectAuditChanges(c, payload).catch((error: unknown) => {
      console.warn('[inkstone] project activity diff failed:', error instanceof Error ? error.message : error)
      return []
    })
    const activityId = await recordProjectActivity(c.env.DB, boardId, actor, method.toLowerCase(), targetId, `${method} ${path} board=${boardId} target=${targetId}`, now)
    await recordProjectActivityChanges(c.env.DB, activityId, boardId, actor, changes, now)
  })()
  record.catch((error: unknown) => console.warn('[inkstone] project activity record failed:', error instanceof Error ? error.message : error))
  try { c.executionCtx?.waitUntil(record) } catch { /* no ExecutionContext in tests */ }
  const task = broadcastProjectChange(c.env, boardId, now, originOf(c), {
    entity,
    ...(cardId ? { cardId } : {}),
    ...(entity === 'comment' ? { commentId: targetId } : {}),
  }, (t) => {
    // Best-effort: the test harness fetches without an ExecutionContext, whose getter throws.
    try { c.executionCtx?.waitUntil(t) } catch { /* no ExecutionContext in tests */ }
  })
  task.catch((error: unknown) => console.warn('[inkstone] project fan-out failed:', error instanceof Error ? error.message : error))
  if (!path.includes('/webhooks') && !path.includes('/tokens')) {
    const event = projectWebhookEvent(method, path)
    const delivery = enqueueProjectWebhookEvents(c.env.DB, boardId, event, {
      boardId, event, targetId, method, path, at: now,
    }, now).then((ids) => Promise.all(ids.map((id) => deliverProjectWebhook(c.env.DB, c.env, id, Date.now()))))
    delivery.catch((error: unknown) => {
      console.warn('[inkstone] project webhook dispatch failed:', error instanceof Error ? error.message : error)
    })
    try { c.executionCtx?.waitUntil(delivery) } catch { /* no ExecutionContext in tests */ }
    if (event.startsWith('card.')) {
      const slack = dispatchProjectSlackEvent(c.env.DB, c.env, boardId, event, targetId)
      slack.catch((error: unknown) => console.warn('[inkstone] project Slack dispatch failed:', error instanceof Error ? error.message : error))
      try { c.executionCtx?.waitUntil(slack) } catch { /* no ExecutionContext in tests */ }
    }
  }
})

export { projectPublicRoutes }
registerProjectBoardRoutes(projectRoutes)
registerProjectBoardSettingsRoutes(projectRoutes)
registerProjectCardDetailRoutes(projectRoutes)
registerProjectCardRoutes(projectRoutes)
registerProjectCategoryRoutes(projectRoutes)
