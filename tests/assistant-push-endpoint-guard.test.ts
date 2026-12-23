// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { AssistantStore, type AssistantPushSubscription } from '../src/worker/assistant/store'
import { PushConfigurationError, pushEndpointProblem, sendPush } from '../src/worker/assistant/push'
import { newPushFanoutTally, nudgeAccount } from '../src/worker/assistant/push-fanout'
import { PUSH_SUBSCRIPTION_LIMIT } from '../src/worker/assistant/assistant-store-constants'
import { errorResponse } from '../src/worker/lib/errors'
import { assistantRoutes } from '../src/worker/routes/assistant'
import { toBase64Url, utf8 } from '../src/worker/lib/encoding'
import type { AppBindings, Env } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

/**
 * The push sender's outbound boundary: where a subscription may point, how many one account may hold, and
 * how long and how much the sender spends on any single service.
 */
const USER = '0123456789abcdefghjkmnpqrs'
const OTHER = '0123456789abcdefghjkmnpqrt'
const PUBLIC_ENDPOINT = 'https://updates.push.services.mozilla.com/wpush/v2/gAAAAABx0197tPQY0kq0Y1sQ7Q9rUxF7Vh1sQYb1W1pZ9YQ3s6zXw1oQ2m7cPv8rJn0kLm3n'

let sqlite: DatabaseSync
let app: Hono<AppBindings>
let env: Env
let keys: { publicKey: string, privateKey: string }
let P256DH: string
let AUTH: string

function buildApp(userId: string | null): Hono<AppBindings> {
  const instance = new Hono<AppBindings>()
  instance.onError((err, c) => errorResponse(c, err))
  instance.use('*', async (c, next) => {
    if (userId) c.set('userId', userId)
    c.set('database', { ftsEnabled: false })
    await next()
  })
  instance.route('/api/assistant', assistantRoutes)
  return instance
}

