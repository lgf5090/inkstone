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

interface CfCall {
  method: string
  path: string
  body: unknown
}

let bed: CloudflareTestBed
let calls: CfCall[]

function stubApi(handler?: (call: CfCall) => Response | null): void {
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
  return bed.app.request(`/api/cloudflare/zero-trust/${ACCOUNT}${path}`, init, bed.env)
}

async function auditActions(): Promise<string[]> {
  const rows = await bed.env.DB.prepare(
    'SELECT action FROM cloudflare_log WHERE user_id = ? ORDER BY rowid ASC',
  ).bind(TEST_USER).all<{ action: string }>()
  return (rows.results ?? []).map((row) => row.action)
}

beforeEach(async () => {
  bed = await makeCloudflareBed()
  await seedAccount(bed, TEST_USER, { id: ACCOUNT, accountId: 'cf-a' })
})

afterEach(() => vi.unstubAllGlobals())

describe('Access app creation with reusable policies', () => {
  it('attaches selected policies instead of creating an email policy', async () => {
    stubApi(({ method, path }) => (
      method === 'POST' && path === '/accounts/cf-a/access/apps'
        ? cfJson({ id: 'app-1', name: 'internal', domain: 'app.example.com', type: 'self_hosted' })
        : null
    ))
    const response = await send('POST', '/apps', {
      name: 'internal',
      domain: 'app.example.com',
      policyIds: ['policy-a'],
      sessionDuration: '2h',
    })
    expect(response.status).toBe(201)
    expect(calls).toHaveLength(1)
    expect(calls[0]?.body).toEqual({
      name: 'internal',
      domain: 'app.example.com',
      type: 'self_hosted',
      session_duration: '2h',
      policies: [{ id: 'policy-a' }],
    })
    expect(await auditActions()).toEqual(['create_access_app'])
  })

  it('rejects a creation with neither a policy nor an email', async () => {
    stubApi()
    const response = await send('POST', '/apps', { name: 'internal', domain: 'app.example.com' })
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('rejects an invalid session duration', async () => {
    stubApi()
    const response = await send('POST', '/apps', {
      name: 'internal',
      domain: 'app.example.com',
      allowedEmail: 'owner@example.com',
      sessionDuration: '24 hours',
    })
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })
})

describe('Access app updates', () => {
  it('reads the app before writing the editable fields back', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === '/accounts/cf-a/access/apps/app-1') {
        return cfJson({ id: 'app-1', name: 'old', domain: 'old.example.com', type: 'self_hosted', session_duration: '24h' })
      }
      if (method === 'PUT' && path === '/accounts/cf-a/access/apps/app-1') {
        return cfJson({ id: 'app-1', name: 'new', domain: 'old.example.com', type: 'self_hosted', session_duration: '2h' })
      }
      return null
    })
    const response = await send('PUT', '/apps/app-1', { name: 'new', sessionDuration: '2h' })
    expect(response.status).toBe(200)
    expect(await readJson<{ name: string }>(response)).toMatchObject({ name: 'new' })
    const put = calls.find((call) => call.method === 'PUT')
    expect(put?.body).toEqual({ name: 'new', domain: 'old.example.com', type: 'self_hosted', session_duration: '2h' })
    expect(await auditActions()).toEqual(['update_access_app'])
  })

  it('rejects an update without any field', async () => {
    stubApi()
    const response = await send('PUT', '/apps/app-1', {})
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })
})

