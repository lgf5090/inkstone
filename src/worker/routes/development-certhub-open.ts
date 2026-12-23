import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { AppBindings } from '../env'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { sha256Hex, toBase64 } from '../lib/encoding'
import { consumeD1MinuteBudget } from '../lib/rate-limit'
import { CERTHUB_LIMITS } from '@shared/development/certhub/limits'
import { actionSchema, createOrderSchema, revokeSchema } from '@shared/development/certhub/validation'
import { createOrderForUser } from '../development/certhub/orders'
import { runOrderAction } from '../development/certhub/action-result'
import { kickOrder } from '../development/certhub/worker'
import { decryptCerthubOrderKey } from '../lib/crypto'
import { exportPassword } from '../development/certhub/export-password'
import { pemToPfx } from '../development/certhub/crypto/pfx'
import { splitCertificateChain } from '../development/certhub/crypto/pem'
import { buildCerthubZip } from '../development/certhub/export/zip'
import {
  appendEvent,
  decodeCursor,
  findOrder,
  findTokenByHash,
  insertApiLog,
  listDomains,
  listOrders,
  orderWithDomains,
  readUsage,
  touchToken,
  tryReserveUsage,
  usageDay,
} from '../development/certhub/store'
import { CERTHUB_ORDER_SOURCES, type CerthubCa, type CerthubOrderSource, type CerthubOrderStatus } from '@shared/development/certhub/types'
import { parseOrderSort } from '@shared/development/certhub/sorting'
import { readCerthubText } from '../development/certhub/storage'
import { assertCerthubTestOverridesAllowed } from '../development/certhub/environment-guard'

export const developmentCerthubOpenRoutes = new Hono<AppBindings>()

developmentCerthubOpenRoutes.use('/v1/*', async (c, next) => {
  const startedAt = Date.now()
  let failureStatus = 0
  let failureCode: string | null = null
  try {
    await next()
  } catch (reason) {
    if (reason instanceof ApiError) {
      failureStatus = reason.status
      failureCode = reason.code
    } else {
      failureStatus = 500
      failureCode = 'internal_error'
    }
    throw reason
  } finally {
    const userId = c.get('certhubApiUserId')
    const tokenId = c.get('certhubApiTokenId')
    if (userId && tokenId) {
      const status = failureStatus || c.res.status
      let errorCode = failureCode
      if (!errorCode && status >= 400) {
        try {
          const payload = await c.res.clone().json() as { error?: { code?: string } }
          errorCode = payload.error?.code ?? 'unknown'
        } catch (reason) {
          console.warn('[certhub] api log error code parse failed:', reason instanceof Error ? reason.name : 'unknown')
        }
      }
      const pathname = new URL(c.req.url).pathname
      const suffix = pathname.indexOf('/v1/')
      const path = suffix >= 0 ? pathname.slice(suffix) : pathname
      await insertApiLog(c.env.DB, {
        userId,
        tokenId,
        method: c.req.method,
        path,
        status,
        durationMs: Date.now() - startedAt,
        errorCode,
      }).catch((reason) => {
        console.warn('[certhub] api log write failed:', reason instanceof Error ? reason.name : 'unknown')
      })
    }
  }
})

interface ApiAuth {
  userId: string
  tokenId: string
  scopes: Set<string>
  lastUsedAt: number | null
}

