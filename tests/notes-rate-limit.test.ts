// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import type { ExecutionContext } from 'hono'
import { beforeEach, describe, expect, it } from 'vitest'
import { SCHEMA_STATEMENTS } from '../src/worker/db/schema'
import { errorResponse } from '../src/worker/lib/errors'
import { consumeNoteWriteBudget, NOTE_WRITE_BUDGETS, noteWriteBudgetKey } from '../src/worker/notes/note-rate-limit'
import { notesRoutes } from '../src/worker/routes/notes'
import type { AppBindings } from '../src/worker/env'
import { makeD1 } from './doubles/d1-sqlite'

const USER = 'user-rate-limit'

let db: D1Database

const ctx: ExecutionContext = { waitUntil: () => {}, passThroughOnException: () => {}, props: {} }

const app = new Hono<AppBindings>()
app.onError((err, c) => errorResponse(c, err))
app.use('*', async (c, next) => {
  c.set('userId', USER)
  c.set('database', { ftsEnabled: false } as never)
  await next()
})
app.route('/api/notes', notesRoutes)

const call = (method: string, path: string, body?: unknown) => app.fetch(
  new Request(`http://localhost/api/notes${path === '/' ? '' : path}`, {
    method,
    headers: body === undefined ? {} : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }),
  { DB: db } as unknown as AppBindings['Bindings'],
  ctx,
)

const exhaust = (key: string, fails: number) => db.prepare(
  `INSERT INTO login_attempts (key, fails, last_fail_at, locked_until) VALUES (?1, ?2, ?3, NULL)`,
).bind(key, fails, Date.now()).run()

beforeEach(() => {
  const sqlite = new DatabaseSync(':memory:')
  for (const statement of SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

describe('note write rate limits', () => {
  it('caps one account per bucket and leaves other accounts and buckets alone', async () => {
    const write = NOTE_WRITE_BUDGETS.write
    for (let i = 0; i < write.maxAttempts; i++) await consumeNoteWriteBudget(db, 'alice', 'write')
    await expect(consumeNoteWriteBudget(db, 'alice', 'write')).rejects.toMatchObject({
      status: 429,
      code: 'too_many_attempts',
      details: { retryAfter: expect.any(Number) },
    })
    await expect(consumeNoteWriteBudget(db, 'bob', 'write')).resolves.toBeUndefined()
    await expect(consumeNoteWriteBudget(db, 'alice', 'trash-empty')).resolves.toBeUndefined()
  })

  it('reopens the bucket once the window has passed', async () => {
    for (let i = 0; i < NOTE_WRITE_BUDGETS.write.maxAttempts; i++) await consumeNoteWriteBudget(db, 'alice', 'write')
    await expect(consumeNoteWriteBudget(db, 'alice', 'write')).rejects.toMatchObject({ status: 429 })
    await db.prepare(`UPDATE login_attempts SET last_fail_at = ?1, locked_until = NULL WHERE key = ?2`)
      .bind(Date.now() - NOTE_WRITE_BUDGETS.write.windowMs - 1_000, noteWriteBudgetKey('write', 'alice')).run()
    await expect(consumeNoteWriteBudget(db, 'alice', 'write')).resolves.toBeUndefined()
  })

  it('answers 429 with a Retry-After header on note writes, webhooks and emptying the trash', async () => {
    await exhaust(noteWriteBudgetKey('write', USER), NOTE_WRITE_BUDGETS.write.maxAttempts)
    const blocked = await call('POST', '/', { title: 'Blocked', content: 'body' })
    expect(blocked.status).toBe(429)
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0)
    expect((await call('GET', '/')).status).toBe(200)

    await exhaust(noteWriteBudgetKey('webhook', USER), NOTE_WRITE_BUDGETS.webhook.maxAttempts)
    expect((await call('POST', '/webhooks', {})).status).toBe(429)

    await exhaust(noteWriteBudgetKey('trash-empty', USER), NOTE_WRITE_BUDGETS['trash-empty'].maxAttempts)
    expect((await call('POST', '/trash/empty', {})).status).toBe(429)
  })
})