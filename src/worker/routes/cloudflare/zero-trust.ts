/**
 * `/api/cloudflare/zero-trust` — Access applications, groups, service tokens, IdPs, the organization
 * and the device inventory.
 *
 * Writes are limited to applications, groups and service tokens; IdPs, the organization and device
 * policies are read-only because the account already has them configured and this panel has no
 * business rewriting them.
 */
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import { readJson } from '../../lib/request'
import { assertNotDemo, loadAccount, type LoadedAccount } from '../../cloudflare/accounts'
import { createAuditLog } from '../../cloudflare/audit'
import {
  createAccessApp,
  createAccessGroup,
  createAccessReusablePolicy,
  createGatewayList,
  createGatewayRule,
  createServiceToken,
  deleteAccessApp,
  deleteAccessGroup,
  deleteAccessReusablePolicy,
  deleteGatewayList,
  deleteGatewayRule,
  deleteServiceToken,
  listAccessApps,
  listAccessGroups,
  listAccessReusablePolicies,
  listAppPolicies,
  listDevicePolicies,
  listDevices,
  listGatewayLists,
  listGatewayRules,
  listIdentityProviders,
  listServiceTokens,
  readOrganization,
  updateAccessApp,
  updateAccessReusablePolicy,
  updateGatewayList,
  updateGatewayRule,
  type AccessPolicyInput,
  type GatewayListInput,
  type GatewayRuleInput,
} from '../../cloudflare/zero-trust'

export const zeroTrustRouter = new Hono<AppBindings>()

type AppContext = import('hono').Context<AppBindings>

const SAFE_ID = /^[A-Za-z0-9_-]{1,64}$/
const EMAIL = /^[^@\s]{1,120}@[^@\s]{1,120}$/
const HOSTNAME = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i

function pathId(value: string, label: string): string {
  if (!SAFE_ID.test(value)) throw ApiError.badRequest(`Invalid ${label}`)
  return value
}

function requiredText(value: unknown, label: string, max = 128): string {
  if (typeof value !== 'string' || !value.trim()) throw ApiError.badRequest(`${label} is required`)
  const text = value.trim()
  if (text.length > max) throw ApiError.badRequest(`${label} is too long`)
  return text
}

function hostnameText(value: unknown): string {
  const host = requiredText(value, 'Domain', 253).toLowerCase()
  if (!HOSTNAME.test(host)) throw ApiError.badRequest('Domain must be a hostname without a scheme or path')
  return host
}

const SESSION_DURATION = /^(?:\d+(?:ns|us|µs|ms|s|m|h))+$/i
const GATEWAY_ACTIONS = new Set([
  'on', 'off', 'allow', 'block', 'scan', 'noscan', 'safesearch', 'ytrestricted',
  'isolate', 'noisolate', 'override', 'l4_override', 'egress', 'resolve', 'quarantine', 'redirect',
])
const GATEWAY_FILTERS = new Set(['http', 'dns', 'l4', 'egress', 'dns_resolver'])
const GATEWAY_LIST_TYPES = new Set(['SERIAL', 'URL', 'DOMAIN', 'EMAIL', 'IP', 'CATEGORY', 'LOCATION', 'DEVICE', 'AAGUID'])

function optionalText(value: unknown, label: string, max = 128): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string') throw ApiError.badRequest(`${label} must be a string`)
  const text = value.trim()
  if (!text) return undefined
  if (text.length > max) throw ApiError.badRequest(`${label} is too long`)
  return text
}

function sessionDurationText(value: unknown): string | undefined {
  const text = optionalText(value, 'Session duration', 32)
  if (text === undefined) return undefined
  if (!SESSION_DURATION.test(text)) {
    throw ApiError.badRequest('Session duration must use the Access format, for example 2h45m')
  }
  return text
}

function policyIdsFrom(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw ApiError.badRequest('policyIds must be an array')
  if (value.length > 20) throw ApiError.badRequest('At most 20 policies may be attached')
  const ids = value.map((raw) => {
    if (typeof raw !== 'string' || !SAFE_ID.test(raw)) throw ApiError.badRequest('Invalid policy id')
    return raw
  })
  return [...new Set(ids)]
}

function emailListFrom(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0) throw ApiError.badRequest('At least one email is required')
  if (value.length > 50) throw ApiError.badRequest('At most 50 emails are allowed')
  const emails = value.map((raw) => {
    if (typeof raw !== 'string' || !EMAIL.test(raw.trim())) throw ApiError.badRequest('Each email must be valid')
    return raw.trim()
  })
  return [...new Set(emails)]
}