describe('reusable Access policies', () => {
  it('lists policies with their email rules and app counts', async () => {
    stubApi(({ method, path }) => (
      method === 'GET' && path === '/accounts/cf-a/access/policies'
        ? cfJson([
          { id: 'p1', name: 'Allow devs', decision: 'allow', include: [{ email: { email: 'dev@example.com' } }], app_count: 2 },
          { id: 'p2', name: 'Block guests', decision: 'deny', include: [{ group: { id: 'g1' } }] },
        ])
        : null
    ))
    const body = await readJson<{ policies: Array<{ id: string; emails: string[]; appCount: number }> }>(
      await send('GET', '/policies'),
    )
    expect(body.policies[0]).toMatchObject({ id: 'p1', emails: ['dev@example.com'], appCount: 2 })
    expect(body.policies[1]).toMatchObject({ id: 'p2', emails: [], appCount: 0 })
  })

  it('creates, updates and deletes a policy, auditing each write', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === '/accounts/cf-a/access/policies/p1') {
        return cfJson({
          id: 'p1',
          name: 'old',
          decision: 'allow',
          include: [{ group: { id: 'g1' } }, { email: { email: 'old@example.com' } }],
          purpose_justification_required: true,
        })
      }
      if (method === 'POST' && path === '/accounts/cf-a/access/policies') {
        return cfJson({ id: 'p2', name: 'new', decision: 'deny', include: [{ email: { email: 'new@example.com' } }] })
      }
      if (method === 'PUT' && path === '/accounts/cf-a/access/policies/p1') {
        return cfJson({ id: 'p1', name: 'renamed', decision: 'deny', include: [{ email: { email: 'new@example.com' } }] })
      }
      if (method === 'DELETE' && path === '/accounts/cf-a/access/policies/p2') {
        return cfJson({ id: 'p2' })
      }
      return null
    })

    const created = await send('POST', '/policies', { name: 'new', decision: 'deny', emails: ['new@example.com'] })
    expect(created.status).toBe(201)
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      name: 'new',
      decision: 'deny',
      include: [{ email: { email: 'new@example.com' } }],
    })

    const updated = await send('PUT', '/policies/p1', {
      name: 'renamed',
      decision: 'deny',
      emails: ['new@example.com'],
    })
    expect(updated.status).toBe(200)
    const put = calls.find((call) => call.method === 'PUT')
    expect(put?.body).toMatchObject({
      name: 'renamed',
      decision: 'deny',
      include: [
        { group: { id: 'g1' } },
        { email: { email: 'new@example.com' } },
      ],
      purpose_justification_required: true,
    })

    expect((await send('DELETE', '/policies/p2')).status).toBe(200)
    expect(await auditActions()).toEqual([
      'create_access_policy',
      'update_access_policy',
      'delete_access_policy',
    ])
  })

  it('rejects a policy without emails', async () => {
    stubApi()
    const response = await send('POST', '/policies', { name: 'empty', decision: 'allow', emails: [] })
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })
})

describe('Gateway rules', () => {
  it('creates a rule with a single filter and audits it', async () => {
    stubApi(({ method, path }) => (
      method === 'POST' && path === '/accounts/cf-a/gateway/rules'
        ? cfJson({ id: 'r1', name: 'block example', action: 'block', enabled: true, filters: ['dns'], traffic: 'dns.fqdn == "example.com"', precedence: 10 })
        : null
    ))
    const response = await send('POST', '/gateway/rules', {
      name: 'block example',
      action: 'block',
      enabled: true,
      filters: ['dns'],
      traffic: 'dns.fqdn == "example.com"',
      description: 'test',
      precedence: 10,
    })
    expect(response.status).toBe(201)
    expect(calls[0]?.body).toEqual({
      name: 'block example',
      action: 'block',
      enabled: true,
      traffic: 'dns.fqdn == "example.com"',
      description: 'test',
      precedence: 10,
      filters: ['dns'],
    })
    expect(await auditActions()).toEqual(['create_gateway_rule'])
  })

  it('rejects an unknown action and more than one filter', async () => {
    stubApi()
    expect((await send('POST', '/gateway/rules', {
      name: 'bad',
      action: 'explode',
      traffic: 'true',
    })).status).toBe(400)
    expect((await send('POST', '/gateway/rules', {
      name: 'bad',
      action: 'block',
      filters: ['dns', 'http'],
      traffic: 'true',
    })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('merges an update over the rule read back from upstream', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === '/accounts/cf-a/gateway/rules/r1') {
        return cfJson({
          id: 'r1',
          name: 'old',
          action: 'block',
          enabled: true,
          filters: ['dns'],
          traffic: 'dns.fqdn == "old.example.com"',
          precedence: 5,
          rule_settings: { block_page_enabled: true },
        })
      }
      if (method === 'PUT' && path === '/accounts/cf-a/gateway/rules/r1') {
        return cfJson({ id: 'r1', name: 'renamed', action: 'block', enabled: false, filters: ['http'], traffic: 'http.host == "new.example.com"', precedence: 6 })
      }
      return null
    })
    const response = await send('PUT', '/gateway/rules/r1', {
      name: 'renamed',
      action: 'block',
      enabled: false,
      filters: ['http'],
      traffic: 'http.host == "new.example.com"',
      description: '',
      precedence: 6,
    })
    expect(response.status).toBe(200)
    const put = calls.find((call) => call.method === 'PUT')
    expect(put?.body).toMatchObject({
      name: 'renamed',
      enabled: false,
      filters: ['http'],
      rule_settings: { block_page_enabled: true },
    })
    expect((put?.body as Record<string, unknown>).id).toBeUndefined()
  })
})

