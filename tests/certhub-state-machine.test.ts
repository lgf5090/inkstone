import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { ACTION_TRANSITIONS, advanceOrder, canRunAction, handleOrderAction } from '../src/worker/development/certhub/state-machine'
import { listRevokingOrders } from '../src/worker/development/certhub/store'
import { newId } from '../src/worker/lib/id'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let db: D1Database
const USER = 'user-state-machine'
const now = Date.now()

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

afterEach(() => sqlite.close())

async function insertOrder(status: string, updatedAt = now): Promise<string> {
  const id = newId()
  await db.prepare(`INSERT INTO development_certhub_orders (
    user_id, id, account_id, ca, environment, key_algorithm, status, subject_json, auto_renew,
    version, created_at, updated_at
  ) VALUES (?1,?2,'account-1','lets-encrypt','production','eccp256',?3,'{}',1,1,?4,?4)`)
    .bind(USER, id, status, updatedAt).run()
  return id
}

describe('order action matrix', () => {
  it('restricts cancel to active orders', () => {
    for (const status of ['issued', 'revoking', 'revoked', 'expired', 'canceled', 'failed', 'deleting'] as const) {
      expect(ACTION_TRANSITIONS.cancel.has(status)).toBe(false)
    }
    for (const status of ['queued', 'creating_order', 'awaiting_dns', 'awaiting_http', 'validating', 'ready', 'finalizing'] as const) {
      expect(ACTION_TRANSITIONS.cancel.has(status)).toBe(true)
    }
  })

  it('restricts regenerate to orders before issuance and renew to issued or expired', () => {
    for (const status of ['issued', 'revoking', 'revoked', 'expired', 'canceled', 'failed', 'deleting'] as const) {
      expect(canRunAction('regenerate', status)).toBe(false)
    }
    expect(canRunAction('regenerate', 'awaiting_dns')).toBe(true)
    expect(canRunAction('renew', 'issued')).toBe(true)
    expect(canRunAction('renew', 'expired')).toBe(true)
    expect(canRunAction('renew', 'revoked')).toBe(false)
  })

  it('rejects actions outside the matrix with 409 order_state_conflict', async () => {
    const issued = await insertOrder('issued')
    await expect(handleOrderAction({} as never, db, USER, issued, 'cancel', 'user')).rejects.toMatchObject({
      status: 409,
      code: 'order_state_conflict',
    })
    await expect(handleOrderAction({} as never, db, USER, issued, 'regenerate', 'user')).rejects.toMatchObject({
      status: 409,
      code: 'order_state_conflict',
    })
    const revoked = await insertOrder('revoked')
    await expect(handleOrderAction({} as never, db, USER, revoked, 'cancel', 'user')).rejects.toMatchObject({
      status: 409,
      code: 'order_state_conflict',
    })
    const revokedAgain = await insertOrder('revoked')
    await expect(handleOrderAction({} as never, db, USER, revokedAgain, 'revoke', 'user')).rejects.toMatchObject({
      status: 409,
      code: 'order_state_conflict',
    })
    const row = sqlite.prepare(`SELECT status FROM development_certhub_orders WHERE id = ?`).get(issued) as { status: string }
    expect(row.status).toBe('issued')
  })

  it('lists only stale revoking orders for recovery', async () => {
    const stale = await insertOrder('revoking', now - 5 * 60_000)
    await insertOrder('revoking', now)
    await insertOrder('issued', now - 5 * 60_000)
    const rows = await listRevokingOrders(db, 10)
    expect(rows.map((row) => row.id)).toEqual([stale])
  })

  it('fails an order whose stored subject JSON is corrupt instead of throwing 500', async () => {
    const orderId = await insertOrder('queued')
    await db.prepare(`UPDATE development_certhub_orders SET subject_json = ? WHERE id = ?`).bind('{broken', orderId).run()
    const result = await advanceOrder({} as never, db, USER, orderId, 'system')
    expect(result.order.status).toBe('failed')
    expect(result.order.failure_code).toBe('invalid_order_data')
  })
})