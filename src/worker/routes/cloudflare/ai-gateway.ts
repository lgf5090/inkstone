/**
 * `/api/cloudflare/ai-gateway` — the session-authenticated management surface for the self-hosted
 * gateway. The public data plane lives under `/api/gateway` and authenticates with `gw_` keys instead.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { readJson } from '../../lib/request'
import { createAuditLog } from '../../cloudflare/audit'
import { accountHasFeature, loadActiveAccounts } from '../../cloudflare/accounts'
import {
  AI_GATEWAY_HARD_LIMIT,
  gatewayDay,
  gatewayLimit,
  readAccountStates,
  readLedgers,
  reconcileAll,
} from '../../cloudflare/ai-gateway-quota'
import {
  createGatewayKey,
  listGatewayKeys,
  revokeGatewayKey,
} from '../../cloudflare/ai-gateway-keys'
import { listGatewayRequests } from '../../cloudflare/ai-gateway-log'
import { listGatewayModels } from '../../cloudflare/ai-gateway-models'
import { listRecentReconcile, listReconcilePage } from '../../cloudflare/ai-gateway-reconcile'
import {
  DEFAULT_GATEWAY_ROUTING,
  readAllGatewayRouting,
  saveGatewayRouting,
} from '../../cloudflare/ai-gateway-routing'
import {
  readGatewayRotation,
  saveGatewayRotation,
} from '../../cloudflare/ai-gateway-rotation'

export const aiGatewayRouter = new Hono<AppBindings>()

aiGatewayRouter.get('/overview', async (c) => {
  const userId = c.get('userId')
  const now = Date.now()
  const day = gatewayDay(now)
  const limit = gatewayLimit(c.env)
  const [accounts, ledgers, states, keys] = await Promise.all([
    loadActiveAccounts(c.env, userId),
    readLedgers(c.env, userId, now),
    readAccountStates(c.env, userId),
    listGatewayKeys(c.env, userId, day),
  ])
  const aiAccounts = accounts.filter(({ row }) => Boolean(row.cf_account_id) && accountHasFeature(row, 'ai'))
  const accountRows = aiAccounts.map(({ row }) => {
    const ledger = ledgers.get(row.id)
    const state = states.get(row.id)
    const used = ledger?.effectiveNeurons ?? 0
    const remaining = Math.max(0, limit - used)
    const selections = state?.selectionDay === day ? state.selectionCount : 0
    return {
      id: row.id,
      name: row.name,
      status: ledger?.exhausted ? 'exhausted_today' : (state?.status ?? 'active'),
      usedNeurons: used,
      remainingNeurons: remaining,
      requests: ledger?.requests ?? 0,
      cooldownUntil: state?.cooldownUntil ?? 0,
      errorCode: state?.errorCode ?? null,
      selectionCount: selections,
      scheduleScore: remaining / (1 + selections),
    }
  })
  const totals = accountRows.reduce(
    (sum, account) => ({
      used: sum.used + account.usedNeurons,
      remaining: sum.remaining + account.remainingNeurons,
    }),
    { used: 0, remaining: 0 },
  )
  const recentReconcile = await listRecentReconcile(c.env.DB, userId)
  return c.json({
    day,
    limit,
    hardLimit: AI_GATEWAY_HARD_LIMIT,
    accounts: accountRows.sort((left, right) => right.scheduleScore - left.scheduleScore),
    totals,
    keys,
    recentReconcile,
  })
})

aiGatewayRouter.get('/keys', async (c) => {
  const userId = c.get('userId')
  return c.json({ keys: await listGatewayKeys(c.env, userId, gatewayDay()) })
})

aiGatewayRouter.post('/keys', async (c) => {
  const userId = c.get('userId')
  const body = await readJson<Record<string, unknown>>(c, 64 * 1024)
  if (typeof body.name !== 'string' || !body.name.trim()) throw ApiError.badRequest('A key name is required')
  const models = Array.isArray(body.allowedModels)
    ? body.allowedModels.filter((model): model is string => typeof model === 'string')
    : undefined
  const limit = typeof body.dailyRequestLimit === 'number' ? body.dailyRequestLimit : 0
  const created = await createGatewayKey(c.env, userId, {
    name: body.name,
    ...(models ? { allowedModels: models } : {}),
    dailyRequestLimit: limit,
  })
  await createAuditLog(c.env, userId, '', 'ai_gateway_key_create', created.record.id, created.record.name, 'success')
  return c.json({ key: created.record, token: created.token }, 201)
})

aiGatewayRouter.delete('/keys/:id', async (c) => {
  const userId = c.get('userId')
  const id = c.req.param('id')
  if (!id || id.length > 64) throw ApiError.badRequest('Invalid key id')
  const revoked = await revokeGatewayKey(c.env, userId, id)
  if (!revoked) throw ApiError.notFound('That key does not exist or is already revoked')
  await createAuditLog(c.env, userId, '', 'ai_gateway_key_revoke', id, 'revoked', 'success')
  return c.json({ revoked: true })
})

/**
 * The two per-account switches behind the relay's `/ai/v1` calls.
 *
 * The response lists every active AI account, not only the accounts that already have a row, so the
 * panel can show "off" as a real value instead of treating a missing row as unknown.
 */
aiGatewayRouter.get('/rotation', async (c) => {
  return c.json(await readGatewayRotation(c.env, c.get('userId')))
})

/**
 * Turning rotation on is the reader's explicit compliance decision, so it needs an acknowledgement
 * in the same request body; the audit row records both the decision and the designated single account.
 */
