import { Hono, type Context } from 'hono'
import { z } from 'zod'
import type { AppBindings } from '../env'
import { requireAuth, requireOwner } from '../middleware/auth'
import { ApiError } from '../lib/errors'
import { JSON_BODY_LIMITS, readJson } from '../lib/request'
import { newId } from '../lib/id'
import { sha256Hex, toBase64 } from '../lib/encoding'
import { consumeD1MinuteBudget } from '../lib/rate-limit'
import { requireCurrentPassword } from '../lib/reauth'
import { decryptCerthubDnsCredential, decryptCerthubOrderKey, encryptCerthubDeploySecret, encryptCerthubDnsCredential } from '../lib/crypto'
import { deployOrderCertificate } from '../development/certhub/deploy'
import { CERTHUB_LIMITS } from '@shared/development/certhub/limits'
import {
  accountSchema,
  actionSchema,
  configPatchSchema,
  createOrderSchema,
  dnsProviderSchema,
  importOrderSchema,
  orderMetaSchema,
  providerBindSchema,
  settingsSchema,
  tokenCreateSchema,
  tokenPatchSchema,
} from '@shared/development/certhub/validation'
import { CERTHUB_ORDER_SOURCES, CERTHUB_ORDER_STATUSES, type CerthubAction, type CerthubActor, type CerthubConfigView, type CerthubOrderSource, type CerthubOrderStatus } from '@shared/development/certhub/types'
import { parseOrderSort } from '@shared/development/certhub/sorting'
import { accountRegistrationApiError, ensureAccount, importAccountKey, rotateAccountKey } from '../development/certhub/accounts'
import { quotaContext, verifyTurnstile } from '../development/certhub/quota'
import { createOrderForUser } from '../development/certhub/orders'
import { importCertificateForUser } from '../development/certhub/import'
import { bindOrderDomainProvider, canRunAction, handleOrderAction } from '../development/certhub/state-machine'
import { cleanupOrderDnsRecords } from '../development/certhub/state-machine-providers'
import { runOrderAction } from '../development/certhub/action-result'
import { kickOrder } from '../development/certhub/worker'
import {
  appendEvent,
  cancelJobsForOrder,
  decodeCursor,
  decodeEventCursor,
  deleteOrderRows,
  deleteProvider,
  expiringOrderCount,
  failedOrderCountSince,
  findOrder,
  findProvider,
  insertProvider,
  insertToken,
  keyReferencedElsewhere,
  listAccountsForUser,
  listAdminOrders,
  listApiLogs,
  listDomains,
  listEvents,
  listOrders,
  listProviders,
  listRecentEvents,
  listTokens,
  orderObjectKeys,
  orderOwnerId,
  orderStatusCounts,
  orderWithDomains,
  providerReferenced,
  readConfig,
  readSettings,
  replaceTokenAtomic,
  revokeToken,
  updateConfig,
  updateOrder,
  updateProvider,
  updateSettings,
  updateToken,
  usageDay,
  usageMonth,
  type OrderCursor,
} from '../development/certhub/store'
import {
  deleteCerthubObjects,
  readCerthubText,
} from '../development/certhub/storage'
import { assertCloudflareToken, normalizeCloudflareToken, verifyCloudflareConnection } from '../development/certhub/dns/cloudflare'
import { assertCerthubTestOverridesAllowed } from '../development/certhub/environment-guard'
import { pemToPfx } from '../development/certhub/crypto/pfx'
import { splitCertificateChain } from '../development/certhub/crypto/pem'
import { exportPassword } from '../development/certhub/export-password'
import { buildCerthubZip } from '../development/certhub/export/zip'

export const developmentCerthubRoutes = new Hono<AppBindings>()

developmentCerthubRoutes.use('*', async (c, next) => {
  if (c.req.path.startsWith('/api/development/certhub/v1/')) return next()
  assertCerthubTestOverridesAllowed(c.env)
  return requireAuth(c, next)
})
developmentCerthubRoutes.use('/admin/*', requireOwner)

function userIdOf(c: Context<AppBindings>): string {
  return c.get('userId')
}

async function assertUserExists(db: D1Database, userId: string): Promise<void> {
  const row = await db.prepare('SELECT id FROM users WHERE id = ?1').bind(userId).first<{ id: string }>()
  if (!row) throw ApiError.notFound('The user was not found')
}

async function deleteOrderAndAudit(
  c: Context<AppBindings>,
  userId: string,
  order: NonNullable<Awaited<ReturnType<typeof findOrder>>>,
  actor: CerthubActor,
  detail: Record<string, unknown> = {},
): Promise<void> {
  if (!canRunAction('delete', order.status)) {
    throw new ApiError(409, 'order_state_conflict', 'Only a finished order can be deleted')
  }
  const domains = await listDomains(c.env.DB, userId, order.id)
  await cancelJobsForOrder(c.env.DB, userId, order.id)
  await cleanupOrderDnsRecords(c.env, c.env.DB, userId, order.id)
  const keys = await orderObjectKeys(c.env.DB, userId, order.id)
  const orphans: string[] = []
  for (const key of keys) {
    if (!(await keyReferencedElsewhere(c.env.DB, userId, order.id, key))) orphans.push(key)
  }
  await deleteOrderRows(c.env.DB, userId, order.id)
  await deleteCerthubObjects(c.env, orphans)
  await appendEvent(c.env.DB, {
    userId,
    orderId: order.id,
    actor,
    kind: 'order.deleted',
    level: 'warn',
    messageCode: 'order.deleted',
    detail: {
      ca: order.ca,
      status: order.status,
      createdAt: order.created_at,
      domains: domains.map((domain) => (domain.wildcard === 1 ? `*.${domain.name}` : domain.name)),
      ...detail,
    },
  })
}

