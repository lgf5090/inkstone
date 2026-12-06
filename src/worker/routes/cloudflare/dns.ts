/**
 * `/api/cloudflare/dns` — zones, records, zone settings, cache, status and rulesets.
 *
 * Every domain-addressed call starts at `findDnsZone`: it lists the reader's own accounts and matches
 * the name exactly, so a domain belonging to somebody else's account is a 404 rather than a request
 * with this reader's token. Rule phases are accepted as a fixed set of slugs and mapped to Cloudflare
 * phases here; a raw phase in the URL would let a caller name any ruleset path it liked.
 */
import type { Context } from 'hono'
import { Hono } from 'hono'
import type { AppBindings } from '../../env'
import { ApiError } from '../../lib/errors'
import {
  accountHasFeature,
  assertNotDemo,
  demoAccountIds,
  loadAccount,
  type LoadedAccount,
} from '../../cloudflare/accounts'
import { createAuditLog } from '../../cloudflare/audit'
import { cfFetch, cfFetchAllDetailed, cfFetchRaw } from '../../cloudflare/cf-api'
import {
  findDnsZone,
  listDnsZones,
  parseDnsSettingsPatch,
  parseDomainList,
  parseRecordBatch,
  parseRecordInput,
  parseRuleInput,
  parseSettingsPatch,
  readPurgeHosts,
  readPurgeTags,
  readPurgeUrls,
  SETTING_KEYS_BY_PATH,
  toDnsRecord,
  toDnsRule,
  toDnssec,
  toDnsSettings,
  type DnsRule,
} from '../../cloudflare/dns'
import { parseRulePhase, RULE_PHASES, type RulePhase } from '../../cloudflare/rule-phases'

export const dnsRouter = new Hono<AppBindings>()

type AppContext = Context<AppBindings>

interface BatchItem {
  name: string
  success: boolean
  zone_id?: string
  name_servers?: string[]
  error?: string
}

async function readBody(c: AppContext): Promise<Record<string, unknown>> {
  const body = await c.req.json().catch(() => null)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw ApiError.badRequest('A JSON object body is required')
  }
  return body as Record<string, unknown>
}

function pathId(value: string, label: string): string {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw ApiError.badRequest(`Invalid ${label}`)
  return value
}

/** The account/zone the screen already has open, so resolution need not list every zone. */
function zoneHint(c: AppContext): { accountId: string; zoneId: string } | undefined {
  const accountId = (c.req.query('accountId') ?? '').trim()
  const zoneId = (c.req.query('zoneId') ?? '').trim()
  return accountId && zoneId ? { accountId, zoneId } : undefined
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Cloudflare refused the request'
}

async function batch<T>(
  items: readonly T[],
  limit: number,
  task: (item: T) => Promise<BatchItem>,
): Promise<BatchItem[]> {
  const results: BatchItem[] = []
  for (let start = 0; start < items.length; start += limit) {
    results.push(...await Promise.all(items.slice(start, start + limit).map(task)))
  }
  return results
}

dnsRouter.get('/domains', async (c) => {
  const userId = c.get('userId')
  const { zones, accounts } = await listDnsZones(c.env, userId)
  const demo = await demoAccountIds(c.env, userId)
  return c.json({
    domains: zones,
    accounts: accounts.map(({ row }) => ({
      id: row.id,
      name: row.name,
      canCreateZone: Boolean(row.cf_account_id),
      isDemo: demo.has(row.id),
    })),
  })
})

dnsRouter.post('/domains', async (c) => {
  const userId = c.get('userId')
  const body = await readBody(c)
  const names = parseDomainList(body.names, 'names')
  if (typeof body.account_id !== 'string' || !body.account_id) {
    throw ApiError.badRequest('account_id is required')
  }
  const account = await loadAccount(c.env, userId, body.account_id)
  if (!accountHasFeature(account.row, 'dns')) {
    throw ApiError.badRequest('That account does not have the DNS feature enabled')
  }
  const cfAccountId = account.row.cf_account_id
  if (!cfAccountId) throw ApiError.badRequest('That account has no Cloudflare account id yet')
  await assertNotDemo(c.env, userId, account.row.id)
  const type = body.type === 'partial' ? 'partial' : 'full'

  const results = await batch(names, 3, async (name) => {
    try {
      const response = await cfFetch<{ result?: { id?: string; name_servers?: string[] } }>(
        account.auth,
        '/zones',
        { method: 'POST', body: { name, account: { id: cfAccountId }, type } },
      )
      return {
        name,
        success: true,
        zone_id: response.result?.id ?? '',
        name_servers: response.result?.name_servers ?? [],
      }
    } catch (error) {
      return { name, success: false, error: errorText(error) }
    }
  })

  const succeeded = results.filter((item) => item.success).length
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'create_zone',
    `account/${account.row.id}`,
    `created ${succeeded}/${names.length} zones (${type})`,
    succeeded > 0 ? 'success' : 'error',
  )
  return c.json(
    { total: names.length, succeeded, failed: names.length - succeeded, results },
    201,
  )
})

