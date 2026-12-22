import { registerProjectCardRoutes } from './routes-cards'
import { projectPublicRoutes, registerProjectCategoryRoutes } from './routes-public'
import { registerProjectBoardRoutes } from './routes-boards'
import { registerProjectBoardSettingsRoutes } from './routes-board-settings'
import { registerProjectCardDetailRoutes } from './routes-card-detail'
import { Hono } from 'hono'

import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { requireAuth } from '../middleware/auth'
import { projectUserId } from './auth'
import { claimProjectWriteReceipt, completeProjectWriteReceipt, discardProjectWriteReceipt, projectWriteFingerprint, PROJECT_WRITE_CLAIM_TTL_MS, readProjectWriteReceipt } from './idempotency'
import { projectTokenFromAuthorization, verifyProjectApiToken } from './tokens'
import { TOKEN_ACCOUNT_EXPORT_PATH, TOKEN_SESSION_ONLY_PATH, assertProjectReceiptAccess, assertProjectTokenBodyScope, projectWriteBoardId, projectWriteOwnerRequired, projectWriteRequiredRole } from './routes-support'
import { projectD1Budget } from './d1-budget'
import { projectAuditMiddleware } from './audit-middleware'
import { projectBoardCursorMiddleware } from './board-cursor-middleware'
import { projectRealtimeMiddleware } from './realtime-middleware'
import { projectWebhookMiddleware } from './webhook-middleware'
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

projectRoutes.use('*', projectWebhookMiddleware)
projectRoutes.use('*', projectRealtimeMiddleware)
projectRoutes.use('*', projectAuditMiddleware)
projectRoutes.use('*', projectBoardCursorMiddleware)

export { projectPublicRoutes }
registerProjectBoardRoutes(projectRoutes)
registerProjectBoardSettingsRoutes(projectRoutes)
registerProjectCardDetailRoutes(projectRoutes)
registerProjectCardRoutes(projectRoutes)
registerProjectCategoryRoutes(projectRoutes)