async function request(method: string, path: string, body?: unknown): Promise<{ status: number, payload: Record<string, unknown> }> {
  const response = await app.fetch(new Request(`http://localhost${path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env, {} as ExecutionContext)
  return { status: response.status, payload: await response.json().catch(() => ({})) as Record<string, unknown> }
}

function errorMessage(payload: Record<string, unknown>): string {
  const error = payload.error as { message?: string } | undefined
  return String(error?.message ?? JSON.stringify(payload))
}

function subscribe(endpoint: string): Promise<{ status: number, payload: Record<string, unknown> }> {
  return request('POST', '/api/assistant/push/subscriptions', { endpoint, keys: { p256dh: P256DH, auth: AUTH } })
}

async function storedSubscription(endpoint: string): Promise<AssistantPushSubscription> {
  const store = new AssistantStore(env.DB, USER, env)
  return await store.upsertPushSubscription({ endpoint, p256dh: P256DH, auth: AUTH })
}

async function freshPoint(): Promise<string> {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  return toBase64Url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)))
}

beforeEach(async () => {
  sqlite = new DatabaseSync(':memory:')
  sqlite.exec(SCHEMA_STATEMENTS.join(';'))
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
  const raw = await crypto.subtle.exportKey('raw', pair.publicKey)
  keys = {
    publicKey: toBase64Url(new Uint8Array(raw)),
    privateKey: JSON.stringify({ kty: jwk.kty, crv: jwk.crv, d: jwk.d, x: jwk.x, y: jwk.y }),
  }
  P256DH = await freshPoint()
  AUTH = toBase64Url(crypto.getRandomValues(new Uint8Array(16)))
  env = testBindings(makeD1(sqlite), { VAPID_PUBLIC_KEY: keys.publicKey, VAPID_PRIVATE_KEY: keys.privateKey })
  app = buildApp(USER)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('an endpoint has to be a public push service', () => {
  const refused = [
    ['a loopback address', 'https://127.0.0.1/wpush/v2/gAAAAABx0197tPQY0kq0Y1sQ7Q9rUxF7'],
    ['a private network address', 'https://10.0.0.8/wpush/v2/gAAAAABx0197tPQY0kq0Y1sQ7Q9rUxF7'],
    ['the cloud metadata address', 'https://169.254.169.254/latest/meta-data/iam/security-credentials'],
    ['a localhost name', 'https://localhost/wpush/v2/gAAAAABx0197tPQY0kq0Y1sQ7Q9rUxF7'],
    ['a metadata hostname', 'https://metadata.google.internal/computeMetadata/v1/'],
    ['a rebinding zone', 'https://127.0.0.1.sslip.io/wpush/v2/gAAAAABx0197tPQY0kq0Y1sQ7Q9rUxF7'],
    ['credentials in the URL', 'https://user:secret@updates.push.services.mozilla.com/wpush/v2/gAAAAABx0197tPQY0kq0Y1sQ7Q9rUxF7'],
  ] as const

  for (const [label, endpoint] of refused) {
    it(`refuses ${label} with the field named, before anything is stored`, async () => {
      expect(pushEndpointProblem(endpoint)).toMatch(/endpoint/)
      const made = await subscribe(endpoint)
      expect(made.status).toBe(400)
      expect(errorMessage(made.payload)).toMatch(/endpoint/)
      expect(sqlite.prepare('SELECT count(*) AS n FROM chat_push_subscriptions').get()).toEqual({ n: 0 })
    })
  }

  it('still accepts a real push service address', async () => {
    const made = await subscribe(PUBLIC_ENDPOINT)
    expect(made.status).toBe(201)
    expect(sqlite.prepare('SELECT count(*) AS n FROM chat_push_subscriptions').get()).toEqual({ n: 1 })
  })
})

describe('one account holds a bounded number of devices', () => {
  function endpointFor(index: number): string {
    return `https://updates.push.services.mozilla.com/wpush/v2/gAAAAABx0197tPQY0kq0Y1sQ7Q9rUxF7-device-${index}`
  }

  it('rejects the subscription past the ceiling and keeps the existing rows', async () => {
    for (let index = 0; index < PUSH_SUBSCRIPTION_LIMIT; index += 1) {
      const made = await subscribe(endpointFor(index))
      expect(made.status).toBe(201)
    }
    const over = await subscribe(endpointFor(PUSH_SUBSCRIPTION_LIMIT))
    expect(over.status).toBe(400)
    expect(errorMessage(over.payload)).toMatch(new RegExp(`\\b${PUSH_SUBSCRIPTION_LIMIT}\\b`))
    expect(sqlite.prepare('SELECT count(*) AS n FROM chat_push_subscriptions').get()).toEqual({ n: PUSH_SUBSCRIPTION_LIMIT })
  })

  it('renews an endpoint the account already holds even at the ceiling', async () => {
    for (let index = 0; index < PUSH_SUBSCRIPTION_LIMIT; index += 1) await subscribe(endpointFor(index))
    const renewed = await subscribe(endpointFor(0))
    expect(renewed.status).toBe(201)
    expect(sqlite.prepare('SELECT count(*) AS n FROM chat_push_subscriptions').get()).toEqual({ n: PUSH_SUBSCRIPTION_LIMIT })
  })

  it('counts each account separately', async () => {
    for (let index = 0; index < PUSH_SUBSCRIPTION_LIMIT; index += 1) await subscribe(endpointFor(index))
    app = buildApp(OTHER)
    const made = await subscribe(endpointFor(99))
    expect(made.status).toBe(201)
  })
})

