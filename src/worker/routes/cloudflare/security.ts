/**
 * `/api/cloudflare/security` — URL Scanner, Request Tracer, Registrar, Security Center, Managed
 * Headers, Bot Management and the adaptive-analytics drill-down.
 *
 * Account reads use the reader's own credential. Zone routes first prove the zone belongs to that
 * account. Registrar writes are limited to auto-renew and lock; nothing here registers, transfers or
 * deletes a domain.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { readJson } from '../../lib/request'
import { createMinuteBudget } from '../../lib/rate-limit'
import { assertNotDemo, loadAccount, type LoadedAccount } from '../../cloudflare/accounts'
import { createAuditLog } from '../../cloudflare/audit'
import { loadZoneForAccount } from '../../cloudflare/dashboard'
import {
  createRequestTrace,
  createUrlScan,
  dismissSecurityInsight,
  getUrlScan,
  listRegistrarDomains,
  listSecurityInsights,
  listUrlScans,
  queryAdaptiveAnalytics,
  readBotManagement,
  readManagedHeaders,
  updateBotManagement,
  updateManagedHeaders,
  updateRegistrarDomain,
} from '../../cloudflare/security-tools'

export const securityToolsRouter = new Hono<AppBindings>()

type AppContext = import('hono').Context<AppBindings>

const SAFE_ID = /^[A-Za-z0-9_-]{1,128}$/
const takeScanBudget = createMinuteBudget(10, 'Too many scan or trace requests. Try again in a minute')

function pathId(value: string, label: string): string {
  if (!SAFE_ID.test(value)) throw ApiError.badRequest(`Invalid ${label}`)
  return value
}

async function loadSecurityAccount(c: AppContext): Promise<LoadedAccount> {
  const account = await loadAccount(c.env, c.get('userId'), c.req.param('accountId') ?? '')
  if (!account.row.cf_account_id) throw ApiError.badRequest('That account has no Cloudflare account id yet')
  return account
}

async function loadSecurityZone(c: AppContext): Promise<{ account: LoadedAccount; zoneId: string; zoneName: string }> {
  const account = await loadSecurityAccount(c)
  const zoneId = pathId(c.req.param('zoneId') ?? '', 'zone id')
  const zone = await loadZoneForAccount(account.auth, account.row.cf_account_id ?? '', zoneId)
  return { account, zoneId: zone.id, zoneName: zone.name }
}

async function audit(c: AppContext, accountId: string, action: string, target: string, detail: string): Promise<void> {
  await createAuditLog(c.env, c.get('userId'), accountId, action, target, detail, 'success')
}

securityToolsRouter.get('/:accountId/scanner/scans', async (c) => {
  const account = await loadSecurityAccount(c)
  return c.json({
    scans: await listUrlScans(account.auth, account.row.cf_account_id ?? '', c.req.query('q') ?? ''),
  })
})

securityToolsRouter.post('/:accountId/scanner/scans', async (c) => {
  takeScanBudget(c.get('userId'))
  const account = await loadSecurityAccount(c)
  const body = await readJson<Record<string, unknown>>(c)
  const url = typeof body.url === 'string' ? body.url.trim() : ''
  if (!/^https?:\/\//i.test(url) || url.length > 2048) throw ApiError.badRequest('A scan URL must start with http:// or https://')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const scan = await createUrlScan(account.auth, account.row.cf_account_id ?? '', url)
  await audit(c, account.row.id, 'url_scan', scan.uuid, url)
  return c.json(scan, 201)
})

securityToolsRouter.get('/:accountId/scanner/scans/:scanId', async (c) => {
  const account = await loadSecurityAccount(c)
  const scanId = pathId(c.req.param('scanId'), 'scan id')
  return c.json(await getUrlScan(account.auth, account.row.cf_account_id ?? '', scanId))
})

securityToolsRouter.post('/:accountId/tracer/trace', async (c) => {
  takeScanBudget(c.get('userId'))
  const account = await loadSecurityAccount(c)
  const body = await readJson<Record<string, unknown>>(c)
  const trace = await createRequestTrace(account.auth, account.row.cf_account_id ?? '', {
    url: typeof body.url === 'string' ? body.url : '',
    method: typeof body.method === 'string' ? body.method : 'GET',
  })
  return c.json(trace)
})

securityToolsRouter.get('/:accountId/registrar/domains', async (c) => {
  const account = await loadSecurityAccount(c)
  return c.json({ domains: await listRegistrarDomains(account.auth, account.row.cf_account_id ?? '') })
})

securityToolsRouter.put('/:accountId/registrar/domains/:domain', async (c) => {
  const account = await loadSecurityAccount(c)
  const domain = c.req.param('domain') ?? ''
  const body = await readJson<Record<string, unknown>>(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await updateRegistrarDomain(account.auth, account.row.cf_account_id ?? '', domain, {
    ...(typeof body.autoRenew === 'boolean' ? { autoRenew: body.autoRenew } : {}),
    ...(typeof body.locked === 'boolean' ? { locked: body.locked } : {}),
  })
  await audit(
    c,
    account.row.id,
    'update_registrar_domain',
    domain,
    [typeof body.autoRenew === 'boolean' ? `auto_renew=${body.autoRenew}` : '', typeof body.locked === 'boolean' ? `locked=${body.locked}` : '']
      .filter(Boolean)
      .join(' '),
  )
  return c.json({ saved: true })
})

securityToolsRouter.get('/:accountId/security-center/insights', async (c) => {
  const account = await loadSecurityAccount(c)
  return c.json({ insights: await listSecurityInsights(account.auth, account.row.cf_account_id ?? '') })
})

securityToolsRouter.put('/:accountId/security-center/insights/:issueId/dismiss', async (c) => {
  const account = await loadSecurityAccount(c)
  const issueId = pathId(c.req.param('issueId'), 'insight id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await dismissSecurityInsight(account.auth, account.row.cf_account_id ?? '', issueId)
  await audit(c, account.row.id, 'dismiss_security_insight', issueId, 'insight dismissed')
  return c.json({ dismissed: true })
})

securityToolsRouter.get('/:accountId/zones/:zoneId/managed-headers', async (c) => {
  const { account, zoneId } = await loadSecurityZone(c)
  return c.json(await readManagedHeaders(account.auth, zoneId))
})

securityToolsRouter.put('/:accountId/zones/:zoneId/managed-headers', async (c) => {
  const { account, zoneId, zoneName } = await loadSecurityZone(c)
  const body = await readJson<Record<string, unknown>>(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const headers = await updateManagedHeaders(account.auth, zoneId, {
    ...(Array.isArray(body.request) ? { request: parseHeaderToggles(body.request) } : {}),
    ...(Array.isArray(body.response) ? { response: parseHeaderToggles(body.response) } : {}),
  })
  await audit(c, account.row.id, 'update_managed_headers', zoneName, 'managed headers updated')
  return c.json(headers)
})

function parseHeaderToggles(value: unknown[]): Array<{ id: string; enabled: boolean }> {
  return value.map((item) => {
    const row = item && typeof item === 'object' && !Array.isArray(item) ? item as Record<string, unknown> : {}
    const id = typeof row.id === 'string' ? row.id.trim() : ''
    if (!SAFE_ID.test(id)) throw ApiError.badRequest('Each managed header needs an id')
    if (typeof row.enabled !== 'boolean') throw ApiError.badRequest('Each managed header needs an enabled flag')
    return { id, enabled: row.enabled }
  })
}

securityToolsRouter.get('/:accountId/zones/:zoneId/bot-management', async (c) => {
  const { account, zoneId } = await loadSecurityZone(c)
  return c.json(await readBotManagement(account.auth, zoneId))
})

securityToolsRouter.put('/:accountId/zones/:zoneId/bot-management', async (c) => {
  const { account, zoneId, zoneName } = await loadSecurityZone(c)
  const body = await readJson<Record<string, unknown>>(c)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const crawler = body.crawlerProtection === 'enabled' || body.crawlerProtection === 'disabled'
    ? body.crawlerProtection
    : undefined
  const settings = await updateBotManagement(account.auth, zoneId, {
    ...(typeof body.fightMode === 'boolean' ? { fightMode: body.fightMode } : {}),
    ...(typeof body.enableJs === 'boolean' ? { enableJs: body.enableJs } : {}),
    ...(crawler ? { crawlerProtection: crawler } : {}),
  })
  await audit(c, account.row.id, 'update_bot_management', zoneName, 'bot management updated')
  return c.json(settings)
})

securityToolsRouter.get('/:accountId/zones/:zoneId/analytics', async (c) => {
  const { account, zoneId } = await loadSecurityZone(c)
  const dimension = c.req.query('dimension') ?? 'host'
  const hours = Number(c.req.query('hours') ?? 24)
  return c.json({
    dimension,
    rows: await queryAdaptiveAnalytics(account.auth, zoneId, dimension, Number.isFinite(hours) ? hours : 24),
  })
})
