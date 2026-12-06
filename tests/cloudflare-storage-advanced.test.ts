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
const DB = 'db-1'
const NS = 'ns-1'
const BUCKET = 'files'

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
  return bed.app.request(`/api/cloudflare/storage/${ACCOUNT}${path}`, init, bed.env)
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

describe('D1 time travel and export', () => {
  it('reads a bookmark, restores by timestamp and audits it', async () => {
    stubApi((call) => {
      if (call.method === 'GET' && call.path === `/accounts/cf-a/d1/database/${DB}/time_travel/bookmark`) {
        return cfJson({ bookmark: 'bookmark-1' })
      }
      if (call.method === 'POST' && call.path === `/accounts/cf-a/d1/database/${DB}/time_travel/restore`) {
        return cfJson({ bookmark: 'bookmark-2', previous_bookmark: 'bookmark-1', message: 'restored' })
      }
      return null
    })
    expect(await readJson<{ bookmark: string }>(await send('GET', `/d1/${DB}/time-travel`))).toEqual({ bookmark: 'bookmark-1' })
    const response = await send('POST', `/d1/${DB}/time-travel/restore`, { timestamp: '2026-12-01T00:00:00Z' })
    expect(response.status).toBe(200)
    expect(await readJson<{ previousBookmark: string }>(response)).toMatchObject({ previousBookmark: 'bookmark-1' })
    const restore = calls.find((call) => call.path.endsWith('/time_travel/restore'))
    expect(restore?.path).not.toContain('timestamp')
    expect(await auditActions()).toEqual(['d1_time_travel_restore'])
  })

  it('rejects an invalid timestamp before calling upstream', async () => {
    stubApi()
    expect((await send('POST', `/d1/${DB}/time-travel/restore`, { timestamp: 'yesterday' })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('polls an export and returns the signed URL', async () => {
    stubApi((call) => {
      if (call.method === 'POST' && call.path === `/accounts/cf-a/d1/database/${DB}/export`) {
        const body = call.body as Record<string, unknown>
        return cfJson(body.current_bookmark
          ? { status: 'complete', result: { filename: 'db.sql', signed_url: 'https://example.com/db.sql' } }
          : { status: 'running', at_bookmark: 'bookmark-1' })
      }
      return null
    })
    const started = await readJson<{ status: string; bookmark: string }>(
      await send('POST', `/d1/${DB}/export`, { noData: true }),
    )
    expect(started).toMatchObject({ status: 'running', bookmark: 'bookmark-1' })
    const done = await readJson<{ status: string; signedUrl: string }>(
      await send('POST', `/d1/${DB}/export`, { currentBookmark: 'bookmark-1' }),
    )
    expect(done).toMatchObject({ status: 'complete', signedUrl: 'https://example.com/db.sql' })
    const first = calls[0]?.body as Record<string, unknown>
    expect(first.output_format).toBe('polling')
    expect(first.dump_options).toEqual({ no_data: true })
  })
})

describe('KV bulk import', () => {
  it('puts entries in one upstream bulk request', async () => {
    stubApi((call) => (
      call.method === 'PUT' && call.path === `/accounts/cf-a/storage/kv/namespaces/${NS}/bulk`
        ? cfJson({ successful_key_count: 2, unsuccessful_keys: [] })
        : null
    ))
    const response = await send('POST', `/kv/${NS}/bulk`, {
      entries: [
        { key: 'a', value: '1' },
        { key: 'b', value: '2', expiration_ttl: 3600 },
      ],
    })
    expect(response.status).toBe(200)
    expect(await readJson<{ successful: number }>(response)).toMatchObject({ successful: 2 })
    expect(calls[0]?.body).toEqual([
      { key: 'a', value: '1' },
      { key: 'b', value: '2', expiration_ttl: 3600 },
    ])
    expect(await auditActions()).toEqual(['bulk_put_kv_keys'])
  })

  it('rejects an entry without a string value', async () => {
    stubApi()
    const response = await send('POST', `/kv/${NS}/bulk`, { entries: [{ key: 'a' }] })
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })
})

describe('R2 event notifications and temporary credentials', () => {
  it('lists, writes and deletes queue rules', async () => {
    stubApi((call) => {
      if (call.method === 'GET' && call.path === `/accounts/cf-a/event_notifications/r2/${BUCKET}/configuration`) {
        return cfJson({ queues: [{ queueId: 'q1', queueName: 'events', rules: [{ ruleId: 'r1', actions: ['PutObject'] }] }] })
      }
      if (call.method === 'PUT' && call.path.endsWith('/configuration/queues/q1')) {
        return cfJson({})
      }
      if (call.method === 'DELETE' && call.path.endsWith('/configuration/queues/q1')) {
        return cfJson({})
      }
      return null
    })
    const listed = await readJson<{ queues: Array<{ queueId: string; rules: unknown[] }> }>(
      await send('GET', `/r2/${BUCKET}/event-notifications`),
    )
    expect(listed.queues[0]).toMatchObject({ queueId: 'q1' })
    expect((await send('PUT', `/r2/${BUCKET}/event-notifications/q1`, {
      rules: [{ actions: ['PutObject'], prefix: 'uploads/' }],
    })).status).toBe(200)
    expect(calls.find((call) => call.method === 'PUT')?.body).toEqual({
      rules: [{ actions: ['PutObject'], prefix: 'uploads/' }],
    })
    expect((await send('DELETE', `/r2/${BUCKET}/event-notifications/q1`, { ruleIds: ['r1'] })).status).toBe(200)
    expect(calls.find((call) => call.method === 'DELETE')?.body).toEqual({ ruleIds: ['r1'] })
    expect(await auditActions()).toEqual(['put_r2_event_notification', 'delete_r2_event_notification'])
  })

  it('rejects an unsupported event action in the library', async () => {
    stubApi()
    const response = await send('PUT', `/r2/${BUCKET}/event-notifications/q1`, {
      rules: [{ actions: ['ExplodeObject'] }],
    })
    expect(response.status).toBe(400)
    expect(calls).toHaveLength(0)
  })

  it('creates temporary credentials and audits the write', async () => {
    stubApi((call) => (
      call.method === 'POST' && call.path === '/accounts/cf-a/r2/temp-access-credentials'
        ? cfJson({ accessKeyId: 'ak', secretAccessKey: 'sk', sessionToken: 'st' })
        : null
    ))
    const response = await send('POST', `/r2/${BUCKET}/temp-credentials`, {
      parentAccessKeyId: 'parent',
      permission: 'object-read-only',
      ttlSeconds: 3600,
    })
    expect(response.status).toBe(201)
    expect(await readJson<{ accessKeyId: string }>(response)).toEqual({
      accessKeyId: 'ak',
      secretAccessKey: 'sk',
      sessionToken: 'st',
    })
    expect(calls[0]?.body).toMatchObject({ bucket: BUCKET, parentAccessKeyId: 'parent', ttlSeconds: 3600 })
    expect(await auditActions()).toEqual(['create_r2_temp_credentials'])
  })

  it('rejects an out-of-range credential lifetime', async () => {
    stubApi()
    expect((await send('POST', `/r2/${BUCKET}/temp-credentials`, {
      parentAccessKeyId: 'parent',
      permission: 'object-read-only',
      ttlSeconds: 10,
    })).status).toBe(400)
    expect(calls).toHaveLength(0)
  })
})

describe('demo accounts', () => {
  it('refuses storage writes', async () => {
    await bed.env.DB.prepare(
      'INSERT INTO cloudflare_setting (user_id, key, value, updated_at) VALUES (?, ?, ?, ?)',
    ).bind(TEST_USER, 'demo_account_ids', ACCOUNT, Date.now()).run()
    stubApi()
    expect((await send('POST', `/d1/${DB}/time-travel/restore`, { bookmark: 'b' })).status).toBe(403)
    expect((await send('POST', `/kv/${NS}/bulk`, { entries: [{ key: 'a', value: '1' }] })).status).toBe(403)
    expect((await send('PUT', `/r2/${BUCKET}/event-notifications/q1`, { rules: [{ actions: ['PutObject'] }] })).status).toBe(403)
    expect((await send('POST', `/r2/${BUCKET}/temp-credentials`, {
      parentAccessKeyId: 'parent',
      permission: 'object-read-only',
      ttlSeconds: 3600,
    })).status).toBe(403)
    expect(calls).toHaveLength(0)
  })
})