function policyInput(body: Record<string, unknown>): AccessPolicyInput {
  const decision = requiredText(body.decision, 'Policy decision', 16)
  if (decision !== 'allow' && decision !== 'deny') throw ApiError.badRequest('Policy decision must be allow or deny')
  return {
    name: requiredText(body.name, 'Policy name'),
    decision,
    emails: emailListFrom(body.emails),
  }
}

function gatewayFilters(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw ApiError.badRequest('filters must be an array')
  if (value.length > 1) throw ApiError.badRequest('A Gateway rule may have at most one filter')
  return value.map((raw) => {
    if (typeof raw !== 'string' || !GATEWAY_FILTERS.has(raw)) throw ApiError.badRequest('Invalid Gateway filter')
    return raw
  })
}

function gatewayRuleInput(body: Record<string, unknown>): GatewayRuleInput {
  const action = requiredText(body.action, 'Gateway action', 32)
  if (!GATEWAY_ACTIONS.has(action)) throw ApiError.badRequest('Invalid Gateway action')
  const precedence = body.precedence === undefined ? 0 : Number(body.precedence)
  if (!Number.isInteger(precedence) || precedence < 0 || precedence > 2_000_000_000) {
    throw ApiError.badRequest('precedence must be a non-negative whole number')
  }
  if (body.enabled !== undefined && typeof body.enabled !== 'boolean') {
    throw ApiError.badRequest('enabled must be a boolean')
  }
  return {
    name: requiredText(body.name, 'Gateway rule name'),
    action,
    enabled: body.enabled !== false,
    filters: gatewayFilters(body.filters),
    traffic: requiredText(body.traffic, 'Traffic expression', 2048),
    description: optionalText(body.description, 'Description', 500) ?? '',
    precedence,
  }
}

function gatewayListInput(body: Record<string, unknown>): GatewayListInput {
  const type = requiredText(body.type, 'List type', 16).toUpperCase()
  if (!GATEWAY_LIST_TYPES.has(type)) throw ApiError.badRequest('Invalid Gateway list type')
  return {
    name: requiredText(body.name, 'Gateway list name'),
    type,
    description: optionalText(body.description, 'Description', 500) ?? '',
    items: gatewayItemsFrom(body.items),
  }
}

function gatewayItemsFrom(value: unknown): string[] {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value)) throw ApiError.badRequest('items must be an array')
  if (value.length > 1000) throw ApiError.badRequest('At most 1000 list items are allowed')
  const items = value.map((raw) => {
    if (typeof raw !== 'string' || !raw.trim()) throw ApiError.badRequest('Each list item must be a non-empty string')
    const text = raw.trim()
    if (text.length > 512) throw ApiError.badRequest('Each list item is too long')
    return text
  })
  return [...new Set(items)]
}

async function loadZeroTrustAccount(c: AppContext): Promise<LoadedAccount> {
  const account = await loadAccount(c.env, c.get('userId'), c.req.param('accountId') ?? '')
  if (!account.row.cf_account_id) throw ApiError.badRequest('That account has no Cloudflare account id yet')
  return account
}

async function auditWrite(c: AppContext, accountId: string, action: string, target: string, detail: string): Promise<void> {
  await createAuditLog(c.env, c.get('userId'), accountId, action, target, detail, 'success')
}

zeroTrustRouter.get('/:accountId/apps', async (c) => {
  const account = await loadZeroTrustAccount(c)
  return c.json({ apps: await listAccessApps(account.auth, account.row.cf_account_id ?? '') })
})

zeroTrustRouter.get('/:accountId/apps/:appId/policies', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const appId = pathId(c.req.param('appId'), 'application id')
  return c.json({ policies: await listAppPolicies(account.auth, account.row.cf_account_id ?? '', appId) })
})

zeroTrustRouter.post('/:accountId/apps', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const body = await readJson<Record<string, unknown>>(c)
  const policyIds = policyIdsFrom(body.policyIds)
  const allowedEmail = optionalText(body.allowedEmail, 'Allowed email', 254)
  if (policyIds.length === 0) {
    if (!allowedEmail || !EMAIL.test(allowedEmail)) throw ApiError.badRequest('Allowed email is not valid')
  }
  const input = {
    name: requiredText(body.name, 'Application name'),
    domain: hostnameText(body.domain),
    allowedEmail,
    policyIds,
    sessionDuration: sessionDurationText(body.sessionDuration),
  }
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const app = await createAccessApp(account.auth, account.row.cf_account_id ?? '', input)
  await auditWrite(c, account.row.id, 'create_access_app', app.id, `${app.name} (${app.domain})`)
  return c.json(app, 201)
})

