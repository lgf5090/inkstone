import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { listDueRenewals } from '../src/worker/development/certhub/store'
import { recordRenewalFailure } from '../src/worker/development/certhub/state-machine'
import { newId } from '../src/worker/lib/id'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let db: D1Database
const USER = 'user-renewal'
const now = Date.now()

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

afterEach(() => sqlite.close())

async function insertSource(overrides: { autoRenew?: number; renewAt?: number; attempts?: number } = {}) {
  const id = newId()
  await db.prepare(`INSERT INTO development_certhub_orders (
    user_id, id, account_id, ca, environment, key_algorithm, status, subject_json, auto_renew,
    renew_at, renew_attempts, version, created_at, updated_at
  ) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,1,?12,?12)`)
    .bind(
      USER, id, 'account-1', 'lets-encrypt', 'production', 'eccp256', 'issued', '{}',
      overrides.autoRenew ?? 1, overrides.renewAt ?? now - 60_000, overrides.attempts ?? 0, now,
    ).run()
  return id
}

async function insertChild(sourceId: string, status: string) {
  await db.prepare(`INSERT INTO development_certhub_orders (
    user_id, id, account_id, ca, environment, key_algorithm, status, subject_json, auto_renew,
    renew_from_order_id, version, created_at, updated_at
  ) VALUES (?1,?2,?3,?4,?5,?6,?7,'{}',1,?8,1,?9,?9)`)
    .bind(USER, newId(), 'account-1', 'lets-encrypt', 'production', 'eccp256', status, sourceId, now).run()
}

describe('certificate renewal backoff', () => {
  it('offers a due certificate until it reaches the retry cap', async () => {
    const id = await insertSource()
    expect((await listDueRenewals(db, 10)).map((row) => row.id)).toEqual([id])

    await db.prepare(`UPDATE development_certhub_orders SET renew_attempts = 5 WHERE user_id = ?1 AND id = ?2`)
      .bind(USER, id).run()
    expect(await listDueRenewals(db, 10)).toHaveLength(0)
  })

  it('stays blocked while an active renewal child exists', async () => {
    const id = await insertSource()
    await insertChild(id, 'queued')
    expect(await listDueRenewals(db, 10)).toHaveLength(0)
  })

  it('does not let a failed child re-trigger renewal before the cooldown', async () => {
    const id = await insertSource()
    await insertChild(id, 'failed')
    expect(await listDueRenewals(db, 10)).toHaveLength(1)

    await recordRenewalFailure({} as never, db, USER, id, 'acme failed', false)
    const row = sqlite.prepare(`SELECT renew_attempts, renew_at, failure_code, auto_renew FROM development_certhub_orders WHERE id = ?`).get(id) as {
      renew_attempts: number
      renew_at: number
      failure_code: string
      auto_renew: number
    }
    expect(row.renew_attempts).toBe(1)
    expect(row.renew_at).toBeGreaterThan(now + 5 * 60 * 60_000)
    expect(row.failure_code).toBe('renew_failed')
    expect(row.auto_renew).toBe(1)
    expect(await listDueRenewals(db, 10)).toHaveLength(0)
  })

  it('stops automatic renewal after exhausting retries', async () => {
    const id = await insertSource({ attempts: 4 })
    await recordRenewalFailure({} as never, db, USER, id, 'acme failed', false)
    const row = sqlite.prepare(`SELECT renew_attempts, renew_at, failure_code, auto_renew FROM development_certhub_orders WHERE id = ?`).get(id) as {
      renew_attempts: number
      renew_at: number | null
      failure_code: string
      auto_renew: number
    }
    expect(row).toMatchObject({ renew_attempts: 5, renew_at: null, failure_code: 'renew_exhausted', auto_renew: 0 })
  })
})