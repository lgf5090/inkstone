import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS } from '../src/worker/development/certhub/schema'
import { notifyCerthub, retryPendingNotifications } from '../src/worker/development/certhub/notify'
import { newId } from '../src/worker/lib/id'
import { makeD1 } from './doubles/d1-sqlite'

let sqlite: DatabaseSync
let db: D1Database
const USER = 'user-notify'
const now = Date.now()

beforeEach(() => {
  sqlite = new DatabaseSync(':memory:')
  for (const statement of DEVELOPMENT_CERTHUB_SCHEMA_STATEMENTS) sqlite.exec(statement)
  db = makeD1(sqlite)
})

afterEach(() => sqlite.close())

async function settings(notifyOnExpired: number) {
  await db.prepare(`INSERT INTO development_certhub_settings (
    user_id, default_ca, default_key_algorithm, default_challenge_mode, default_auto_renew,
    renew_days_before, notify_on_issued, notify_on_failed, notify_on_expiring, notify_on_expired,
    max_active_certs, require_reauth_for_keys, created_at, updated_at
  ) VALUES (?1,'lets-encrypt','eccp256','dns-01',1,30,1,1,1,?2,50,1,?3,?3)`).bind(USER, notifyOnExpired, now).run()
}

async function order() {
  const id = newId()
  await db.prepare(`INSERT INTO development_certhub_orders (
    user_id, id, account_id, ca, environment, key_algorithm, status, subject_json, auto_renew,
    version, created_at, updated_at
  ) VALUES (?1,?2,'account-1','lets-encrypt','production','eccp256','expired','{}',1,1,?3,?3)`)
    .bind(USER, id, now).run()
  return id
}

describe('certificate notifications', () => {
  it('respects the expired notification preference', async () => {
    await settings(0)
    const orderId = await order()
    const sent = await notifyCerthub({} as never, db, {
      userId: USER, orderId, event: 'expired', ca: 'lets-encrypt', domains: ['example.com'], notAfter: now - 1,
    })
    expect(sent).toBe(false)
    const count = sqlite.prepare(`SELECT COUNT(*) AS c FROM development_certhub_events WHERE user_id = ?`).get(USER) as { c: number }
    expect(count.c).toBe(0)
  })

  it('does not record the dedupe marker when delivery fails, allowing retry', async () => {
    await settings(1)
    const orderId = await order()
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const sent = await notifyCerthub({} as never, db, {
        userId: USER, orderId, event: 'expired', ca: 'lets-encrypt', domains: ['example.com'], notAfter: now - 1,
      })
      expect(sent).toBe(false)
    }
    const marker = sqlite.prepare(`SELECT COUNT(*) AS c FROM development_certhub_events WHERE user_id = ?1 AND kind = 'notify.expired'`).get(USER) as { c: number }
    const failed = sqlite.prepare(`SELECT COUNT(*) AS c FROM development_certhub_events WHERE user_id = ?1 AND kind = 'notify.failed'`).get(USER) as { c: number }
    expect(marker.c).toBe(0)
    expect(failed.c).toBe(2)
  })

  it('retries the latest failed notification after the cooldown', async () => {
    await settings(1)
    const orderId = await order()
    await db.prepare(`INSERT INTO development_certhub_events (
      user_id, id, order_id, actor, kind, level, message_code, detail_json, created_at
    ) VALUES (?1, ?2, ?3, 'system', 'notify.failed', 'error', 'notify.failed', '{"event":"expired"}', ?4)`)
      .bind(USER, newId(), orderId, now - 2 * 60 * 60_000).run()
    await retryPendingNotifications({} as never, db)
    const failed = sqlite.prepare(`SELECT COUNT(*) AS c FROM development_certhub_events WHERE user_id = ?1 AND kind = 'notify.failed'`).get(USER) as { c: number }
    const marker = sqlite.prepare(`SELECT COUNT(*) AS c FROM development_certhub_events WHERE user_id = ?1 AND kind = 'notify.expired'`).get(USER) as { c: number }
    expect(failed.c).toBe(2)
    expect(marker.c).toBe(0)
  })
})