dnsRouter.delete('/domains', async (c) => {
  const userId = c.get('userId')
  const body = await readBody(c)
  const domains = parseDomainList(body.domains, 'domains')

  const results = await batch(domains, 3, async (name) => {
    try {
      const target = await findDnsZone(c.env, userId, name)
      await assertNotDemo(c.env, userId, target.account.row.id)
      await cfFetch(target.account.auth, `/zones/${target.zoneId}`, { method: 'DELETE' })
      await createAuditLog(
        c.env,
        userId,
        target.account.row.id,
        'delete_zone',
        target.zoneName,
        'zone deleted',
        'success',
      )
      return { name, success: true }
    } catch (error) {
      return { name, success: false, error: errorText(error) }
    }
  })

  const succeeded = results.filter((item) => item.success).length
  return c.json({ total: domains.length, succeeded, failed: domains.length - succeeded, results })
})

dnsRouter.get('/domains/:domain/records', async (c) => {
  const { account, zoneId } = await findDnsZone(c.env, c.get('userId'), c.req.param('domain'), zoneHint(c))
  const listing = await cfFetchAllDetailed<Record<string, unknown>>(account.auth, `/zones/${zoneId}/dns_records`, 100)
  return c.json({ records: listing.items.map(toDnsRecord), truncated: listing.truncated })
})

dnsRouter.post('/domains/:domain/records', async (c) => {
  const userId = c.get('userId')
  const input = parseRecordInput(await readBody(c))
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  const response = await cfFetch<{ result?: Record<string, unknown> }>(
    account.auth,
    `/zones/${zoneId}/dns_records`,
    { method: 'POST', body: input },
  )
  if (!response.result) {
    throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare did not return the created record')
  }
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'create_dns',
    zoneName,
    `${input.type} ${input.name}`,
    'success',
  )
  return c.json(toDnsRecord(response.result), 201)
})

dnsRouter.put('/domains/:domain/records/:id', async (c) => {
  const userId = c.get('userId')
  const recordId = pathId(c.req.param('id'), 'record id')
  const input = parseRecordInput(await readBody(c))
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  const response = await cfFetch<{ result?: Record<string, unknown> }>(
    account.auth,
    `/zones/${zoneId}/dns_records/${recordId}`,
    { method: 'PATCH', body: input },
  )
  if (!response.result) {
    throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare did not return the updated record')
  }
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'update_dns',
    zoneName,
    `${input.type} ${input.name}`,
    'success',
  )
  return c.json(toDnsRecord(response.result))
})

dnsRouter.delete('/domains/:domain/records/:id', async (c) => {
  const userId = c.get('userId')
  const recordId = pathId(c.req.param('id'), 'record id')
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  await cfFetch(account.auth, `/zones/${zoneId}/dns_records/${recordId}`, { method: 'DELETE' })
  await createAuditLog(c.env, userId, account.row.id, 'delete_dns', zoneName, `record ${recordId}`, 'success')
  return c.json({ id: recordId })
})

dnsRouter.post('/domains/:domain/records/batch', async (c) => {
  const userId = c.get('userId')
  const batchInput = parseRecordBatch(await readBody(c))
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  const response = await cfFetch<{
    result?: { deletes?: unknown[]; posts?: unknown[]; patches?: unknown[] }
  }>(account.auth, `/zones/${zoneId}/dns_records/batch`, {
    method: 'POST',
    body: {
      ...(batchInput.deletes.length > 0 ? { deletes: batchInput.deletes.map((id) => ({ id })) } : {}),
      ...(batchInput.posts.length > 0 ? { posts: batchInput.posts } : {}),
      ...(batchInput.patches.length > 0
        ? { patches: batchInput.patches.map(({ id, input }) => ({ id, ...input })) }
        : {}),
    },
    timeoutMs: 60_000,
  })
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'batch_dns',
    zoneName,
    `deletes=${batchInput.deletes.length} posts=${batchInput.posts.length} patches=${batchInput.patches.length}`,
    'success',
  )
  return c.json({
    deleted: (response.result?.deletes ?? []).length,
    created: (response.result?.posts ?? []).map(toDnsRecord),
    updated: (response.result?.patches ?? []).map(toDnsRecord),
  })
})

