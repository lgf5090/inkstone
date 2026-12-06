// @vitest-environment node
/**
 * CF-18 operational endpoints: queue consumers/purge/messages, alert webhook destinations,
 * load-balancer PATCH, redirect-item delete/replace, Page Rule creation and Pages build/logs.
 *
 * Each test drives the real route against a stubbed Cloudflare API and asserts the upstream path and
 * body, because the failure this task fixes was a missing endpoint rather than a mapping mistake.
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
let calls: Array<{ method: string; path: string; body: string }>

function stubApi(handler: (call: { method: string; path: string; url: URL }) => Response | null): void {
  calls = []
  stubCloudflare(async (url, init) => {
    const method = init?.method ?? 'GET'
    const path = url.pathname.replace('/client/v4', '')
    const raw = typeof init?.body === 'string' ? init.body : ''
    calls.push({ method, path, body: raw })
    const custom = handler({ method, path, url })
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

describe('queue operations', () => {
  it('lists, adds and removes consumers through the queue-scoped paths', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/queues/q1/consumers`) {
        return cfJson([{
          consumer_id: 'c1',
          type: 'worker',
          script_name: 'chat',
          queue_name: 'q1',
          dead_letter_queue: 'dlq',
          settings: { batch_size: 10, max_retries: 3, max_concurrency: 4 },
        }])
      }
      if (method === 'POST' && path === `/accounts/${CF_ACCOUNT}/queues/q1/consumers`) {
        return cfJson({ consumer_id: 'c2', type: 'worker', script_name: 'chat' })
      }
      if (method === 'DELETE' && path === `/accounts/${CF_ACCOUNT}/queues/q1/consumers/c2`) {
        return cfJson({ success: true })
      }
      return null
    })

    const list = await send(`/platform/${ACCOUNT}/queues/q1/consumers`)
    expect(list.status).toBe(200)
    expect(await list.json()).toEqual({
      consumers: [{
        id: 'c1',
        type: 'worker',
        scriptName: 'chat',
        queueName: 'q1',
        deadLetterQueue: 'dlq',
        settings: {
          batchSize: 10,
          maxRetries: 3,
          maxWaitTimeMs: null,
          maxConcurrency: 4,
          retryDelay: null,
          visibilityTimeoutMs: null,
        },
      }],
    })

    const created = await send(`/platform/${ACCOUNT}/queues/q1/consumers`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ scriptName: 'chat', deadLetterQueue: 'dlq', batchSize: 10 }),
    })
    expect(created.status).toBe(201)
    const createCall = calls.find((call) => call.method === 'POST' && call.path.endsWith('/consumers'))
    expect(JSON.parse(createCall?.body ?? '{}')).toEqual({
      type: 'worker',
      script_name: 'chat',
      dead_letter_queue: 'dlq',
      settings: { batch_size: 10 },
    })

    const deleted = await send(`/platform/${ACCOUNT}/queues/q1/consumers/c2`, { method: 'DELETE' })
    expect(deleted.status).toBe(200)
  })

  it('purges permanently and pushes a typed message', async () => {
    stubApi(({ method, path }) => {
      if (method === 'POST' && path === `/accounts/${CF_ACCOUNT}/queues/q1/purge`) {
        return cfJson({ completed: 'yes', started_at: '2026-12-06T00:00:00Z' })
      }
      if (method === 'POST' && path === `/accounts/${CF_ACCOUNT}/queues/q1/messages`) {
        return cfJson({ metadata: { metrics: { backlog_count: 2, backlog_bytes: 20, oldest_message_timestamp_ms: 5 } } })
      }
      return null
    })

    const purge = await send(`/platform/${ACCOUNT}/queues/q1/purge`, { method: 'POST' })
    expect(purge.status).toBe(200)
    expect(await purge.json()).toEqual({ completed: 'yes', startedAt: '2026-12-06T00:00:00Z' })
    const purgeCall = calls.find((call) => call.path.endsWith('/purge'))
    expect(JSON.parse(purgeCall?.body ?? '{}')).toEqual({ delete_messages_permanently: true })

    const pushed = await send(`/platform/${ACCOUNT}/queues/q1/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ body: '{"hello":"world"}', contentType: 'json' }),
    })
    expect(pushed.status).toBe(200)
    expect(await pushed.json()).toEqual({ backlogCount: 2, backlogBytes: 20, oldestMessageTimestampMs: 5 })
    const pushCall = calls.find((call) => call.path.endsWith('/messages'))
    expect(JSON.parse(pushCall?.body ?? '{}')).toEqual({ body: { hello: 'world' }, content_type: 'json' })
  })
})

describe('alert webhook destinations', () => {
  it('lists, creates, updates and deletes webhooks, and attaches them to a policy', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/alerting/v3/destinations/webhooks`) {
        return cfJson([{ id: 'w1', name: 'Slack', url: 'https://hooks.example.com/x', type: 'slack' }])
      }
      if (method === 'POST' && path === `/accounts/${CF_ACCOUNT}/alerting/v3/destinations/webhooks`) {
        return cfJson({ id: 'w1' })
      }
      if (method === 'PUT' && path === `/accounts/${CF_ACCOUNT}/alerting/v3/destinations/webhooks/w1`) {
        return cfJson({ id: 'w1' })
      }
      if (method === 'DELETE' && path === `/accounts/${CF_ACCOUNT}/alerting/v3/destinations/webhooks/w1`) {
        return cfJson({ success: true })
      }
      if (method === 'PUT' && path === `/accounts/${CF_ACCOUNT}/alerting/v3/policies/p1`) {
        return cfJson({ id: 'p1' })
      }
      return null
    })

    const listed = await send(`/alerting/${ACCOUNT}/destinations/webhooks`)
    expect(await listed.json()).toMatchObject({ webhooks: [{ id: 'w1', name: 'Slack', type: 'slack' }] })

    const created = await send(`/alerting/${ACCOUNT}/destinations/webhooks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Slack', url: 'https://hooks.example.com/x', secret: 's3cret' }),
    })
    expect(created.status).toBe(201)
    const createCall = calls.find((call) => call.method === 'POST' && call.path.endsWith('/destinations/webhooks'))
    expect(JSON.parse(createCall?.body ?? '{}')).toEqual({
      name: 'Slack',
      url: 'https://hooks.example.com/x',
      secret: 's3cret',
    })

    const updated = await send(`/alerting/${ACCOUNT}/destinations/webhooks/w1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Slack 2', url: 'https://hooks.example.com/y' }),
    })
    expect(updated.status).toBe(200)

    const policy = await send(`/alerting/${ACCOUNT}/policies/p1`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        name: 'Budget',
        alertType: 'billing_budget_alert',
        enabled: true,
        emails: ['reader@example.com'],
        webhooks: ['w1'],
      }),
    })
    expect(policy.status).toBe(200)
    const policyCall = calls.find((call) => call.method === 'PUT' && call.path.endsWith('/policies/p1'))
    expect(JSON.parse(policyCall?.body ?? '{}').mechanisms).toEqual({
      email: [{ id: 'reader@example.com' }],
      webhook: [{ id: 'w1' }],
    })

    const deleted = await send(`/alerting/${ACCOUNT}/destinations/webhooks/w1`, { method: 'DELETE' })
    expect(deleted.status).toBe(200)
  })
})

describe('load balancer and redirect edits', () => {
  it('patches only the supplied load-balancer fields', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === `/zones/${ZONE_ID}`) {
        return cfJson({ id: ZONE_ID, name: 'alpha.example', account: { id: CF_ACCOUNT } })
      }
      if (method === 'PATCH' && path === `/zones/${ZONE_ID}/load_balancers/lb-1`) {
        return cfJson({
          id: 'lb-1',
          name: 'main',
          enabled: false,
          proxied: true,
          default_pools: ['p1'],
          fallback_pool: 'p2',
          steering_policy: 'geo',
        })
      }
      return null
    })

    const response = await send(`/network/${ACCOUNT}/load-balancer/zones/${ZONE_ID}/load-balancers/lb-1`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'main', enabled: false, defaultPools: ['p1'], steeringPolicy: 'geo' }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ id: 'lb-1', enabled: false, steeringPolicy: 'geo' })
    const patchCall = calls.find((call) => call.method === 'PATCH')
    expect(JSON.parse(patchCall?.body ?? '{}')).toEqual({
      name: 'main',
      enabled: false,
      default_pools: ['p1'],
      steering_policy: 'geo',
    })
  })

  it('deletes one redirect item and replaces another while keeping the rest', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/rules/lists/list-1/items`) {
        return Response.json({
          success: true,
          errors: [],
          result: [
            { id: 'item-1', redirect: { source_url: 'https://old.example/', target_url: 'https://new.example/', status_code: 301 } },
            { id: 'item-2', redirect: { source_url: 'https://a.example/', target_url: 'https://b.example/', status_code: 302 } },
          ],
          result_info: { cursor: null },
        })
      }
      if (method === 'DELETE' && path === `/accounts/${CF_ACCOUNT}/rules/lists/list-1/items`) {
        return cfJson({ operation_id: 'op-delete' })
      }
      if (method === 'PUT' && path === `/accounts/${CF_ACCOUNT}/rules/lists/list-1/items`) {
        return cfJson({ operation_id: 'op-update' })
      }
      return null
    })

    const deleted = await send(`/network/${ACCOUNT}/bulk-redirect/lists/list-1/items/item-1`, { method: 'DELETE' })
    expect(deleted.status).toBe(200)
    const deleteCall = calls.find((call) => call.method === 'DELETE')
    expect(JSON.parse(deleteCall?.body ?? '{}')).toEqual({ items: [{ id: 'item-1' }] })

    const updated = await send(`/network/${ACCOUNT}/bulk-redirect/lists/list-1/items/item-2`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        sourceUrl: 'https://a.example/',
        targetUrl: 'https://c.example/',
        statusCode: 308,
        preserveQueryString: true,
        includeSubdomains: false,
      }),
    })
    expect(updated.status).toBe(200)
    const putCall = calls.find((call) => call.method === 'PUT' && call.path.endsWith('/items'))
    const body = JSON.parse(putCall?.body ?? '[]') as Array<{ redirect: Record<string, unknown> }>
    expect(body).toHaveLength(2)
    expect(body[0].redirect).toMatchObject({ source_url: 'https://old.example/' })
    expect(body[1].redirect).toMatchObject({
      source_url: 'https://a.example/',
      target_url: 'https://c.example/',
      status_code: 308,
      preserve_query_string: true,
    })
  })
})

describe('page rule creation', () => {
  it('sends one target and the selected actions', async () => {
    stubApi(({ method, path }) => {
      if (method === 'GET' && path === '/zones') {
        return cfJson([{ id: ZONE_ID, name: 'alpha.example', account: { id: CF_ACCOUNT } }])
      }
      if (method === 'POST' && path === `/zones/${ZONE_ID}/pagerules`) {
        return cfJson({
          id: 'pr-1',
          status: 'active',
          targets: [{ target: 'url', constraint: { operator: 'matches', value: 'alpha.example/*' } }],
          actions: [{ id: 'always_use_https' }, { id: 'ssl', value: 'full' }],
        })
      }
      return null
    })

    const response = await send('/dns/domains/alpha.example/page-rules', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        target: 'alpha.example/*',
        operator: 'matches',
        alwaysUseHttps: true,
        ssl: 'full',
        cacheLevel: '',
        forwardingUrl: null,
      }),
    })
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({ id: 'pr-1', action_ids: ['always_use_https', 'ssl'] })
    const createCall = calls.find((call) => call.method === 'POST' && call.path.endsWith('/pagerules'))
    expect(JSON.parse(createCall?.body ?? '{}')).toEqual({
      targets: [{ target: 'url', constraint: { operator: 'matches', value: 'alpha.example/*' } }],
      actions: [{ id: 'always_use_https' }, { id: 'ssl', value: 'full' }],
      status: 'active',
    })
  })
})

describe('Pages builds', () => {
  it('triggers a branch build and reads its log lines', async () => {
    stubApi(({ method, path }) => {
      if (method === 'POST' && path === `/accounts/${CF_ACCOUNT}/pages/projects/blog/deployments`) {
        return cfJson({ id: 'd1', environment: 'preview', latest_stage: { name: 'queued', status: 'idle' } })
      }
      if (method === 'GET' && path === `/accounts/${CF_ACCOUNT}/pages/projects/blog/deployments/d1/history/logs`) {
        return cfJson({
          data: [{ line: 'Cloning repository', ts: '2026-12-06T00:00:00Z' }],
          total: 1,
          includes_container_logs: false,
        })
      }
      return null
    })

    const triggered = await send(`/workers/${ACCOUNT}/pages/blog/deployments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ branch: 'dev' }),
    })
    expect(triggered.status).toBe(201)
    const buildCall = calls.find((call) => call.method === 'POST')
    expect(JSON.parse(buildCall?.body ?? '{}')).toEqual({ branch: 'dev' })

    const logs = await send(`/workers/${ACCOUNT}/pages/blog/deployments/d1/logs`)
    expect(logs.status).toBe(200)
    expect(await logs.json()).toEqual({
      data: [{ line: 'Cloning repository', ts: '2026-12-06T00:00:00Z' }],
      total: 1,
      includesContainerLogs: false,
    })
  })
})
