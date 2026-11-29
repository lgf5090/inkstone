// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { AppBindings } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { MemoD1Budget, memoD1Budget } from '../src/worker/memos/d1-budget'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

function database(): { sqlite: DatabaseSync; db: D1Database } {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('CREATE TABLE entries (id INTEGER PRIMARY KEY, value TEXT)')
  return { sqlite, db: makeD1(sqlite) }
}

describe('Memos D1 budget', () => {
  it('counts a batch as one query without charging its wrapped statements twice', async () => {
    const { sqlite, db } = database()
    const budget = new MemoD1Budget(db)
    const statements = [1, 2, 3].map((id) => budget.db.prepare('INSERT INTO entries (id, value) VALUES (?1, ?2)').bind(id, `v${id}`))
    await budget.db.batch(statements)
    expect(budget.snapshot().queries).toBe(1)
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM entries').get()).toEqual({ count: 3 })
  })

  it('rejects the query that would exceed the Free-tier budget', async () => {
    const { db } = database()
    const budget = new MemoD1Budget(db, 50)
    for (let index = 0; index < 50; index += 1) await budget.db.prepare('SELECT 1').all()
    await expect(budget.db.prepare('SELECT 1').all()).rejects.toMatchObject({ status: 400 })
    expect(budget.snapshot().queries).toBe(50)
  })

  it('rejects serialized results that exceed the byte budget', async () => {
    const { db } = database()
    const budget = new MemoD1Budget(db, 50, 32)
    await expect(budget.db.prepare('SELECT ? AS value').bind('x'.repeat(64)).all())
      .rejects.toMatchObject({ status: 413 })
  })

  it('wraps only the current request environment', async () => {
    const { db } = database()
    const env = testBindings(db)
    const app = new Hono<AppBindings>()
    app.onError((error, context) => errorResponse(context, error))
    app.use('/api/memos/*', memoD1Budget)
    app.get('/api/memos/budget', async (c) => {
      for (let index = 0; index < 51; index += 1) await c.env.DB.prepare('SELECT 1').all()
      return c.json({ ok: true })
    })
    const response = await app.request('/api/memos/budget', undefined, env)
    expect(response.status).toBe(400)
    expect(env.DB).toBe(db)
  })
})