async function authenticate(c: Context<AppBindings>): Promise<ApiAuth> {
  assertCerthubTestOverridesAllowed(c.env)
  const header = c.req.header('Authorization') ?? ''
  const bearer = header.startsWith('Bearer ') ? header.slice(7).trim() : ''
  const token = bearer || (c.req.header('X-Certhub-Token') ?? '').trim()
  if (!token.startsWith('crt_')) throw ApiError.unauthenticated('A certificate API token is required')
  const row = await findTokenByHash(c.env.DB, await sha256Hex(token))
  if (!row || row.revoked_at !== null) throw ApiError.unauthenticated('The certificate API token is not valid')
  if (row.expires_at !== null && row.expires_at <= Date.now()) throw ApiError.unauthenticated('The certificate API token has expired')
  const caller = `${row.user_id}:${row.id}`
  await consumeD1MinuteBudget(
    c.env.DB,
    'certhub:api-requests',
    caller,
    CERTHUB_LIMITS.apiRequestsPerMinute,
    'The API request budget is exhausted',
  )
  const today = usageDay()
  const allowed = await tryReserveUsage(c.env.DB, row.user_id, 'api_calls', today, CERTHUB_LIMITS.apiRequestsPerDay)
  if (!allowed) throw new ApiError(429, 'too_many_attempts', 'The daily API request budget is exhausted')
  await touchToken(c.env.DB, row.user_id, row.id, row.last_used_at)
  c.set('certhubApiUserId', row.user_id)
  c.set('certhubApiTokenId', row.id)
  return { userId: row.user_id, tokenId: row.id, scopes: new Set(row.scopes.split(',')), lastUsedAt: row.last_used_at }
}

function requireScope(auth: ApiAuth, scope: string): void {
  if (!auth.scopes.has(scope)) throw ApiError.forbidden(`The API token is missing the ${scope} scope`)
}

async function parseBody<T>(c: Context<AppBindings>, schema: z.ZodType<T>): Promise<T> {
  const raw = await readJson<unknown>(c, JSON_BODY_LIMITS.medium)
  const parsed = schema.safeParse(raw)
  if (!parsed.success) throw ApiError.badRequest(parsed.error.issues[0]?.message ?? 'invalid request body')
  return parsed.data
}

developmentCerthubOpenRoutes.post('/v1/orders', async (c) => {
  const auth = await authenticate(c)
  requireScope(auth, 'issue')
  const body = await parseBody(c, createOrderSchema)
  const caller = `${auth.userId}:${auth.tokenId}`
  await consumeD1MinuteBudget(
    c.env.DB,
    'certhub:api-create-order',
    caller,
    CERTHUB_LIMITS.createOrderPerMinute,
    'The API order budget is exhausted',
  )
  await consumeD1MinuteBudget(
    c.env.DB,
    'certhub:api-issues',
    caller,
    CERTHUB_LIMITS.apiIssuesPerMinute,
    'The API issuance budget is exhausted',
  )
  const today = usageDay()
  const issued = await readUsage(c.env.DB, auth.userId, 'orders_created', today)
  if (issued >= CERTHUB_LIMITS.apiIssuesPerDay) throw new ApiError(429, 'too_many_attempts', 'The daily API issuance budget is exhausted')
  const environment = c.env.CERTHUB_ALLOW_STAGING === '1' && c.req.query('environment') === 'staging'
    ? 'staging'
    : 'production'
  const result = await createOrderForUser(
    c.env,
    c.env.DB,
    auth.userId,
    '',
    body,
    'api',
    (c.req.header('Idempotency-Key') ?? '').trim().slice(0, 128),
    environment,
  )
  if (!result.reused) c.executionCtx.waitUntil(kickOrder(c.env, c.env.DB, auth.userId, result.order.id))
  return c.json({ ok: true, data: { order: result.order, reused: result.reused } }, result.reused ? 200 : 202)
})

