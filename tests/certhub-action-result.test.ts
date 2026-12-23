// @vitest-environment node
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { makeD1 } from './doubles/d1-sqlite'
import { testBindings } from './doubles/bindings'

vi.mock('../src/worker/development/certhub/state-machine', () => ({
  handleOrderAction: vi.fn(async () => ({
    order: { id: 'order-1', status: 'awaiting_dns' },
    retryAfterMs: 42_000,
  })),
}))

const { runOrderAction } = await import('../src/worker/development/certhub/action-result')

let sqlite: DatabaseSync
let db: D1Database

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

afterEach(() => sqlite.close())

describe('shared order action result', () => {
  it('reschedules an advance job whenever an action reports a retry delay', async () => {
    const env = testBindings(db)
    const before = Date.now()
    const result = await runOrderAction(env, db, 'user-1', 'order-1', 'advance', 'api')
    expect(result.retryAfterMs).toBe(42_000)
    const row = sqlite.prepare('SELECT kind, order_id, run_after FROM development_certhub_jobs WHERE order_id = ?').get('order-1') as { kind: string; order_id: string; run_after: number } | undefined
    expect(row?.kind).toBe('advance')
    expect(row?.order_id).toBe('order-1')
    expect(row!.run_after).toBeGreaterThanOrEqual(before + 42_000)
  })
})