// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { AppBindings } from '../src/worker/env'
import type { Env } from '../src/worker/env'
import { initializeDatabase } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { toolsAddressRoutes } from '../src/worker/routes/tools-address'
import { toolsAddressExportRoutes } from '../src/worker/routes/tools-address-exports'
import { generateAddress } from '../src/shared/tools/address/engine/generate'
import { testBindings, testR2Bucket } from './doubles/bindings'
import { makeD1 } from './doubles/d1-sqlite'

vi.mock('../src/worker/middleware/auth', () => ({
  requireAuth: async (c: { req: { header: (name: string) => string | undefined }; set: (key: string, value: unknown) => void; json: (body: unknown, status: number) => Response }, next: () => Promise<void>) => {
    if (c.req.header('x-test-anon')) return c.json({ error: { code: 'unauthenticated' } }, 401)
    c.set('user', { id: c.req.header('x-test-user') ?? 'user-1' })
    await next()
  },
}))

let sqlite: DatabaseSync
let env: Env
let app: Hono<AppBindings>

function makeData(seed: string) {
  return generateAddress({ country: 'us', displayMode: 'ui', seed, locale: 'en-US' })
}

function jsonRequest(method: string, body: unknown, user = 'user-1') {
  return {
    method,
    headers: { 'content-type': 'application/json', 'x-test-user': user },
    body: JSON.stringify(body),
  }
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  const db = makeD1(sqlite)
  await initializeDatabase(testBindings(db))
  env = testBindings(db, { FILES: testR2Bucket() as unknown as R2Bucket })
  app = new Hono<AppBindings>()
  app.onError((err, c) => errorResponse(c, err))
  app.route('/api/tools/address', toolsAddressRoutes)
  app.route('/api/tools/address', toolsAddressExportRoutes)
})

describe('address api routes', () => {
  it('rejects unauthenticated requests', async () => {
    const response = await app.request('/api/tools/address/records', {
      headers: { 'x-test-anon': '1' },
    }, env)
    expect(response.status).toBe(401)
  })

  it('creates, updates, lists and deletes records with validation', async () => {
    const bad = await app.request(
      '/api/tools/address/records',
      jsonRequest('POST', { displayMode: 'ui', data: { country: 'us' } }, 'user-create'),
      env,
    )
    expect(bad.status).toBe(400)

    const created = await app.request(
      '/api/tools/address/records',
      jsonRequest('POST', { displayMode: 'ui', data: makeData('route-record'), label: 'First' }, 'user-create'),
      env,
    )
    expect(created.status).toBe(201)
    const createdBody = (await created.json()) as { ok: boolean; data: { id: string; label: string } }
    expect(createdBody.data.label).toBe('First')

    const updated = await app.request(
      `/api/tools/address/records/${createdBody.data.id}`,
      jsonRequest('PATCH', { note: 'Updated note', tags: ['Work'] }, 'user-create'),
      env,
    )
    expect(updated.status).toBe(200)

    const list = await app.request('/api/tools/address/records?query=updated', {
      headers: { 'x-test-user': 'user-create' },
    }, env)
    expect(list.status).toBe(200)
    const listBody = (await list.json()) as { data: { total: number; items: { id: string }[] } }
    expect(listBody.data.total).toBe(1)
    expect(listBody.data.items[0]?.id).toBe(createdBody.data.id)

    const invalidRecord = await app.request('/api/tools/address/records/not%20safe', {
      headers: { 'x-test-user': 'user-create' },
    }, env)
    expect(invalidRecord.status).toBe(400)

    const deleted = await app.request(
      `/api/tools/address/records/${createdBody.data.id}`,
      { method: 'DELETE', headers: { 'x-test-user': 'user-create' } },
      env,
    )
    expect(deleted.status).toBe(200)
  })

  it('rejects oversized record payloads and invalid ids', async () => {
    const oversized = await app.request(
      '/api/tools/address/records',
      jsonRequest('POST', { displayMode: 'ui', data: makeData('route-large'), pad: 'x'.repeat(70_000) }, 'user-large'),
      env,
    )
    expect(oversized.status).toBe(413)

    const badShareQuery = await app.request('/api/tools/address/shares?recordId=bad%20id', {
      headers: { 'x-test-user': 'user-large' },
    }, env)
    expect(badShareQuery.status).toBe(400)
  })

  it('creates and revokes share links', async () => {
    const created = await app.request(
      '/api/tools/address/records',
      jsonRequest('POST', { displayMode: 'ui', data: makeData('route-share') }, 'user-share'),
      env,
    )
    const record = (await created.json()) as { data: { id: string } }
    const share = await app.request(
      `/api/tools/address/records/${record.data.id}/share`,
      jsonRequest('POST', { expiresInDays: 7 }, 'user-share'),
      env,
    )
    expect(share.status).toBe(201)
    const shareBody = (await share.json()) as { data: { token: string; url: string } }
    expect(shareBody.data.url).toBe(`/tools/address/s/${shareBody.data.token}`)

    const listed = await app.request(`/api/tools/address/shares?recordId=${record.data.id}`, {
      headers: { 'x-test-user': 'user-share' },
    }, env)
    const listedBody = (await listed.json()) as { data: { token: string }[] }
    expect(listedBody.data).toHaveLength(1)

    const revoked = await app.request(`/api/tools/address/shares/${shareBody.data.token}`, {
      method: 'DELETE',
      headers: { 'x-test-user': 'user-share' },
    }, env)
    expect(revoked.status).toBe(200)
  })

  it('creates sql exports and downloads them with safe headers', async () => {
    const payload = {
      country: 'us',
      displayMode: 'ui',
      locale: 'en-US',
      count: 3,
      format: 'sql',
      fieldKeys: ['firstName', 'lastName', 'email', 'idNumber'],
      seed: 'route-export',
    }
    const created = await app.request(
      '/api/tools/address/exports',
      jsonRequest('POST', payload, 'user-export'),
      env,
    )
    expect(created.status).toBe(201)
    const job = (await created.json()) as { data: { id: string; downloadUrl: string; count: number } }
    expect(job.data.count).toBe(3)

    const file = await app.request(job.data.downloadUrl, {
      headers: { 'x-test-user': 'user-export' },
    }, env)
    expect(file.status).toBe(200)
    expect(file.headers.get('content-type')).toContain('application/sql')
    expect(file.headers.get('content-disposition')).toContain('attachment')
    expect(file.headers.get('x-content-type-options')).toBe('nosniff')
    const body = await file.text()
    expect(body).toContain('CREATE TABLE IF NOT EXISTS addresses')
    expect(body).not.toContain('4242')

    const invalidRegion = await app.request(
      '/api/tools/address/exports',
      jsonRequest('POST', { ...payload, regionCode: 'ZZ' }, 'user-export'),
      env,
    )
    expect(invalidRegion.status).toBe(400)
  })

  it('rate limits export creation per user', async () => {
    const payload = {
      country: 'us',
      displayMode: 'ui',
      locale: 'en-US',
      count: 1,
      format: 'csv',
      fieldKeys: ['firstName'],
    }
    let lastStatus = 0
    for (let index = 0; index < 11; index += 1) {
      const response = await app.request(
        '/api/tools/address/exports',
        jsonRequest('POST', payload, 'user-budget'),
        env,
      )
      lastStatus = response.status
    }
    expect(lastStatus).toBe(429)
  })
})
