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

let bed: CloudflareTestBed
let calls: Array<{ method: string; path: string; body: unknown; headers: Headers }>

function stubApi(handler?: (call: { method: string; path: string; body: unknown; headers: Headers }) => Response | null): void {
  calls = []
  stubCloudflare(async (url, init) => {
    const raw = init?.body
    let body: unknown = raw
    if (typeof raw === 'string') {
      try {
        body = JSON.parse(raw) as unknown
      } catch {
        body = raw
      }
    }
    const call = {
      method: init?.method ?? 'GET',
      path: url.pathname.replace('/client/v4', ''),
      body,
      headers: new Headers(init?.headers as HeadersInit | undefined),
    }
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

describe('advanced record types', () => {
  it('creates an HTTPS record with its priority', async () => {
    stubApi((call) => {
      if (call.method === 'GET' && call.path === '/zones/zone-1') return zoneRead()
      if (call.method === 'POST' && call.path === '/zones/zone-1/dns_records') {
        return cfJson({ id: 'r1', type: 'HTTPS', name: 'example.com', content: '1 . alpn=h2', ttl: 300, priority: 1 })
      }
      return null
    })
    const response = await send('POST', '/records', {
      type: 'HTTPS',
      name: 'example.com',
      content: '1 . alpn=h2',
      ttl: 300,
      priority: 1,
    })
    expect(response.status).toBe(201)
    const posted = calls.find((call) => call.method === 'POST')
    expect(posted?.body).toMatchObject({ type: 'HTTPS', priority: 1 })
    expect(await auditActions()).toEqual(['create_dns'])
  })

  it('accepts a TLSA record through the generic content validation', async () => {
    stubApi((call) => {
      if (call.method === 'GET' && call.path === '/zones/zone-1') return zoneRead()
      if (call.method === 'POST' && call.path === '/zones/zone-1/dns_records') {
        return cfJson({ id: 'r2', type: 'TLSA', name: '_443._tcp.example.com', content: '3 1 1 abcdef', ttl: 300 })
      }
      return null
    })
    const response = await send('POST', '/records', {
      type: 'TLSA',
      name: '_443._tcp.example.com',
      content: '3 1 1 abcdef',
      ttl: 300,
    })
    expect(response.status).toBe(201)
  })
})

describe('record batch operations', () => {
  it('sends deletes, posts and patches in one upstream request', async () => {
    stubApi((call) => {
      if (call.method === 'GET' && call.path === '/zones/zone-1') return zoneRead()
      if (call.method === 'POST' && call.path === '/zones/zone-1/dns_records/batch') {
        return cfJson({
          deletes: [{ id: 'old-1' }],
          posts: [{ id: 'new-1', type: 'A', name: 'new.example.com', content: '192.0.2.10', ttl: 300 }],
          patches: [{ id: 'old-2', type: 'A', name: 'edit.example.com', content: '192.0.2.11', ttl: 300 }],
        })
      }
      return null
    })
    const response = await send('POST', '/records/batch', {
      deletes: ['old-1'],
      posts: [{ type: 'A', name: 'new.example.com', content: '192.0.2.10', ttl: 300 }],
      patches: [{ id: 'old-2', type: 'A', name: 'edit.example.com', content: '192.0.2.11', ttl: 300 }],
    })
    expect(response.status).toBe(200)
    expect(await readJson<{ deleted: number; created: unknown[] }>(response)).toMatchObject({ deleted: 1 })
    const posted = calls.find((call) => call.path.endsWith('/dns_records/batch'))
    expect(posted?.body).toMatchObject({
      deletes: [{ id: 'old-1' }],
      posts: [{ type: 'A', name: 'new.example.com' }],
      patches: [{ id: 'old-2', type: 'A', name: 'edit.example.com' }],
    })
    expect(await auditActions()).toEqual(['batch_dns'])
  })

  it('rejects a batch with an unknown field or no operations', async () => {
    stubApi()
    expect((await send('POST', '/records/batch', { puts: [] })).status).toBe(400)
    expect((await send('POST', '/records/batch', {})).status).toBe(400)
    expect(calls).toHaveLength(0)
  })
})

describe('record export and import', () => {
  it('returns the BIND text from export', async () => {
    stubApi((call) => {
      if (call.method === 'GET' && call.path === '/zones/zone-1') return zoneRead()
      if (call.method === 'GET' && call.path === '/zones/zone-1/dns_records/export') {
        return new Response('example.com. 300 IN A 192.0.2.1\n', { status: 200 })
      }
      return null
    })
    const response = await send('GET', '/records/export')
    expect(response.status).toBe(200)
    expect(await readJson<{ content: string }>(response)).toEqual({
      content: 'example.com. 300 IN A 192.0.2.1\n',
    })
  })

  it('forwards import as multipart and returns the counts', async () => {
    stubApi((call) => {
      if (call.method === 'GET' && call.path === '/zones/zone-1') return zoneRead()
      if (call.method === 'POST' && call.path === '/zones/zone-1/dns_records/import') {
        return cfJson({ recs_added: 2, total_records_parsed: 3 })
      }
      return null
    })
    const response = await send('POST', '/records/import', {
      content: 'example.com. 300 IN A 192.0.2.1\nexample.com. 300 IN AAAA 2001:db8::1',
      proxied: true,
    })
    expect(response.status).toBe(200)
    expect(await readJson<{ added: number; parsed: number }>(response)).toEqual({ added: 2, parsed: 3 })
    const posted = calls.find((call) => call.path.endsWith('/dns_records/import'))
    expect(posted?.body).toBeInstanceOf(FormData)
    const form = posted?.body as FormData
    expect(await (form.get('file') as File).text()).toContain('192.0.2.1')
    expect(form.get('proxied')).toBe('true')
    expect(posted?.headers.get('Content-Type')).toBeNull()
    expect(await auditActions()).toEqual(['import_dns'])
  })

  it('rejects an empty import before calling upstream', async () => {
    stubApi()
    expect((await send('POST', '/records/import', { content: '  ' })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })
})

describe('DNSSEC and DNS settings', () => {
  it('reads and updates DNSSEC status', async () => {
    stubApi((call) => {
      if (call.method === 'GET' && call.path === '/zones/zone-1') return zoneRead()
      if (call.method === 'GET' && call.path === '/zones/zone-1/dnssec') {
        return cfJson({ status: 'disabled' })
      }
      if (call.method === 'PATCH' && call.path === '/zones/zone-1/dnssec') {
        return cfJson({ status: 'active', ds: 'example.com. 12345 13 2 ABCDEF', algorithm: 13, key_tag: 12345, digest_type: 2, digest: 'ABCDEF' })
      }
      return null
    })
    const read = await readJson<{ dnssec: { status: string } }>(await send('GET', '/dnssec'))
    expect(read.dnssec.status).toBe('disabled')
    const response = await send('PATCH', '/dnssec', { status: 'active' })
    expect(response.status).toBe(200)
    expect(await readJson<{ dnssec: { status: string; ds: string } }>(response)).toMatchObject({
      dnssec: { status: 'active', ds: 'example.com. 12345 13 2 ABCDEF' },
    })
    expect(calls.find((call) => call.method === 'PATCH')?.body).toEqual({ status: 'active' })
    expect(await auditActions()).toEqual(['update_dnssec'])
  })

  it('rejects an unknown DNSSEC status', async () => {
    stubApi()
    expect((await send('PATCH', '/dnssec', { status: 'maybe' })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('reads and patches DNS settings while refusing unknown keys', async () => {
    stubApi((call) => {
      if (call.method === 'GET' && call.path === '/zones/zone-1') return zoneRead()
      if (call.method === 'GET' && call.path === '/zones/zone-1/dns_settings') {
        return cfJson({
          flatten_all_cnames: true,
          multi_provider: false,
          ns_ttl: 3600,
          zone_mode: 'standard',
          secondary_overrides: false,
          nameservers: { type: 'cloudflare.standard' },
          soa: { mname: 'ns1.example.com', rname: 'hostmaster.example.com', ttl: 1800 },
        })
      }
      if (call.method === 'PATCH' && call.path === '/zones/zone-1/dns_settings') {
        return cfJson({ flatten_all_cnames: false, multi_provider: true, ns_ttl: 7200, zone_mode: 'dns_only' })
      }
      return null
    })
    const read = await readJson<{ settings: { flattenAllCnames: boolean; nsTtl: number } }>(await send('GET', '/dns-settings'))
    expect(read.settings).toMatchObject({ flattenAllCnames: true, nsTtl: 3600 })
    const response = await send('PATCH', '/dns-settings', {
      flatten_all_cnames: false,
      multi_provider: true,
      ns_ttl: 7200,
      zone_mode: 'dns_only',
    })
    expect(response.status).toBe(200)
    expect(await readJson<{ settings: { multiProvider: boolean } }>(response)).toMatchObject({
      settings: { multiProvider: true },
    })
    expect((await send('PATCH', '/dns-settings', { nameservers: {} })).status).toBe(400)
    expect(await auditActions()).toEqual(['update_dns_settings'])
  })
})

describe('demo accounts', () => {
  it('refuses DNS writes', async () => {
    await bed.env.DB.prepare(
      'INSERT INTO cloudflare_setting (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)',
    ).bind(TEST_USER, 'demo_account_ids', ACCOUNT, Date.now()).run()
    stubApi((call) => (call.method === 'GET' && call.path === '/zones/zone-1' ? zoneRead() : null))
    expect((await send('PATCH', '/dnssec', { status: 'active' })).status).toBe(403)
    expect((await send('PATCH', '/dns-settings', { ns_ttl: 3600 })).status).toBe(403)
    expect((await send('POST', '/records/import', { content: 'example.com. 300 IN A 192.0.2.1' })).status).toBe(403)
  })
})
