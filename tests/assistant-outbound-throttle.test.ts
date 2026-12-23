// @vitest-environment node
/**
 * The outbound-calling assistant endpoints each carry their own per-account throttle.
 *
 * A read endpoint never entered the global write bucket, so without these a signed-in account could drive
 * a provider's quota — or its own key's upstream ban — at whatever pace the worker could dial. Each case
 * makes the first attempts (which may fail on their own merits) and pins that the next one is refused
 * with `too_many_attempts` before any store read or outbound call happens.
 */
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { assistantRoutes } from '../src/worker/routes/assistant'
import type { AppBindings, Env } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

const USER = '0123456789abcdefghjkmnpqrs'
const PROVIDER = '0123456789abcdefghjkmnpqrt'

let sqlite: DatabaseSync
let env: Env
let app: Hono<AppBindings>

async function send(method: string, path: string, body?: unknown): Promise<{ status: number, payload: Record<string, unknown> }> {
  const response = await app.fetch(new Request(`http://localhost${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, { waitUntil: () => undefined, passThroughOnException: () => undefined } as unknown as ExecutionContext)
  return { status: response.status, payload: await response.json().catch(() => ({})) as Record<string, unknown> }
}

/** Runs `allowed` attempts that are not throttled, then asserts the next one is the throttle's 429. */
async function expectThrottleAfter(allowed: number, attempt: () => Promise<{ status: number, payload: Record<string, unknown> }>): Promise<void> {
  for (let index = 0; index < allowed; index += 1) {
    const early = await attempt()
    expect(early.status, `attempt ${index + 1} of ${allowed} was throttled too early`).not.toBe(429)
  }
  const blocked = await attempt()
  expect(blocked.status).toBe(429)
  expect((blocked.payload.error as { code?: string } | undefined)?.code).toBe('too_many_attempts')
}

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  env = testBindings(makeD1(sqlite))
  app = new Hono<AppBindings>()
  app.onError((err, c) => errorResponse(c, err))
  app.use('*', async (c, next) => {
    c.set('userId', USER)
    c.set('database', { ftsEnabled: false })
    await next()
  })
  app.route('/api/assistant', assistantRoutes)
})

describe('an outbound-calling assistant endpoint is throttled per account', () => {
  it('caps stored-key probes at ten a minute', async () => {
    await expectThrottleAfter(10, () => send('POST', `/api/assistant/providers/${PROVIDER}/keys/probe`))
  })

  it('caps balance readings at twenty a minute', async () => {
    await expectThrottleAfter(20, () => send('GET', `/api/assistant/providers/${PROVIDER}/balance`))
  })

  it('caps vendor model listings at twenty a minute', async () => {
    await expectThrottleAfter(20, () => send('GET', `/api/assistant/providers/${PROVIDER}/vendor-models`))
  })

  it('caps draft model listings at twenty a minute', async () => {
    await expectThrottleAfter(20, () => send('POST', '/api/assistant/providers/model-list', {}))
  })

  it('caps realtime session minting at ten a minute', async () => {
    await expectThrottleAfter(10, () => send('POST', '/api/assistant/realtime/session', {}))
  })
})