dnsRouter.get('/domains/:domain/records/export', async (c) => {
  const { account, zoneId } = await findDnsZone(c.env, c.get('userId'), c.req.param('domain'), zoneHint(c))
  const response = await cfFetchRaw(account.auth, `/zones/${zoneId}/dns_records/export`, {
    headers: { Accept: 'text/plain' },
    timeoutMs: 60_000,
  })
  const content = await response.text()
  if (!response.ok) {
    throw new ApiError(
      response.status === 429 ? 429 : 502,
      'cloudflare_upstream',
      content.slice(0, 400) || 'Cloudflare refused the export',
    )
  }
  return c.json({ content })
})

dnsRouter.post('/domains/:domain/records/import', async (c) => {
  const userId = c.get('userId')
  const body = await readBody(c)
  const content = typeof body.content === 'string' ? body.content : ''
  if (!content.trim()) throw ApiError.badRequest('A BIND file is required')
  if (content.length > 1024 * 1024) throw ApiError.badRequest('The BIND file is too large')
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  const form = new FormData()
  form.append('file', new File([content], 'records.txt', { type: 'text/plain' }))
  if (typeof body.proxied === 'boolean') form.append('proxied', String(body.proxied))
  const response = await cfFetchRaw(account.auth, `/zones/${zoneId}/dns_records/import`, {
    method: 'POST',
    formData: form,
    timeoutMs: 120_000,
  })
  const text = await response.text()
  if (!response.ok) {
    throw new ApiError(
      response.status === 429 ? 429 : 502,
      'cloudflare_upstream',
      text.slice(0, 400) || 'Cloudflare refused the import',
    )
  }
  let parsed: { result?: { recs_added?: number; total_records_parsed?: number } } = {}
  try {
    parsed = JSON.parse(text) as typeof parsed
  } catch {
    throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare answered with something that is not JSON')
  }
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'import_dns',
    zoneName,
    `added ${parsed.result?.recs_added ?? 0}/${parsed.result?.total_records_parsed ?? 0} records`,
    'success',
  )
  return c.json({
    added: parsed.result?.recs_added ?? 0,
    parsed: parsed.result?.total_records_parsed ?? 0,
  })
})

dnsRouter.get('/domains/:domain/dnssec', async (c) => {
  const { account, zoneId } = await findDnsZone(c.env, c.get('userId'), c.req.param('domain'), zoneHint(c))
  const response = await cfFetch<{ result?: unknown }>(account.auth, `/zones/${zoneId}/dnssec`)
  return c.json({ dnssec: toDnssec(response.result) })
})

dnsRouter.patch('/domains/:domain/dnssec', async (c) => {
  const userId = c.get('userId')
  const body = await readBody(c)
  if (body.status !== 'active' && body.status !== 'disabled') {
    throw ApiError.badRequest('status must be active or disabled')
  }
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  const response = await cfFetch<{ result?: unknown }>(account.auth, `/zones/${zoneId}/dnssec`, {
    method: 'PATCH',
    body: { status: body.status },
  })
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'update_dnssec',
    zoneName,
    `status=${body.status}`,
    'success',
  )
  return c.json({ dnssec: toDnssec(response.result) })
})

dnsRouter.get('/domains/:domain/dns-settings', async (c) => {
  const { account, zoneId } = await findDnsZone(c.env, c.get('userId'), c.req.param('domain'), zoneHint(c))
  const response = await cfFetch<{ result?: unknown }>(account.auth, `/zones/${zoneId}/dns_settings`)
  return c.json({ settings: toDnsSettings(response.result) })
})

dnsRouter.patch('/domains/:domain/dns-settings', async (c) => {
  const userId = c.get('userId')
  const patch = parseDnsSettingsPatch(await readBody(c))
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  const response = await cfFetch<{ result?: unknown }>(account.auth, `/zones/${zoneId}/dns_settings`, {
    method: 'PATCH',
    body: patch,
  })
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'update_dns_settings',
    zoneName,
    `updated: ${Object.keys(patch).join(', ')}`,
    'success',
  )
  return c.json({ settings: toDnsSettings(response.result) })
})

