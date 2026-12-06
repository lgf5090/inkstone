// @vitest-environment node
/**
 * CF-22 operational surfaces: health checks, Turnstile widgets and ruleset dry-run validation.
 *
 * The upstream path and body are the contract here: a missing route is what this task fixed, so each
 * test asserts what Cloudflare receives rather than only what the screen receives back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  cfJson,
  makeCloudflareBed,
  seedAccount,
  stubCloudflare,
  TEST_USER,
  type CloudflareTestBed,
} from './cloudflare-fixtures'

const ACCOUNT = 'a'.repeat(26)
const CF_ACCOUNT = 'cf-a'
const ZONE_ID = 'zone-a'

const mocks = vi.hoisted(() => ({ userId: '' }))

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (
    c: { set: (key: string, value: string) => void },
    next: () => Promise<void>,
  ) => {
    c.set('userId', mocks.userId)
    await next()
  },
}))

let bed: CloudflareTestBed
let calls: Array<{ method: string; path: string; query: string; body: string }>

function stubApi(handler?: (call: { method: string; path: string; query: string }) => Response | null): void {
  calls = []
  stubCloudflare(async (url, init) => {
    const method = init?.method ?? 'GET'
    const path = url.pathname.replace('/client/v4', '')
    calls.push({
      method,
      path,
      query: url.search,
      body: typeof init?.body === 'string' ? init.body : '',
    })
    const custom = handler?.({ method, path, query: url.search })
    if (custom) return custom
    if (method === 'GET' && path === `/zones/${ZONE_ID}`) {
      return cfJson({ id: ZONE_ID, name: 'alpha.example', account: { id: CF_ACCOUNT } })
    }
    if (method === 'GET' && path === '/zones') {
      return cfJson([{ id: ZONE_ID, name: 'alpha.example', account: { id: CF_ACCOUNT } }])
    }
    return new Response('unexpected', { status: 404 })
  })
}

async function send(path: string, init?: RequestInit): Promise<Response> {
  return bed.app.request(`/api/cloudflare${path}`, init, bed.env)
}

beforeEach(async () => {
  mocks.userId = TEST_USER
  bed = await makeCloudflareBed()
  await seedAccount(bed, TEST_USER, { id: ACCOUNT, name: 'Alpha', token: 'token-a', accountId: CF_ACCOUNT })
})

afterEach(() => vi.unstubAllGlobals())

describe('health checks', () => {
  it('lists, creates, pauses and deletes through the zone-scoped path', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === `/zones/${ZONE_ID}/healthchecks`) {
        return cfJson([{
          id: 'hc-1',
          name: 'origin',
          address: 'origin.example.com',
          type: 'HTTPS',
          interval: 60,
          timeout: 5,
          retries: 2,
          suspended: false,
          status: 'healthy',
          http_config: { port: 443, path: '/health', method: 'GET', expected_codes: ['200'] },
        }])
      }
      if (method === 'POST' && path === `/zones/${ZONE_ID}/healthchecks`) {
        return cfJson({ id: 'hc-2', name: 'new-check', address: 'new.example.com', type: 'HTTPS' })
      }
      if (method === 'PATCH' && path === `/zones/${ZONE_ID}/healthchecks/hc-1`) {
        return cfJson({ id: 'hc-1', name: 'origin', address: 'origin.example.com', type: 'HTTPS', suspended: true })
      }
      if (method === 'DELETE' && path === `/zones/${ZONE_ID}/healthchecks/hc-1`) {
        return cfJson({ id: 'hc-1' })
      }
      return null
    })

    const listed = await send(`/network/${ACCOUNT}/health-checks/zones/${ZONE_ID}`)
    expect(listed.status).toBe(200)
    expect(await listed.json()).toMatchObject({
      healthChecks: [{ id: 'hc-1', name: 'origin', http: { port: 443, path: '/health' } }],
    })

    const created = await send(`/network/${ACCOUNT}/health-checks/zones/${ZONE_ID}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'new-check',
        address: 'new.example.com',
        type: 'HTTPS',
        interval: 60,
        timeout: 5,
        retries: 2,
        suspended: false,
        description: '',
        port: 443,
        path: '/health',
        method: 'GET',
        expectedCodes: '200 2xx',
        followRedirects: false,
        allowInsecure: false,
      }),
    })
    expect(created.status).toBe(201)
    const createCall = calls.find((call) => call.method === 'POST')
    expect(JSON.parse(createCall?.body ?? '{}').http_config).toMatchObject({
      port: 443,
      path: '/health',
      expected_codes: ['200', '2xx'],
    })

    const paused = await send(`/network/${ACCOUNT}/health-checks/zones/${ZONE_ID}/hc-1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'origin',
        address: 'origin.example.com',
        type: 'HTTPS',
        interval: 60,
        timeout: 5,
        retries: 2,
        suspended: true,
        port: 443,
        path: '/health',
        method: 'GET',
        expectedCodes: '200',
      }),
    })
    expect(paused.status).toBe(200)
    expect(await paused.json()).toMatchObject({ id: 'hc-1', suspended: true })

    const deleted = await send(`/network/${ACCOUNT}/health-checks/zones/${ZONE_ID}/hc-1`, { method: 'DELETE' })
    expect(deleted.status).toBe(200)
  })
})

describe('Turnstile widgets', () => {
  it('creates, lists without a secret, rotates once and deletes', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/challenges/widgets`) {
        return cfJson([{
          sitekey: '0x-site-1',
          name: 'login',
          domains: ['example.com'],
          mode: 'managed',
          region: 'world',
          secret: 'must-not-leak',
        }])
      }
      if (method === 'POST' && path === `/accounts/${CF_ACCOUNT}/challenges/widgets`) {
        return cfJson({ sitekey: '0x-site-2', name: 'signup', domains: ['app.example.com'], mode: 'invisible', region: 'world' })
      }
      if (method === 'POST' && path === `/accounts/${CF_ACCOUNT}/challenges/widgets/0x-site-1/rotate_secret`) {
        return cfJson({ sitekey: '0x-site-1', secret: 'new-secret' })
      }
      if (method === 'DELETE' && path === `/accounts/${CF_ACCOUNT}/challenges/widgets/0x-site-1`) {
        return cfJson({ sitekey: '0x-site-1' })
      }
      return null
    })

    const listed = await send(`/platform/${ACCOUNT}/turnstile/widgets`)
    const listedBody = await listed.json() as { widgets: Array<Record<string, unknown>> }
    expect(listedBody.widgets[0]).toMatchObject({ sitekey: '0x-site-1', name: 'login' })
    expect(JSON.stringify(listedBody)).not.toContain('must-not-leak')

    const created = await send(`/platform/${ACCOUNT}/turnstile/widgets`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'signup',
        domains: ['app.example.com'],
        mode: 'invisible',
        region: 'world',
        clearanceLevel: '',
        botFightMode: false,
        offlabel: false,
      }),
    })
    expect(created.status).toBe(201)
    const createCall = calls.find((call) => call.method === 'POST' && call.path.endsWith('/challenges/widgets'))
    expect(JSON.parse(createCall?.body ?? '{}')).toMatchObject({
      name: 'signup',
      domains: ['app.example.com'],
      mode: 'invisible',
    })

    const rotated = await send(`/platform/${ACCOUNT}/turnstile/widgets/0x-site-1/rotate`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ invalidateImmediately: true }),
    })
    expect(rotated.status).toBe(200)
    expect(await rotated.json()).toEqual({ sitekey: '0x-site-1', secret: 'new-secret' })

    const deleted = await send(`/platform/${ACCOUNT}/turnstile/widgets/0x-site-1`, { method: 'DELETE' })
    expect(deleted.status).toBe(200)
  })
})

describe('rule dry-run', () => {
  it('sends the would-be rule with dry_run and records no write audit', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === `/zones/${ZONE_ID}/rulesets`) {
        return cfJson([{ id: 'rs-1', phase: 'http_request_firewall_custom' }])
      }
      if (method === 'GET' && path === `/zones/${ZONE_ID}/rulesets/rs-1`) {
        return cfJson({ id: 'rs-1', rules: [{ id: 'r1', expression: 'true', action: 'block' }] })
      }
      if (method === 'PUT' && path === `/zones/${ZONE_ID}/rulesets/rs-1`) {
        return cfJson({ id: 'rs-1', rules: [{ id: 'r1', expression: 'true', action: 'block' }, { id: 'r2', expression: 'ip.src eq 192.0.2.1', action: 'block' }] })
      }
      return null
    })

    const response = await send('/dns/domains/alpha.example/rules/firewall/dry-run', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expression: 'ip.src eq 192.0.2.1', action: 'block', enabled: true }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ valid: true, rules: [{ id: 'r1' }, { id: 'r2' }] })
    const put = calls.find((call) => call.method === 'PUT')
    expect(put?.query).toContain('dry_run=true')
    expect(JSON.parse(put?.body ?? '{}').rules).toHaveLength(2)

    const audit = await bed.env.DB.prepare(
      `SELECT count(*) AS n FROM cloudflare_log WHERE user_id = ? AND action IN ('create_rule', 'update_rule')`,
    ).bind(TEST_USER).first<{ n: number }>()
    expect(audit?.n).toBe(0)
  })
})