describe('the sender will not dial an address the route would refuse', () => {
  it('throws before building a request or touching the row for a stored private endpoint', async () => {
    const subscription = await storedSubscription('https://127.0.0.1/wpush/v2/gAAAAABx0197tPQY0kq0Y1sQ7Q9rUxF7')
    const fetchStub = vi.fn(async () => new Response(null, { status: 201 }))
    vi.stubGlobal('fetch', fetchStub)
    await expect(sendPush(subscription, '{}', env)).rejects.toBeInstanceOf(PushConfigurationError)
    expect(fetchStub).not.toHaveBeenCalled()
    expect(sqlite.prepare('SELECT failures FROM chat_push_subscriptions').get()).toEqual({ failures: 0 })
  })

  it('counts a stored private endpoint as a fan-out error, never as a device failure', async () => {
    await storedSubscription('https://169.254.169.254/wpush/v2/gAAAAABx0197tPQY0kq0Y1sQ7Q9rUxF7')
    const fetchStub = vi.fn(async () => new Response(null, { status: 201 }))
    vi.stubGlobal('fetch', fetchStub)
    const tally = newPushFanoutTally()
    await nudgeAccount(env, USER, ['notification-1'], tally)
    expect(fetchStub).not.toHaveBeenCalled()
    expect(tally.devices).toBe(1)
    expect(tally.errors).toBe(1)
    expect(tally.sent).toBe(0)
    expect(sqlite.prepare('SELECT failures FROM chat_push_subscriptions').get()).toEqual({ failures: 0 })
  })
})

describe('a send is bounded in time and in what it reads back', () => {
  it('hands fetch an abort signal driven by a ten-second deadline', async () => {
    const subscription = await storedSubscription(PUBLIC_ENDPOINT)
    const timeoutSpy = vi.spyOn(AbortSignal, 'timeout')
    const signals: (AbortSignal | undefined)[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      signals.push(init?.signal ?? undefined)
      return new Response(null, { status: 201 })
    }))
    const result = await sendPush(subscription, '{}', env)
    expect(result.outcome).toBe('sent')
    expect(timeoutSpy).toHaveBeenCalledWith(10_000)
    expect(signals[0]).toBeInstanceOf(AbortSignal)
  })

  it('counts a fetch that times out as an unanswered send, not as a thrown tick', async () => {
    const subscription = await storedSubscription(PUBLIC_ENDPOINT)
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new DOMException('The operation was aborted due to timeout', 'TimeoutError')
    }))
    const result = await sendPush(subscription, '{}', env)
    expect(result.outcome).toBe('failed')
    expect(result.detail).toMatch(/did not answer/)
    expect(sqlite.prepare('SELECT failures FROM chat_push_subscriptions').get()).toEqual({ failures: 1 })
  })

  it('reads only the first kilobyte of an oversized refusal and cancels the rest', async () => {
    const subscription = await storedSubscription(PUBLIC_ENDPOINT)
    let pulls = 0
    let cancelled = false
    const chunk = utf8(`500 refused ${'x'.repeat(64 * 1024)}`)
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1
        controller.enqueue(chunk)
      },
      cancel() {
        cancelled = true
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 500 })))
    const result = await sendPush(subscription, '{}', env)
    expect(result.outcome).toBe('failed')
    expect(result.detail).toBe('the push service answered 500')
    // The Response wrapper may pull one chunk ahead, so the bound is "a couple", never the whole 64 KB river.
    expect(pulls, 'the whole refusal was read instead of the first kilobyte').toBeLessThanOrEqual(2)
    expect(cancelled).toBe(true)
    const row = sqlite.prepare('SELECT last_error FROM chat_push_subscriptions').get() as { last_error: string }
    expect(row.last_error.length).toBeLessThanOrEqual(500)
    expect(row.last_error).not.toContain('xxxxxxxx')
  })

  it('keeps a short refusal preview, with the endpoint redacted', async () => {
    const subscription = await storedSubscription(PUBLIC_ENDPOINT)
    vi.stubGlobal('fetch', vi.fn(async () => new Response(`endpoint ${PUBLIC_ENDPOINT} is gone`, { status: 410 })))
    const result = await sendPush(subscription, '{}', env)
    expect(result.outcome).toBe('expired')
    expect(result.detail).toContain('is gone')
    expect(result.detail).not.toContain(PUBLIC_ENDPOINT)
  })

  it('drops the answer stream of an accepted send instead of leaving it unread', async () => {
    const subscription = await storedSubscription(PUBLIC_ENDPOINT)
    let cancelled = false
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        controller.enqueue(utf8('Created'))
      },
      cancel() {
        cancelled = true
      },
    })
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 201 })))
    const result = await sendPush(subscription, '{}', env)
    expect(result.outcome).toBe('sent')
    expect(cancelled).toBe(true)
  })
})