// @vitest-environment node
/**
 * CF-24 developer-platform endpoints: Workers Builds, deployment deletion, bulk secrets, R2 Data
 * Catalog / R2 SQL and Audit Log resource history.
 *
 * R2 SQL is the one call that does not go to api.cloudflare.com, so its test stubs both hosts and
 * asserts the bearer token and warehouse path explicitly.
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
    return handler?.({ method, path }) ?? new Response('unexpected', { status: 404 })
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

describe('Workers Builds', () => {
  it('maps scripts to tags, reads builds/logs and cancels a build', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/workers/scripts`) {
        return cfJson([{ id: 'demo-worker', tag: 'tag-1' }])
      }
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/builds/workers/tag-1/builds`) {
        return cfJson([{
          build_uuid: 'build-1',
          status: 'running',
          build_outcome: '',
          build_trigger_metadata: { branch: 'main', commit_hash: 'abc123' },
          created_on: '2026-12-01T00:00:00Z',
        }])
      }
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/builds/builds/build-1/logs`) {
        return cfJson({ cursor: 'next', truncated: false, lines: [[1733000000, 'npm install'], [1733000001, 'done']] })
      }
      if (method === 'PUT' && path === `/accounts/${CF_ACCOUNT}/builds/builds/build-1/cancel`) {
        return cfJson({ build_outcome: 'cancelled', stopped_on: '2026-12-01T00:01:00Z' })
      }
      return null
    })

    const workers = await (await send(`/builds/${ACCOUNT}/workers`)).json() as { workers: Array<{ name: string; tag: string }> }
    expect(workers.workers).toEqual([{ name: 'demo-worker', tag: 'tag-1' }])

    const builds = await (await send(`/builds/${ACCOUNT}/workers/tag-1/builds`)).json() as { builds: Array<{ uuid: string; branch: string }> }
    expect(builds.builds[0]).toMatchObject({ uuid: 'build-1', branch: 'main' })

    const logs = await (await send(`/builds/${ACCOUNT}/builds/build-1/logs`)).json() as { lines: Array<{ line: string }>; cursor: string }
    expect(logs.lines.map((line) => line.line)).toEqual(['npm install', 'done'])
    expect(logs.cursor).toBe('next')

    const cancelled = await (await send(`/builds/${ACCOUNT}/builds/build-1/cancel`, { method: 'PUT' })).json() as { outcome: string }
    expect(cancelled.outcome).toBe('cancelled')
    expect(calls.some((call) => call.method === 'PUT' && call.path.endsWith('/cancel'))).toBe(true)
  })
})

describe('Worker deployment and bulk secrets', () => {
  it('deletes a deployment through the script path', async () => {
    stubApi(({ method, path }) => (
      method === 'DELETE' && path === `/accounts/${CF_ACCOUNT}/workers/scripts/demo-worker/deployments/dep-1`
        ? cfJson({ deleted: true })
        : null
    ))
    const response = await send(`/workers/${ACCOUNT}/workers/demo-worker/deployments/dep-1`, { method: 'DELETE' })
    expect(response.status).toBe(200)
    expect(calls[0]).toMatchObject({
      method: 'DELETE',
      path: `/accounts/${CF_ACCOUNT}/workers/scripts/demo-worker/deployments/dep-1`,
    })
  })

  it('maps set/delete to the secrets-bulk envelope', async () => {
    stubApi(({ method, path }) => (
      method === 'PATCH' && path === `/accounts/${CF_ACCOUNT}/workers/scripts/demo-worker/secrets-bulk`
        ? cfJson({ secrets: { FOO: { name: 'FOO', type: 'secret_text' } } })
        : null
    ))
    const response = await send(`/workers/${ACCOUNT}/workers/demo-worker/secrets-bulk`, {
      method: 'PATCH',
      body: JSON.stringify({ set: { FOO: 'bar' }, delete: ['OLD'] }),
    })
    expect(response.status).toBe(200)
    const upstream = calls.find((call) => call.method === 'PATCH')
    expect(upstream?.path).toBe(`/accounts/${CF_ACCOUNT}/workers/scripts/demo-worker/secrets-bulk`)
    const payload = JSON.parse(upstream?.body ?? '{}') as { secrets: Record<string, unknown> }
    expect(payload.secrets.FOO).toEqual({ name: 'FOO', type: 'secret_text', text: 'bar' })
    expect(payload.secrets.OLD).toBeNull()
  })
})

describe('R2 Data Catalog and R2 SQL', () => {
  it('lists catalogs, namespaces and tables', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/basin-catalog`) {
        return cfJson({ warehouses: [{ id: 'wh-1', bucket: 'bucket-1', name: 'bucket-1', status: 'active', credential_status: 'present' }] })
      }
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/basin-catalog/bucket-1/namespaces`) {
        return cfJson({
          namespaces: [['bronze']],
          details: [{ namespace: ['bronze'], namespace_uuid: 'ns-1', created_at: null, updated_at: null }],
        })
      }
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/basin-catalog/bucket-1/namespaces/bronze/tables`) {
        return cfJson({
          identifiers: [{ name: 'events', namespace: ['bronze'] }],
          details: [{
            identifier: { name: 'events', namespace: ['bronze'] },
            table_uuid: 'table-1',
            location: 's3://bucket-1/events/',
            metadata_location: 's3://bucket-1/events/metadata/v1.json',
          }],
        })
      }
      return null
    })

    const catalogs = await (await send(`/storage/${ACCOUNT}/r2-catalog`)).json() as { catalogs: Array<{ bucket: string }> }
    expect(catalogs.catalogs[0]?.bucket).toBe('bucket-1')

    const namespaces = await (await send(`/storage/${ACCOUNT}/r2-catalog/bucket-1/namespaces`)).json() as {
      namespaces: Array<{ namespace: string[]; uuid: string }>
    }
    expect(namespaces.namespaces).toEqual([{ namespace: ['bronze'], uuid: 'ns-1', createdAt: null, updatedAt: null }])

    const tables = await (await send(
      `/storage/${ACCOUNT}/r2-catalog/bucket-1/tables?namespace=${encodeURIComponent('bronze')}`,
    )).json() as { tables: Array<{ name: string; metadataLocation: string }> }
    expect(tables.tables[0]).toMatchObject({
      name: 'events',
      metadataLocation: 's3://bucket-1/events/metadata/v1.json',
    })
  })

  it('runs a read-only query against the R2 SQL host and rejects writes', async () => {
    const sqlCalls: Array<{ url: string; auth: string; body: string }> = []
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url)
      if (url.hostname !== 'api.sql.cloudflarestorage.com') {
        throw new Error(`Unexpected host: ${url.toString()}`)
      }
      sqlCalls.push({
        url: url.toString(),
        auth: new Headers(init?.headers).get('Authorization') ?? '',
        body: typeof init?.body === 'string' ? init.body : '',
      })
      return Response.json({ rows: [{ id: 1, name: 'alpha' }] })
    })

    const response = await send(`/storage/${ACCOUNT}/r2-sql/query`, {
      method: 'POST',
      body: JSON.stringify({ warehouse: 'bucket-1', query: 'SELECT * FROM bronze.events LIMIT 5' }),
    })
    expect(response.status).toBe(200)
    const result = await response.json() as { rows: Array<Record<string, unknown>>; columns: string[] }
    expect(result.rows).toEqual([{ id: 1, name: 'alpha' }])
    expect(result.columns).toEqual(['id', 'name'])
    expect(sqlCalls[0]?.url).toBe(`https://api.sql.cloudflarestorage.com/api/v1/accounts/${CF_ACCOUNT}/r2-sql/query/bucket-1`)
    expect(sqlCalls[0]?.auth).toBe('Bearer token-a')
    expect(JSON.parse(sqlCalls[0]?.body ?? '{}')).toEqual({ query: 'SELECT * FROM bronze.events LIMIT 5' })

    const write = await send(`/storage/${ACCOUNT}/r2-sql/query`, {
      method: 'POST',
      body: JSON.stringify({ warehouse: 'bucket-1', query: 'DELETE FROM bronze.events' }),
    })
    expect(write.status).toBe(403)
    expect(sqlCalls).toHaveLength(1)
  })
})

describe('Audit Log resource history', () => {
  it('passes the entry id, action time and window upstream', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/logs/audit/entry-1/history`) {
        return Response.json({
          success: true,
          result: [{
            id: 'entry-0',
            action: { description: 'Updated DNS record', result: 'success', time: '2026-12-01T00:00:00Z' },
            actor: { email: 'user@example.com' },
          }],
          result_info: { history_status: 'exact', cursor: null },
        })
      }
      return null
    })

    const response = await send(
      `/audit-logs/entry-1/history?accountId=${ACCOUNT}`
      + `&actionTime=${encodeURIComponent('2026-12-01T00:00:00Z')}`
      + `&since=${Date.parse('2026-11-01T00:00:00Z')}&before=${Date.parse('2026-12-02T00:00:00Z')}`,
    )
    expect(response.status).toBe(200)
    const body = await response.json() as { historyStatus: string; entries: Array<{ id: string }> }
    expect(body.historyStatus).toBe('exact')
    expect(body.entries[0]?.id).toBe('entry-0')
    const upstream = calls[0]
    expect(upstream?.path).toBe(`/accounts/${CF_ACCOUNT}/logs/audit/entry-1/history`)
    expect(upstream?.query).toContain('action_time=2026-12-01T00%3A00%3A00.000Z')
  })
})