async function parseBody<T>(c: Context<AppBindings>, schema: z.ZodType<T>, limit = JSON_BODY_LIMITS.medium): Promise<T> {
  const raw = await readJson<unknown>(c, limit)
  const parsed = schema.safeParse(raw)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    throw ApiError.badRequest(`${issue?.path.join('.') || 'body'}: ${issue?.message ?? 'invalid value'}`)
  }
  return parsed.data
}

function actionActor(c: Context<AppBindings>): CerthubActor {
  return c.get('user')?.role === 'owner' ? 'owner' : 'user'
}

developmentCerthubRoutes.get('/health', async (c) => {
  const config = await readConfig(c.env.DB)
  return c.json({
    ok: true,
    data: {
      ready: Boolean(c.env.CREDENTIAL_VAULT && c.env.FILES),
      vault: Boolean(c.env.CREDENTIAL_VAULT),
      r2: Boolean(c.env.FILES),
      enabledCas: config.enabledCas,
      staging: c.env.CERTHUB_ALLOW_STAGING === '1',
      captcha: {
        enabled: Boolean(c.env.CERTHUB_TURNSTILE_SECRET),
        siteKey: c.env.CERTHUB_TURNSTILE_SITE_KEY ?? '',
      },
    },
  })
})

developmentCerthubRoutes.get('/overview', async (c) => {
  const userId = userIdOf(c)
  const [quota, recent, counts, expiringSoon, recentEvents] = await Promise.all([
    quotaContext(c.env.DB, userId),
    listOrders(c.env.DB, userId, { limit: 6 }),
    orderStatusCounts(c.env.DB, userId),
    expiringOrderCount(c.env.DB, userId, Date.now() + 30 * 86_400_000),
    listRecentEvents(c.env.DB, userId, 10),
  ])
  const statusCounts: Record<string, number> = {}
  for (const row of counts) statusCounts[row.status] = Number(row.c)
  return c.json({
    ok: true,
    data: {
      counts: { ...statusCounts, expiringSoon },
      recentOrders: recent.items,
      recentEvents,
      quota: quota.quota,
    },
  })
})

developmentCerthubRoutes.get('/orders', async (c) => {
  const userId = userIdOf(c)
  const query = c.req.query()
  const cursor = query.cursor ? decodeCursorSafe(query.cursor) : null
  const limit = Math.min(CERTHUB_LIMITS.listPageMax, Math.max(1, Number(query.limit ?? CERTHUB_LIMITS.listPageDefault)))
  const status = query.status && /^[a-z_]+$/.test(query.status) ? query.status : undefined
  const ca = query.ca && /^[a-z-]+$/.test(query.ca) ? query.ca : undefined
  const source = query.source && (CERTHUB_ORDER_SOURCES as readonly string[]).includes(query.source) ? query.source as CerthubOrderSource : undefined
  const tag = query.tag?.trim().slice(0, CERTHUB_LIMITS.maxOrderTagLength)
  const expiring = query.expiring ? Number(query.expiring) : undefined
  const sort = parseOrderSort(query.sort)
  if (!sort) throw ApiError.badRequest('Unknown sort')
  const result = await listOrders(c.env.DB, userId, {
    status: status as never,
    ca: ca as never,
    q: query.q,
    tag: tag || undefined,
    source,
    expiringWithinDays: Number.isFinite(expiring) ? expiring : undefined,
    sort,
    cursor,
    limit,
  })
  return c.json({ ok: true, data: result })
})

function decodeCursorSafe(raw: string): OrderCursor | null {
  try {
    return decodeCursor(raw)
  } catch {
    throw ApiError.badRequest('The cursor is not valid')
  }
}

developmentCerthubRoutes.post('/orders', async (c) => {
  const userId = userIdOf(c)
  const body = await parseBody(c, createOrderSchema)
  await consumeD1MinuteBudget(c.env.DB, 'certhub:create-order', userId, CERTHUB_LIMITS.createOrderPerMinute, 'The certificate order budget is exhausted')
  await verifyTurnstile(c.env, body.captchaToken, c.req.header('CF-Connecting-IP'))
  const environment = c.env.CERTHUB_ALLOW_STAGING === '1' && c.req.query('environment') === 'staging'
    ? 'staging'
    : 'production'
  const result = await createOrderForUser(
    c.env,
    c.env.DB,
    userId,
    c.get('user').login,
    body,
    actionActor(c),
    (c.req.header('Idempotency-Key') ?? '').trim().slice(0, 128),
    environment,
  )
  if (!result.reused) c.executionCtx.waitUntil(kickOrder(c.env, c.env.DB, userId, result.order.id))
  return c.json({ ok: true, data: { order: result.order, jobId: result.jobId, reused: result.reused } }, result.reused ? 200 : 202)
})

developmentCerthubRoutes.post('/orders/:id/deploy', async (c) => {
  const userId = userIdOf(c)
  const orderId = c.req.param('id')
  const order = await findOrder(c.env.DB, userId, orderId)
  if (!order) throw ApiError.notFound('The certificate order was not found')
  if (order.status !== 'issued' && order.status !== 'expired') throw ApiError.conflict('Only issued certificates can be deployed')
  await consumeD1MinuteBudget(c.env.DB, 'certhub:deploy', userId, CERTHUB_LIMITS.actionPerMinute, 'The deployment budget is exhausted')
  const result = await deployOrderCertificate(c.env, c.env.DB, userId, orderId)
  if (result.skipped) throw ApiError.badRequest('No deployment webhook is configured')
  if (!result.ok) throw new ApiError(502, 'deploy_failed', 'The deployment webhook rejected the certificate', { errorCode: result.errorCode })
  return c.json({ ok: true, data: { deployed: true } })
})

developmentCerthubRoutes.post('/orders/import', async (c) => {
  const userId = userIdOf(c)
  const body = await parseBody(c, importOrderSchema, JSON_BODY_LIMITS.profile)
  await consumeD1MinuteBudget(c.env.DB, 'certhub:import-order', userId, CERTHUB_LIMITS.createOrderPerMinute, 'The certificate import budget is exhausted')
  const result = await importCertificateForUser(c.env, c.env.DB, userId, body)
  return c.json({ ok: true, data: { order: result.order } }, 201)
})