aiGatewayRouter.put('/rotation', async (c) => {
  const userId = c.get('userId')
  const body = await readJson<Record<string, unknown>>(c, 16 * 1024)
  if (typeof body.enabled !== 'boolean') throw ApiError.badRequest('enabled must be a boolean')
  if (body.accountId !== undefined && body.accountId !== null && typeof body.accountId !== 'string') {
    throw ApiError.badRequest('accountId must be a string or null')
  }
  if (body.acknowledgeRisk !== undefined && typeof body.acknowledgeRisk !== 'boolean') {
    throw ApiError.badRequest('acknowledgeRisk must be a boolean')
  }
  const accountId = typeof body.accountId === 'string' ? body.accountId.trim() : ''
  let accountName = ''
  if (accountId) {
    const account = (await loadActiveAccounts(c.env, userId))
      .find(({ row }) => row.id === accountId && Boolean(row.cf_account_id) && accountHasFeature(row, 'ai'))
    if (!account) throw ApiError.notFound('That Cloudflare account is not serving AI requests')
    accountName = account.row.name
  }
  const rotation = await saveGatewayRotation(c.env, userId, {
    enabled: body.enabled,
    accountId,
    acknowledgeRisk: body.acknowledgeRisk === true,
  })
  await createAuditLog(
    c.env,
    userId,
    rotation.accountId,
    'ai_gateway_rotation_update',
    accountName || rotation.accountId || 'all-accounts',
    JSON.stringify({ enabled: rotation.enabled, accountId: rotation.accountId }),
    'success',
  )
  return c.json(rotation)
})

aiGatewayRouter.get('/routing', async (c) => {
  const userId = c.get('userId')
  const [accounts, routing] = await Promise.all([
    loadActiveAccounts(c.env, userId),
    readAllGatewayRouting(c.env, userId),
  ])
  const items = accounts
    .filter(({ row }) => Boolean(row.cf_account_id) && accountHasFeature(row, 'ai'))
    .map(({ row }) => ({
      accountId: row.id,
      accountName: row.name,
      ...(routing.get(row.id) ?? DEFAULT_GATEWAY_ROUTING),
    }))
  return c.json({ items })
})

aiGatewayRouter.put('/routing/:accountId', async (c) => {
  const userId = c.get('userId')
  const accountId = c.req.param('accountId')
  const body = await readJson<Record<string, unknown>>(c, 16 * 1024)
  if (typeof body.enabled !== 'boolean') throw ApiError.badRequest('enabled must be a boolean')
  if (body.gatewayId !== undefined && typeof body.gatewayId !== 'string') {
    throw ApiError.badRequest('gatewayId must be a string')
  }
  if (body.collectLogPayload !== undefined && typeof body.collectLogPayload !== 'boolean') {
    throw ApiError.badRequest('collectLogPayload must be a boolean')
  }
  const account = (await loadActiveAccounts(c.env, userId))
    .find(({ row }) => row.id === accountId && Boolean(row.cf_account_id) && accountHasFeature(row, 'ai'))
  if (!account) throw ApiError.notFound('That Cloudflare account is not serving AI requests')

  const routing = await saveGatewayRouting(c.env, userId, accountId, {
    enabled: body.enabled,
    gatewayId: typeof body.gatewayId === 'string' ? body.gatewayId : '',
    collectLogPayload: body.collectLogPayload === true,
  })
  await createAuditLog(
    c.env,
    userId,
    accountId,
    'ai_gateway_routing_update',
    account.row.name,
    JSON.stringify({ enabled: routing.enabled, gatewayId: routing.gatewayId, collectLogPayload: routing.collectLogPayload }),
    'success',
  )
  return c.json({ accountId, accountName: account.row.name, ...routing })
})

aiGatewayRouter.get('/logs', async (c) => {
  const userId = c.get('userId')
  const query = new URL(c.req.url).searchParams
  const page = Number(query.get('page') ?? '1')
  const pageSize = Number(query.get('pageSize') ?? '50')
  const result = await listGatewayRequests(c.env, userId, {
    page: Number.isFinite(page) ? page : 1,
    pageSize: Number.isFinite(pageSize) ? pageSize : 50,
    ...(query.get('status') ? { status: query.get('status') as string } : {}),
    ...(query.get('format') ? { format: query.get('format') as string } : {}),
    ...(query.get('keyId') ? { keyId: query.get('keyId') as string } : {}),
    ...(query.get('accountId') ? { accountId: query.get('accountId') as string } : {}),
    ...(query.get('model') ? { model: query.get('model') as string } : {}),
    ...(query.get('since') ? { since: Number(query.get('since')) } : {}),
    ...(query.get('until') ? { until: Number(query.get('until')) } : {}),
  })
  return c.json(result)
})

aiGatewayRouter.post('/reconcile', async (c) => {
  const userId = c.get('userId')
  const results = await reconcileAll(c.env, userId)
  await createAuditLog(c.env, userId, '', 'ai_gateway_reconcile', 'all', `${results.length} accounts`, 'success')
  return c.json({ results })
})

aiGatewayRouter.get('/reconcile', async (c) => {
  const userId = c.get('userId')
  const query = new URL(c.req.url).searchParams
  const page = Math.max(1, Number(query.get('page') ?? '1'))
  const pageSize = Math.max(1, Math.min(100, Number(query.get('pageSize') ?? '50')))
  const accountId = query.get('accountId')
  return c.json(await listReconcilePage(c.env.DB, userId, { page, pageSize, accountId }))
})

aiGatewayRouter.get('/access', async (c) => {
  const base = c.env.PUBLIC_URL ? c.env.PUBLIC_URL.replace(/\/$/, '') : new URL(c.req.url).origin
  return c.json({
    baseUrl: `${base}/api/gateway/v1`,
    models: listGatewayModels(),
    endpoints: ['/chat/completions', '/responses', '/models'],
  })
})