developmentCerthubOpenRoutes.get('/v1/orders', async (c) => {
  const auth = await authenticate(c)
  requireScope(auth, 'read')
  const limit = Math.min(CERTHUB_LIMITS.listPageMax, Math.max(1, Number(c.req.query('limit') ?? CERTHUB_LIMITS.listPageDefault)))
  const sort = parseOrderSort(c.req.query('sort'))
  if (!sort) throw ApiError.badRequest('Unknown sort')
  const cursor = c.req.query('cursor')
  const decoded = cursor ? decodeCursor(cursor) : null
  const query = c.req.query()
  const expiring = query.expiring ? Number(query.expiring) : undefined
  const status = query.status && /^[a-z_]+$/.test(query.status) ? query.status as CerthubOrderStatus : undefined
  const ca = query.ca && /^[a-z-]+$/.test(query.ca) ? query.ca as CerthubCa : undefined
  const source = query.source && (CERTHUB_ORDER_SOURCES as readonly string[]).includes(query.source) ? query.source as CerthubOrderSource : undefined
  const tag = query.tag?.trim().slice(0, CERTHUB_LIMITS.maxOrderTagLength)
  const result = await listOrders(c.env.DB, auth.userId, {
    q: query.q,
    sort,
    cursor: decoded,
    limit,
    status,
    ca,
    source,
    tag: tag || undefined,
    expiringWithinDays: Number.isFinite(expiring) ? expiring : undefined,
  })
  return c.json({ ok: true, data: result })
})

developmentCerthubOpenRoutes.get('/v1/orders/:id', async (c) => {
  const auth = await authenticate(c)
  requireScope(auth, 'read')
  const order = await findOrder(c.env.DB, auth.userId, c.req.param('id'))
  if (!order) throw ApiError.notFound('The certificate order was not found')
  const domains = await listDomains(c.env.DB, auth.userId, order.id)
  return c.json({ ok: true, data: { order: orderWithDomains(order, domains) } })
})

