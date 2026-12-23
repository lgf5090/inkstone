// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { Hono } from 'hono'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { developmentCerthubOpenRoutes } from '../src/worker/routes/development-certhub-open'
import { insertToken, listApiLogs } from '../src/worker/development/certhub/store'
import { requireClientHeader } from '../src/worker/middleware/auth'
import { sha256Hex } from '../src/worker/lib/encoding'
import { readResponseTextLimited } from '../src/worker/lib/response-body'
import { ApiError } from '../src/worker/lib/errors'
import { CERTHUB_LIMITS } from '../src/shared/development/certhub/limits'
import type { AppBindings, Env } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

const USER = '01m6x7beg5pc4vfgqt1vtzd00'
const TOKEN = `crt_${'a'.repeat(40)}`
let sqlite: DatabaseSync
let env: Env
let app: Hono<AppBindings>

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  env = testBindings(makeD1(sqlite))
  await insertToken(env.DB, {
    userId: USER,
    id: 'token-1',
    name: 'api-test',
    tokenHash: await sha256Hex(TOKEN),
    tokenPrefix: TOKEN.slice(0, 10),
    scopes: ['read', 'issue', 'revoke'],
    expiresAt: null,
  })
  app = new Hono<AppBindings>()
  app.onError((error, c) => {
    if (error instanceof ApiError) {
      return c.json({ error: { code: error.code, message: error.message, details: error.details } }, error.status as 400)
    }
    return c.json({ error: { code: 'internal', message: String(error) } }, 500)
  })
  app.use('*', requireClientHeader)
  app.route('/api/development/certhub', developmentCerthubOpenRoutes)
})

afterEach(() => sqlite.close())

describe('open API hardening', () => {
  it('rejects malformed revoke JSON and unknown fields without running the action', async () => {
    const malformed = await app.request('/api/development/certhub/v1/orders/order-1/revoke', {
      method: 'POST',
      headers: { 'X-Certhub-Token': TOKEN, 'Content-Type': 'application/json' },
      body: '{"reason":',
    }, env)
    expect(malformed.status).toBe(400)
    const unknown = await app.request('/api/development/certhub/v1/orders/order-1/revoke', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ reason: 0, extra: true }),
    }, env)
    expect(unknown.status).toBe(400)
  })

  it('rate limits open API actions through the shared durable minute bucket', async () => {
    let lastStatus = 0
    for (let index = 0; index <= CERTHUB_LIMITS.actionPerMinute; index += 1) {
      const response = await app.request('/api/development/certhub/v1/orders/order-1/actions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'advance' }),
      }, env)
      lastStatus = response.status
    }
    expect(lastStatus).toBe(429)
  })

  it('records open API call logs with status, duration and error code', async () => {
    const failed = await app.request('/api/development/certhub/v1/orders/order-1/revoke', {
      method: 'POST',
      headers: { Authorization: `Bearer ${TOKEN}`, 'Content-Type': 'application/json' },
      body: '{"reason":',
    }, env)
    expect(failed.status).toBe(400)
    const listed = await app.request('/api/development/certhub/v1/orders?limit=5', {
      headers: { Authorization: `Bearer ${TOKEN}` },
    }, env)
    expect(listed.status).toBe(200)
    const logs = await listApiLogs(env.DB, USER)
    expect(logs).toHaveLength(2)
    const latest = logs[0]!
    expect(latest).toMatchObject({ method: 'GET', path: '/v1/orders', status: 200, errorCode: null })
    expect(latest.durationMs).toBeGreaterThanOrEqual(0)
    const errorLog = logs[1]!
    expect(errorLog).toMatchObject({ method: 'POST', path: '/v1/orders/order-1/revoke', status: 400, errorCode: 'bad_request' })
    await expect(listApiLogs(env.DB, USER, { tokenId: 'other-token' })).resolves.toEqual([])
  })

  it('aborts oversized upstream bodies before reading them fully', async () => {
    const large = new Response('x'.repeat(64), { headers: { 'content-length': '64' } })
    await expect(readResponseTextLimited(large, 32, 'too_large')).rejects.toThrow('too_large')
    const streamed = new Response(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('a'.repeat(40)))
        controller.close()
      },
    }))
    await expect(readResponseTextLimited(streamed, 32, 'stream_too_large')).rejects.toThrow('stream_too_large')
    await expect(readResponseTextLimited(new Response('ok'), 32)).resolves.toBe('ok')
  })
})