dnsRouter.get('/domains/:domain/settings', async (c) => {
  const { account, zoneId } = await findDnsZone(c.env, c.get('userId'), c.req.param('domain'), zoneHint(c))
  const response = await cfFetch<{ result?: Array<{ id?: string; value?: unknown }> }>(
    account.auth,
    `/zones/${zoneId}/settings`,
  )
  const settings: Record<string, unknown> = {}
  for (const item of response.result ?? []) {
    if (typeof item.id !== 'string') continue
    const key = SETTING_KEYS_BY_PATH[item.id]
    if (key) settings[key] = item.value
  }
  return c.json(settings)
})

dnsRouter.patch('/domains/:domain/settings', async (c) => {
  const userId = c.get('userId')
  const entries = parseSettingsPatch(await readBody(c))
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  const updated: string[] = []
  const failed: string[] = []
  for (const entry of entries) {
    try {
      await cfFetch(account.auth, `/zones/${zoneId}/settings/${entry.path}`, {
        method: 'PATCH',
        body: { value: entry.value },
      })
      updated.push(entry.key)
    } catch (error) {
      console.warn(`[inkstone] Cloudflare zone setting failed (${entry.key}):`, (error as Error)?.message)
      failed.push(entry.key)
    }
  }
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'update_zone_settings',
    zoneName,
    `updated: ${updated.join(', ') || 'none'}; failed: ${failed.join(', ') || 'none'}`,
    'success',
  )
  return c.json({ updated, failed })
})

dnsRouter.patch('/domains/:domain/proxy', async (c) => {
  const userId = c.get('userId')
  const body = await readBody(c)
  if (typeof body.record_id !== 'string' || !body.record_id) {
    throw ApiError.badRequest('record_id is required')
  }
  if (typeof body.proxied !== 'boolean') throw ApiError.badRequest('proxied must be a boolean')
  const recordId = pathId(body.record_id, 'record id')
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  await cfFetch(account.auth, `/zones/${zoneId}/dns_records/${recordId}`, {
    method: 'PATCH',
    body: { proxied: body.proxied },
  })
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'update_dns_proxy',
    `${zoneName}/${recordId}`,
    `proxied=${body.proxied}`,
    'success',
  )
  return c.json({ success: true })
})

dnsRouter.post('/domains/:domain/purge-cache', async (c) => {
  const userId = c.get('userId')
  const body = await readBody(c)

  const keys = ['purge_everything', 'files', 'prefixes', 'hosts', 'tags'] as const
  const present = keys.filter((key) => body[key] !== undefined)
  if (present.length !== 1) {
    throw ApiError.badRequest('Provide exactly one of purge_everything, files, prefixes, hosts or tags')
  }

  let purgeBody:
    | { purge_everything: true }
    | { files: string[] }
    | { prefixes: string[] }
    | { hosts: string[] }
    | { tags: string[] }
  let detail: string

  if (body.purge_everything !== undefined) {
    if (body.purge_everything !== true) throw ApiError.badRequest('purge_everything must be true')
    purgeBody = { purge_everything: true }
    detail = 'purge_everything'
  } else if (body.files !== undefined) {
    purgeBody = { files: readPurgeUrls(body.files, 'files', 30) }
    detail = `purge ${purgeBody.files.length} URLs`
  } else if (body.prefixes !== undefined) {
    purgeBody = { prefixes: readPurgeUrls(body.prefixes, 'prefixes', 100) }
    detail = `purge ${purgeBody.prefixes.length} prefixes`
  } else if (body.hosts !== undefined) {
    const hosts = readPurgeHosts(body.hosts)
    purgeBody = { hosts }
    detail = `purge ${hosts.length} hosts`
  } else {
    const tags = readPurgeTags(body.tags)
    purgeBody = { tags }
    detail = `purge ${tags.length} tags`
  }

  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  const response = await cfFetch<{ result?: { id?: string } }>(
    account.auth,
    `/zones/${zoneId}/purge_cache`,
    { method: 'POST', body: purgeBody },
  )
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'purge_cache',
    zoneName,
    detail,
    'success',
  )
  return c.json({ id: response.result?.id ?? '' })
})