zeroTrustRouter.put('/:accountId/apps/:appId', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const appId = pathId(c.req.param('appId'), 'application id')
  const body = await readJson<Record<string, unknown>>(c)
  const changes = {
    name: optionalText(body.name, 'Application name'),
    domain: body.domain === undefined ? undefined : hostnameText(body.domain),
    sessionDuration: sessionDurationText(body.sessionDuration),
  }
  if (changes.name === undefined && changes.domain === undefined && changes.sessionDuration === undefined) {
    throw ApiError.badRequest('At least one application field is required')
  }
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const app = await updateAccessApp(account.auth, account.row.cf_account_id ?? '', appId, changes)
  await auditWrite(c, account.row.id, 'update_access_app', app.id, `${app.name} (${app.domain})`)
  return c.json(app)
})

zeroTrustRouter.delete('/:accountId/apps/:appId', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const appId = pathId(c.req.param('appId'), 'application id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await deleteAccessApp(account.auth, account.row.cf_account_id ?? '', appId)
  await auditWrite(c, account.row.id, 'delete_access_app', appId, 'application deleted')
  return c.json({ deleted: true })
})

zeroTrustRouter.get('/:accountId/policies', async (c) => {
  const account = await loadZeroTrustAccount(c)
  return c.json({ policies: await listAccessReusablePolicies(account.auth, account.row.cf_account_id ?? '') })
})

zeroTrustRouter.post('/:accountId/policies', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const body = await readJson<Record<string, unknown>>(c)
  const input = policyInput(body)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const policy = await createAccessReusablePolicy(account.auth, account.row.cf_account_id ?? '', input)
  await auditWrite(c, account.row.id, 'create_access_policy', policy.id, `${policy.name} (${policy.decision})`)
  return c.json(policy, 201)
})

zeroTrustRouter.put('/:accountId/policies/:policyId', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const policyId = pathId(c.req.param('policyId'), 'policy id')
  const body = await readJson<Record<string, unknown>>(c)
  const input = policyInput(body)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const policy = await updateAccessReusablePolicy(account.auth, account.row.cf_account_id ?? '', policyId, input)
  await auditWrite(c, account.row.id, 'update_access_policy', policy.id, `${policy.name} (${policy.decision})`)
  return c.json(policy)
})

zeroTrustRouter.delete('/:accountId/policies/:policyId', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const policyId = pathId(c.req.param('policyId'), 'policy id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await deleteAccessReusablePolicy(account.auth, account.row.cf_account_id ?? '', policyId)
  await auditWrite(c, account.row.id, 'delete_access_policy', policyId, 'policy deleted')
  return c.json({ deleted: true })
})

zeroTrustRouter.get('/:accountId/gateway/rules', async (c) => {
  const account = await loadZeroTrustAccount(c)
  return c.json({ rules: await listGatewayRules(account.auth, account.row.cf_account_id ?? '') })
})

zeroTrustRouter.post('/:accountId/gateway/rules', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const body = await readJson<Record<string, unknown>>(c)
  const input = gatewayRuleInput(body)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const rule = await createGatewayRule(account.auth, account.row.cf_account_id ?? '', input)
  await auditWrite(c, account.row.id, 'create_gateway_rule', rule.id, `${rule.name} (${rule.action})`)
  return c.json(rule, 201)
})

zeroTrustRouter.put('/:accountId/gateway/rules/:ruleId', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const ruleId = pathId(c.req.param('ruleId'), 'Gateway rule id')
  const body = await readJson<Record<string, unknown>>(c)
  const input = gatewayRuleInput(body)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const rule = await updateGatewayRule(account.auth, account.row.cf_account_id ?? '', ruleId, input)
  await auditWrite(c, account.row.id, 'update_gateway_rule', rule.id, `${rule.name} (${rule.action})`)
  return c.json(rule)
})

zeroTrustRouter.delete('/:accountId/gateway/rules/:ruleId', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const ruleId = pathId(c.req.param('ruleId'), 'Gateway rule id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await deleteGatewayRule(account.auth, account.row.cf_account_id ?? '', ruleId)
  await auditWrite(c, account.row.id, 'delete_gateway_rule', ruleId, 'Gateway rule deleted')
  return c.json({ deleted: true })
})

zeroTrustRouter.get('/:accountId/gateway/lists', async (c) => {
  const account = await loadZeroTrustAccount(c)
  return c.json({ lists: await listGatewayLists(account.auth, account.row.cf_account_id ?? '') })
})