developmentCerthubRoutes.get('/orders/:id', async (c) => {
  const userId = userIdOf(c)
  const order = await findOrder(c.env.DB, userId, c.req.param('id'))
  if (!order) throw ApiError.notFound('The certificate order was not found')
  const domains = await listDomains(c.env.DB, userId, order.id)
  const events = await listEvents(c.env.DB, userId, order.id, null, 10)
  return c.json({ ok: true, data: { order: orderWithDomains(order, domains), events: events.items } })
})

developmentCerthubRoutes.patch('/orders/:id', async (c) => {
  const userId = userIdOf(c)
  const order = await findOrder(c.env.DB, userId, c.req.param('id'))
  if (!order) throw ApiError.notFound('The certificate order was not found')
  const body = await parseBody(c, orderMetaSchema)
  const patch: Record<string, unknown> = { updated_at: Date.now() }
  if (body.tags !== undefined) patch.tags_json = JSON.stringify(body.tags)
  if (body.note !== undefined) patch.note = body.note
  await updateOrder(c.env.DB, userId, order.id, patch)
  await appendEvent(c.env.DB, {
    userId,
    orderId: order.id,
    actor: actionActor(c),
    kind: 'order.meta_updated',
    messageCode: 'order.meta_updated',
    detail: {
      ...(body.tags !== undefined ? { tags: body.tags } : {}),
      ...(body.note !== undefined ? { noteChanged: true } : {}),
    },
  })
  const updated = await findOrder(c.env.DB, userId, order.id)
  const domains = await listDomains(c.env.DB, userId, order.id)
  return c.json({ ok: true, data: { order: orderWithDomains(updated ?? order, domains) } })
})

developmentCerthubRoutes.get('/orders/:id/events', async (c) => {
  const userId = userIdOf(c)
  const order = await findOrder(c.env.DB, userId, c.req.param('id'))
  if (!order) throw ApiError.notFound('The certificate order was not found')
  const limit = Math.min(CERTHUB_LIMITS.eventsPageMax, Math.max(1, Number(c.req.query('limit') ?? CERTHUB_LIMITS.eventsPageDefault)))
  const level = c.req.query('level')
  const cursorRaw = c.req.query('cursor')
  const result = await listEvents(
    c.env.DB,
    userId,
    order.id,
    decodeEventCursor(cursorRaw),
    limit,
    level === 'info' || level === 'warn' || level === 'error' ? level : undefined,
  )
  return c.json({ ok: true, data: result })
})

developmentCerthubRoutes.post('/orders/:id/actions', async (c) => {
  const userId = userIdOf(c)
  const orderId = c.req.param('id')
  const body = await parseBody(c, actionSchema)
  await consumeD1MinuteBudget(c.env.DB, 'certhub:action', userId, CERTHUB_LIMITS.actionPerMinute, 'The certificate action budget is exhausted')
  const order = await findOrder(c.env.DB, userId, orderId)
  if (!order) throw ApiError.notFound('The certificate order was not found')
  if (body.action === 'delete') {
    if (body.confirm !== orderId) throw ApiError.badRequest('Type the order id to confirm deletion')
    await deleteOrderAndAudit(c, userId, order, actionActor(c))
    return c.json({ ok: true, data: { deleted: true, orderId: order.id } })
  }
  if ((body.action === 'revoke' || body.action === 'purge_key') && body.confirm !== orderId) {
    throw ApiError.badRequest('Type the order id to confirm this action')
  }
  const result = await runOrderAction(c.env, c.env.DB, userId, orderId, body.action as CerthubAction, actionActor(c), {
    domainId: body.domainId,
    revokeReason: body.revokeReason,
  })
  const domains = await listDomains(c.env.DB, userId, orderId)
  return c.json({ ok: true, data: { order: orderWithDomains(result.order, domains), retryAfterMs: result.retryAfterMs } })
})

developmentCerthubRoutes.post('/orders/:id/domains/:domainId/provider', async (c) => {
  const userId = userIdOf(c)
  const orderId = c.req.param('id')
  const body = await parseBody(c, providerBindSchema)
  const order = await findOrder(c.env.DB, userId, orderId)
  if (!order) throw ApiError.notFound('The certificate order was not found')
  const updated = await bindOrderDomainProvider(
    c.env,
    c.env.DB,
    userId,
    orderId,
    c.req.param('domainId'),
    body.dnsProviderId,
    actionActor(c),
  )
  c.executionCtx.waitUntil(kickOrder(c.env, c.env.DB, userId, orderId))
  const domains = await listDomains(c.env.DB, userId, orderId)
  return c.json({ ok: true, data: { order: orderWithDomains(updated, domains) } })
})