describe('Gateway lists', () => {
  it('creates and updates a list, then deletes it', async () => {
    stubApi(({ method, path }) => {
      if (method === 'POST' && path === '/accounts/cf-a/gateway/lists') {
        return cfJson({ id: 'l1', name: 'domains', type: 'DOMAIN', count: 2, items: [{ value: 'a.example.com' }, { value: 'b.example.com' }] })
      }
      if (method === 'PUT' && path === '/accounts/cf-a/gateway/lists/l1') {
        return cfJson({ id: 'l1', name: 'domains', type: 'DOMAIN', count: 1, items: [{ value: 'c.example.com' }] })
      }
      if (method === 'DELETE' && path === '/accounts/cf-a/gateway/lists/l1') {
        return cfJson({ id: 'l1' })
      }
      return null
    })

    const created = await send('POST', '/gateway/lists', {
      name: 'domains',
      type: 'DOMAIN',
      description: 'blocked domains',
      items: ['a.example.com', 'b.example.com'],
    })
    expect(created.status).toBe(201)
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({
      name: 'domains',
      type: 'DOMAIN',
      description: 'blocked domains',
      items: [{ value: 'a.example.com' }, { value: 'b.example.com' }],
    })

    const updated = await send('PUT', '/gateway/lists/l1', {
      name: 'domains',
      type: 'DOMAIN',
      description: 'blocked domains',
      items: ['c.example.com'],
    })
    expect(updated.status).toBe(200)
    expect(await readJson<{ count: number }>(updated)).toMatchObject({ count: 1 })

    expect((await send('DELETE', '/gateway/lists/l1')).status).toBe(200)
    expect(await auditActions()).toEqual([
      'create_gateway_list',
      'update_gateway_list',
      'delete_gateway_list',
    ])
  })

  it('rejects an unknown list type', async () => {
    stubApi()
    const response = await send('POST', '/gateway/lists', { name: 'bad', type: 'MAGIC', items: [] })
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })
})

describe('demo accounts', () => {
  it('refuses Gateway writes and Access policy writes', async () => {
    await bed.env.DB.prepare(
      'INSERT INTO cloudflare_setting (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)',
    ).bind(TEST_USER, 'demo_account_ids', ACCOUNT, Date.now()).run()
    stubApi()
    expect((await send('POST', '/gateway/rules', { name: 'x', action: 'block', traffic: 'true' })).status).toBe(403)
    expect((await send('POST', '/policies', { name: 'x', decision: 'allow', emails: ['a@b.com'] })).status).toBe(403)
    expect(calls).toHaveLength(0)
  })
})
