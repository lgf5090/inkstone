import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { assertCanCreateOrder, quotaContext } from '../src/worker/development/certhub/quota'
import { countLiveCertificates, releaseUsage, tryReserveUsage, usageDay } from '../src/worker/development/certhub/store'
import { newId } from '../src/worker/lib/id'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let db: D1Database
const USER = 'user-quota'
const now = Date.now()

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

afterEach(() => sqlite.close())

async function insertOrder(overrides: { status?: string; notAfter?: number | null; deletedAt?: number | null } = {}) {
  const id = newId()
  await db.prepare(`INSERT INTO development_certhub_orders (
    user_id, id, account_id, ca, environment, key_algorithm, status, subject_json, auto_renew,
    cert_not_after, deleted_at, version, created_at, updated_at
  ) VALUES (?1,?2,?3,?4,?5,?6,?7,'{}',1,?8,?9,1,?10,?10)`)
    .bind(
      USER, id, 'account-1', 'lets-encrypt', 'production', 'eccp256',
      overrides.status ?? 'issued', overrides.notAfter === undefined ? now + 60_000 : overrides.notAfter,
      overrides.deletedAt ?? null, now,
    ).run()
  return id
}

describe('certificate quota accounting', () => {
  it('counts only live, non-deleted issued certificates', async () => {
    await insertOrder({ status: 'issued', notAfter: now + 60_000 })
    await insertOrder({ status: 'issued', notAfter: now - 60_000 })
    await insertOrder({ status: 'expired', notAfter: now + 60_000 })
    await insertOrder({ status: 'revoked', notAfter: now + 60_000 })
    await insertOrder({ status: 'issued', notAfter: now + 60_000, deletedAt: now })
    await insertOrder({ status: 'issued', notAfter: null })
    expect(await countLiveCertificates(db, USER)).toBe(2)
  })

  it('treats maxActiveCerts = 0 as unlimited on the server', async () => {
    await db.prepare(`INSERT INTO development_certhub_settings (
      user_id, default_ca, default_key_algorithm, default_challenge_mode, default_auto_renew,
      renew_days_before, notify_on_issued, notify_on_failed, notify_on_expiring, notify_on_expired,
      max_active_certs, require_reauth_for_keys, created_at, updated_at
    ) VALUES (?1,'lets-encrypt','eccp256','dns-01',1,30,1,1,1,1,0,1,?2,?2)`).bind(USER, now).run()
    await insertOrder({ status: 'issued', notAfter: now + 60_000 })
    await expect(assertCanCreateOrder(db, USER, 'lets-encrypt', 1)).resolves.toBeDefined()
  })

  it('rejects creation when active certificates reach a positive limit', async () => {
    await db.prepare(`INSERT INTO development_certhub_settings (
      user_id, default_ca, default_key_algorithm, default_challenge_mode, default_auto_renew,
      renew_days_before, notify_on_issued, notify_on_failed, notify_on_expiring, notify_on_expired,
      max_active_certs, require_reauth_for_keys, created_at, updated_at
    ) VALUES (?1,'lets-encrypt','eccp256','dns-01',1,30,1,1,1,1,1,1,?2,?2)`).bind(USER, now).run()
    await insertOrder({ status: 'issued', notAfter: now + 60_000 })
    await expect(assertCanCreateOrder(db, USER, 'lets-encrypt', 1)).rejects.toThrow(/active certificate limit/i)
  })

  it('reserves usage atomically at the limit', async () => {
    const period = usageDay()
    const results = await Promise.all(
      Array.from({ length: 5 }, () => tryReserveUsage(db, USER, 'orders_created', period, 2)),
    )
    expect(results.filter(Boolean)).toHaveLength(2)
    expect((await quotaContext(db, USER)).quota.dailyUsed).toBe(2)
    await releaseUsage(db, USER, 'orders_created', period)
    expect((await quotaContext(db, USER)).quota.dailyUsed).toBe(1)
    expect(await tryReserveUsage(db, USER, 'orders_created', period, 2)).toBe(true)
    expect(await tryReserveUsage(db, USER, 'orders_created', period, 2)).toBe(false)
  })
})