dnsRouter.patch('/domains/:domain/status', async (c) => {
  const userId = c.get('userId')
  const body = await readBody(c)
  if (typeof body.paused !== 'boolean') throw ApiError.badRequest('paused must be a boolean')
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  await cfFetch(account.auth, `/zones/${zoneId}`, { method: 'PATCH', body: { paused: body.paused } })
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'update_zone_status',
    zoneName,
    `paused=${body.paused}`,
    'success',
  )
  return c.json({ success: true })
})

interface RulesetTarget {
  scope: string
  kind: 'zone' | 'root'
  phase: string
}

function rulesetTarget(account: LoadedAccount, zoneId: string, phase: RulePhase): RulesetTarget {
  const definition = RULE_PHASES[phase]
  if (definition.scope === 'account') {
    const cfAccountId = account.row.cf_account_id
    if (!cfAccountId) {
      throw ApiError.badRequest('This rule type is account-level, but the account has no Cloudflare account id')
    }
    return { scope: `/accounts/${pathId(cfAccountId, 'Cloudflare account id')}/rulesets`, kind: 'root', phase: definition.phase }
  }
  return { scope: `/zones/${zoneId}/rulesets`, kind: 'zone', phase: definition.phase }
}

interface LoadedRuleset {
  rulesetId: string
  rules: DnsRule[]
}

/** The phase's ruleset, created on first use the way Cloudflare expects. */
async function loadRuleset(
  account: LoadedAccount,
  target: RulesetTarget,
): Promise<LoadedRuleset> {
  const listed = await cfFetch<{ result?: Array<{ id?: string; phase?: string }> }>(account.auth, target.scope)
  const existing = (listed.result ?? []).find((item) => item.phase === target.phase && item.id)
  if (existing?.id) {
    const detail = await cfFetch<{ result?: { rules?: unknown[] } }>(
      account.auth,
      `${target.scope}/${existing.id}`,
    )
    const rules = (detail.result?.rules ?? [])
      .map(toDnsRule)
      .filter((rule): rule is DnsRule => rule !== null)
    return { rulesetId: existing.id, rules }
  }
  const created = await cfFetch<{ result?: { id?: string } }>(account.auth, target.scope, {
    method: 'POST',
    body: { kind: target.kind, phase: target.phase, name: `${target.phase} rules`, rules: [] },
  })
  const rulesetId = created.result?.id
  if (!rulesetId) throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare did not return a ruleset id')
  return { rulesetId, rules: [] }
}

async function putRules(
  account: LoadedAccount,
  target: RulesetTarget,
  rulesetId: string,
  rules: DnsRule[],
  dryRun = false,
): Promise<DnsRule[]> {
  const response = await cfFetch<{ result?: { rules?: unknown[] } }>(
    account.auth,
    `${target.scope}/${rulesetId}${dryRun ? '?dry_run=true' : ''}`,
    { method: 'PUT', body: { rules } },
  )
  if (!response.result) {
    throw new ApiError(502, 'cloudflare_upstream', 'Cloudflare did not return the ruleset')
  }
  return (response.result.rules ?? [])
    .map(toDnsRule)
    .filter((rule): rule is DnsRule => rule !== null)
}

function rulePayload(input: ReturnType<typeof parseRuleInput>): DnsRule {
  const rule: DnsRule = {
    expression: input.expression,
    action: input.action,
    enabled: input.enabled,
  }
  if (input.description !== undefined) rule.description = input.description
  if (input.action_parameters !== undefined) rule.action_parameters = input.action_parameters
  return rule
}

const WAF_OVERRIDE_ACTIONS = new Set(['block', 'challenge', 'js_challenge', 'managed_challenge', 'log', 'skip'])

function managedAction(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value !== 'string' || !WAF_OVERRIDE_ACTIONS.has(value)) {
    throw ApiError.badRequest(`${label} must be one of ${[...WAF_OVERRIDE_ACTIONS].join(', ')}`)
  }
  return value
}

