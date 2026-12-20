// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  makeCloudflareBed,
  seedAccount,
  stubCloudflare,
  TEST_USER,
  type CloudflareTestBed,
} from './cloudflare-fixtures'
import { utcDay } from '../src/worker/cloudflare/usage'

const ACCOUNT_A = 'a'.repeat(26)
const ACCOUNT_B = 'b'.repeat(26)
const ACCOUNT_C = 'c'.repeat(26)

interface QuotaBody {
  accounts: Array<{
    account_id: string
    plan: string
    resources: Array<{ resource: string; count: number; limit: number | null }>
  }>
  syncedAt?: number | null
  stale?: boolean
}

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

beforeEach(async () => {
  bed = await makeCloudflareBed()
  mocks.userId = TEST_USER
})

function tokenOf(init?: RequestInit): string {
  const headers = (init?.headers ?? {}) as Record<string, string>
  return (headers.Authorization ?? '').replace(/^Bearer /, '')
}

describe('the quota sync wave', () => {
  it('asks for every account at once instead of one after another', async () => {
    await seedAccount(bed, TEST_USER, { id: ACCOUNT_A, name: 'Alpha', token: 'ta', accountId: 'cf-a' })
    await seedAccount(bed, TEST_USER, { id: ACCOUNT_B, name: 'Beta', token: 'tb', accountId: 'cf-b' })
    await seedAccount(bed, TEST_USER, { id: ACCOUNT_C, name: 'Gamma', token: 'tc', accountId: 'cf-c' })

    let inFlight = 0
    let peak = 0
    stubCloudflare(async () => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 20))
      inFlight -= 1
      return Response.json({
        data: { viewer: { accounts: [{ total: [{ sum: { totalNeurons: 7 } }], byModel: [] }] } },
      })
    })

    const response = await bed.app.request('/api/cloudflare/quota', {}, bed.env)
    expect(response.status).toBe(200)
    // A serial walk over accounts and products holds the peak at one request at a time.
    expect(peak).toBeGreaterThan(1)
  })

  it('keeps the other accounts’ numbers when one account fails', async () => {
    await seedAccount(bed, TEST_USER, { id: ACCOUNT_A, name: 'Alpha', token: 'ta', accountId: 'cf-a' })
    await seedAccount(bed, TEST_USER, { id: ACCOUNT_B, name: 'Beta', token: 'tb', accountId: 'cf-b' })
    stubCloudflare(async (_url, init) => {
      if (tokenOf(init) === 'tb') return new Response('boom', { status: 500 })
      return Response.json({
        data: { viewer: { accounts: [{ total: [{ sum: { totalNeurons: 11 } }], byModel: [] }] } },
      })
    })

    const response = await bed.app.request('/api/cloudflare/quota', {}, bed.env)
    expect(response.status).toBe(200)
    const body = await response.json() as QuotaBody
    expect(body.accounts).toHaveLength(2)
    const alpha = body.accounts.find((account) => account.account_id === ACCOUNT_A)
    const beta = body.accounts.find((account) => account.account_id === ACCOUNT_B)
    expect(alpha?.resources.find((resource) => resource.resource === 'ai_neurons')?.count).toBe(11)
    expect(beta?.resources.find((resource) => resource.resource === 'ai_neurons')?.count ?? 0).toBe(0)
  })

  it('answers from the stored numbers and refreshes behind the response', async () => {
    await seedAccount(bed, TEST_USER, { id: ACCOUNT_A, name: 'Alpha', token: 'ta', accountId: 'cf-a' })
    await bed.env.DB.prepare(
      `INSERT INTO cloudflare_quota_usage (user_id, account_id, resource, date, count)
       VALUES (?, ?, 'ai_neurons', ?, 42)`,
    )
      .bind(TEST_USER, ACCOUNT_A, utcDay())
      .run()
    let calls = 0
    stubCloudflare(async () => {
      calls += 1
      // A refresh nobody is waiting for: a blocking read would never answer.
      return new Promise<Response>(() => {})
    })

    const response = await bed.app.request('/api/cloudflare/quota', {}, bed.env)
    expect(response.status).toBe(200)
    const body = await response.json() as QuotaBody
    expect(body.accounts[0]?.resources.find((resource) => resource.resource === 'ai_neurons')?.count).toBe(42)
    await new Promise((resolve) => setTimeout(resolve, 20))
    expect(calls).toBeGreaterThan(0)
  })

  it('quotes the free allowance only when the plan is known to be free', async () => {
    await seedAccount(bed, TEST_USER, { id: ACCOUNT_A, name: 'Alpha', token: 'ta', accountId: 'cf-a' })
    await seedAccount(bed, TEST_USER, { id: ACCOUNT_B, name: 'Beta', token: 'tb', accountId: 'cf-b' })
    await seedAccount(bed, TEST_USER, { id: ACCOUNT_C, name: 'Gamma', token: 'tc', accountId: 'cf-c' })
    stubCloudflare(async (url, init) => {
      if (url.pathname.endsWith('/subscriptions')) {
        if (tokenOf(init) === 'tb') {
          return Response.json({
            success: true,
            errors: [],
            result: [{ id: 'sub-1', state: 'Paid', rate_plan: { id: 'workers-paid', name: 'Workers Paid', price: 20 } }],
          })
        }
        if (tokenOf(init) === 'tc') return new Response('forbidden', { status: 403 })
        return Response.json({ success: true, errors: [], result: [] })
      }
      return Response.json({
        data: { viewer: { accounts: [{ total: [{ sum: { totalNeurons: 7 } }], byModel: [] }] } },
      })
    })

    const response = await bed.app.request('/api/cloudflare/quota', {}, bed.env)
    expect(response.status).toBe(200)
    const body = await response.json() as QuotaBody
    const alpha = body.accounts.find((account) => account.account_id === ACCOUNT_A)
    const beta = body.accounts.find((account) => account.account_id === ACCOUNT_B)
    const gamma = body.accounts.find((account) => account.account_id === ACCOUNT_C)
    expect(alpha?.plan).toBe('free')
    expect(alpha?.resources.find((resource) => resource.resource === 'ai_neurons')?.limit).toBe(10_000)
    expect(beta?.plan).toBe('paid')
    expect(beta?.resources.find((resource) => resource.resource === 'ai_neurons')?.limit).toBeNull()
    expect(gamma?.plan).toBe('unknown')
    expect(gamma?.resources.find((resource) => resource.resource === 'ai_neurons')?.limit).toBeNull()
  })

  it('never lowers a stored count when Cloudflare reports a smaller total', async () => {
    await seedAccount(bed, TEST_USER, { id: ACCOUNT_A, name: 'Alpha', token: 'ta', accountId: 'cf-a' })
    await bed.env.DB.prepare(
      `INSERT INTO cloudflare_quota_usage (user_id, account_id, resource, date, count)
       VALUES (?, ?, 'ai_neurons', ?, 42)`,
    )
      .bind(TEST_USER, ACCOUNT_A, utcDay())
      .run()
    stubCloudflare(async () => Response.json({
      data: { viewer: { accounts: [{ total: [{ sum: { totalNeurons: 5 } }], byModel: [] }] } },
    }))

    const response = await bed.app.request('/api/cloudflare/quota', {}, bed.env)
    expect(response.status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 50))
    const row = await bed.env.DB.prepare(
      `SELECT count FROM cloudflare_quota_usage
        WHERE user_id = ? AND account_id = ? AND resource = 'ai_neurons' AND date = ?`,
    ).bind(TEST_USER, ACCOUNT_A, utcDay()).first<{ count: number }>()
    expect(row?.count).toBe(42)
  })

  it('reuses a recent sync instead of fanning out again', async () => {
    await seedAccount(bed, TEST_USER, { id: ACCOUNT_A, name: 'Alpha', token: 'ta', accountId: 'cf-a' })
    await bed.env.DB.prepare(
      `INSERT INTO cloudflare_quota_usage (user_id, account_id, resource, date, count)
       VALUES (?, ?, 'ai_neurons', ?, 10)`,
    )
      .bind(TEST_USER, ACCOUNT_A, utcDay())
      .run()
    let calls = 0
    stubCloudflare(async () => {
      calls += 1
      return Response.json({
        data: { viewer: { accounts: [{ total: [{ sum: { totalNeurons: 10 } }], byModel: [] }] } },
      })
    })

    expect((await bed.app.request('/api/cloudflare/quota', {}, bed.env)).status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 100))
    const first = calls
    expect(first).toBeGreaterThan(0)
    expect((await bed.app.request('/api/cloudflare/quota', {}, bed.env)).status).toBe(200)
    await new Promise((resolve) => setTimeout(resolve, 100))
    expect(calls).toBe(first)
  })

  it('stamps the last successful sync and keeps the Workers number when only the Pages dataset fails', async () => {
    await seedAccount(bed, TEST_USER, { id: ACCOUNT_A, name: 'Alpha', token: 'ta', accountId: 'cf-a' })
    stubCloudflare(async (url, init) => {
      if (url.pathname.endsWith('/graphql')) {
        const body = String(init?.body ?? '')
        if (body.includes('CfPagesUsage')) return new Response('pages down', { status: 500 })
        if (body.includes('CfWorkersUsage')) {
          return Response.json({
            data: {
              viewer: {
                accounts: [{ workersInvocationsAdaptive: [{ sum: { requests: 5400, errors: 1, subrequests: 0, cpuTimeUs: 0 } }] }],
              },
            },
          })
        }
        return Response.json({
          data: { viewer: { accounts: [{ total: [{ sum: { totalNeurons: 7 } }], byModel: [] }] } },
        })
      }
      return Response.json({ success: true, errors: [], result: [] })
    })

    const response = await bed.app.request('/api/cloudflare/quota', {}, bed.env)
    const body = await response.json() as QuotaBody
    const alpha = body.accounts.find((account) => account.account_id === ACCOUNT_A)
    // A failing Pages dataset degrades to Workers only instead of zeroing the whole number.
    expect(alpha?.resources.find((resource) => resource.resource === 'workers_requests')?.count).toBe(5400)
    expect(body.syncedAt).toBeTypeOf('number')
    expect(body.stale).toBe(false)
  })

  it('keeps the stored count and reports stale when the Workers query fails', async () => {
    await seedAccount(bed, TEST_USER, { id: ACCOUNT_A, name: 'Alpha', token: 'ta', accountId: 'cf-a' })
    await bed.env.DB.prepare(
      `INSERT INTO cloudflare_quota_usage (user_id, account_id, resource, date, count)
       VALUES (?, ?, 'workers_requests', ?, 4200)`,
    )
      .bind(TEST_USER, ACCOUNT_A, utcDay())
      .run()
    stubCloudflare(async (url, init) => {
      if (url.pathname.endsWith('/graphql')) {
        const body = String(init?.body ?? '')
        if (body.includes('CfWorkersUsage')) return new Response('boom', { status: 500 })
        return Response.json({
          data: { viewer: { accounts: [{ total: [{ sum: { totalNeurons: 3 } }], byModel: [] }] } },
        })
      }
      return Response.json({ success: true, errors: [], result: [] })
    })

    const response = await bed.app.request('/api/cloudflare/quota', {}, bed.env)
    const body = await response.json() as QuotaBody
    expect(body.stale).toBe(true)
    expect(body.syncedAt).toBeNull()
    await new Promise((resolve) => setTimeout(resolve, 50))
    const row = await bed.env.DB.prepare(
      `SELECT count FROM cloudflare_quota_usage
        WHERE user_id = ? AND account_id = ? AND resource = 'workers_requests' AND date = ?`,
    ).bind(TEST_USER, ACCOUNT_A, utcDay()).first<{ count: number }>()
    expect(row?.count).toBe(4200)
    const stamp = await bed.env.DB.prepare(
      `SELECT value FROM cloudflare_setting WHERE user_id = ? AND key = 'quota_synced_at'`,
    ).bind(TEST_USER).first<{ value: string }>()
    expect(stamp).toBeNull()
  })
})
