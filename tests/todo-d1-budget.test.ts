// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { Hono } from 'hono'
import { describe, expect, it } from 'vitest'
import type { AppBindings } from '../src/worker/env'
import { errorResponse } from '../src/worker/lib/errors'
import { TODO_D1_MAX_QUERIES, todoD1Budget } from '../src/worker/routes/todo-d1-budget'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

function database(): { sqlite: DatabaseSync; db: D1Database } {
  const sqlite = new DatabaseSync(':memory:')
  sqlite.exec('CREATE TABLE notes (id INTEGER PRIMARY KEY, body TEXT)')
  return { sqlite, db: makeD1(sqlite) }
}

function probeApp(): Hono<AppBindings> {
  const app = new Hono<AppBindings>()
  app.onError((error, c) => errorResponse(c, error))
  app.use('/api/todos/*', todoD1Budget)
  app.post('/api/todos/probe', async (c) => {
    const limit = Number(c.req.query('limit') ?? TODO_D1_MAX_QUERIES)
    for (let index = 0; index < limit; index += 1) await c.env.DB.prepare('SELECT 1').all()
    if (c.req.query('write') === '1') {
      await c.env.DB.prepare('INSERT INTO notes (id, body) VALUES (1, ?1)').bind('written').run()
    }
    return c.json({ ok: true })
  })
  return app
}

describe('the to-do D1 budget', () => {
  it('answers the query past the ceiling with 429 and never runs the statement that would cross it', async () => {
    const { sqlite, db } = database()
    const env = testBindings(db)

    const response = await probeApp().request('/api/todos/probe?write=1', { method: 'POST' }, env)

    expect(response.status).toBe(429)
    expect(await response.json()).toEqual({
      error: {
        code: 'too_many_attempts',
        message: `This to-do request exceeds the ${TODO_D1_MAX_QUERIES}-query D1 budget`,
      },
    })
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM notes').get()).toEqual({ count: 0 })
    // Only the request's own environment is wrapped; the binding itself stays untouched for the next call.
    expect(env.DB).toBe(db)
  })

  it('lets a request that ends exactly on the ceiling finish', async () => {
    const { sqlite, db } = database()
    const env = testBindings(db)

    // The write is the statement that lands on the ceiling exactly; one more would be refused above.
    const response = await probeApp().request(`/api/todos/probe?limit=${TODO_D1_MAX_QUERIES - 1}&write=1`, { method: 'POST' }, env)

    expect(response.status).toBe(200)
    expect(sqlite.prepare('SELECT COUNT(*) AS count FROM notes').get()).toEqual({ count: 1 })
  })
})