function managedOverrides(value: unknown): Record<string, unknown> | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== 'object' || Array.isArray(value)) throw ApiError.badRequest('overrides must be an object')
  const raw = value as Record<string, unknown>
  const overrides: Record<string, unknown> = {}
  const action = managedAction(raw.action, 'overrides.action')
  if (action) overrides.action = action
  if (raw.enabled !== undefined) {
    if (typeof raw.enabled !== 'boolean') throw ApiError.badRequest('overrides.enabled must be a boolean')
    overrides.enabled = raw.enabled
  }
  if (raw.categories !== undefined) {
    if (!Array.isArray(raw.categories) || raw.categories.length > 100) {
      throw ApiError.badRequest('overrides.categories must be an array of at most 100 entries')
    }
    overrides.categories = raw.categories.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw ApiError.badRequest('Each category override must be an object')
      }
      const row = item as Record<string, unknown>
      if (typeof row.category !== 'string' || !row.category.trim()) {
        throw ApiError.badRequest('Each category override needs a category name')
      }
      const entry: Record<string, unknown> = { category: row.category.trim().slice(0, 128) }
      const categoryAction = managedAction(row.action, 'category.action')
      if (categoryAction) entry.action = categoryAction
      if (row.enabled !== undefined) {
        if (typeof row.enabled !== 'boolean') throw ApiError.badRequest('category.enabled must be a boolean')
        entry.enabled = row.enabled
      }
      return entry
    })
  }
  if (raw.rules !== undefined) {
    if (!Array.isArray(raw.rules) || raw.rules.length > 100) {
      throw ApiError.badRequest('overrides.rules must be an array of at most 100 entries')
    }
    overrides.rules = raw.rules.map((item) => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        throw ApiError.badRequest('Each rule override must be an object')
      }
      const row = item as Record<string, unknown>
      const id = typeof row.id === 'string' ? row.id.trim() : ''
      if (!/^[A-Za-z0-9_-]{1,128}$/.test(id)) throw ApiError.badRequest('Each rule override needs a rule id')
      const entry: Record<string, unknown> = { id }
      const ruleAction = managedAction(row.action, 'rule.action')
      if (ruleAction) entry.action = ruleAction
      if (row.enabled !== undefined) {
        if (typeof row.enabled !== 'boolean') throw ApiError.badRequest('rule.enabled must be a boolean')
        entry.enabled = row.enabled
      }
      if (row.score_threshold !== undefined) {
        const score = Number(row.score_threshold)
        if (!Number.isInteger(score) || score < 0 || score > 1000) {
          throw ApiError.badRequest('rule.score_threshold must be an integer between 0 and 1000')
        }
        entry.score_threshold = score
      }
      return entry
    })
  }
  return Object.keys(overrides).length > 0 ? overrides : undefined
}

function managedTarget(zoneId: string): RulesetTarget {
  return { scope: `/zones/${zoneId}/rulesets`, kind: 'zone', phase: 'http_request_firewall_managed' }
}

interface ManagedRulesetView {
  id: string
  name: string
  description: string
  kind: string
  version: string
  lastUpdated: string
}

function toManagedRuleset(value: unknown): ManagedRulesetView | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const row = value as Record<string, unknown>
  const id = typeof row.id === 'string' ? row.id : ''
  if (!id) return null
  return {
    id,
    name: typeof row.name === 'string' ? row.name : '',
    description: typeof row.description === 'string' ? row.description : '',
    kind: typeof row.kind === 'string' ? row.kind : '',
    version: typeof row.version === 'string' ? row.version : '',
    lastUpdated: typeof row.last_updated === 'string' ? row.last_updated : '',
  }
}

function deployedManagedRules(rules: DnsRule[]): Array<Record<string, unknown>> {
  return rules.flatMap((rule) => {
    const parameters = rule.action_parameters ?? {}
    const rulesetId = typeof parameters.id === 'string' ? parameters.id : ''
    if (rule.action !== 'execute' || !rulesetId) return []
    const overrides = parameters.overrides && typeof parameters.overrides === 'object' && !Array.isArray(parameters.overrides)
      ? parameters.overrides as Record<string, unknown>
      : {}
    return [{
      id: rule.id ?? '',
      rulesetId,
      description: rule.description ?? '',
      enabled: rule.enabled !== false,
      action: typeof overrides.action === 'string' ? overrides.action : '',
      overrides,
    }]
  })
}

