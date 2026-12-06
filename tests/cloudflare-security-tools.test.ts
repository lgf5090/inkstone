// @vitest-environment node
/**
 * CF-23 security/diagnostics endpoints: scanner, tracer, Registrar, Security Center, managed headers,
 * bot management and the adaptive-analytics drill-down.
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

function stubApi(handler?: (call: { method: string; path: string }) => Response | null): void {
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
    const custom = handler?.({ method, path })
    if (custom) return custom
    if (method === 'GET' && path === `/zones/${ZONE_ID}`) {
      return cfJson({ id: ZONE_ID, name: 'alpha.example', account: { id: CF_ACCOUNT } })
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

describe('URL Scanner and Request Tracer', () => {
  it('creates a scan, lists results and reads one scan', async () => {
    stubApi(({ method, path }) => {
      if (method === 'POST' && path === `/accounts/${CF_ACCOUNT}/urlscanner/v2/scan`) {
        return cfJson({ uuid: 'scan-1', url: 'https://example.com/', result: 'https://report/scan-1', message: 'queued' })
      }
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/urlscanner/v2/search`) {
        return cfJson({
          results: [{
            task: { uuid: 'scan-1', url: 'https://example.com/', time: 'now', visibility: 'unlisted' },
            page: { url: 'https://example.com/' },
            stats: { requests: 5, uniqCountries: 2, uniqIPs: 3 },
            verdicts: { malicious: false },
          }],
        })
      }
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/urlscanner/v2/result/scan-1`) {
        return cfJson({
          task: { uuid: 'scan-1', url: 'https://example.com/', status: 'finished' },
          stats: { requests: 5, uniqCountries: 2, uniqIPs: 3, dataLength: 100 },
          verdicts: { malicious: false },
          data: { console: [{ type: 'error', text: 'boom' }], requests: [{ url: 'https://example.com/app.js' }] },
        })
      }
      return null
    })

    const created = await send(`/security/${ACCOUNT}/scanner/scans`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://example.com/' }),
    })
    expect(created.status).toBe(201)
    expect(await created.json()).toMatchObject({ uuid: 'scan-1', url: 'https://example.com/' })

    const listed = await send(`/security/${ACCOUNT}/scanner/scans`)
    expect(await listed.json()).toMatchObject({
      scans: [{ uuid: 'scan-1', malicious: false, requests: 5, countries: 2, ips: 3 }],
    })

    const detail = await send(`/security/${ACCOUNT}/scanner/scans/scan-1`)
    expect(await detail.json()).toMatchObject({
      uuid: 'scan-1',
      status: 'finished',
      consoleLines: ['error: boom'],
      resourceUrls: ['https://example.com/app.js'],
    })
  })

  it('runs a request trace and flattens nested steps', async () => {
    stubApi(({ method, path }) => (
      method === 'POST' && path === `/accounts/${CF_ACCOUNT}/request-tracer/trace`
        ? cfJson({
          status_code: 403,
          trace: [{
            step_name: 'custom rules',
            type: 'ruleset',
            matched: true,
            trace: [{ step_name: 'block bad ip', type: 'rule', action: 'block', matched: true }],
          }],
        })
        : null
    ))
    const response = await send(`/security/${ACCOUNT}/tracer/trace`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ url: 'https://alpha.example/admin', method: 'GET' }),
    })
    expect(response.status).toBe(200)
    const body = await response.json() as { statusCode: number; steps: Array<{ name: string; depth: number }> }
    expect(body.statusCode).toBe(403)
    expect(body.steps).toEqual([
      expect.objectContaining({ name: 'custom rules', depth: 0 }),
      expect.objectContaining({ name: 'block bad ip', depth: 1 }),
    ])
  })
})

describe('Registrar and Security Center', () => {
  it('lists Registrar domains and updates auto-renew without buying anything', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/registrar/domains`) {
        return cfJson([{ id: 'example.com', current_registrar: 'Cloudflare', locked: true, expires_at: '2027-01-01' }])
      }
      if (method === 'PUT' && path === `/accounts/${CF_ACCOUNT}/registrar/domains/example.com`) {
        return cfJson({})
      }
      return null
    })
    const listed = await send(`/security/${ACCOUNT}/registrar/domains`)
    expect(await listed.json()).toMatchObject({ domains: [{ name: 'example.com', locked: true }] })
    const updated = await send(`/security/${ACCOUNT}/registrar/domains/example.com`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ autoRenew: true }),
    })
    expect(updated.status).toBe(200)
    const put = calls.find((call) => call.method === 'PUT')
    expect(JSON.parse(put?.body ?? '{}')).toEqual({ auto_renew: true })
  })

  it('lists and dismisses Security Center insights', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/security-center/insights`) {
        return cfJson({ issues: [{ id: 'issue-1', subject: 'Leaked token', severity: 'Critical', status: 'active' }] })
      }
      if (method === 'PUT' && path === `/accounts/${CF_ACCOUNT}/security-center/insights/issue-1/dismiss`) {
        return cfJson({})
      }
      return null
    })
    const listed = await send(`/security/${ACCOUNT}/security-center/insights`)
    expect(await listed.json()).toMatchObject({ insights: [{ id: 'issue-1', severity: 'Critical' }] })
    const dismissed = await send(`/security/${ACCOUNT}/security-center/insights/issue-1/dismiss`, { method: 'PUT' })
    expect(dismissed.status).toBe(200)
    const put = calls.find((call) => call.method === 'PUT')
    expect(JSON.parse(put?.body ?? '{}')).toEqual({ dismiss: true })
  })
})

describe('managed headers, bot management and analytics', () => {
  it('reads and saves managed headers and bot switches', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === `/zones/${ZONE_ID}/managed_headers`) {
        return cfJson({
          managed_request_headers: [{ id: 'add_true_client_ip_headers', enabled: false, has_conflict: false }],
          managed_response_headers: [{ id: 'remove_x_powered_by', enabled: true, has_conflict: false }],
        })
      }
      if (method === 'PATCH' && path === `/zones/${ZONE_ID}/managed_headers`) {
        return cfJson({ managed_request_headers: [], managed_response_headers: [] })
      }
      if (method === 'GET' && path === `/zones/${ZONE_ID}/bot_management`) {
        return cfJson({ fight_mode: true, enable_js: false, crawler_protection: 'disabled' })
      }
      if (method === 'PUT' && path === `/zones/${ZONE_ID}/bot_management`) {
        return cfJson({ fight_mode: false, enable_js: true, crawler_protection: 'enabled' })
      }
      return null
    })

    const headers = await send(`/security/${ACCOUNT}/zones/${ZONE_ID}/managed-headers`)
    expect(await headers.json()).toMatchObject({ request: [{ id: 'add_true_client_ip_headers', enabled: false }] })
    const saved = await send(`/security/${ACCOUNT}/zones/${ZONE_ID}/managed-headers`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ request: [{ id: 'add_true_client_ip_headers', enabled: true }] }),
    })
    expect(saved.status).toBe(200)

    const bot = await send(`/security/${ACCOUNT}/zones/${ZONE_ID}/bot-management`)
    expect(await bot.json()).toMatchObject({ fightMode: true, enableJs: false })
    const botSaved = await send(`/security/${ACCOUNT}/zones/${ZONE_ID}/bot-management`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ fightMode: false, enableJs: true, crawlerProtection: 'enabled' }),
    })
    expect(await botSaved.json()).toMatchObject({ fightMode: false, enableJs: true, crawlerProtection: 'enabled' })
  })

  it('maps an adaptive-analytics drill-down by the chosen dimension', async () => {
    stubCloudflare(async (url, init) => {
      const path = url.pathname.replace('/client/v4', '')
      calls.push({ method: init?.method ?? 'GET', path, query: url.search, body: '' })
      if (path === `/zones/${ZONE_ID}`) return cfJson({ id: ZONE_ID, name: 'alpha.example', account: { id: CF_ACCOUNT } })
      if (path === '/graphql') {
        return Response.json({
          data: { viewer: { zones: [{ httpRequestsAdaptiveGroups: [
            { count: 10, dimensions: { clientRequestPath: '/a' } },
            { count: 30, dimensions: { clientRequestPath: '/b' } },
          ] }] } },
        })
      }
      return new Response('unexpected', { status: 404 })
    })
    const response = await send(`/security/${ACCOUNT}/zones/${ZONE_ID}/analytics?dimension=path&hours=24`)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      dimension: 'path',
      rows: [{ label: '/b', requests: 30 }, { label: '/a', requests: 10 }],
    })
  })
})
