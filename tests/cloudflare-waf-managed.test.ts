// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cfJson,
  makeCloudflareBed,
  readJson,
  seedAccount,
  stubCloudflare,
  TEST_USER,
  type CloudflareTestBed,
} from './cloudflare-fixtures'

vi.mock('../src/worker/middleware/auth', () => ({
  requireClientHeader: async (_c: unknown, next: () => Promise<void>) => { await next() },
  loadSession: async (_c: unknown, next: () => Promise<void>) => { await next() },
  requireAuth: async (c: { set: (key: string, value: string) => void }, next: () => Promise<void>) => {
    c.set('userId', 'u'.repeat(26))
    await next()
  },
}))

const ACCOUNT = 'a'.repeat(26)
const DOMAIN = 'example.com'
const HINT = `?accountId=${ACCOUNT}&zoneId=zone-1`
const ENTRYPOINT = { id: 'rs-1', phase: 'http_request_firewall_managed' }

let bed: CloudflareTestBed
let calls: Array<{ method: string; path: string; body: unknown }>

function stubApi(handler?: (call: { method: string; path: string; body: unknown }) => Response | null): void {
  calls = []
  stubCloudflare((url, init) => {
    const raw = init?.body
    let body: unknown = raw
    if (typeof raw === 'string') {
      try {
        body = JSON.parse(raw) as unknown
      } catch {
        body = raw
      }
    }
    const call = { method: init?.method ?? 'GET', path: url.pathname.replace('/client/v4', ''), body }
    calls.push(call)
    return handler?.(call) ?? cfJson([])
  })
}

async function send(method: string, path: string, body?: unknown): Promise<Response> {
  const init: RequestInit = { method }
  if (body !== undefined) {
    init.headers = { 'Content-Type': 'application/json' }
    init.body = JSON.stringify(body)
  }
  return bed.app.request(`/api/cloudflare/dns/domains/${DOMAIN}${path}${HINT}`, init, bed.env)
}

async function auditActions(): Promise<string[]> {
  const rows = await bed.env.DB.prepare(
    'SELECT action FROM cloudflare_log WHERE user_id = ? ORDER BY rowid ASC',
  ).bind(TEST_USER).all<{ action: string }>()
  return (rows.results ?? []).map((row) => row.action)
}

function zoneRead(): Response {
  return cfJson({ id: 'zone-1', name: DOMAIN })
}

beforeEach(async () => {
  bed = await makeCloudflareBed()
  await seedAccount(bed, TEST_USER, { id: ACCOUNT, accountId: 'cf-a' })
})

afterEach(() => vi.unstubAllGlobals())