dnsRouter.get('/domains/:domain/waf-managed', async (c) => {
  const { account, zoneId } = await findDnsZone(c.env, c.get('userId'), c.req.param('domain'), zoneHint(c))
  const cfAccountId = account.row.cf_account_id ?? ''
  if (!cfAccountId) throw ApiError.badRequest('That account has no Cloudflare account id yet')
  const [availableBody, listed] = await Promise.all([
    cfFetch<{ result?: unknown[] }>(
      account.auth,
      `/accounts/${encodeURIComponent(cfAccountId)}/rulesets?phase=http_request_firewall_managed`,
    ),
    cfFetch<{ result?: Array<{ id?: string; phase?: string }> }>(account.auth, `/zones/${zoneId}/rulesets`),
  ])
  const entrypoint = (listed.result ?? []).find((item) => item.phase === 'http_request_firewall_managed' && item.id)
  let deployed: Array<Record<string, unknown>> = []
  if (entrypoint?.id) {
    const detail = await cfFetch<{ result?: { rules?: unknown[] } }>(
      account.auth,
      `/zones/${zoneId}/rulesets/${encodeURIComponent(entrypoint.id)}`,
    )
    const rules = (detail.result?.rules ?? []).map(toDnsRule).filter((rule): rule is DnsRule => rule !== null)
    deployed = deployedManagedRules(rules)
  }
  return c.json({
    available: (availableBody.result ?? [])
      .map(toManagedRuleset)
      .filter((row): row is ManagedRulesetView => row !== null && row.kind === 'managed'),
    deployed,
  })
})

dnsRouter.put('/domains/:domain/waf-managed', async (c) => {
  const userId = c.get('userId')
  const body = await readBody(c)
  const rulesetId = typeof body.rulesetId === 'string' ? body.rulesetId.trim() : ''
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(rulesetId)) throw ApiError.badRequest('Invalid managed ruleset id')
  const enabled = body.enabled !== false
  const description = typeof body.description === 'string' ? body.description.trim().slice(0, 256) : ''
  const overrides = managedOverrides(body.overrides)
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  const target = managedTarget(zoneId)
  const ruleset = await loadRuleset(account, target)
  const payload: DnsRule = {
    expression: 'true',
    action: 'execute',
    enabled,
    action_parameters: { id: rulesetId, ...(overrides ? { overrides } : {}) },
    ...(description ? { description } : {}),
  }
  const existing = ruleset.rules.find((rule) => (
    rule.action === 'execute' && rule.action_parameters?.id === rulesetId
  ))
  const rules = await putRules(
    account,
    target,
    ruleset.rulesetId,
    existing
      ? ruleset.rules.map((rule) => (rule.id === existing.id ? { ...rule, ...payload } : rule))
      : [...ruleset.rules, payload],
  )
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    existing ? 'update_waf_managed' : 'deploy_waf_managed',
    zoneName,
    `ruleset=${rulesetId} enabled=${enabled}`,
    'success',
  )
  return c.json({ deployed: deployedManagedRules(rules) })
})

dnsRouter.delete('/domains/:domain/waf-managed/:rulesetId', async (c) => {
  const userId = c.get('userId')
  const rulesetId = pathId(c.req.param('rulesetId'), 'managed ruleset id')
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  const target = managedTarget(zoneId)
  const ruleset = await loadRuleset(account, target)
  const rules = ruleset.rules.filter((rule) => (
    !(rule.action === 'execute' && rule.action_parameters?.id === rulesetId)
  ))
  if (rules.length === ruleset.rules.length) {
    throw ApiError.notFound('That managed ruleset is not deployed on this zone')
  }
  const saved = await putRules(account, target, ruleset.rulesetId, rules)
  await createAuditLog(c.env, userId, account.row.id, 'remove_waf_managed', zoneName, `ruleset=${rulesetId}`, 'success')
  return c.json({ deployed: deployedManagedRules(saved) })
})

/**
 * Every ruleset the zone owns, with its phase and rule count.
 *
 * The per-phase routes answer "what is in this phase"; this one answers "what rulesets exist at all",
 * which is what an audit of an accidental empty ruleset needs. Cloudflare's list may omit `rules`, so
 * a row without them is fetched once to count. Read-only.
 */
dnsRouter.get('/domains/:domain/rulesets', async (c) => {
  const { account, zoneId } = await findDnsZone(c.env, c.get('userId'), c.req.param('domain'), zoneHint(c))
  const listed = await cfFetch<{
    result?: Array<{ id?: string; phase?: string; name?: string; rules?: unknown[] }>
  }>(account.auth, `/zones/${zoneId}/rulesets`)
  const rulesets = await Promise.all((listed.result ?? []).map(async (row) => {
    const id = typeof row.id === 'string' ? row.id : ''
    if (!id) return null
    let rules = Array.isArray(row.rules) ? row.rules : null
    if (!rules) {
      const detail = await cfFetch<{ result?: { rules?: unknown[] } }>(
        account.auth,
        `/zones/${zoneId}/rulesets/${encodeURIComponent(id)}`,
      )
      rules = Array.isArray(detail.result?.rules) ? detail.result.rules : []
    }
    return {
      id,
      phase: typeof row.phase === 'string' ? row.phase : '',
      name: typeof row.name === 'string' ? row.name : '',
      ruleCount: rules.length,
    }
  }))
  return c.json({ rulesets: rulesets.filter((row) => row !== null) })
})