zeroTrustRouter.post('/:accountId/gateway/lists', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const body = await readJson<Record<string, unknown>>(c)
  const input = gatewayListInput(body)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const list = await createGatewayList(account.auth, account.row.cf_account_id ?? '', input)
  await auditWrite(c, account.row.id, 'create_gateway_list', list.id, `${list.name} (${list.type})`)
  return c.json(list, 201)
})

zeroTrustRouter.put('/:accountId/gateway/lists/:listId', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const listId = pathId(c.req.param('listId'), 'Gateway list id')
  const body = await readJson<Record<string, unknown>>(c)
  const input = gatewayListInput(body)
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const list = await updateGatewayList(account.auth, account.row.cf_account_id ?? '', listId, input)
  await auditWrite(c, account.row.id, 'update_gateway_list', list.id, `${list.name} (${list.type})`)
  return c.json(list)
})

zeroTrustRouter.delete('/:accountId/gateway/lists/:listId', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const listId = pathId(c.req.param('listId'), 'Gateway list id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await deleteGatewayList(account.auth, account.row.cf_account_id ?? '', listId)
  await auditWrite(c, account.row.id, 'delete_gateway_list', listId, 'Gateway list deleted')
  return c.json({ deleted: true })
})

zeroTrustRouter.get('/:accountId/groups', async (c) => {
  const account = await loadZeroTrustAccount(c)
  return c.json({ groups: await listAccessGroups(account.auth, account.row.cf_account_id ?? '') })
})

zeroTrustRouter.post('/:accountId/groups', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const body = await readJson<Record<string, unknown>>(c)
  const email = requiredText(body.email, 'Member email')
  if (!EMAIL.test(email)) throw ApiError.badRequest('Member email is not valid')
  const input = { name: requiredText(body.name, 'Group name'), email }
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const group = await createAccessGroup(account.auth, account.row.cf_account_id ?? '', input)
  await auditWrite(c, account.row.id, 'create_access_group', group.id, group.name)
  return c.json(group, 201)
})

zeroTrustRouter.delete('/:accountId/groups/:groupId', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const groupId = pathId(c.req.param('groupId'), 'group id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await deleteAccessGroup(account.auth, account.row.cf_account_id ?? '', groupId)
  await auditWrite(c, account.row.id, 'delete_access_group', groupId, 'group deleted')
  return c.json({ deleted: true })
})

zeroTrustRouter.get('/:accountId/identity-providers', async (c) => {
  const account = await loadZeroTrustAccount(c)
  return c.json({ providers: await listIdentityProviders(account.auth, account.row.cf_account_id ?? '') })
})

zeroTrustRouter.get('/:accountId/service-tokens', async (c) => {
  const account = await loadZeroTrustAccount(c)
  return c.json({ tokens: await listServiceTokens(account.auth, account.row.cf_account_id ?? '') })
})

zeroTrustRouter.post('/:accountId/service-tokens', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const body = await readJson<Record<string, unknown>>(c)
  const name = requiredText(body.name, 'Service token name')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  const token = await createServiceToken(account.auth, account.row.cf_account_id ?? '', name)
  await auditWrite(c, account.row.id, 'create_service_token', token.id, token.name)
  return c.json(token, 201)
})

zeroTrustRouter.delete('/:accountId/service-tokens/:tokenId', async (c) => {
  const account = await loadZeroTrustAccount(c)
  const tokenId = pathId(c.req.param('tokenId'), 'service token id')
  await assertNotDemo(c.env, c.get('userId'), account.row.id)
  await deleteServiceToken(account.auth, account.row.cf_account_id ?? '', tokenId)
  await auditWrite(c, account.row.id, 'delete_service_token', tokenId, 'service token deleted')
  return c.json({ deleted: true })
})

zeroTrustRouter.get('/:accountId/organization', async (c) => {
  const account = await loadZeroTrustAccount(c)
  return c.json({ organization: await readOrganization(account.auth, account.row.cf_account_id ?? '') })
})

zeroTrustRouter.get('/:accountId/devices', async (c) => {
  const account = await loadZeroTrustAccount(c)
  return c.json({ devices: await listDevices(account.auth, account.row.cf_account_id ?? '') })
})

zeroTrustRouter.get('/:accountId/device-policies', async (c) => {
  const account = await loadZeroTrustAccount(c)
  return c.json({ policies: await listDevicePolicies(account.auth, account.row.cf_account_id ?? '') })
})