describe('WAF managed rules', () => {
  it('returns available managed rulesets and deployed execute rules', async () => {
    stubApi((call) => {
      if (call.path === '/zones/zone-1') return zoneRead()
      if (call.path === '/accounts/cf-a/rulesets') {
        return cfJson([
          { id: 'managed-1', name: 'Cloudflare Managed', kind: 'managed', version: '1.2' },
          { id: 'custom-1', name: 'Own rules', kind: 'zone' },
        ])
      }
      if (call.path === '/zones/zone-1/rulesets') return cfJson([ENTRYPOINT])
      if (call.path === '/zones/zone-1/rulesets/rs-1') {
        return cfJson({
          rules: [{
            id: 'rule-1',
            expression: 'true',
            action: 'execute',
            enabled: true,
            action_parameters: { id: 'managed-1', overrides: { action: 'block' } },
          }],
        })
      }
      return null
    })
    const body = await readJson<{
      available: Array<{ id: string }>
      deployed: Array<{ rulesetId: string; action: string }>
    }>(await send('GET', '/waf-managed'))
    expect(body.available.map((row) => row.id)).toEqual(['managed-1'])
    expect(body.deployed[0]).toMatchObject({ rulesetId: 'managed-1', action: 'block' })
  })

  it('deploys a managed ruleset with overrides and audits it', async () => {
    stubApi((call) => {
      if (call.path === '/zones/zone-1') return zoneRead()
      if (call.method === 'GET' && call.path === '/zones/zone-1/rulesets') return cfJson([])
      if (call.method === 'POST' && call.path === '/zones/zone-1/rulesets') return cfJson(ENTRYPOINT)
      if (call.method === 'PUT' && call.path === '/zones/zone-1/rulesets/rs-1') {
        return cfJson({ rules: (call.body as { rules: unknown[] }).rules })
      }
      return null
    })
    const response = await send('PUT', '/waf-managed', {
      rulesetId: 'managed-1',
      enabled: true,
      description: 'managed',
      overrides: {
        action: 'managed_challenge',
        enabled: true,
        rules: [{ id: 'rule-9', action: 'block', enabled: false }],
      },
    })
    expect(response.status).toBe(200)
    const put = calls.find((call) => call.method === 'PUT')
    expect((put?.body as { rules: unknown[] }).rules[0]).toMatchObject({
      expression: 'true',
      action: 'execute',
      enabled: true,
      action_parameters: {
        id: 'managed-1',
        overrides: {
          action: 'managed_challenge',
          enabled: true,
          rules: [{ id: 'rule-9', action: 'block', enabled: false }],
        },
      },
    })
    expect(await auditActions()).toEqual(['deploy_waf_managed'])
  })

  it('updates an already deployed ruleset instead of appending a second execute rule', async () => {
    stubApi((call) => {
      if (call.path === '/zones/zone-1') return zoneRead()
      if (call.method === 'GET' && call.path === '/zones/zone-1/rulesets') return cfJson([ENTRYPOINT])
      if (call.method === 'GET' && call.path === '/zones/zone-1/rulesets/rs-1') {
        return cfJson({
          rules: [{
            id: 'rule-1',
            expression: 'true',
            action: 'execute',
            enabled: true,
            action_parameters: { id: 'managed-1' },
          }],
        })
      }
      if (call.method === 'PUT' && call.path === '/zones/zone-1/rulesets/rs-1') {
        return cfJson({ rules: (call.body as { rules: unknown[] }).rules })
      }
      return null
    })
    const response = await send('PUT', '/waf-managed', { rulesetId: 'managed-1', enabled: false })
    expect(response.status).toBe(200)
    const put = calls.find((call) => call.method === 'PUT')
    const rules = (put?.body as { rules: Array<{ id: string }> }).rules
    expect(rules).toHaveLength(1)
    expect(rules[0]?.id).toBe('rule-1')
    expect(await auditActions()).toEqual(['update_waf_managed'])
  })

  it('removes a deployed ruleset and rejects unknown ids', async () => {
    stubApi((call) => {
      if (call.path === '/zones/zone-1') return zoneRead()
      if (call.method === 'GET' && call.path === '/zones/zone-1/rulesets') return cfJson([ENTRYPOINT])
      if (call.method === 'GET' && call.path === '/zones/zone-1/rulesets/rs-1') {
        return cfJson({
          rules: [{
            id: 'rule-1',
            expression: 'true',
            action: 'execute',
            action_parameters: { id: 'managed-1' },
          }],
        })
      }
      if (call.method === 'PUT' && call.path === '/zones/zone-1/rulesets/rs-1') {
        return cfJson({ rules: (call.body as { rules: unknown[] }).rules })
      }
      return null
    })
    expect((await send('DELETE', '/waf-managed/managed-1')).status).toBe(200)
    expect((await send('DELETE', '/waf-managed/managed-2')).status).toBe(404)
    expect(await auditActions()).toEqual(['remove_waf_managed'])
  })

  it('rejects an invalid override action and too many rule overrides', async () => {
    stubApi((call) => (call.path === '/zones/zone-1' ? zoneRead() : null))
    expect((await send('PUT', '/waf-managed', {
      rulesetId: 'managed-1',
      overrides: { action: 'explode' },
    })).status).toBe(400)
    expect((await send('PUT', '/waf-managed', {
      rulesetId: 'managed-1',
      overrides: { rules: Array.from({ length: 101 }, (_, index) => ({ id: `r${index}` })) },
    })).status).toBe(400)
  })
})

describe('demo accounts', () => {
  it('refuses managed rule writes', async () => {
    await bed.env.DB.prepare(
      'INSERT INTO cloudflare_setting (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)',
    ).bind(TEST_USER, 'demo_account_ids', ACCOUNT, Date.now()).run()
    stubApi((call) => (call.path === '/zones/zone-1' ? zoneRead() : null))
    expect((await send('PUT', '/waf-managed', { rulesetId: 'managed-1' })).status).toBe(403)
    expect((await send('DELETE', '/waf-managed/managed-1')).status).toBe(403)
  })
})