dnsRouter.get('/domains/:domain/rules/:phase', async (c) => {
  const phase = parseRulePhase(c.req.param('phase'))
  const { account, zoneId } = await findDnsZone(c.env, c.get('userId'), c.req.param('domain'), zoneHint(c))
  const ruleset = await loadRuleset(account, rulesetTarget(account, zoneId, phase))
  return c.json({ rules: ruleset.rules })
})

dnsRouter.post('/domains/:domain/rules/:phase', async (c) => {
  const userId = c.get('userId')
  const phase = parseRulePhase(c.req.param('phase'))
  const input = parseRuleInput(await readBody(c))
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  const target = rulesetTarget(account, zoneId, phase)
  const ruleset = await loadRuleset(account, target)
  const rules = await putRules(account, target, ruleset.rulesetId, [...ruleset.rules, rulePayload(input)])
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'create_rule',
    zoneName,
    `phase=${target.phase} action=${input.action}`,
    'success',
  )
  return c.json({ rules }, 201)
})

dnsRouter.post('/domains/:domain/rules/:phase/dry-run', async (c) => {
  const phase = parseRulePhase(c.req.param('phase'))
  const body = await readBody(c)
  const input = parseRuleInput(body)
  const ruleId = typeof body.ruleId === 'string' ? pathId(body.ruleId, 'rule id') : ''
  const { account, zoneId } = await findDnsZone(c.env, c.get('userId'), c.req.param('domain'), zoneHint(c))
  const target = rulesetTarget(account, zoneId, phase)
  const ruleset = await loadRuleset(account, target)
  const payload = rulePayload(input)
  const rules = ruleId
    ? ruleset.rules.map((rule) => (rule.id === ruleId ? { ...rule, ...payload } : rule))
    : [...ruleset.rules, payload]
  const validated = await putRules(account, target, ruleset.rulesetId, rules, true)
  return c.json({ valid: true, rules: validated })
})

dnsRouter.put('/domains/:domain/rules/:phase/:ruleId', async (c) => {
  const userId = c.get('userId')
  const phase = parseRulePhase(c.req.param('phase'))
  const ruleId = pathId(c.req.param('ruleId'), 'rule id')
  const input = parseRuleInput(await readBody(c))
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  const target = rulesetTarget(account, zoneId, phase)
  const ruleset = await loadRuleset(account, target)
  if (!ruleset.rules.some((rule) => rule.id === ruleId)) {
    throw ApiError.notFound('That rule does not exist in this phase')
  }
  const rules = ruleset.rules.map((rule) => (
    rule.id === ruleId ? { ...rule, ...rulePayload(input) } : rule
  ))
  const saved = await putRules(account, target, ruleset.rulesetId, rules)
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'update_rule',
    zoneName,
    `phase=${target.phase} rule=${ruleId}`,
    'success',
  )
  return c.json({ rules: saved })
})

dnsRouter.delete('/domains/:domain/rules/:phase/:ruleId', async (c) => {
  const userId = c.get('userId')
  const phase = parseRulePhase(c.req.param('phase'))
  const ruleId = pathId(c.req.param('ruleId'), 'rule id')
  const { account, zoneId, zoneName } = await findDnsZone(c.env, userId, c.req.param('domain'), zoneHint(c))
  await assertNotDemo(c.env, userId, account.row.id)
  const target = rulesetTarget(account, zoneId, phase)
  const ruleset = await loadRuleset(account, target)
  if (!ruleset.rules.some((rule) => rule.id === ruleId)) {
    throw ApiError.notFound('That rule does not exist in this phase')
  }
  await putRules(
    account,
    target,
    ruleset.rulesetId,
    ruleset.rules.filter((rule) => rule.id !== ruleId),
  )
  await createAuditLog(
    c.env,
    userId,
    account.row.id,
    'delete_rule',
    zoneName,
    `phase=${target.phase} rule=${ruleId}`,
    'success',
  )
  return c.json({ deleted: ruleId })
})