developmentCerthubRoutes.get('/orders/:id/download', async (c) => {
  const userId = userIdOf(c)
  const order = await findOrder(c.env.DB, userId, c.req.param('id'))
  if (!order) throw ApiError.notFound('The certificate order was not found')
  const kind = c.req.query('kind') ?? 'fullchain'
  if (!['cert', 'chain', 'fullchain', 'key', 'csr'].includes(kind)) throw ApiError.badRequest('Unknown download kind')
  await consumeD1MinuteBudget(
    c.env.DB,
    kind === 'key' ? 'certhub:key-download' : 'certhub:download',
    userId,
    kind === 'key' ? CERTHUB_LIMITS.keyDownloadPerMinute : CERTHUB_LIMITS.downloadPerMinute,
    'The certificate download budget is exhausted',
  )
  if (!order.cert_object_key && kind !== 'csr' && kind !== 'key') throw ApiError.notFound('The certificate is not ready')
  if (kind === 'key') {
    const settings = await readSettings(c.env.DB, userId)
    if (settings.requireReauthForKeys) {
      await requireCurrentPassword(c.env.DB, userId, c.req.header('X-Certhub-Reauth') ?? '')
    }
    if (!order.key_object_key || order.key_purged_at !== null) throw ApiError.notFound('The private key is not available')
  }
  let content: string | null = null
  let contentType = 'application/x-pem-file'
  if (kind === 'key') {
    const ciphertext = await readCerthubText(c.env, order.key_object_key)
    const privateKey = ciphertext ? await decryptCerthubOrderKey(c.env, order.id, ciphertext) : null
    if (!privateKey) throw new ApiError(503, 'vault_unavailable', 'The private key could not be decrypted')
    content = privateKey
    contentType = 'application/octet-stream'
    await appendEvent(c.env.DB, {
      userId, orderId: order.id, actor: actionActor(c), kind: 'key.downloaded', level: 'warn', messageCode: 'key.downloaded',
    })
  } else if (kind === 'csr') {
    content = order.csr_object_key ? await readCerthubText(c.env, order.csr_object_key) : null
  } else if (kind === 'cert') {
    const fullchain = await readCerthubText(c.env, order.cert_object_key)
    content = fullchain ? splitCertificateChain(fullchain).leaf || null : null
  } else if (kind === 'chain') {
    content = await readCerthubText(c.env, order.chain_object_key)
  } else {
    content = await readCerthubText(c.env, order.cert_object_key)
  }
  if (!content) throw ApiError.notFound('The requested certificate file is missing')
  const domains = await listDomains(c.env.DB, userId, order.id)
  const primary = domains.find((domain) => domain.is_primary === 1) ?? domains[0]
  const name = (primary ? (primary.wildcard === 1 ? `*.${primary.name}` : primary.name) : order.id).replace(/[^a-z0-9.*-]/gi, '_')
  const extension = kind === 'key' ? 'pem' : kind === 'csr' ? 'csr' : 'pem'
  return new Response(content, {
    headers: {
      'Content-Type': contentType,
      'Content-Disposition': `attachment; filename="${name}-${kind}.${extension}"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})

developmentCerthubRoutes.get('/orders/:id/export', async (c) => {
  const userId = userIdOf(c)
  const order = await findOrder(c.env.DB, userId, c.req.param('id'))
  if (!order) throw ApiError.notFound('The certificate order was not found')
  const kind = c.req.query('kind')
  if (kind !== 'zip' && kind !== 'pfx') throw ApiError.badRequest('Unknown export kind')
  await consumeD1MinuteBudget(
    c.env.DB,
    'certhub:key-export',
    userId,
    CERTHUB_LIMITS.keyDownloadPerMinute,
    'The certificate export budget is exhausted',
  )
  if (!order.cert_object_key || !order.key_object_key || order.key_purged_at !== null) {
    throw ApiError.notFound('The certificate or private key is not available')
  }
  const settings = await readSettings(c.env.DB, userId)
  if (settings.requireReauthForKeys) {
    await requireCurrentPassword(c.env.DB, userId, c.req.header('X-Certhub-Reauth') ?? '')
  }
  const fullchain = await readCerthubText(c.env, order.cert_object_key)
  const ciphertext = await readCerthubText(c.env, order.key_object_key)
  const privateKey = ciphertext ? await decryptCerthubOrderKey(c.env, order.id, ciphertext) : null
  if (!fullchain || !privateKey) throw ApiError.notFound('The stored certificate material is incomplete')
  const domains = await listDomains(c.env.DB, userId, order.id)
  const primary = domains.find((domain) => domain.is_primary === 1) ?? domains[0]
  const primaryName = primary ? (primary.wildcard === 1 ? `*.${primary.name}` : primary.name) : order.id
  await appendEvent(c.env.DB, {
    userId, orderId: order.id, actor: actionActor(c), kind: 'key.downloaded', level: 'warn', messageCode: 'key.downloaded',
    detail: { kind },
  })
  if (kind === 'pfx') {
    const password = exportPassword()
    const bytes = pemToPfx(privateKey, fullchain, password, primaryName)
    return c.json({
      ok: true,
      data: {
        filename: `${primaryName.replace(/[^a-z0-9.-]/gi, '_')}.pfx`,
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
    {
      path: 'README.txt',
      content: [
        'CertHub certificate bundle',
        `Order: ${order.id}`,
        `Domains: ${domains.map((domain) => (domain.wildcard === 1 ? `*.${domain.name}` : domain.name)).join(', ')}`,
        `Issued: ${order.issued_at ? new Date(order.issued_at).toISOString() : '-'}`,
        `Expires: ${order.cert_not_after ? new Date(order.cert_not_after).toISOString() : '-'}`,
        '',
        'fullchain.pem  certificate plus intermediates',
        'cert.pem       leaf certificate only',
        'chain.pem      intermediates only',
        'privkey.pem    private key',
      ].join('\n'),
    },
  ])
  return new Response(zip, {
    headers: {
      'Content-Type': 'application/zip',
      'Content-Disposition': `attachment; filename="${primaryName.replace(/[^a-z0-9.-]/gi, '_')}.zip"`,
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
})

developmentCerthubRoutes.get('/accounts', async (c) => {
  return c.json({ ok: true, data: { items: await listAccountsForUser(c.env.DB, userIdOf(c)) } })
})

developmentCerthubRoutes.post('/accounts', async (c) => {
  const userId = userIdOf(c)
  const body = await parseBody(c, accountSchema)
  const config = await readConfig(c.env.DB)
  if (!config.enabledCas.includes(body.ca)) {
    throw ApiError.badRequest('The selected certificate authority is disabled on this deployment')
  }
  const settings = await readSettings(c.env.DB, userId)
  const environment = body.environment === 'staging' && c.env.CERTHUB_ALLOW_STAGING === '1' ? 'staging' : 'production'
  let account
  try {
    account = body.privateKey
      ? await importAccountKey(c.env, c.env.DB, userId, body.ca, environment, settings.defaultKeyAlgorithm, body.privateKey, c.get('user').login)
      : (await ensureAccount(c.env, c.env.DB, userId, body.ca, environment, settings.defaultKeyAlgorithm, c.get('user').login)).account
  } catch (error) {
    if (error instanceof ApiError) throw error
    throw accountRegistrationApiError(error)
  }
  await appendEvent(c.env.DB, {
    userId,
    actor: actionActor(c),
    kind: 'account.registered',
    messageCode: 'account.registered',
    detail: { ca: body.ca, environment, fingerprint: account.key_fingerprint },
  })
  return c.json({ ok: true, data: { account: { id: account.id, ca: account.ca, environment: account.environment, accountUrl: account.account_url, keyFingerprint: account.key_fingerprint, status: account.status } } })
})

developmentCerthubRoutes.post('/accounts/:id/rotate', async (c) => {
  const userId = userIdOf(c)
  const account = await rotateAccountKey(c.env, c.env.DB, userId, c.req.param('id'))
  await appendEvent(c.env.DB, {
    userId,
    actor: actionActor(c),
    kind: 'account.rotated',
    level: 'warn',
    messageCode: 'account.rotated',
    detail: { ca: account.ca },
  })
  return c.json({ ok: true, data: { account: { id: account.id, ca: account.ca, status: account.status } } })
})

developmentCerthubRoutes.get('/dns-providers', async (c) => {
  return c.json({ ok: true, data: { items: await listProviders(c.env.DB, userIdOf(c)) } })
})

developmentCerthubRoutes.post('/dns-providers/test', async (c) => {
  const userId = userIdOf(c)
  await consumeD1MinuteBudget(c.env.DB, 'certhub:dns-test', userId, CERTHUB_LIMITS.actionPerMinute, 'The DNS test budget is exhausted')
  const body = await parseBody(c, dnsProviderSchema)
  if (body.kind !== 'cloudflare') {
    const configured = Boolean(c.env.CERTHUB_DCV_ZONE && c.env.CERTHUB_DCV_TOKEN)
    return c.json({ ok: true, data: { ok: true, degraded: !configured } })
  }
  if (!body.zoneId) throw ApiError.badRequest('A Cloudflare connection needs a zone id', { reason: 'zone_id_required' })
  const token = normalizeCloudflareToken(body.secret ?? '')
  if (!token) throw ApiError.badRequest('A Cloudflare connection needs an API token', { reason: 'token_required' })
  assertCloudflareToken(token, '/dns-providers/test')
  await verifyCloudflareConnection(token, body.zoneId, body.zoneName ?? '')
  return c.json({ ok: true, data: { ok: true } })
})

developmentCerthubRoutes.post('/dns-providers', async (c) => {
  const userId = userIdOf(c)
  const body = await parseBody(c, dnsProviderSchema)
  const secret = body.kind === 'cloudflare' ? normalizeCloudflareToken(body.secret ?? '') : ''
  if (body.kind === 'cloudflare' && (!body.zoneId || !secret)) {
    throw ApiError.badRequest('A Cloudflare provider needs a zone id and an API token')
  }
  if (secret) assertCloudflareToken(secret, '/dns-providers')
  const id = newId()
  const now = Date.now()
  const ciphertext = body.kind === 'cloudflare' && secret
    ? await encryptCerthubDnsCredential(c.env, id, { token: secret, email: body.accountEmail })
    : ''
  await insertProvider(c.env.DB, {
    user_id: userId,
    id,
    kind: body.kind,
    label: body.label,
    zone_id: body.zoneId ?? '',
    zone_name: body.zoneName ?? '',
    account_email: body.accountEmail ?? '',
    credential_ciphertext: ciphertext,
    status: 'active',
    last_checked_at: null,
    last_error_code: null,
    last_error_message: null,
    created_at: now,
    updated_at: now,
  })
  await appendEvent(c.env.DB, {
    userId, actor: actionActor(c), kind: 'provider.created', messageCode: 'provider.created',
    detail: { kind: body.kind, label: body.label },
  })
  return c.json({ ok: true, data: { items: await listProviders(c.env.DB, userId) } })
})

developmentCerthubRoutes.patch('/dns-providers/:id', async (c) => {
  const userId = userIdOf(c)
  const provider = await findProvider(c.env.DB, userId, c.req.param('id'))
  if (!provider) throw ApiError.notFound('The DNS provider was not found')
  const body = await parseBody(c, dnsProviderSchema.partial())
  const patch: Record<string, unknown> = {
    label: body.label ?? provider.label,
    zone_id: body.zoneId ?? provider.zone_id,
    zone_name: body.zoneName ?? provider.zone_name,
    account_email: body.accountEmail ?? provider.account_email,
    updated_at: Date.now(),
  }
  if (body.secret) {
    if (provider.kind !== 'cloudflare') throw ApiError.badRequest('Only a Cloudflare provider carries a token')
    const secret = normalizeCloudflareToken(body.secret)
    if (!secret) throw ApiError.badRequest('The API token is empty after trimming whitespace and the Bearer prefix')
    assertCloudflareToken(secret, `/dns-providers/${provider.id}`)
    patch.credential_ciphertext = await encryptCerthubDnsCredential(c.env, provider.id, {
      token: secret,
      email: body.accountEmail ?? provider.account_email,
    })
  }
  if (body.disabled !== undefined) {
    if (body.disabled) {
      patch.status = 'disabled'
    } else if (provider.kind === 'cloudflare') {
      const credential = await decryptCerthubDnsCredential(c.env, provider.id, provider.credential_ciphertext)
      if (!credential?.token) throw new ApiError(409, 'dns_credential_missing', 'Save a Cloudflare API token before enabling this provider')
      const zoneId = await verifyCloudflareConnection(credential.token, provider.zone_id, provider.zone_name)
      patch.status = 'active'
      patch.zone_id = zoneId
      patch.last_checked_at = Date.now()
      patch.last_error_code = null
      patch.last_error_message = null
    } else {
      if (!c.env.CERTHUB_DCV_ZONE || !c.env.CERTHUB_DCV_TOKEN) {
        throw new ApiError(503, 'dns_auth', 'The deployment delegation credentials are not configured')
      }
      patch.status = 'active'
      patch.last_checked_at = Date.now()
      patch.last_error_code = null
      patch.last_error_message = null
    }
  }
  await updateProvider(c.env.DB, userId, provider.id, patch)
  await appendEvent(c.env.DB, {
    userId, actor: actionActor(c), kind: 'provider.updated', messageCode: 'provider.updated',
    detail: { id: provider.id, ...(body.disabled !== undefined ? { disabled: body.disabled } : {}) },
  })
  return c.json({ ok: true, data: { items: await listProviders(c.env.DB, userId) } })
})

developmentCerthubRoutes.delete('/dns-providers/:id', async (c) => {
  const userId = userIdOf(c)
  const provider = await findProvider(c.env.DB, userId, c.req.param('id'))
  if (!provider) throw ApiError.notFound('The DNS provider was not found')
  if (await providerReferenced(c.env.DB, userId, provider.id)) {
    throw new ApiError(409, 'conflict', 'A pending order still uses this DNS provider')
  }
  const body = await readJson<{ confirm?: unknown }>(c, JSON_BODY_LIMITS.small).catch(() => ({ confirm: undefined }))
  if (String(body.confirm ?? '') !== provider.label) throw ApiError.badRequest('Type the provider label to confirm deletion')
  await deleteProvider(c.env.DB, userId, provider.id)
  await appendEvent(c.env.DB, {
    userId, actor: actionActor(c), kind: 'provider.deleted', level: 'warn', messageCode: 'provider.deleted',
    detail: { label: provider.label },
  })
  return c.json({ ok: true, data: { items: await listProviders(c.env.DB, userId) } })
})

developmentCerthubRoutes.post('/dns-providers/:id/test', async (c) => {
  const userId = userIdOf(c)
  const provider = await findProvider(c.env.DB, userId, c.req.param('id'))
  if (!provider) throw ApiError.notFound('The DNS provider was not found')
  if (provider.kind !== 'cloudflare') {
    return c.json({ ok: true, data: { ok: Boolean(c.env.CERTHUB_DCV_ZONE && c.env.CERTHUB_DCV_TOKEN) } })
  }
  const credential = await decryptCerthubDnsCredential(c.env, provider.id, provider.credential_ciphertext)
  if (!credential) throw new ApiError(503, 'vault_unavailable', 'The DNS provider credential could not be decrypted')
  try {
    const token = credential.token
    // The zone read inside this helper accepts both user tokens and account API tokens (`cfat_`);
    // `/user/tokens/verify` is only consulted for the former, as an extra diagnostic.
    const zoneId = await verifyCloudflareConnection(token, provider.zone_id, provider.zone_name)
    await updateProvider(c.env.DB, userId, provider.id, {
      zone_id: zoneId,
      last_checked_at: Date.now(),
      status: 'active',
      last_error_code: null,
      last_error_message: null,
      updated_at: Date.now(),
    })
    return c.json({ ok: true, data: { ok: true, zoneId } })
  } catch (error) {
    const message = error instanceof Error ? error.message : 'The DNS provider test failed'
    await updateProvider(c.env.DB, userId, provider.id, {
      status: 'error',
      last_error_code: 'dns_test_failed',
      last_error_message: message.slice(0, 160),
      updated_at: Date.now(),
    })
    throw error
  }
})

developmentCerthubRoutes.get('/settings', async (c) => {
  const settings = await readSettings(c.env.DB, userIdOf(c))
  const config = await readConfig(c.env.DB)
  return c.json({ ok: true, data: { settings, config: publicConfig(config) } })
})

function publicConfig(config: CerthubConfigView): CerthubConfigView {
  return config
}

developmentCerthubRoutes.put('/settings', async (c) => {
  const userId = userIdOf(c)
  const body = await parseBody(c, settingsSchema)
  const patch: Record<string, unknown> = { updated_at: Date.now() }
  if (body.defaultCa !== undefined) patch.default_ca = body.defaultCa
  if (body.defaultKeyAlgorithm !== undefined) patch.default_key_algorithm = body.defaultKeyAlgorithm
  if (body.defaultChallengeMode !== undefined) patch.default_challenge_mode = body.defaultChallengeMode
  if (body.defaultAutoRenew !== undefined) patch.default_auto_renew = body.defaultAutoRenew ? 1 : 0
  if (body.renewDaysBefore !== undefined) patch.renew_days_before = body.renewDaysBefore
  if (body.notifyOnIssued !== undefined) patch.notify_on_issued = body.notifyOnIssued ? 1 : 0
  if (body.notifyOnFailed !== undefined) patch.notify_on_failed = body.notifyOnFailed ? 1 : 0
  if (body.notifyOnExpiring !== undefined) patch.notify_on_expiring = body.notifyOnExpiring ? 1 : 0
  if (body.notifyOnExpired !== undefined) patch.notify_on_expired = body.notifyOnExpired ? 1 : 0
  if (body.maxActiveCerts !== undefined) patch.max_active_certs = body.maxActiveCerts
  if (body.requireReauthForKeys !== undefined) patch.require_reauth_for_keys = body.requireReauthForKeys ? 1 : 0
  if (body.deployWebhookUrl !== undefined) {
    patch.deploy_webhook_url = body.deployWebhookUrl
    if (!body.deployWebhookUrl) patch.deploy_webhook_ciphertext = ''
  }
  if (body.deployWebhookSecret !== undefined) {
    if (body.deployWebhookSecret) {
      const configuredUrl = body.deployWebhookUrl ?? (await readSettings(c.env.DB, userId)).deployWebhookUrl
      if (!configuredUrl) throw ApiError.badRequest('A deployment webhook URL is required first')
      patch.deploy_webhook_ciphertext = await encryptCerthubDeploySecret(c.env, userId, body.deployWebhookSecret)
    } else if (body.deployWebhookUrl === undefined) {
      patch.deploy_webhook_ciphertext = ''
    }
  }
  await updateSettings(c.env.DB, userId, patch)
  return c.json({ ok: true, data: { settings: await readSettings(c.env.DB, userId) } })
})

developmentCerthubRoutes.get('/tokens', async (c) => {
  return c.json({ ok: true, data: { items: await listTokens(c.env.DB, userIdOf(c)) } })
})

developmentCerthubRoutes.get('/api-logs', async (c) => {
  const userId = userIdOf(c)
  const tokenId = c.req.query('tokenId')?.trim() ?? ''
  const limitRaw = Number(c.req.query('limit') ?? 50)
  const limit = Number.isFinite(limitRaw) ? Math.min(100, Math.max(1, Math.floor(limitRaw))) : 50
  const items = await listApiLogs(c.env.DB, userId, { tokenId: tokenId || undefined, limit })
  return c.json({ ok: true, data: { items } })
})

developmentCerthubRoutes.post('/tokens', async (c) => {
  const userId = userIdOf(c)
  const body = await parseBody(c, tokenCreateSchema)
  if (body.expiresAt !== undefined && body.expiresAt <= Date.now()) {
    throw ApiError.badRequest('The token expiry must be in the future')
  }
  const token = `crt_${newSlugToken()}`
  const id = newId()
  await insertToken(c.env.DB, {
    userId,
    id,
    name: body.name,
    tokenHash: await sha256Hex(token),
    tokenPrefix: token.slice(0, 10),
    scopes: body.scopes ?? ['read', 'issue'],
    expiresAt: body.expiresAt ?? null,
  })
  await appendEvent(c.env.DB, {
    userId, actor: actionActor(c), kind: 'token.created', messageCode: 'token.created', detail: { id, name: body.name },
  })
  return c.json({ ok: true, data: { token, item: (await listTokens(c.env.DB, userId)).find((entry) => entry.id === id) } }, 201)
})

function newSlugToken(): string {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  const alphabet = '0123456789abcdefghjkmnpqrstvwxyz'
  let out = ''
  for (let index = 0; index < bytes.length; index += 1) out += alphabet[bytes[index]! & 31]
  return out
}

developmentCerthubRoutes.patch('/tokens/:id', async (c) => {
  const userId = userIdOf(c)
  const tokenId = c.req.param('id')
  const body = await parseBody(c, tokenPatchSchema)
  const existing = (await listTokens(c.env.DB, userId)).find((entry) => entry.id === tokenId)
  if (!existing) throw ApiError.notFound('The API token was not found')
  if (existing.revokedAt !== null) throw ApiError.conflict('A revoked API token cannot be edited')
  if (body.expiresAt !== undefined && body.expiresAt !== null && body.expiresAt <= Date.now()) {
    throw ApiError.badRequest('The token expiry must be in the future')
  }
  if (body.name === undefined && body.scopes === undefined && body.expiresAt === undefined) {
    throw ApiError.badRequest('No token fields were provided')
  }
  await updateToken(c.env.DB, userId, tokenId, body)
  await appendEvent(c.env.DB, {
    userId, actor: actionActor(c), kind: 'token.updated', level: 'warn', messageCode: 'token.updated', detail: { id: tokenId },
  })
  return c.json({ ok: true, data: { item: (await listTokens(c.env.DB, userId)).find((entry) => entry.id === tokenId) } })
})

developmentCerthubRoutes.post('/tokens/:id/rotate', async (c) => {
  const userId = userIdOf(c)
  const tokenId = c.req.param('id')
  const existing = (await listTokens(c.env.DB, userId)).find((entry) => entry.id === tokenId)
  if (!existing) throw ApiError.notFound('The API token was not found')
  const at = Date.now()
  if (existing.revokedAt !== null) throw ApiError.conflict('A revoked API token cannot be rotated')
  if (existing.expiresAt !== null && existing.expiresAt <= at) {
    throw ApiError.conflict('An expired API token cannot be rotated')
  }
  const token = `crt_${newSlugToken()}`
  const id = newId()
  const expiresAt = existing.expiresAt ?? at + CERTHUB_LIMITS.tokenDefaultTtlMs
  await replaceTokenAtomic(c.env.DB, userId, tokenId, {
    id,
    name: existing.name,
    tokenHash: await sha256Hex(token),
    tokenPrefix: token.slice(0, 10),
    scopes: existing.scopes,
    expiresAt,
  })
  await appendEvent(c.env.DB, {
    userId, actor: actionActor(c), kind: 'token.rotated', level: 'warn', messageCode: 'token.rotated', detail: { id },
  })
  return c.json({ ok: true, data: { token, item: (await listTokens(c.env.DB, userId)).find((entry) => entry.id === id) } })
})

developmentCerthubRoutes.delete('/tokens/:id', async (c) => {
  const userId = userIdOf(c)
  const tokenId = c.req.param('id')
  await revokeToken(c.env.DB, userId, tokenId)
  await appendEvent(c.env.DB, {
    userId, actor: actionActor(c), kind: 'token.revoked', level: 'warn', messageCode: 'token.revoked', detail: { id: tokenId },
  })
  return c.json({ ok: true, data: { items: await listTokens(c.env.DB, userId) } })
})

developmentCerthubRoutes.get('/config', async (c) => {
  const config = await readConfig(c.env.DB)
  return c.json({ ok: true, data: { config: publicConfig(config), usage: { day: usageDay(), month: usageMonth() } } })
})

developmentCerthubRoutes.get('/admin/overview', async (c) => {
  const counts = await orderStatusCounts(c.env.DB)
  const failed = await failedOrderCountSince(c.env.DB, Date.now() - 86_400_000)
  return c.json({ ok: true, data: { counts, failures24h: failed, queue: await readConfig(c.env.DB) } })
})

developmentCerthubRoutes.get('/admin/config', async (c) => {
  return c.json({ ok: true, data: { config: await readConfig(c.env.DB) } })
})

developmentCerthubRoutes.put('/admin/config', async (c) => {
  const body = await parseBody(c, configPatchSchema)
  const mapping: Record<string, unknown> = {}
  if (body.enabledCas) mapping.enabledCas = body.enabledCas
  if (body.maxOrdersPerDay !== undefined) mapping.maxOrdersPerDay = body.maxOrdersPerDay
  if (body.maxOrdersPerMonth !== undefined) mapping.maxOrdersPerMonth = body.maxOrdersPerMonth
  if (body.maxPendingOrders !== undefined) mapping.maxPendingOrders = body.maxPendingOrders
  if (body.maxActiveCertsDefault !== undefined) mapping.maxActiveCertsDefault = body.maxActiveCertsDefault
  if (body.maxDomainsPerOrder !== undefined) mapping.maxDomainsPerOrder = body.maxDomainsPerOrder
  if (body.acmeTimeoutMs !== undefined) mapping.acmeTimeoutMs = body.acmeTimeoutMs
  if (body.jobBatchSize !== undefined) mapping.jobBatchSize = body.jobBatchSize
  await updateConfig(c.env.DB, mapping)
  await appendEvent(c.env.DB, {
    userId: userIdOf(c), actor: 'owner', kind: 'config.updated', level: 'warn', messageCode: 'config.updated',
    detail: { ownerUserId: userIdOf(c) },
  })
  return c.json({ ok: true, data: { config: await readConfig(c.env.DB) } })
})

developmentCerthubRoutes.get('/admin/orders', async (c) => {
  const rawLimit = Number(c.req.query('limit') ?? 30)
  const limit = Math.min(100, Math.max(1, Number.isFinite(rawLimit) ? rawLimit : 30))
  const status = c.req.query('status')
  if (status && !(CERTHUB_ORDER_STATUSES as readonly string[]).includes(status)) {
    throw ApiError.badRequest('The order status filter is not valid')
  }
  const result = await listAdminOrders(c.env.DB, {
    limit,
    q: c.req.query('q') ?? undefined,
    ...(status ? { status: status as CerthubOrderStatus } : {}),
    ...(c.req.query('cursor') ? { cursor: c.req.query('cursor') } : {}),
  })
  return c.json({ ok: true, data: result })
})

developmentCerthubRoutes.get('/admin/orders/:id', async (c) => {
  const owner = await orderOwnerId(c.env.DB, c.req.param('id'))
  if (!owner) throw ApiError.notFound('The certificate order was not found')
  const order = await findOrder(c.env.DB, owner, c.req.param('id'))
  if (!order) throw ApiError.notFound('The certificate order was not found')
  const domains = await listDomains(c.env.DB, owner, order.id)
  const events = await listEvents(c.env.DB, owner, order.id, null, 20)
  await appendEvent(c.env.DB, {
    userId: owner,
    orderId: order.id,
    actor: 'owner',
    kind: 'order.admin_viewed',
    messageCode: 'order.admin_viewed',
    detail: { ownerUserId: userIdOf(c) },
  })
  return c.json({ ok: true, data: { userId: owner, order: orderWithDomains(order, domains), events: events.items } })
})

developmentCerthubRoutes.post('/admin/orders/:id/actions', async (c) => {
  const body = await parseBody(c, actionSchema)
  const owner = await orderOwnerId(c.env.DB, c.req.param('id'))
  if (!owner) throw ApiError.notFound('The certificate order was not found')
  const order = await findOrder(c.env.DB, owner, c.req.param('id'))
  if (!order) throw ApiError.notFound('The certificate order was not found')
  if (body.action === 'delete') {
    if (body.confirm !== order.id) throw ApiError.badRequest('Type the order id to confirm deletion')
    await deleteOrderAndAudit(c, owner, order, 'owner', { ownerUserId: userIdOf(c) })
    return c.json({ ok: true, data: { deleted: true, orderId: order.id } })
  }
  if (body.action === 'renew' || body.action === 'cancel') {
    throw ApiError.forbidden('Owner may retry, revoke, purge or delete only')
  }
  if ((body.action === 'revoke' || body.action === 'purge_key') && body.confirm !== order.id) {
    throw ApiError.badRequest('Type the order id to confirm this action')
  }
  const result = await handleOrderAction(c.env, c.env.DB, owner, order.id, body.action, 'owner', {
    revokeReason: body.revokeReason,
  })
  await appendEvent(c.env.DB, {
    userId: owner,
    orderId: order.id,
    actor: 'owner',
    kind: 'order.admin_action',
    messageCode: 'order.admin_action',
    detail: { action: body.action, ownerUserId: userIdOf(c) },
  })
  const domains = await listDomains(c.env.DB, owner, order.id)
  return c.json({ ok: true, data: { order: orderWithDomains(result.order, domains) } })
})

developmentCerthubRoutes.get('/admin/users/:userId/limits', async (c) => {
  const targetUserId = c.req.param('userId')
  await assertUserExists(c.env.DB, targetUserId)
  const settings = await readSettings(c.env.DB, targetUserId)
  return c.json({ ok: true, data: { settings } })
})

developmentCerthubRoutes.put('/admin/users/:userId/limits', async (c) => {
  const targetUserId = c.req.param('userId')
  await assertUserExists(c.env.DB, targetUserId)
  const body = await parseBody(c, z.object({ maxActiveCerts: z.number().int().min(0).max(CERTHUB_LIMITS.maxActiveCertsCeiling) }).strict())
  await updateSettings(c.env.DB, targetUserId, { max_active_certs: body.maxActiveCerts, updated_at: Date.now() })
  await appendEvent(c.env.DB, {
    userId: targetUserId, actor: 'owner', kind: 'quota.updated', level: 'warn', messageCode: 'quota.updated',
    detail: { maxActiveCerts: body.maxActiveCerts, ownerUserId: userIdOf(c) },
  })
  return c.json({ ok: true, data: { settings: await readSettings(c.env.DB, targetUserId) } })
})


