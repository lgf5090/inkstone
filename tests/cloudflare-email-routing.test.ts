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
const ZONE = 'zone-1'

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
  return bed.app.request(`/api/cloudflare/network/${ACCOUNT}${path}`, init, bed.env)
}

async function auditActions(): Promise<string[]> {
  const rows = await bed.env.DB.prepare(
    'SELECT action FROM cloudflare_log WHERE user_id = ? ORDER BY rowid ASC',
  ).bind(TEST_USER).all<{ action: string }>()
  return (rows.results ?? []).map((row) => row.action)
}

function zoneRead(): Response {
  return cfJson({ id: ZONE, name: 'example.com', account: { id: 'cf-a' } })
}

beforeEach(async () => {
  bed = await makeCloudflareBed()
  await seedAccount(bed, TEST_USER, { id: ACCOUNT, accountId: 'cf-a' })
})

afterEach(() => vi.unstubAllGlobals())

describe('email routing reads', () => {
  it('includes the catch-all rule in the routing payload', async () => {
    stubApi((call) => {
      if (call.path === `/zones/${ZONE}`) return zoneRead()
      if (call.path === `/zones/${ZONE}/email/routing`) return cfJson({ enabled: true, status: 'ready', name: 'example.com' })
      if (call.path === `/zones/${ZONE}/email/routing/rules`) return cfJson([])
      if (call.path === `/zones/${ZONE}/email/routing/rules/catch_all`) {
        return cfJson({ name: 'catch-all', enabled: true, matchers: [{ type: 'all' }], actions: [{ type: 'forward', value: ['owner@example.com'] }] })
      }
      if (call.path === '/accounts/cf-a/email/routing/addresses') return cfJson([])
      return null
    })
    const body = await readJson<{ catchAll: { enabled: boolean; actions: Array<{ type: string; value: string[] }> } }>(
      await send('GET', `/email-routing/${ZONE}`),
    )
    expect(body.catchAll.enabled).toBe(true)
    expect(body.catchAll.actions[0]).toEqual({ type: 'forward', value: ['owner@example.com'] })
  })
})

describe('email routing writes', () => {
  it('updates a routing rule and the catch-all rule', async () => {
    stubApi((call) => {
      if (call.path === `/zones/${ZONE}`) return zoneRead()
      if (call.method === 'PUT' && call.path === `/zones/${ZONE}/email/routing/rules/rule-1`) {
        return cfJson({ id: 'rule-1', name: 'edited', enabled: false, matchers: [{ type: 'literal', field: 'to', value: 'a@example.com' }], actions: [{ type: 'drop' }] })
      }
      if (call.method === 'PUT' && call.path === `/zones/${ZONE}/email/routing/rules/catch_all`) {
        return cfJson({ name: 'catch-all', enabled: false, matchers: [{ type: 'all' }], actions: [{ type: 'drop' }] })
      }
      return null
    })
    const rule = await send('PUT', `/email-routing/${ZONE}/rules/rule-1`, {
      name: 'edited',
      enabled: false,
      recipient: 'a@example.com',
      action: 'drop',
    })
    expect(rule.status).toBe(200)
    expect(calls.find((call) => call.path.endsWith('/rules/rule-1'))?.body).toEqual({
      name: 'edited',
      enabled: false,
      matchers: [{ type: 'literal', field: 'to', value: 'a@example.com' }],
      actions: [{ type: 'drop' }],
    })

    const catchAll = await send('PUT', `/email-routing/${ZONE}/catch-all`, {
      name: 'catch-all',
      enabled: false,
      action: 'drop',
    })
    expect(catchAll.status).toBe(200)
    expect(calls.find((call) => call.path.endsWith('/catch_all'))?.body).toEqual({
      name: 'catch-all',
      enabled: false,
      matchers: [{ type: 'all' }],
      actions: [{ type: 'drop' }],
    })
    expect(await auditActions()).toEqual(['update_email_rule', 'update_email_catch_all'])
  })

  it('re-checks the destination address to resend verification', async () => {
    stubApi((call) => {
      if (call.path === '/accounts/cf-a/email/routing/addresses/addr-1') {
        return cfJson({ id: 'addr-1', email: 'dest@example.com', verified: '' })
      }
      if (call.method === 'POST' && call.path === '/accounts/cf-a/email/routing/addresses') {
        return cfJson({ id: 'addr-1', email: 'dest@example.com', verified: '' })
      }
      return null
    })
    const response = await send('POST', '/email-routing/addresses/addr-1/resend')
    expect(response.status).toBe(200)
    expect(calls.find((call) => call.method === 'POST')?.body).toEqual({ email: 'dest@example.com' })
    expect(await auditActions()).toEqual(['resend_email_verification'])
  })
})

describe('suppression list', () => {
  it('lists, creates and deletes suppressions', async () => {
    stubApi((call) => {
      if (call.method === 'GET' && call.path === '/accounts/cf-a/email/sending/suppressions') {
        return cfJson([{ id: 's1', email: 'blocked@example.com', reason: 'manual', scope: { type: 'account' }, read_only: false, created_at: '2026-01-01' }])
      }
      if (call.method === 'POST' && call.path === '/accounts/cf-a/email/sending/suppressions') {
        return cfJson({ id: 's2', email: 'new@example.com', reason: 'manual', scope: { type: 'account' }, read_only: false })
      }
      if (call.method === 'DELETE' && call.path === '/accounts/cf-a/email/sending/suppressions/s2') {
        return cfJson({ id: 's2' })
      }
      return null
    })
    const listed = await readJson<{ supported: boolean; suppressions: Array<{ id: string }> }>(
      await send('GET', '/email-routing/suppressions'),
    )
    expect(listed.supported).toBe(true)
    expect(listed.suppressions[0]?.id).toBe('s1')
    expect((await send('POST', '/email-routing/suppressions', { email: 'new@example.com', note: 'test' })).status).toBe(201)
    expect((await send('DELETE', '/email-routing/suppressions/s2')).status).toBe(200)
    expect(await auditActions()).toEqual(['create_email_suppression', 'delete_email_suppression'])
  })

  it('reports an unsupported account instead of failing the screen', async () => {
    stubApi((call) => {
      if (call.method === 'GET' && call.path === '/accounts/cf-a/email/sending/suppressions') {
        return Response.json({ success: false, errors: [{ message: 'not entitled' }] }, { status: 403 })
      }
      return null
    })
    const body = await readJson<{ supported: boolean; reason: string }>(await send('GET', '/email-routing/suppressions'))
    expect(body.supported).toBe(false)
    expect(body.reason).toContain('not entitled')
  })
})

describe('demo accounts', () => {
  it('refuses email routing writes', async () => {
    await bed.env.DB.prepare(
      'INSERT INTO cloudflare_setting (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)',
    ).bind(TEST_USER, 'demo_account_ids', ACCOUNT, Date.now()).run()
    stubApi((call) => (call.path === `/zones/${ZONE}` ? zoneRead() : null))
    expect((await send('PUT', `/email-routing/${ZONE}/catch-all`, { action: 'drop' })).status).toBe(403)
    expect((await send('POST', '/email-routing/addresses/addr-1/resend')).status).toBe(403)
    expect((await send('POST', '/email-routing/suppressions', { email: 'x@example.com' })).status).toBe(403)
  })
})
