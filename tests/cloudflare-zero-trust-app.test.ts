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

let bed: CloudflareTestBed

beforeEach(async () => { bed = await makeCloudflareBed() })
afterEach(() => vi.unstubAllGlobals())

async function send(body: unknown): Promise<Response> {
  return bed.app.request(
    `/api/cloudflare/zero-trust/${ACCOUNT}/apps`,
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    bed.env,
  )
}

describe('Access app creation', () => {
  it('creates an allow policy for the requested email before returning', async () => {
    await seedAccount(bed, TEST_USER, { id: ACCOUNT, accountId: 'cf-a' })
    let policy: unknown = null
    stubCloudflare((url, init) => {
      if (url.pathname === '/client/v4/accounts/cf-a/access/apps' && init?.method === 'POST') {
        return cfJson({ id: 'app-1', name: 'internal', domain: 'app.example.com', type: 'self_hosted' })
      }
      if (url.pathname === '/client/v4/accounts/cf-a/access/apps/app-1/policies' && init?.method === 'POST') {
        policy = JSON.parse(String(init.body))
        return cfJson({ id: 'policy-1' })
      }
      return cfJson([])
    })

    const response = await send({ name: 'internal', domain: 'app.example.com', allowedEmail: 'owner@example.com' })
    expect(response.status).toBe(201)
    expect(await readJson<{ id: string }>(response)).toMatchObject({ id: 'app-1' })
    expect(policy).toEqual({
      name: 'Allow owner@example.com',
      decision: 'allow',
      include: [{ email: { email: 'owner@example.com' } }],
    })
  })

  it('removes the empty app when the policy cannot be created', async () => {
    await seedAccount(bed, TEST_USER, { id: ACCOUNT, accountId: 'cf-a' })
    const deleted: string[] = []
    stubCloudflare((url, init) => {
      if (url.pathname === '/client/v4/accounts/cf-a/access/apps' && init?.method === 'POST') {
        return cfJson({ id: 'app-1', name: 'internal', domain: 'app.example.com', type: 'self_hosted' })
      }
      if (url.pathname === '/client/v4/accounts/cf-a/access/apps/app-1/policies' && init?.method === 'POST') {
        return Response.json({ success: false, errors: [{ message: 'policy rejected' }] }, { status: 500 })
      }
      if (url.pathname === '/client/v4/accounts/cf-a/access/apps/app-1' && init?.method === 'DELETE') {
        deleted.push('app-1')
        return cfJson({ id: 'app-1' })
      }
      return cfJson([])
    })

    const response = await send({ name: 'internal', domain: 'app.example.com', allowedEmail: 'owner@example.com' })
    expect(response.status).toBe(502)
    expect(deleted).toEqual(['app-1'])
  })

  it('rejects a missing email before creating anything', async () => {
    await seedAccount(bed, TEST_USER, { id: ACCOUNT, accountId: 'cf-a' })
    let called = false
    stubCloudflare(() => {
      called = true
      return cfJson({})
    })

    const response = await send({ name: 'internal', domain: 'app.example.com' })
    expect(response.status).toBe(400)
    expect(called).toBe(false)
  })
})