developmentCerthubOpenRoutes.get('/v1/orders/:id/download', async (c) => {
  const auth = await authenticate(c)
  const order = await findOrder(c.env.DB, auth.userId, c.req.param('id'))
  if (!order) throw ApiError.notFound('The certificate order was not found')
  const kind = c.req.query('kind') ?? 'fullchain'
  if (!(DOWNLOAD_KINDS as readonly string[]).includes(kind)) throw ApiError.badRequest('Unknown download kind')
  if (kind === 'key') requireScope(auth, 'read-key')
  else requireScope(auth, 'read')
  await consumeD1MinuteBudget(
    c.env.DB,
    kind === 'key' ? 'certhub:api-key-download' : 'certhub:api-download',
    `${auth.userId}:${auth.tokenId}`,
    kind === 'key' ? CERTHUB_LIMITS.keyDownloadPerMinute : CERTHUB_LIMITS.downloadPerMinute,
    'The certificate download budget is exhausted',
  )
  if (!order.cert_object_key && kind !== 'csr' && kind !== 'key') throw ApiError.notFound('The certificate is not ready')
  if (kind === 'key') {
    if (!order.key_object_key || order.key_purged_at !== null) throw ApiError.notFound('The private key is not available')
    const ciphertext = await readCerthubText(c.env, order.key_object_key)
    const privateKey = ciphertext ? await decryptCerthubOrderKey(c.env, order.id, ciphertext) : null
    if (!privateKey) throw new ApiError(503, 'vault_unavailable', 'The private key could not be decrypted')
    await appendEvent(c.env.DB, {
      userId: auth.userId, orderId: order.id, actor: 'api', kind: 'key.downloaded', level: 'warn', messageCode: 'key.downloaded',
    })
    return new Response(privateKey, {
      headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${order.id}-key.pem"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    })
  }
  let content: string
  if (kind === 'csr') {
    content = await readCerthubText(c.env, order.csr_object_key) ?? ''
  } else {
    const fullchain = await readCerthubText(c.env, order.cert_object_key) ?? ''
    const { leaf, chain } = splitCertificateChain(fullchain)
    content = kind === 'chain' ? chain : kind === 'cert' ? leaf : fullchain
  }
  if (!content) throw ApiError.notFound('The requested certificate file is missing')
  return new Response(content, {
    headers: {
      'Content-Type': 'application/x-pem-file',
      'Content-Disposition': `attachment; filename="${order.id}-${kind}.pem"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Expose-Headers': 'Content-Disposition',
    },
  })
})

const DOWNLOAD_KINDS = ['fullchain', 'cert', 'chain', 'key', 'csr'] as const

developmentCerthubOpenRoutes.get('/v1/orders/:id/export', async (c) => {
  const auth = await authenticate(c)
  requireScope(auth, 'read-key')
  const order = await findOrder(c.env.DB, auth.userId, c.req.param('id'))
  if (!order) throw ApiError.notFound('The certificate order was not found')
  const kind = c.req.query('kind')
  if (kind !== 'zip' && kind !== 'pfx') throw ApiError.badRequest('Unknown export kind')
  await consumeD1MinuteBudget(
    c.env.DB,
    'certhub:api-key-export',
    `${auth.userId}:${auth.tokenId}`,
    CERTHUB_LIMITS.keyDownloadPerMinute,
    'The certificate export budget is exhausted',
  )
  const fullchain = await readCerthubText(c.env, order.cert_object_key)
  const ciphertext = await readCerthubText(c.env, order.key_object_key)
  const privateKey = ciphertext ? await decryptCerthubOrderKey(c.env, order.id, ciphertext) : null
  if (!fullchain || !privateKey) throw ApiError.notFound('The certificate material is incomplete')
  await appendEvent(c.env.DB, {
    userId: auth.userId, orderId: order.id, actor: 'api', kind: 'key.downloaded', level: 'warn', messageCode: 'key.downloaded',
    detail: { kind },
  })
  if (kind === 'pfx') {
    const password = exportPassword()
    const bytes = pemToPfx(privateKey, fullchain, password, order.id)
    return c.json({
      ok: true,
      data: {
        filename: `${order.id}.pfx`,
        contentType: 'application/x-pkcs12',
        password,
        base64: toBase64(bytes),
      },
    })
  }
  const { leaf, chain } = splitCertificateChain(fullchain)
  const zip = buildCerthubZip([
    { path: 'fullchain.pem', content: fullchain },
    { path: 'cert.pem', content: leaf },
    { path: 'chain.pem', content: chain },
    { path: 'privkey.pem', content: privateKey },
  ])
  return new Response(zip, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${order.id}.zip"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      'Access-Control-Expose-Headers': 'Content-Disposition',
    },
  })
})

developmentCerthubOpenRoutes.post('/v1/orders/:id/actions', async (c) => {
  const auth = await authenticate(c)
  const body = await parseBody(c, actionSchema)
  if (body.action === 'revoke') requireScope(auth, 'revoke')
  else requireScope(auth, 'issue')
  if (body.action === 'delete' || body.action === 'purge_key') throw ApiError.forbidden('This action is not available over the API')
  await consumeD1MinuteBudget(
    c.env.DB,
    'certhub:api-action',
    `${auth.userId}:${auth.tokenId}`,
    CERTHUB_LIMITS.actionPerMinute,
    'The API action budget is exhausted',
  )
  const result = await runOrderAction(c.env, c.env.DB, auth.userId, c.req.param('id'), body.action, 'api', {
    domainId: body.domainId,
    revokeReason: body.revokeReason,
  })
  const domains = await listDomains(c.env.DB, auth.userId, c.req.param('id'))
  return c.json({ ok: true, data: { order: orderWithDomains(result.order, domains), retryAfterMs: result.retryAfterMs } })
})

developmentCerthubOpenRoutes.post('/v1/orders/:id/revoke', async (c) => {
  const auth = await authenticate(c)
  requireScope(auth, 'revoke')
  const body = await parseBody(c, revokeSchema)
  await consumeD1MinuteBudget(
    c.env.DB,
    'certhub:api-action',
    `${auth.userId}:${auth.tokenId}`,
    CERTHUB_LIMITS.actionPerMinute,
    'The API action budget is exhausted',
  )
  const result = await runOrderAction(c.env, c.env.DB, auth.userId, c.req.param('id'), 'revoke', 'api', {
    revokeReason: body.reason ?? 0,
  })
  const domains = await listDomains(c.env.DB, auth.userId, c.req.param('id'))
  return c.json({ ok: true, data: { order: orderWithDomains(result.order, domains), retryAfterMs: result.retryAfterMs } })
})
